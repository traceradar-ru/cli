import type { Json } from '../client.js'
import { YES, type Args, type Command, type Option } from '../command.js'
import type { Context } from '../context.js'
import { CliError, EXIT, UsageError } from '../errors.js'
import { seconds } from '../input.js'
import { clean, duration, facts, table, when, type Cell } from '../output.js'

const EVENTS = ['outage.opened', 'outage.resolved', 'degradation.opened', 'degradation.resolved']
const DELIVERY: Record<string, string> = { sent: 'доставлена', failed: 'не доставлена', pending: 'ждёт отправки' }

const secretFlag: Record<string, Option> = { 'show-secret': { desc: 'показать секрет подписи' } }
const FLAGS: Record<string, Option> = {
  event: { desc: `событие, можно через запятую: ${EVENTS.join(', ')}`, value: 'событие', many: true },
  'retry-count': { desc: 'повторов после первой попытки, 2–10', value: 'N' },
  'retry-interval': { desc: 'пауза перед первым повтором, целые минуты: 1m, 1h', value: 'время' },
  'retry-growing': { desc: 'каждая следующая пауза в 5 раз дольше', negatable: true },
}

function changes(a: Args): { events?: string[]; retry: Json } {
  const events = a.csv('event')
  if (events?.some((e) => !EVENTS.includes(e))) throw new UsageError(`--event: допустимо ${EVENTS.join(', ')}`)
  const retry: Json = {}
  const count = a.int('retry-count', 2, 10)
  if (count !== undefined) retry['count'] = count
  const pause = a.str('retry-interval')
  if (pause !== undefined) {
    const sec = seconds(pause, 'retry-interval')
    if (sec < 60 || sec > 86400 || sec % 60) throw new UsageError('--retry-interval: от 1 минуты до 24 часов целыми минутами')
    retry['interval_sec'] = sec
  }
  const growing = a.tri('retry-growing')
  if (growing !== undefined) retry['growing'] = growing
  return { ...(events ? { events: [...new Set(events)] } : {}), retry }
}

/** Отдельного адреса «один вебхук» в API нет — ищем в списке. */
async function find(ctx: Context, id: string): Promise<Json> {
  const w = ((await ctx.api.call('listWebhooks')).webhooks as Json[]).find((x) => x['id'] === id)
  if (!w) throw new CliError('Вебхука нет в проекте', EXIT.fail, { type: 'webhook_not_found' })
  return w
}

function text(ctx: Context, w: Json, secret: boolean): string {
  const r = w['retry'] as Json
  return facts(
    [
      ['Название', w['name']],
      ['ID', w['id']],
      ['Адрес', w['url']],
      ['События', w['events'].join('\n')],
      ['Включён', w['enabled'] ? 'да' : w['disabled_reason'] === 'failing' ? 'нет — выключен автоматически: адрес долго не принимал события' : 'нет'],
      ['Секрет', w['secret'] ? (secret ? w['secret'] : 'скрыт (--show-secret)') : ''],
      ['Повторы', r ? `${r['count']}, первая пауза ${duration(r['interval_sec'])}, ${r['growing'] ? 'растущие' : 'равные'}` : ''],
      ['Последняя доставка', w['last_at'] ? `${when(w['last_at'])}, ${DELIVERY[w['last_status']] ?? w['last_status']}${w['last_code'] ? `, код ${w['last_code']}` : ''}` : 'ещё не было'],
      ['Неудач подряд', w['failures'] || ''],
    ],
    ctx.pal,
  )
}

const list: Command = {
  name: 'list',
  summary: 'Вебхуки проекта',
  details: 'С --json в ответе есть секреты подписи, если у ключа есть право webhooks.manage: не печатайте его в журнал CI.',
  async run(ctx) {
    const r = await ctx.api.call('listWebhooks')
    ctx.out(r, () =>
      r.webhooks.length
        ? table(
            ['ID', 'Название', 'Адрес', 'Включён', 'Последняя доставка'],
            r.webhooks.map((w: Json): Cell[] => [
              w['id'],
              w['name'],
              w['url'],
              w['enabled'],
              w['last_at'] ? { text: DELIVERY[w['last_status']] ?? w['last_status'], paint: w['last_status'] === 'failed' ? ctx.pal.red : undefined } : '',
            ]),
            ctx.pal,
          ) + (r.max < 0 ? '' : `\n\nЗанято ${r.webhooks.length} из ${r.max}.`)
        : 'Вебхуков нет.',
    )
  },
}

const get: Command = {
  name: 'get',
  summary: 'Настройки вебхука',
  args: ['<id>'],
  options: secretFlag,
  async run(ctx, a) {
    const w = await find(ctx, a.id(0))
    ctx.out(w, () => text(ctx, w, a.flag('show-secret')))
  },
}

const add: Command = {
  name: 'add',
  summary: 'Добавить вебхук',
  args: ['<адрес>'],
  options: { name: { desc: 'название', value: 'текст' }, ...FLAGS, disabled: { desc: 'создать выключенным' }, ...secretFlag },
  details: 'По умолчанию — все события и 6 повторов: от 1 минуты с растущей паузой.',
  examples: ['traceradar webhooks add https://bot.example.ru/hook --name "Чат дежурных" --event outage.opened,outage.resolved'],
  async run(ctx, a) {
    const url = a.pos(0)
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) throw new UsageError('Адрес — http:// или https://')
    const c = changes(a)
    const body = {
      name: a.str('name') ?? new URL(url).hostname,
      url,
      events: c.events ?? EVENTS,
      enabled: !a.flag('disabled'),
      retry: { count: 6, interval_sec: 60, growing: true, ...c.retry },
    }
    const w = await ctx.api.call('createWebhook', { body })
    ctx.out(w, () => `Вебхук добавлен.\n${text(ctx, w, a.flag('show-secret'))}`)
  },
}

/** Прочитать вебхук, наложить изменения и отправить все поля с version. */
async function put(ctx: Context, id: string, change: (w: Json) => Json): Promise<Json> {
  const w = await find(ctx, id)
  const { count, interval_sec, growing } = w['retry'] as Json
  const body = { name: w['name'], url: w['url'], events: w['events'], enabled: w['enabled'], retry: { count, interval_sec, growing }, version: w['version'] }
  return ctx.api.call('updateWebhook', { path: { webhook: id }, body: { ...body, ...change(body) } })
}

const update: Command = {
  name: 'update',
  summary: 'Изменить вебхук',
  args: ['<id>'],
  options: { name: { desc: 'название', value: 'текст' }, url: { desc: 'адрес', value: 'адрес' }, ...FLAGS },
  details: 'Меняется только указанное; --event заменяет список событий целиком.',
  async run(ctx, a) {
    const c = changes(a)
    const main: Json = {
      ...(a.str('name') === undefined ? {} : { name: a.str('name') }),
      ...(a.str('url') === undefined ? {} : { url: a.str('url') }),
      ...(c.events ? { events: c.events } : {}),
    }
    if (!Object.keys(main).length && !Object.keys(c.retry).length) throw new UsageError('Укажите, что изменить: traceradar webhooks update --help')
    const w = await put(ctx, a.id(0), (cur) => ({ ...main, retry: { ...cur['retry'], ...c.retry } }))
    ctx.out(w, () => `Вебхук изменён.\n${text(ctx, w, false)}`)
  },
}

const toggle = (enabled: boolean): Command => ({
  name: enabled ? 'enable' : 'disable',
  summary: enabled ? 'Включить вебхук' : 'Выключить вебхук',
  args: ['<id>'],
  async run(ctx, a) {
    const w = await put(ctx, a.id(0), () => ({ enabled }))
    ctx.out(w, () => `Вебхук «${clean(w['name'])}» ${enabled ? 'включён' : 'выключен'}.`)
  },
})

const remove: Command = {
  name: 'delete',
  summary: 'Удалить вебхук с журналом доставок',
  args: ['<id>'],
  options: YES,
  async run(ctx, a) {
    const webhook = a.id(0)
    await ctx.confirm(`Вебхук ${webhook} с журналом доставок будет удалён.`, a.flag('yes'))
    await ctx.api.call('deleteWebhook', { path: { webhook } })
    ctx.out({ deleted: webhook }, () => 'Вебхук удалён.')
  },
}

const deliveries: Command = {
  name: 'deliveries',
  summary: 'Последние 50 доставок',
  args: ['<id>'],
  async run(ctx, a) {
    const r = await ctx.api.call('listDeliveries', { path: { webhook: a.id(0) } })
    ctx.out(r, () =>
      r.items.length
        ? table(
            ['ID доставки', 'Событие', 'Статус', 'Попыток', 'Код', 'Создана', 'Ошибка'],
            r.items.map((d: Json): Cell[] => [
              d['id'],
              d['event'],
              { text: DELIVERY[d['status']] ?? d['status'], paint: d['status'] === 'failed' ? ctx.pal.red : undefined },
              `${d['attempts']} из ${d['max_attempts']}`,
              d['code'],
              when(d['created_at']),
              d['error'],
            ]),
            ctx.pal,
          )
        : 'Доставок ещё не было.',
    )
  },
}

const retry: Command = {
  name: 'retry',
  summary: 'Отправить завершённую доставку ещё раз',
  args: ['<id>', '<id доставки>'],
  async run(ctx, a) {
    const r = await ctx.api.call('retryDelivery', { path: { webhook: a.id(0), delivery: a.id(1, 'ID доставки') } })
    ctx.out(r, () => 'Доставка снова в очереди.')
  },
}

export const webhooks: Command = {
  name: 'webhooks',
  summary: 'Вебхуки и журнал доставок',
  commands: [list, get, add, update, toggle(true), toggle(false), remove, deliveries, retry],
}
