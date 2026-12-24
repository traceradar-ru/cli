import type { Json } from '../client.js'
import { YES, uuid, type Args, type Command, type Option } from '../command.js'
import type { Context } from '../context.js'
import { UsageError } from '../errors.js'
import { moment, seconds, textArg } from '../input.js'
import { clean, cleanText, facts, table, when, type Cell } from '../output.js'

const STATUS: Record<string, string> = {
  investigating: 'выясняем причину',
  identified: 'причина найдена',
  monitoring: 'исправили, наблюдаем',
  resolved: 'решён',
  scheduled: 'запланированы',
  in_progress: 'идут',
  completed: 'завершены',
}
const BY_KIND: Record<string, string[]> = {
  incident: ['investigating', 'identified', 'monitoring', 'resolved'],
  maintenance: ['scheduled', 'in_progress', 'completed'],
}
const KINDS = Object.keys(BY_KIND)
const SERVICE: Record<string, string> = {
  downtime: 'недоступен',
  degraded: 'работает с проблемами',
  resolved: 'восстановлен',
  not_affected: 'не задет',
  maintenance: 'обслуживание',
}

const list: Command = {
  name: 'list',
  summary: 'Страницы статуса проекта',
  async run(ctx) {
    const r = await ctx.api.call('listPages')
    ctx.out(r, () => {
      if (!r.items.length) return 'Страниц статуса нет.'
      const rows = r.items.map((p: Json): Cell[] => [p['id'], p['name'], p['published'], p['servers'], p['public_url']])
      return `${table(['ID', 'Название', 'Опубликована', 'Серверов', 'Адрес'], rows, ctx.pal)}\n\nЗанято ${r.used}${r.max < 0 ? '' : ` из ${r.max}`} — на все проекты владельца.`
    })
  },
}

const get: Command = {
  name: 'get',
  summary: 'Страница с группами и серверами',
  args: ['<id>'],
  async run(ctx, a) {
    const r = await ctx.api.call('getPage', { path: { page: a.id(0) } })
    ctx.out(r, () => {
      const p = r.page as Json
      const head = facts(
        [
          ['Название', p['name']],
          ['ID', p['id']],
          ['Адрес', p['public_url']],
          ['Свой домен', p['custom_domain'] ? `${p['custom_domain']} (${p['domain_verified'] ? 'подтверждён' : 'не подтверждён'})` : ''],
          ['Опубликована', p['published']],
          ['Подписка', p['subscriptions']],
          ['Пароль', p['password_set']],
          ['Часовой пояс', p['timezone']],
        ],
        ctx.pal,
      )
      const groups = r.groups.map((g: Json) => {
        const rows = g['items'].map((i: Json): Cell[] => [i['server_id'], i['public_name'], i['comment']])
        return `${ctx.pal.bold(clean(g['name']))}\n${rows.length ? table(['ID сервера', 'Имя на странице', 'Подсказка'], rows, ctx.pal) : 'пусто'}`
      })
      return [head, ...groups].join('\n\n')
    })
  },
}

const publish = (on: boolean): Command => ({
  name: on ? 'publish' : 'unpublish',
  summary: on ? 'Опубликовать страницу' : 'Скрыть страницу: по ссылке она не откроется',
  args: ['<id>'],
  async run(ctx, a) {
    const p = await ctx.api.call('publishPage', { path: { page: a.id(0) }, body: { published: on } })
    ctx.out(p, () => (on ? `Страница опубликована: ${clean(p.public_url)}` : 'Страница скрыта.'))
  },
})

function reportText(ctx: Context, r: Json): string {
  return [
    facts(
      [
        ['Заголовок', r['title']],
        ['ID', r['id']],
        ['Вид', r['kind'] === 'maintenance' ? 'плановые работы' : 'сбой'],
        ['Статус', STATUS[r['status']] ?? r['status']],
        ['Начало', when(r['starts_at'])],
        ['Конец', when(r['ends_at'])],
        [r['kind'] === 'maintenance' ? 'Завершены' : 'Решён', when(r['resolved_at'])],
        ['Серверы', (r['services'] ?? []).map((s: Json) => `${s['server_id']} — ${SERVICE[s['status']] ?? s['status']}`).join('\n')],
      ],
      ctx.pal,
    ),
    ...(r['updates'] ?? []).map(
      (u: Json) => `${ctx.pal.dim(when(u['created_at']))}  ${ctx.pal.bold(clean(STATUS[u['status']] ?? u['status']))}\n  ${cleanText(u['body']).split('\n').join('\n  ')}`,
    ),
  ].join('\n\n')
}

const reportsList: Command = {
  name: 'list',
  summary: 'Сообщения страницы о сбоях или работах',
  args: ['<страница>'],
  options: { kind: { desc: 'вид (по умолчанию incident)', value: 'вид', choices: KINDS } },
  async run(ctx, a) {
    const r = await ctx.api.call('listReports', { path: { page: a.id(0, 'ID страницы') }, query: { kind: a.str('kind') ?? 'incident' } })
    ctx.out(r, () =>
      r.items.length
        ? table(
            ['ID', 'Заголовок', 'Статус', 'Начало', 'Конец', 'Обновлений'],
            r.items.map((x: Json): Cell[] => [x['id'], x['title'], STATUS[x['status']] ?? x['status'], when(x['starts_at']), when(x['ends_at'] ?? x['resolved_at']), x['updates'].length]),
            ctx.pal,
          )
        : 'Сообщений нет.',
    )
  },
}

const paths = (a: Args): { page: string; report: string } => ({ page: a.id(0, 'ID страницы'), report: a.id(1, 'ID сообщения') })

const reportsGet: Command = {
  name: 'get',
  summary: 'Сообщение и ход работ',
  args: ['<страница>', '<сообщение>'],
  async run(ctx, a) {
    const r = await ctx.api.call('getReport', { path: paths(a) })
    ctx.out(r, () => reportText(ctx, r))
  },
}

const SERVICES: Option = { desc: 'затронутый сервер: ID=состояние (downtime, degraded, resolved, not_affected); у работ — просто ID', value: 'id', many: true }
const TEXT: Record<string, Option> = {
  text: { desc: 'текст записи (Markdown)', value: 'текст' },
  file: { desc: 'текст из файла; - — stdin', value: 'файл' },
  'no-notify': { desc: 'не слать письмо подписчикам страницы' },
}
const TIME: Record<string, Option> = {
  'starts-at': { desc: 'начало: 2026-12-20T03:00+03:00 или now', value: 'время' },
  'ends-at': { desc: 'конец работ (или когда решён сбой)', value: 'время' },
  for: { desc: 'длительность работ вместо --ends-at: 30m, 2h', value: 'время' },
}

function services(a: Args, kind: string): Json[] | undefined {
  const list = a.csv('service')?.map((v) => {
    const [id, status] = v.split('=') as [string, string | undefined]
    const server_id = uuid(id, '--service')
    if (kind === 'maintenance') {
      if (status) throw new UsageError('--service: у работ состояние не указывают — только ID')
      return { server_id }
    }
    if (!status || status === 'maintenance' || !Object.hasOwn(SERVICE, status)) throw new UsageError('--service: ID=downtime, degraded, resolved или not_affected')
    return { server_id, status }
  })
  if (list && new Set(list.map((s) => s.server_id)).size !== list.length) throw new UsageError('--service: сервер указан дважды')
  return list
}

function times(a: Args, startsAt?: string): { starts_at?: string; ends_at?: string } {
  const start = a.str('starts-at') === undefined ? startsAt : moment(a.need('starts-at'), 'starts-at')
  const length = a.str('for')
  if (length !== undefined && a.has('ends-at')) throw new UsageError('--for и --ends-at вместе не задаются')
  let end = a.str('ends-at') === undefined ? undefined : moment(a.need('ends-at'), 'ends-at')
  if (length !== undefined) {
    if (!start) throw new UsageError('--for: нужен --starts-at')
    const sec = seconds(length, 'for')
    if (!sec) throw new UsageError('--for: длительность больше нуля')
    end = new Date(Date.parse(start) + sec * 1000).toISOString().replace(/\.\d+Z$/, 'Z')
  }
  if (start && end && Date.parse(end) <= Date.parse(start)) throw new UsageError('Конец должен быть позже начала')
  return { ...(start ? { starts_at: start } : {}), ...(end ? { ends_at: end } : {}) }
}

const MAIL = 'Подписчикам страницы по умолчанию уходит письмо; без него — --no-notify.'

const reportsCreate: Command = {
  name: 'create',
  summary: 'Сообщить о сбое или плановых работах',
  args: ['<страница>'],
  options: {
    kind: { desc: 'вид', value: 'вид', choices: KINDS },
    title: { desc: 'заголовок, до 200 символов', value: 'текст' },
    status: { desc: 'статус (по умолчанию investigating или scheduled)', value: 'статус', choices: Object.values(BY_KIND).flat() },
    ...TEXT,
    ...TIME,
    service: SERVICES,
  },
  details: `${MAIL}\nУ работ обязательны --starts-at и --ends-at (или --for), окно — до 31 дня.`,
  examples: [
    'traceradar status-pages reports create PAGE --kind incident --title "Не открывается кабинет" --text "Выясняем причину" --service SERVER=degraded',
    'traceradar status-pages reports create PAGE --kind maintenance --title "Обновление базы" --text "Сайт будет недоступен" --starts-at 2026-12-20T03:00+03:00 --for 1h --service SERVER',
  ],
  async run(ctx, a) {
    const page = a.id(0, 'ID страницы')
    const kind = a.need('kind')
    const status = a.str('status') ?? (kind === 'incident' ? 'investigating' : 'scheduled')
    if (!BY_KIND[kind]?.includes(status)) throw new UsageError(`--status для ${kind}: ${BY_KIND[kind]?.join(', ')}`)
    const time = times(a)
    if (kind === 'maintenance' && (!time.starts_at || !time.ends_at)) throw new UsageError('У работ нужны --starts-at и --ends-at (или --for)')
    if (kind === 'incident' && time.ends_at && status !== 'resolved') throw new UsageError('Конец сбоя задаётся только со --status resolved')
    const affected = services(a, kind)
    const title = a.need('title')
    const body = await textArg(ctx, a, a.str('text'), 'Текст сообщения')
    const r = await ctx.api.call('createReport', {
      path: { page },
      body: { kind, title, status, body, ...time, ...(affected ? { services: affected } : {}), notify: !a.flag('no-notify') },
    })
    ctx.out(r, () => `Сообщение опубликовано, ID ${clean(r.id)}`)
  },
}

const reportsUpdate: Command = {
  name: 'update',
  summary: 'Изменить заголовок, время и серверы сообщения',
  args: ['<страница>', '<сообщение>'],
  options: { title: { desc: 'заголовок', value: 'текст' }, ...TIME, service: SERVICES, 'no-services': { desc: 'убрать все серверы' } },
  details: 'Меняется только указанное; --service заменяет список целиком. Статус меняет reports add-update.',
  async run(ctx, a) {
    if (!['title', 'starts-at', 'ends-at', 'for', 'service', 'no-services'].some((f) => a.has(f) || a.flag(f))) throw new UsageError('Укажите, что изменить')
    if (a.flag('no-services') && a.has('service')) throw new UsageError('--service и --no-services вместе не задаются')
    const path = paths(a)
    const cur: Json = await ctx.api.call('getReport', { path })
    if (cur['kind'] === 'incident' && (a.has('ends-at') || a.has('for'))) throw new UsageError('У сбоя нет конца окна: он закрывается обновлением со статусом resolved')
    const time = times(a, cur['starts_at'])
    const ends_at = time.ends_at ?? cur['ends_at']
    const same = (cur['services'] as Json[]).map((s) => (cur['kind'] === 'maintenance' ? { server_id: s['server_id'] } : { server_id: s['server_id'], status: s['status'] }))
    const r = await ctx.api.call('updateReport', {
      path,
      body: {
        title: a.str('title') ?? cur['title'],
        starts_at: time.starts_at,
        ...(ends_at ? { ends_at } : {}),
        services: a.flag('no-services') ? [] : (services(a, cur['kind']) ?? same),
        version: cur['version'],
      },
    })
    ctx.out(r, () => 'Сообщение изменено.')
  },
}

const addUpdate: Command = {
  name: 'add-update',
  summary: 'Добавить запись о ходе работ и сменить статус',
  args: ['<страница>', '<сообщение>'],
  options: { status: { desc: 'новый статус', value: 'статус', choices: Object.values(BY_KIND).flat() }, ...TEXT },
  details: MAIL,
  examples: ['traceradar status-pages reports add-update PAGE REPORT --status resolved --text "Причина устранена"'],
  async run(ctx, a) {
    const path = paths(a)
    const status = a.need('status')
    const body = await textArg(ctx, a, a.str('text'), 'Текст записи')
    const r = await ctx.api.call('addReportUpdate', { path, body: { status, body, notify: !a.flag('no-notify') } })
    ctx.out(r, () => `Запись добавлена, статус — ${STATUS[r.status] ?? clean(r.status)}.`)
  },
}

const reportsDelete: Command = {
  name: 'delete',
  summary: 'Удалить сообщение вместе с ходом работ',
  args: ['<страница>', '<сообщение>'],
  options: YES,
  async run(ctx, a) {
    const path = paths(a)
    await ctx.confirm(`Сообщение ${path.report} пропадёт со страницы и из истории.`, a.flag('yes'))
    await ctx.api.call('deleteReport', { path })
    ctx.out({ deleted: path.report }, () => 'Сообщение удалено.')
  },
}

export const statusPages: Command = {
  name: 'status-pages',
  summary: 'Страницы статуса: публикация и сообщения',
  commands: [
    list,
    get,
    publish(true),
    publish(false),
    { name: 'reports', summary: 'Сообщения о сбоях и плановых работах', commands: [reportsList, reportsGet, reportsCreate, addUpdate, reportsUpdate, reportsDelete] },
  ],
}
