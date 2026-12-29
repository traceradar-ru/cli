import { isIP } from 'node:net'
import type { Json } from '../client.js'
import { YES, uuid, type Args, type Command, type Option } from '../command.js'
import type { Context } from '../context.js'
import { ApiError, CliError, EXIT, NetworkError, UsageError } from '../errors.js'
import { EXT, TYPES, checkFields, checkServer, defaults, diffFields, merge, toInput, type ServerType } from '../fields.js'
import { readJson, seconds, source } from '../input.js'
import { clean, duration, facts, plural, table, when, type Cell } from '../output.js'
import { resolveRef, showValue } from '../plan.js'
import { incidentTable } from './incidents.js'

export const STATUS: Record<string, string> = { up: 'работает', problem: 'есть проблема', down: 'сбой', pending: 'ждёт проверки', paused: 'на паузе' }

export function statusCell(ctx: Context, s: Json): Cell {
  const { green, red, yellow, dim } = ctx.pal
  const paint = { up: green, problem: yellow, down: red, pending: dim, paused: yellow }[String(s['status'])]
  return { text: STATUS[s['status']] ?? s['status'], paint }
}

const address = (s: Json): string => (s['type'] === 'tcp' ? `${s['target']}:${s['port'] ?? ''}` : s['type'] === 'heartbeat' ? '' : s['target'])

export const listServers = async (ctx: Context): Promise<{ servers: Json[]; used: number; max: number }> => ctx.api.call('listServers')

const list: Command = {
  name: 'list',
  summary: 'Список серверов',
  options: {
    type: { desc: 'только этот вид', value: 'вид', choices: TYPES },
    status: { desc: 'только с этим статусом', value: 'статус', choices: Object.keys(STATUS) },
  },
  examples: ['traceradar servers list', 'traceradar servers list --status down --json'],
  async run(ctx, a) {
    const r = await listServers(ctx)
    const servers = r.servers.filter((s) => (!a.str('type') || s['type'] === a.str('type')) && (!a.str('status') || s['status'] === a.str('status')))
    ctx.out({ ...r, servers }, () => {
      if (!servers.length) return r.servers.length ? 'Под фильтр ничего не подошло.' : 'Серверов пока нет: traceradar servers add <адрес>'
      const rows = servers.map((s): Cell[] => [
        s['id'],
        s['name'],
        s['type'],
        address(s),
        s['cron'] || duration(s['interval']),
        statusCell(ctx, s),
        s['last_check'] && s['type'] !== 'heartbeat' ? `${s['last_check']['response_ms']} мс` : '',
      ])
      return (
        table(['ID', 'Название', 'Вид', 'Адрес', 'Интервал', 'Статус', 'Отклик'], rows, ctx.pal) +
        `\n\nЗанято ${r.used}${r.max < 0 ? '' : ` из ${r.max}`} — на все проекты владельца.`
      )
    })
  },
}

function lastCheck(c: Json | null): string {
  if (!c) return 'ещё не было'
  const parts = [when(c['checked_at']), c['ok'] ? 'успешно' : 'сбой', `${c['response_ms']} мс`]
  if (c['status_code']) parts.push(`код ${c['status_code']}`)
  if (c['signal']?.exit_code !== undefined) parts.push(`код выхода ${c['signal'].exit_code}`)
  if (c['error']) parts.push(String(c['error']))
  return parts.join(', ')
}

function serverText(ctx: Context, s: Json): string {
  const on = [
    ['ssl_check', 'сертификат'],
    ['domain_check', 'домен'],
    ['follow_redirects', 'редиректы'],
    ['early_alert', 'частые запуски'],
  ].filter(([k]) => s[k as string])
  return facts(
    [
      ['Название', s['name']],
      ['ID', s['id']],
      ['Вид', s['type']],
      ['Адрес', address(s)],
      ['Статус', statusCell(ctx, s)],
      ['Последняя проверка', lastCheck(s['last_check'])],
      ['Адрес сигнала', s['heartbeat_url'] ? { text: s['heartbeat_url'], paint: ctx.pal.bold } : ''],
      ['Расписание', s['cron'] ? `${s['cron']} (${s['timezone'] ?? ''})` : `каждые ${duration(s['interval'])}`],
      ['Ждём сигнал', when(s['due_at'])],
      ['Метод', s['method']],
      ['Текст', (s['ext']?.rules ?? []).map((r: Json) => `${r['absent'] ? 'нет' : 'есть'}: ${r['regex'] ? `/${r['text']}/` : r['text']}`).join('\n') || s['keyword']],
      ['Записи', (s['dns_checks'] ?? []).map((c: Json) => `${c['record']}${c['expected'] ? ` = ${c['expected']}` : ''}`).join('\n')],
      ['Регионы', (s['regions'] ?? []).join('\n')],
      ['Тревога', s['alert_mode'] === 'any' ? 'сбой в любом регионе' : s['alert_mode'] === 'quorum' ? 'сбой в двух регионах и более' : ''],
      ['Таймаут', s['timeout'] ? `${s['timeout']} с` : ''],
      ['Подтверждение сбоя', s['confirm_delay'] ? duration(s['confirm_delay']) : ''],
      ['Медленный ответ', s['slow_ms'] ? `дольше ${s['slow_ms']} мс` : ''],
      ['Включено', on.map(([, t]) => t).join(', ')],
      ['Авторизация', s['auth_type']],
      ['Заголовки', (s['headers'] ?? []).map((h: Json) => h['name']).join(', ')],
      ['Комментарий', s['comment']],
      ['Изменён', when(s['updated_at'])],
    ],
    ctx.pal,
  )
}

const get: Command = {
  name: 'get',
  summary: 'Настройки сервера и последняя проверка',
  args: ['<id>'],
  async run(ctx, a) {
    const s = await ctx.api.call('getServer', { path: { server: a.id(0) } })
    ctx.out(s, () => serverText(ctx, s))
  },
}

const FLAGS: Record<string, Option> = {
  name: { desc: 'название', value: 'текст' },
  method: { desc: 'метод запроса', value: 'метод' },
  port: { desc: 'порт (tcp)', value: 'N' },
  keyword: { desc: 'искомый текст (keyword)', value: 'текст' },
  'keyword-absent': { desc: 'тревога, если текст есть на странице', negatable: true },
  dns: { desc: 'запись: A, A=203.0.113.10 или TXT~=фрагмент', value: 'запись', many: true },
  interval: { desc: 'как часто проверять: 60, 5m, 1h', value: 'время' },
  region: { desc: 'ID региона, можно через запятую', value: 'id', many: true },
  'alert-mode': { desc: 'когда открывать сбой', value: 'режим', choices: ['quorum', 'any'] },
  timeout: { desc: 'сколько ждать ответа, секунд', value: 'N' },
  'confirm-delay': { desc: 'сбой подтверждается через; у heartbeat — допустимое опоздание', value: 'время' },
  'slow-ms': { desc: 'предупреждать, если ответ дольше, мс; 0 — нет', value: 'N' },
  'slow-count': { desc: 'сколько медленных проверок подряд', value: 'N' },
  'success-codes': { desc: 'успешные коды: 2xx,301', value: 'коды', many: true },
  'follow-redirects': { desc: 'следовать за редиректами', negatable: true },
  'ssl-check': { desc: 'следить за сроком сертификата', negatable: true },
  'domain-check': { desc: 'следить за сроком домена', negatable: true },
  header: { desc: 'заголовок «Имя: значение»; значение $ИМЯ — из окружения', value: 'заголовок', many: true },
  'auth-type': { desc: 'авторизация', value: 'способ', choices: ['none', 'basic', 'bearer'] },
  'auth-user': { desc: 'логин (basic)', value: 'логин' },
  'auth-password-env': { desc: 'переменная окружения с паролем или токеном', value: 'ИМЯ' },
  body: { desc: 'тело запроса: текст, @файл или - (stdin)', value: 'текст|@файл|-' },
  'body-format': { desc: 'формат тела: json, text, xml, form…', value: 'формат' },
  cron: { desc: 'расписание heartbeat: "0 3 * * *"', value: 'cron' },
  timezone: { desc: 'часовой пояс расписания', value: 'пояс' },
  'max-duration': { desc: 'сколько задача может идти; 0 — без ограничения', value: 'время' },
  'early-alert': { desc: 'тревога на слишком частые запуски', negatable: true },
  comment: { desc: 'заметка', value: 'текст' },
  ext: { desc: 'расширенная настройка: screenshot=true, ssl_days=[14,3]', value: 'поле=значение', many: true },
}

/** Флаги → поля API. */
async function fromFlags(ctx: Context, a: Args): Promise<Json> {
  const f: Json = {}
  const put = (k: string, v: unknown): void => {
    if (v !== undefined) f[k] = v
  }
  const time = (flag: string): number | undefined => {
    const v = a.str(flag)
    return v === undefined ? undefined : seconds(v, flag)
  }
  put('name', a.str('name'))
  put('target', a.str('target'))
  put('method', a.str('method')?.toUpperCase())
  put('port', a.int('port', 1, 65535))
  put('keyword', a.str('keyword'))
  put('keyword_absent', a.tri('keyword-absent'))
  put(
    'dns_checks',
    a.list('dns')?.map((v) => {
      const m = /^([A-Za-z]+)(?:(~?=)([\s\S]*))?$/.exec(v)
      if (!m) throw new UsageError('--dns: A, A=203.0.113.10 или TXT~=фрагмент')
      return { record: (m[1] as string).toUpperCase(), ...(m[3] ? { expected: m[3], match: m[2] === '~=' ? 'contains' : 'exact' } : {}) }
    }),
  )
  put('interval', time('interval'))
  put('regions', a.csv('region')?.map((r) => uuid(r, '--region')))
  put('alert_mode', a.str('alert-mode'))
  put('timeout', a.int('timeout', 1, 60))
  put('confirm_delay', time('confirm-delay'))
  put('slow_ms', a.int('slow-ms', 0, 30000))
  put('slow_count', a.int('slow-count', 1, 10))
  put('success_codes', a.csv('success-codes'))
  put('follow_redirects', a.tri('follow-redirects'))
  put('ssl_check', a.tri('ssl-check'))
  put('domain_check', a.tri('domain-check'))
  put(
    'headers',
    a.list('header')?.map((h) => {
      const at = h.indexOf(':')
      if (at < 1) throw new UsageError('--header: «Имя: значение»')
      const name = h.slice(0, at).trim()
      try {
        return { name, value: resolveRef(h.slice(at + 1).trim(), ctx.io.env).value }
      } catch (e) {
        throw new UsageError(`--header ${clean(name)}: ${(e as Error).message}`)
      }
    }),
  )
  const auth = a.str('auth-type')
  put('auth_type', auth === 'none' ? '' : auth)
  put('auth_user', a.str('auth-user'))
  const passEnv = a.str('auth-password-env')
  if (passEnv !== undefined) {
    try {
      f['auth_password'] = resolveRef(`$${passEnv}`, ctx.io.env).value
    } catch (e) {
      throw new UsageError(`--auth-password-env: ${(e as Error).message}`)
    }
  }
  const body = a.str('body')
  if (body !== undefined) f['body'] = body === '-' ? await ctx.readStdin() : body.startsWith('@') ? await source(ctx, body.slice(1)) : body
  put('body_format', a.str('body-format'))
  put('cron', a.str('cron'))
  put('timezone', a.str('timezone'))
  put('max_duration', time('max-duration'))
  put('early_alert', a.tri('early-alert'))
  put('comment', a.str('comment'))
  for (const v of a.list('ext') ?? []) {
    const at = v.indexOf('=')
    const key = v.slice(0, at)
    if (at < 1 || !Object.hasOwn(EXT, key)) throw new UsageError(`--ext: поле=значение, поля — ${Object.keys(EXT).join(', ')}`)
    const raw = v.slice(at + 1)
    // Строковые поля — как есть, остальные — JSON: true, 5, [14,3]
    f['ext'] = { ...f['ext'], [key]: EXT[key]!.kind === 'string' ? raw : readJson(raw, `--ext ${key}`) }
  }
  return f
}

function reject(errors: string[]): void {
  if (errors.length) throw new UsageError(`Настройки не прошли проверку:\n${errors.map((e) => `  • ${clean(e)}`).join('\n')}`)
}

/** Вид проверки по адресу: URL — http, IP — ping. */
export function guessType(target: string): ServerType {
  if (/^https?:\/\//i.test(target)) return 'http'
  if (isIP(target.replace(/^\[|\]$/g, ''))) return 'ping'
  throw new UsageError(`По адресу «${clean(target).slice(0, 80)}» вид проверки не определить: добавьте --type (${TYPES.join(', ')})`)
}

const HIDDEN = ['auth_password', 'headers', 'body']
const shown = (body: Json): Json => Object.fromEntries(Object.entries(body).map(([k, v]) => [k, HIDDEN.includes(k) && v?.length ? '•••' : v]))

const add: Command = {
  name: 'add',
  summary: 'Добавить сервер в мониторинг',
  args: ['[адрес]'],
  options: {
    type: { desc: 'вид проверки', value: 'вид', choices: TYPES },
    ...FLAGS,
    'dry-run': { desc: 'показать, что уйдёт в API, и ничего не добавлять' },
  },
  details:
    'Вид определяется по адресу: URL — http, IP — ping. Для остального укажите --type.\n' +
    'Без --region берутся регионы первого сервера проекта: списка регионов в API нет.\n' +
    'По умолчанию: интервал 5 минут, метод GET, редиректы включены.',
  examples: [
    'traceradar servers add https://shop.example.ru --name "Магазин" --ssl-check',
    'traceradar servers add 203.0.113.10 --name "Шлюз"',
    'traceradar servers add db.example.ru --type tcp --port 5432',
    'traceradar servers add example.ru --type dns --dns A=203.0.113.10 --dns MX',
    'traceradar servers add https://shop.example.ru --type keyword --keyword "В корзину"',
    'traceradar servers add --type heartbeat --name "Ночной бэкап" --cron "0 3 * * *"',
  ],
  async run(ctx, a) {
    const target = a.positionals[0]
    const type = (a.str('type') ?? (target === undefined ? undefined : guessType(target))) as ServerType | undefined
    if (!type) throw new UsageError('Нужен адрес или --type heartbeat')
    if (type === 'heartbeat' && target !== undefined) throw new UsageError('У heartbeat нет адреса: задача сама присылает сигнал')
    if (type !== 'heartbeat' && target === undefined) throw new UsageError('Нужен адрес')
    const flags = await fromFlags(ctx, a)
    const site = type === 'http' || type === 'keyword'
    const name = flags['name'] ?? (target === undefined ? undefined : site && URL.canParse(target) ? new URL(target).hostname : target)
    if (!name) throw new UsageError('Нужно название: --name')
    const errors: string[] = []
    checkFields({ ...flags, ...(target === undefined ? {} : { target }) }, type, errors)
    if (type === 'heartbeat' && !flags['cron'] && !flags['interval']) errors.push('нужно расписание: --interval или --cron')
    const body = merge(defaults(type), { ...flags, name, type, ...(target === undefined ? {} : { target }) })
    if (body['auth_type'] && !body['auth_password']) errors.push('auth_password: задайте --auth-password-env')
    if (body['auth_password'] && !body['auth_type']) errors.push('auth_type: задайте --auth-type')
    if (type !== 'heartbeat' && !body['regions']) {
      reject(errors)
      const like = await likeServer(ctx)
      if (like) {
        body['regions'] = like['regions']
        ctx.note(`Регионы — как у сервера «${clean(like['name'])}»; другие — флагом --region`)
      } else ctx.warn('регионы не заданы, такой сервер некому проверять: укажите --region (ID видны в кабинете)')
    }
    if (body['regions']?.length === 1) body['alert_mode'] ??= 'any' // кворум с одним регионом невозможен
    checkServer(body, errors)
    reject(errors)
    if (a.flag('dry-run')) {
      ctx.out(shown(body), () => facts(Object.entries(shown(body)).map(([k, v]) => [k, showValue(v)]), ctx.pal) + '\n\nЭто проверка (--dry-run): ничего не добавлено.')
      return
    }
    const s = await ctx.api.call('createServer', { body })
    ctx.out(s, () => {
      const url = s.heartbeat_url ? `\nАдрес сигнала (секрет — только для вашей задачи): ${ctx.pal.bold(clean(s.heartbeat_url))}` : ''
      return `Добавлен «${clean(s.name)}» (${clean(s.type)}), ID ${clean(s.id)}${url}`
    })
  },
}

async function likeServer(ctx: Context): Promise<Json | undefined> {
  try {
    return (await listServers(ctx)).servers.find((s) => s['regions']?.length)
  } catch (e) {
    if (e instanceof ApiError && e.info.type === 'api_key_scope_missing') return undefined // ключ может только добавлять
    throw e
  }
}

const update: Command = {
  name: 'update',
  summary: 'Изменить настройки сервера',
  args: ['<id>'],
  options: { target: { desc: 'адрес', value: 'адрес' }, ...FLAGS, 'dry-run': { desc: 'показать изменения и ничего не менять' } },
  details:
    'Меняются только указанные настройки, остальные остаются. Списки (--region, --header, --dns, --success-codes)\n' +
    'заменяются целиком; пустое значение убирает настройку: --comment="".',
  examples: ['traceradar servers update ID --interval 1m', 'traceradar servers update ID --slow-ms 1500 --dry-run'],
  async run(ctx, a) {
    const id = a.id(0)
    const changes = await fromFlags(ctx, a)
    if (!Object.keys(changes).length) throw new UsageError('Укажите, что изменить: traceradar servers update --help')
    const server: Json = await ctx.api.call('getServer', { path: { server: id } })
    const errors: string[] = []
    checkFields(changes, server['type'], errors)
    const body = merge(toInput(server), changes)
    if (body['auth_type'] && body['auth_type'] !== server['auth_type'] && !changes['auth_password']) errors.push('auth_password: задайте --auth-password-env')
    if (changes['auth_password'] && !body['auth_type']) errors.push('auth_type: задайте --auth-type')
    if (changes['interval'] !== undefined && body['cron']) errors.push('interval: сервер работает по cron — уберите расписание: --cron=""')
    checkServer(body, errors)
    reject(errors)
    const diff = diffFields(server, changes)
    if (changes['auth_password'] && !diff.some((c) => c.field === 'auth_password')) diff.push({ field: 'auth_password', hidden: true })
    const lines = diff.map((c) => `  ${c.field}: ${c.hidden ? 'изменено' : `${showValue(c.from)} → ${showValue(c.to)}`}`).join('\n')
    if (!diff.length || a.flag('dry-run')) {
      ctx.out({ id, changes: diff, dry_run: a.flag('dry-run') }, () =>
        diff.length ? `Изменится «${clean(server['name'])}»:\n${lines}\n\nЭто проверка (--dry-run): ничего не изменено.` : 'Менять нечего: настройки уже такие.',
      )
      return
    }
    const s = await ctx.api.call('updateServer', { path: { server: id }, body })
    ctx.out(s, () => `Изменён «${clean(s.name)}»:\n${lines}`)
  },
}

interface PauseResult {
  paused: Json[]
  already_paused: Json[]
  failed: Json[]
}

const brief = (s: Json): Json => ({ id: s['id'], name: s['name'] })

/** Выбрать серверы проекта по ID или --all. */
async function pick(ctx: Context, a: Args): Promise<Json[]> {
  const ids = [...new Set(a.positionals.map((v) => uuid(v)))]
  if (a.flag('all') === ids.length > 0) throw new UsageError('Укажите ID серверов или --all')
  const { servers } = await listServers(ctx)
  if (!ids.length) return servers
  const missing = ids.filter((id) => !servers.some((s) => s['id'] === id))
  if (missing.length) throw new UsageError(`Нет в проекте: ${missing.join(', ')} — ничего не изменено`)
  return servers.filter((s) => ids.includes(s['id']))
}

const setPaused = (ctx: Context, id: string, paused: boolean): Promise<Json> => ctx.api.call('pauseServer', { path: { server: id }, body: { paused } })

/** Ошибка одного сервера не останавливает остальные; неподходящий ключ и лимит — останавливают. */
const fatal = (e: unknown): boolean => !(e instanceof CliError) || e.exit === EXIT.auth || (e instanceof ApiError && e.status === 429)

const failure = (s: Json, e: unknown): Json => ({ ...brief(s), error: e instanceof CliError ? { ...e.info, message: e.message } : { type: 'internal', message: 'внутренняя ошибка' } })

const failedLines = (ctx: Context, failed: Json[]): string[] =>
  failed.map((f) => `${ctx.pal.red('Не удалось')} «${clean(f['name'])}»: ${clean(f['error'].message)}`)

const pause: Command = {
  name: 'pause',
  summary: 'Поставить проверки на паузу',
  args: ['[id…]'],
  options: { all: { desc: 'все серверы проекта' } },
  details:
    'С --json печатает, что поставлено на паузу именно сейчас: сохраните это в файл, и servers resume --from\n' +
    'возобновит только эти серверы. Те, что уже стояли на паузе, такими и останутся.',
  examples: ['traceradar servers pause ID1 ID2', 'traceradar servers pause --all --json > paused.json'],
  async run(ctx, a) {
    const r: PauseResult = { paused: [], already_paused: [], failed: [] }
    const servers = await pick(ctx, a)
    let stop: unknown
    for (const s of servers) {
      if (s['paused']) r.already_paused.push(brief(s))
      else if (stop) r.failed.push(failure(s, stop))
      else
        try {
          await setPaused(ctx, s['id'], true)
          r.paused.push(brief(s))
        } catch (e) {
          // Ответ потерялся — сервер мог встать на паузу. Считаем поставленным: возобновить лишний раз безопасно,
          // а забыть сервер на паузе — нет.
          if ((e instanceof NetworkError && e.unknown) || (e instanceof ApiError && e.status >= 500)) r.paused.push({ ...brief(s), unconfirmed: true })
          if (fatal(e)) stop = e
          r.failed.push(failure(s, e))
        }
    }
    ctx.out(r, () =>
      [
        `На паузе: ${plural(r.paused.length, 'сервер', 'сервера', 'серверов')}.`,
        ...(r.already_paused.length ? [`Уже стояли на паузе: ${r.already_paused.length}.`] : []),
        ...failedLines(ctx, r.failed),
      ].join('\n'),
    )
    return r.failed.length ? (stop instanceof CliError ? stop.exit : EXIT.fail) : EXIT.ok
  },
}

const resume: Command = {
  name: 'resume',
  summary: 'Возобновить проверки',
  args: ['[id…]'],
  options: {
    all: { desc: 'все серверы проекта на паузе' },
    from: { desc: 'файл от servers pause --json; - — stdin', value: 'файл' },
  },
  examples: ['traceradar servers resume ID1 ID2', 'traceradar servers resume --from paused.json'],
  async run(ctx, a) {
    let servers: Json[]
    const from = a.str('from')
    if (from !== undefined) {
      if (a.flag('all') || a.positionals.length) throw new UsageError('--from не сочетается с ID и --all')
      const data = readJson(await source(ctx, from), `Файл ${from}`)
      if (!Array.isArray(data?.paused)) throw new UsageError(`Файл ${from} — не результат servers pause --json`)
      servers = data.paused.map((s: Json) => ({ id: uuid(String(s?.['id'] ?? ''), `ID в ${from}`), name: String(s?.['name'] ?? s?.['id']) }))
    } else {
      servers = await pick(ctx, a)
      if (a.flag('all')) servers = servers.filter((s) => s['paused'])
    }
    const resumed: Json[] = []
    const failed: Json[] = []
    let stop: unknown
    for (const s of servers) {
      if (stop) {
        failed.push(failure(s, stop))
        continue
      }
      try {
        await setPaused(ctx, s['id'], false)
        resumed.push(brief(s))
      } catch (e) {
        if (fatal(e)) stop = e
        failed.push(failure(s, e))
      }
    }
    ctx.out({ resumed, failed }, () => [`Возобновлено: ${plural(resumed.length, 'сервер', 'сервера', 'серверов')}.`, ...failedLines(ctx, failed)].join('\n'))
    return failed.length ? (stop instanceof CliError ? stop.exit : EXIT.fail) : EXIT.ok
  },
}

const remove: Command = {
  name: 'delete',
  summary: 'Удалить сервер с историей проверок и инцидентов',
  args: ['<id>'],
  options: YES,
  async run(ctx, a) {
    const id = a.id(0)
    let what = id
    if (!a.flag('yes') && ctx.io.stdin.isTTY) {
      const s = await ctx.api.call('getServer', { path: { server: id } })
      what = `«${clean(s.name)}» (${clean(address(s)) || clean(s.type)})`
    }
    await ctx.confirm(`Сервер ${what} и вся его история будут удалены.`, a.flag('yes'))
    await ctx.api.call('deleteServer', { path: { server: id } })
    ctx.out({ deleted: id }, () => 'Сервер удалён.')
  },
}

const PERIODS = ['day', 'week', 'month', 'quarter', 'half', 'year']

const report: Command = {
  name: 'report',
  summary: 'Доступность и время отклика за период',
  args: ['<id>'],
  options: {
    period: { desc: 'период (по умолчанию day)', value: 'период', choices: PERIODS },
    region: { desc: 'только этот регион', value: 'id' },
  },
  async run(ctx, a) {
    const region = a.str('region')
    const r = await ctx.api.call('serverReport', {
      path: { server: a.id(0) },
      query: { period: a.str('period'), region: region === undefined ? undefined : uuid(region, '--region') },
    })
    ctx.out(r, () => {
      const trend = r.prev?.avg_ms ? ` (раньше ${r.prev.avg_ms} мс)` : ''
      const head = facts(
        [
          ['Период', `${r.period}, с ${when(r.from)}`],
          ['Доступность', r.uptime === null ? 'проверок не было' : `${r.uptime}%`],
          ['Проверок', `${r.checks}, из них сбоев ${r.failed}`],
          ['Отклик', r.checks ? `средний ${r.avg_ms} мс${trend}, медиана ${r.median_ms}, p95 ${r.p95_ms}, максимум ${r.max_ms}` : ''],
        ],
        ctx.pal,
      )
      const rows = (r.last_checks ?? []).map((c: Json): Cell[] => [
        c['region'] || '—',
        when(c['checked_at']),
        { text: c['ok'] ? 'успешно' : 'сбой', paint: c['ok'] ? ctx.pal.green : ctx.pal.red },
        `${c['response_ms']} мс`,
        c['error'] ?? c['status_code'],
      ])
      return rows.length ? `${head}\n\n${table(['Регион', 'Проверен', 'Итог', 'Отклик', 'Ответ'], rows, ctx.pal)}` : head
    })
  },
}

const incidents: Command = {
  name: 'incidents',
  summary: 'История инцидентов сервера',
  args: ['<id>'],
  options: { period: { desc: 'период (по умолчанию 7d)', value: 'период', choices: ['7d', '30d', '90d'] } },
  async run(ctx, a) {
    const r = await ctx.api.call('serverIncidents', { path: { server: a.id(0) }, query: { period: a.str('period') } })
    ctx.out(r, () => (r.items.length ? incidentTable(ctx, r.items, false) : 'Инцидентов за период нет.'))
  },
}

const regions: Command = {
  name: 'regions',
  summary: 'ID регионов, которые уже используют серверы проекта',
  details: 'Полного списка регионов в API нет: показаны те, что выбраны у серверов проекта.',
  async run(ctx) {
    const { servers } = await listServers(ctx)
    const seen = new Map<string, string[]>()
    for (const s of servers) for (const r of s['regions'] ?? []) seen.set(r, [...(seen.get(r) ?? []), s['name']])
    const rows = [...seen].map(([id, names]) => ({ id, servers: names.length, example: names[0] }))
    ctx.out({ regions: rows }, () => (rows.length ? table(['ID региона', 'Серверов', 'Например'], rows.map((r) => [r.id, r.servers, r.example]), ctx.pal) : 'Регионов нет: ни один сервер проекта их не использует.'))
  },
}

export const servers: Command = {
  name: 'servers',
  summary: 'Серверы: список, добавление, настройка, пауза, отчёт',
  commands: [list, get, add, update, pause, resume, remove, report, incidents, regions],
}
