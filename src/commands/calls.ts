import type { Json } from '../client.js'
import { PAGING, YES, uuid, type Args, type Command, type Option } from '../command.js'
import type { Context } from '../context.js'
import { CliError, EXIT, UsageError } from '../errors.js'
import { clean, table, when, type Cell } from '../output.js'
import { pageLine } from './incidents.js'

const STATE: Record<string, string> = { pending: 'ждёт подтверждения', verified: 'подтверждён', declined: 'отказался' }
const DAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс']

const window = (n: Json): string => (n['from'] === n['to'] ? 'круглосуточно' : `${n['from']}–${n['to']}`)

function numberTable(ctx: Context, numbers: Json[]): string {
  return table(
    ['№', 'ID', 'Телефон', 'Состояние', 'Включён', 'Дни', 'Время', 'Серверы', 'Задержка'],
    numbers.map((n): Cell[] => [
      n['position'],
      n['id'],
      `+${n['phone']}`,
      STATE[n['state']] ?? n['state'],
      n['enabled'],
      n['days'].length === 7 ? 'все' : n['days'].map((d: number) => DAYS[d - 1]).join(' '),
      `${window(n)} ${n['timezone']}`,
      n['all_servers'] ? 'все' : n['server_ids'].length,
      n['delay_minutes'] ? `${n['delay_minutes']} мин` : 'сразу',
    ]),
    ctx.pal,
  )
}

const list: Command = {
  name: 'list',
  summary: 'Номера в порядке обзвона и настройки',
  async run(ctx) {
    const r = await ctx.api.call('getCalls')
    ctx.out(r, () =>
      [
        ...(r.enabled && r.plan_allowed ? [] : [r.enabled ? 'Звонков нет в тарифе проекта.' : 'Звонки на сервисе сейчас не работают.']),
        r.numbers.length ? numberTable(ctx, r.numbers) : 'Номеров нет.',
        `${r.settings.mode === 'all' ? `Звоним всем сразу, попыток каждому: ${r.settings.attempts}` : `Звоним по кругу, кругов обзвона: ${r.settings.attempts}`}. Сбой вне окна номера: ${r.settings.off_hours === 'defer' ? 'позвонить в начале окна' : 'не звонить'}.` +
          (r.service_numbers.length ? `\nЗвоним с номеров: ${r.service_numbers.map((n: string) => `+${clean(n)}`).join(', ')}.` : ''),
      ].join('\n\n'),
    )
  },
}

const log: Command = {
  name: 'log',
  summary: 'Журнал звонков',
  options: PAGING,
  async run(ctx, a) {
    const r = await ctx.api.call('callsLog', { query: { page: a.int('page', 1, 100000), per_page: a.int('per-page', 1, 100) } })
    ctx.out(r, () => {
      if (!r.items.length) return 'Звонков ещё не было.'
      const rows = r.items.map((c: Json): Cell[] => [
        when(c['created_at']),
        c['kind'] === 'code' ? 'код подтверждения' : 'сбой',
        c['server_name'],
        c['phone'],
        c['round'],
        { text: c['answered'] ? 'ответили' : c['error'] || c['status'], paint: c['answered'] ? ctx.pal.green : undefined },
        `${c['duration']} с`,
      ])
      return `${table(['Когда', 'О чём', 'Сервер', 'Телефон', 'Попытка', 'Итог', 'Длился'], rows, ctx.pal)}\n\n${pageLine(r)}`
    })
  },
}

const settings: Command = {
  name: 'settings',
  summary: 'Изменить, кому звонить, число попыток и звонки вне окна',
  options: {
    mode: { desc: 'кому звонить: chain — по кругу, до первого ответа, all — всем сразу', value: 'режим', choices: ['chain', 'all'] },
    attempts: { desc: 'кругов обзвона или попыток каждому номеру, 1–10', value: 'N' },
    'off-hours': { desc: 'сбой вне окна номера: defer — позвонить в начале окна, skip — не звонить', value: 'режим', choices: ['defer', 'skip'] },
  },
  async run(ctx, a) {
    const mode = a.str('mode')
    const attempts = a.int('attempts', 1, 10)
    const off = a.str('off-hours')
    if (mode === undefined && attempts === undefined && off === undefined) throw new UsageError('Укажите --mode, --attempts или --off-hours')
    const cur = (await ctx.api.call('getCalls')).settings
    const r = await ctx.api.call('callsSettings', { body: { mode: mode ?? cur.mode, attempts: attempts ?? cur.attempts, off_hours: off ?? cur.off_hours, version: cur.version } })
    ctx.out(r, () => 'Настройки звонков изменены.')
  },
}

const order: Command = {
  name: 'order',
  summary: 'Задать порядок обзвона',
  args: ['<id…>'],
  details: 'Перечислите ID всех номеров проекта: первый — звоним первым.',
  async run(ctx, a) {
    const ids = a.positionals.map((v) => uuid(v, 'ID номера'))
    if (new Set(ids).size !== ids.length) throw new UsageError('Номер указан дважды')
    const r = await ctx.api.call('callsOrder', { body: { ids } })
    ctx.out(r, () => numberTable(ctx, r.numbers))
  },
}

const FLAGS: Record<string, Option> = {
  user: { desc: 'ID участника проекта, которому звоним', value: 'id' },
  days: { desc: 'дни недели: 1 — понедельник … 7 — воскресенье, например 1-5 или 6,7', value: 'дни' },
  from: { desc: 'начало окна, ЧЧ:ММ', value: 'время' },
  to: { desc: 'конец окна, ЧЧ:ММ; как начало — круглосуточно', value: 'время' },
  timezone: { desc: 'часовой пояс окна', value: 'пояс' },
  'all-servers': { desc: 'звонить при сбое любого сервера' },
  server: { desc: 'только при сбое этих серверов', value: 'id', many: true },
  delay: { desc: 'звонить, если сбой дольше стольких минут, 0–60', value: 'N' },
}

function numberFields(a: Args): Json {
  const f: Json = {}
  if (a.str('user') !== undefined) f['user_id'] = uuid(a.need('user'), '--user')
  const days = a.str('days')
  if (days !== undefined) {
    const list = days.split(',').flatMap((p) => {
      const m = /^([1-7])(?:-([1-7]))?$/.exec(p.trim())
      const [from, to] = [Number(m?.[1]), Number(m?.[2] ?? m?.[1])]
      if (!m || to < from) throw new UsageError('--days: 1-5 или 6,7')
      return Array.from({ length: to - from + 1 }, (_, i) => from + i)
    })
    f['days'] = [...new Set(list)].sort()
  }
  for (const k of ['from', 'to']) {
    const v = a.str(k)
    if (v === undefined) continue
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new UsageError(`--${k}: ЧЧ:ММ`)
    f[k] = v
  }
  if (a.str('timezone') !== undefined) f['timezone'] = a.str('timezone')
  const servers = a.csv('server')?.map((s) => uuid(s, '--server'))
  if (servers && a.flag('all-servers')) throw new UsageError('--server и --all-servers вместе не задаются')
  if (servers) Object.assign(f, { all_servers: false, server_ids: servers })
  if (a.flag('all-servers')) Object.assign(f, { all_servers: true, server_ids: [] })
  const delay = a.int('delay', 0, 60)
  if (delay !== undefined) f['delay_minutes'] = delay
  return f
}

const add: Command = {
  name: 'add',
  summary: 'Добавить номер в конец обзвона',
  args: ['<телефон>'],
  options: { ...FLAGS, disabled: { desc: 'добавить выключенным' } },
  details:
    'По умолчанию — все дни, круглосуточно, все серверы, Europe/Moscow. Звонки пойдут, когда участник подтвердит\n' +
    'номер кодом в кабинете. ID участников видны в traceradar activity --json, поле actors.',
  examples: ['traceradar calls add "+7 916 555-12-34" --user USER --days 1-5 --from 09:00 --to 21:00'],
  async run(ctx, a) {
    a.need('user')
    const body = {
      phone: a.pos(0),
      enabled: !a.flag('disabled'),
      days: [1, 2, 3, 4, 5, 6, 7],
      from: '00:00',
      to: '00:00',
      timezone: 'Europe/Moscow',
      all_servers: true,
      server_ids: [],
      delay_minutes: 0,
      ...numberFields(a),
    }
    const n = await ctx.api.call('createNumber', { body })
    ctx.out(n, () => `Номер добавлен, ID ${clean(n.id)}. Звонки пойдут после подтверждения кодом в кабинете.`)
  },
}

const update: Command = {
  name: 'update',
  summary: 'Изменить номер, расписание или серверы',
  args: ['<id>'],
  options: { phone: { desc: 'телефон', value: 'телефон' }, ...FLAGS, enabled: { desc: 'включить или выключить', negatable: true } },
  details: 'Меняется только указанное. Сменили телефон или участника — номер нужно подтвердить заново.',
  async run(ctx, a) {
    const number = a.id(0)
    const change = numberFields(a)
    if (a.str('phone') !== undefined) change['phone'] = a.str('phone')
    if (a.tri('enabled') !== undefined) change['enabled'] = a.tri('enabled')
    if (!Object.keys(change).length) throw new UsageError('Укажите, что изменить: traceradar calls update --help')
    const cur = ((await ctx.api.call('getCalls')).numbers as Json[]).find((n) => n['id'] === number)
    if (!cur) throw new CliError('Номера нет в проекте', EXIT.fail, { type: 'call_number_not_found' })
    const { phone, user_id, enabled, days, from, to, timezone, all_servers, server_ids, delay_minutes, version } = cur
    const body = { phone, user_id, enabled, days, from, to, timezone, all_servers, server_ids, delay_minutes, version, ...change }
    const n = await ctx.api.call('updateNumber', { path: { number }, body })
    ctx.out(n, () => `Номер изменён${n.state === 'pending' ? ' — ждёт подтверждения кодом в кабинете' : ''}.`)
  },
}

const remove: Command = {
  name: 'delete',
  summary: 'Удалить номер',
  args: ['<id>'],
  options: YES,
  async run(ctx, a) {
    const number = a.id(0)
    await ctx.confirm(`Номер ${number} будет удалён из обзвона.`, a.flag('yes'))
    await ctx.api.call('deleteNumber', { path: { number } })
    ctx.out({ deleted: number }, () => 'Номер удалён.')
  },
}

export const calls: Command = {
  name: 'calls',
  summary: 'Звонки при сбоях: номера, порядок, журнал',
  commands: [list, log, settings, order, add, update, remove],
}
