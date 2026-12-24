// Поля сервера — единственное место, где они описаны: из него берутся проверка файла traceradar.json, флаги
// servers add / update и сравнение «файл — сервер». Имена, значения и границы — из документации API (servers).
// Здесь ловится то, что видно без сервиса; тариф, регионы, cron и регулярные выражения проверяет API.

import { domainToASCII } from 'node:url'
import type { Json } from './client.js'

export const TYPES = ['http', 'keyword', 'ping', 'tcp', 'dns', 'heartbeat'] as const
export type ServerType = (typeof TYPES)[number]

const SITE = ['http', 'keyword'] as const
const ACTIVE = ['http', 'keyword', 'ping', 'tcp', 'dns'] as const // проверяем мы, из регионов
const TIMED = ['http', 'keyword', 'ping', 'tcp'] as const
const WATCH = ['http', 'keyword', 'dns'] as const
const HB = ['heartbeat'] as const

type Kind = 'string' | 'int' | 'bool' | 'strings' | 'ints' | 'objects'

export interface Field {
  kind: Kind
  types: readonly ServerType[]
  values?: readonly (string | number)[]
  min?: number
  max?: number
  /** Поля элемента у objects. */
  item?: Record<string, Field & { required?: boolean }>
  /** Значение может быть секретом: в плане не показывается. */
  secret?: boolean
}

const RECORDS = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'CAA', 'SOA'] as const
const DELAYS = [0, 60, 120, 180, 300, 600]
const HB_DELAYS = [60, 120, 180, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400]

export const FIELDS: Record<string, Field> = {
  name: { kind: 'string', types: TYPES, min: 1, max: 80 },
  type: { kind: 'string', types: TYPES, values: TYPES },
  target: { kind: 'string', types: ACTIVE, min: 1, max: 2048 },
  method: { kind: 'string', types: SITE, values: ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'] },
  port: { kind: 'int', types: ['tcp'], min: 1, max: 65535 },
  keyword: { kind: 'string', types: ['keyword'], min: 1, max: 200 },
  keyword_absent: { kind: 'bool', types: ['keyword'] },
  dns_checks: {
    kind: 'objects',
    types: ['dns'],
    min: 1,
    max: 7,
    item: {
      record: { kind: 'string', types: TYPES, values: RECORDS, required: true },
      expected: { kind: 'string', types: TYPES, max: 255 },
      match: { kind: 'string', types: TYPES, values: ['', 'exact', 'contains'] },
    },
  },
  interval: { kind: 'int', types: TYPES, min: 30, max: 86400 },
  regions: { kind: 'strings', types: ACTIVE, max: 10 },
  alert_mode: { kind: 'string', types: ACTIVE, values: ['quorum', 'any'] },
  comment: { kind: 'string', types: TYPES, max: 500 },
  body: { kind: 'string', types: SITE, max: 16384, secret: true },
  body_format: {
    kind: 'string',
    types: SITE,
    values: ['', 'json', 'text', 'xml', 'form', 'yaml', 'ndjson', 'graphql', 'soap', 'javascript', 'html'],
  },
  follow_redirects: { kind: 'bool', types: SITE },
  success_codes: { kind: 'strings', types: SITE, max: 20 },
  auth_type: { kind: 'string', types: SITE, values: ['', 'basic', 'bearer'] },
  auth_user: { kind: 'string', types: SITE, max: 100 },
  auth_password: { kind: 'string', types: SITE, min: 1, max: 4096, secret: true },
  headers: {
    kind: 'objects',
    types: SITE,
    max: 20,
    secret: true,
    item: {
      name: { kind: 'string', types: TYPES, min: 1, max: 100, required: true },
      value: { kind: 'string', types: TYPES, max: 1000, required: true },
    },
  },
  timeout: { kind: 'int', types: TIMED, min: 1, max: 60 },
  ssl_check: { kind: 'bool', types: WATCH },
  domain_check: { kind: 'bool', types: WATCH },
  slow_ms: { kind: 'int', types: TIMED, min: 0, max: 30000 },
  slow_count: { kind: 'int', types: TIMED, min: 0, max: 10 },
  confirm_delay: { kind: 'int', types: [...TIMED, 'heartbeat'], values: [...new Set([...DELAYS, ...HB_DELAYS])] },
  cron: { kind: 'string', types: HB, max: 200 },
  timezone: { kind: 'string', types: HB, max: 64 },
  max_duration: { kind: 'int', types: HB, values: [0, 60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400] },
  early_alert: { kind: 'bool', types: HB },
}

export const EXT: Record<string, Field> = {
  rules: {
    kind: 'objects',
    types: SITE,
    max: 10,
    item: {
      text: { kind: 'string', types: TYPES, min: 1, max: 500, required: true },
      absent: { kind: 'bool', types: TYPES },
      regex: { kind: 'bool', types: TYPES },
      case_sensitive: { kind: 'bool', types: TYPES },
    },
  },
  redirect_domain: { kind: 'bool', types: SITE },
  screenshot: { kind: 'bool', types: SITE },
  ping_packets: { kind: 'int', types: ['ping'], min: 0, max: 10 },
  ping_loss_pct: { kind: 'int', types: ['ping'], min: 0, max: 100 },
  ip_version: { kind: 'string', types: ['ping'], values: ['', '4', '6'] },
  tcp_send: { kind: 'string', types: ['tcp'], max: 1024 },
  tcp_expect: { kind: 'string', types: ['tcp'], max: 256 },
  tcp_tls: { kind: 'bool', types: ['tcp'] },
  tcp_closed: { kind: 'bool', types: ['tcp'] },
  ssl_port: { kind: 'int', types: WATCH, min: 0, max: 65535 },
  ssl_sni: { kind: 'string', types: WATCH, max: 253 },
  ssl_interval: { kind: 'int', types: WATCH, values: [0, 3600, 21600, 43200, 86400] },
  ssl_days: { kind: 'ints', types: WATCH, min: 1, max: 365 },
  ssl_change: { kind: 'bool', types: WATCH },
  domain_days: { kind: 'ints', types: WATCH, min: 1, max: 365 },
  domain_change: { kind: 'bool', types: WATCH },
  dns_resolver: { kind: 'string', types: ['dns'], values: ['', 'authoritative', 'custom'] },
  dns_servers: { kind: 'strings', types: ['dns'], max: 3 },
  dns_timeout: { kind: 'int', types: ['dns'], min: 0, max: 30 },
  slow_critical_ms: { kind: 'int', types: TIMED, min: 0, max: 60000 },
  slow_metric: { kind: 'string', types: SITE, values: ['', 'total', 'ttfb'] },
  slow_agg: { kind: 'string', types: TIMED, values: ['', 'each', 'p95'] },
}

const NAMES: Record<Kind, string> = {
  string: 'строка',
  int: 'целое число',
  bool: 'true или false',
  strings: 'список строк',
  ints: 'список чисел',
  objects: 'список объектов',
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const quote = (v: string | number): string => (v === '' ? '""' : String(v))

function checkValue(f: Field, v: unknown, at: string, errors: string[]): void {
  const range = (n: number, what: string): void => {
    if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max))
      errors.push(`${at}: ${what} от ${f.min ?? 0} до ${f.max ?? '∞'}`)
  }
  const list = f.kind === 'strings' || f.kind === 'ints' || f.kind === 'objects'
  const ok =
    f.kind === 'string'
      ? typeof v === 'string'
      : f.kind === 'int'
        ? Number.isInteger(v)
        : f.kind === 'bool'
          ? typeof v === 'boolean'
          : Array.isArray(v) &&
            v.every((x) => (f.kind === 'strings' ? typeof x === 'string' && x !== '' : f.kind === 'ints' ? Number.isInteger(x) : isObject(x)))
  if (!ok) {
    errors.push(`${at}: нужно ${NAMES[f.kind]}`)
    return
  }
  if (f.values) {
    if (!f.values.includes(v as string | number)) errors.push(`${at}: допустимо ${f.values.map(quote).join(', ')}`)
  } else if (f.kind === 'string') range([...(v as string)].length, 'символов —')
  else if (f.kind === 'int') range(v as number, 'число')
  else if (f.kind === 'ints') {
    ;(v as number[]).forEach((n) => range(n, 'числа'))
    if ((v as number[]).length > 10) errors.push(`${at}: не больше 10 значений`)
  } else if (list) range((v as unknown[]).length, 'элементов —')

  if (f.item)
    (v as Json[]).forEach((x, i) => {
      for (const [k, item] of Object.entries(f.item ?? {})) {
        if (x[k] !== undefined) checkValue(item, x[k], `${at}[${i}].${k}`, errors)
        else if (item.required) errors.push(`${at}[${i}]: нет поля ${k}`)
      }
      for (const k of Object.keys(x)) if (!Object.hasOwn(f.item ?? {}, k)) errors.push(`${at}[${i}]: неизвестное поле ${k}`)
    })
}

/** Проверить поля по одному: известны, нужного вида, относятся к виду проверки. */
export function checkFields(input: Json, type: ServerType, errors: string[], at = ''): void {
  const walk = (obj: Json, table: Record<string, Field>, prefix: string): void => {
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix + k
      if (!Object.hasOwn(table, k)) errors.push(`${path}: неизвестное поле`)
      else if (!table[k]!.types.includes(type)) errors.push(`${path}: не относится к виду ${type}`)
      else checkValue(table[k]!, v, path, errors)
    }
  }
  const { ext, ...main } = input
  walk(main, FIELDS, at)
  if (ext !== undefined) {
    if (isObject(ext)) walk(ext, EXT, `${at}ext.`)
    else errors.push(`${at}ext: нужен объект`)
  }
}

const FORBIDDEN_HEADERS = [
  'host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'upgrade', 'te', 'trailer',
  'proxy-authorization', 'proxy-connection', 'authorization',
]

/** Проверить сервер целиком — так, как он уйдёт в API: обязательные поля и связи между ними. */
export function checkServer(s: Json, errors: string[], at = ''): void {
  const type = s['type'] as ServerType
  const need = (k: string): void => {
    if (s[k] === undefined || s[k] === '') errors.push(`${at}${k}: обязательное поле для вида ${type}`)
  }
  need('name')
  if (type !== 'heartbeat') need('target')
  if (type === 'http' || type === 'keyword') need('method')
  if (type === 'tcp') need('port')
  if (type === 'keyword' && !s['keyword'] && !s['ext']?.['rules']?.length) errors.push(`${at}keyword: нужен keyword или ext.rules`)
  if (type === 'keyword' && ['HEAD', 'OPTIONS'].includes(s['method'])) errors.push(`${at}method: для поиска текста — не HEAD и не OPTIONS`)
  if (type === 'dns') {
    const records = ((s['dns_checks'] ?? []) as Json[]).map((c) => c['record'])
    if (!records.length) errors.push(`${at}dns_checks: нужна хотя бы одна запись`)
    if (new Set(records).size !== records.length) errors.push(`${at}dns_checks: каждый тип записи — один раз`)
  }
  if ((type === 'http' || type === 'keyword') && typeof s['target'] === 'string') {
    const url = s['target'].includes('://') ? s['target'] : `http://${s['target']}`
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) errors.push(`${at}target: нужен адрес http:// или https://`)
    else if (new URL(url).username || new URL(url).password) errors.push(`${at}target: без логина и пароля в адресе`)
  } else if (type !== 'heartbeat' && /[/@?#\s]/.test(String(s['target'] ?? '')))
    errors.push(`${at}target: только домен${type === 'dns' ? '' : ' или IP'}, без протокола и пути`)

  if (type === 'heartbeat') {
    if (!s['cron'] && (s['interval'] ?? 0) < 60) errors.push(`${at}interval: для heartbeat нужен cron или interval от 60`)
    if (!HB_DELAYS.includes(s['confirm_delay'])) errors.push(`${at}confirm_delay: для heartbeat допустимо ${HB_DELAYS.join(', ')}`)
  } else {
    if (s['interval'] === undefined) errors.push(`${at}interval: обязательное поле`)
    if (s['confirm_delay'] !== undefined && type !== 'dns' && !DELAYS.includes(s['confirm_delay']))
      errors.push(`${at}confirm_delay: для вида ${type} допустимо ${DELAYS.join(', ')}`)
    if (s['timeout'] && s['interval'] && s['timeout'] >= s['interval']) errors.push(`${at}timeout: должен быть меньше interval`)
    if (s['regions']?.length === 1 && (s['alert_mode'] ?? 'quorum') !== 'any')
      errors.push(`${at}alert_mode: с одним регионом — только any`)
    if (s['slow_ms'] && (s['slow_ms'] < 100 || (s['timeout'] && s['slow_ms'] >= s['timeout'] * 1000)))
      errors.push(`${at}slow_ms: от 100 и меньше timeout`)
    const critical = s['ext']?.['slow_critical_ms']
    if (critical && (!s['slow_ms'] || critical <= s['slow_ms'])) errors.push(`${at}ext.slow_critical_ms: больше slow_ms`)
    if (s['ext']?.['dns_resolver'] === 'custom' && !s['ext']?.['dns_servers']?.length)
      errors.push(`${at}ext.dns_servers: нужны при dns_resolver = custom`)
  }
  for (const c of (type === 'http' || type === 'keyword' ? (s['success_codes'] ?? []) : []) as string[])
    if (!/^[1-5](xx|\d\d)$/i.test(c)) errors.push(`${at}success_codes: 1xx…5xx или код 100–599`)
  if (type === 'http' || type === 'keyword') {
    if (s['body'] && !['POST', 'PUT', 'PATCH'].includes(s['method'])) errors.push(`${at}body: только для POST, PUT, PATCH`)
    if (s['body'] && !s['body_format']) errors.push(`${at}body_format: нужен, если задан body`)
    if (s['auth_type'] === 'basic' && !s['auth_user']) errors.push(`${at}auth_user: нужен для basic`)
    for (const h of (s['headers'] ?? []) as Json[]) {
      const n = String(h['name'] ?? '')
      if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(n)) errors.push(`${at}headers: неверное имя заголовка`)
      else if (FORBIDDEN_HEADERS.includes(n.toLowerCase()))
        errors.push(`${at}headers: ${n} задать нельзя${n.toLowerCase() === 'authorization' ? ' — используйте auth_type' : ''}`)
      if (/[\r\n]/.test(String(h['value'] ?? ''))) errors.push(`${at}headers: значение ${n} — в одну строку`)
    }
  }
}

// Поля ответа, которые описывают состояние, а не настройки: в PUT они не отправляются. Всё остальное, что вернёт API
// (в том числе новые поля, о которых утилита ещё не знает), уходит обратно — иначе PUT сбросил бы их.
const STATE = [
  'id', 'project_id', 'paused', 'paused_by', 'status', 'last_check', 'heartbeat_url', 'last_signal_at',
  'last_signal_kind', 'signal_started_at', 'due_at', 'auth_password_set', 'rkn_check', 'version', 'created_at', 'updated_at',
]

/** Ответ GET → тело PUT без изменений настроек. */
export function toInput(server: Json): Json {
  const out: Json = {}
  for (const [k, v] of Object.entries(server)) if (!STATE.includes(k)) out[k] = structuredClone(v)
  if (server['type'] === 'http' || server['type'] === 'keyword') out['auth_enabled'] = Boolean(server['auth_type'])
  out['version'] = server['version']
  return out
}

/** Наложить изменения на настройки сервера: ext — по ключам, остальное — целиком. */
export function merge(base: Json, changes: Json): Json {
  const { ext, ...main } = changes
  const out: Json = { ...base, ...main }
  if (ext) out['ext'] = { ...base['ext'], ...ext }
  if (out['type'] === 'keyword' && (main['keyword'] !== undefined || main['keyword_absent'] !== undefined) && !ext?.['rules']) {
    // keyword — короткая запись одного правила (с учётом регистра); заданные ext.rules важнее её, поэтому пишем правило
    const text = main['keyword'] ?? base['keyword']
    if (text) out['ext'] = { ...out['ext'], rules: [{ text, absent: out['keyword_absent'] ?? false, regex: false, case_sensitive: true }] }
  }
  if (main['auth_type'] !== undefined) out['auth_enabled'] = Boolean(main['auth_type'])
  if (out['type'] === 'heartbeat' && out['cron'] && !out['interval']) out['interval'] = 3600 // нужно API, но считается из cron
  return out
}

const DEFAULTS: Record<Kind, unknown> = { string: '', int: 0, bool: false, strings: [], ints: [], objects: [] }

/** Привести значение к виду, в котором его хранит API: так повторный apply не видит мнимых изменений. */
export function canon(key: string, value: unknown, s: Json): unknown {
  const field = key.startsWith('ext.') ? EXT[key.slice(4)] : FIELDS[key]
  const v = value ?? (field ? DEFAULTS[field.kind] : value)
  switch (key) {
    case 'name':
      return String(v).trim().split(/\s+/).join(' ')
    case 'target': {
      const t = String(v).trim()
      if (s['type'] !== 'http' && s['type'] !== 'keyword') return (domainToASCII(t) || t.toLowerCase()).replace(/\.$/, '')
      const url = t.includes('://') ? t : `http://${t}`
      return URL.canParse(url) ? new URL(url).href : t
    }
    case 'timezone':
      return s['cron'] ? v || 'Europe/Moscow' : ''
    case 'alert_mode':
      return v || 'quorum'
    case 'regions':
      return [...new Set(v as string[])].map((x) => x.toLowerCase()).sort()
    case 'success_codes':
      return (v as string[]).length ? [...new Set((v as string[]).map((x) => x.toLowerCase()))].sort() : ['2xx', '3xx']
    case 'slow_count':
      return s['slow_ms'] ? v || 3 : 3
    case 'comment':
      return String(v).replace(/\r\n/g, '\n').trim()
    case 'dns_checks':
      return (v as Json[])
        .map((c) => {
          const expected = String(c['expected'] ?? '').trim()
          return { record: c['record'], expected, match: expected && c['match'] === 'contains' ? 'contains' : '' }
        })
        .sort((a, b) => String(a.record).localeCompare(String(b.record)))
    case 'headers':
      return (v as Json[]).map((h) => ({ name: String(h['name']).trim(), value: String(h['value'] ?? '').trim() }))
    case 'ext.rules':
      return (v as Json[]).map((r) => ({
        text: String(r['text']).trim(),
        absent: r['absent'] ?? false,
        regex: r['regex'] ?? false,
        case_sensitive: r['case_sensitive'] ?? false,
      }))
    case 'ext.ssl_days':
    case 'ext.domain_days':
      return [...new Set(v as number[])].sort((a, b) => b - a)
    case 'ext.slow_metric':
      return v === 'total' ? '' : v
    case 'ext.slow_agg':
      return v === 'each' ? '' : v
    default:
      return v
  }
}

export interface Change {
  field: string
  from?: unknown
  to?: unknown
  /** Значения не показываем: в них может быть секрет. */
  hidden?: true
}

/** Чем changes отличается от сервера. secrets — поля, чьи значения взяты из окружения. */
export function diffFields(server: Json, changes: Json, secrets: ReadonlySet<string> = new Set()): Change[] {
  const next = merge(toInput(server), changes)
  const out: Change[] = []
  const compare = (key: string, from: unknown, to: unknown): void => {
    const a = canon(key, from, server)
    const b = canon(key, to, next)
    if (JSON.stringify(a) === JSON.stringify(b)) return
    const field = key.startsWith('ext.') ? EXT[key.slice(4)] : FIELDS[key]
    out.push(field?.secret || secrets.has(key) ? { field: key, hidden: true } : { field: key, from: a, to: b })
  }
  const asRule = next['type'] === 'keyword' && ('keyword' in changes || 'keyword_absent' in changes)
  for (const k of Object.keys(changes)) {
    if (k === 'ext' || k === 'auth_password' || k === 'keyword' || k === 'keyword_absent') continue
    if (k === 'interval' && next['cron']) continue // считается из cron
    compare(k, server[k], next[k])
  }
  for (const k of new Set([...Object.keys(changes['ext'] ?? {}), ...(asRule ? ['rules'] : [])]))
    compare(`ext.${k}`, server['ext']?.[k] ?? (k === 'rules' ? legacyRules(server) : undefined), next['ext']?.[k])
  // Пароль API не возвращает: видно только, что его нет или сменился способ
  if (changes['auth_password'] !== undefined && (!server['auth_password_set'] || next['auth_type'] !== server['auth_type']))
    out.push({ field: 'auth_password', hidden: true })
  return out
}

/** Сервер без ext.rules в ответе: правило — в keyword и keyword_absent. */
function legacyRules(s: Json): Json[] | undefined {
  return s['type'] === 'keyword' && s['keyword']
    ? [{ text: s['keyword'], absent: s['keyword_absent'] ?? false, regex: false, case_sensitive: true }]
    : undefined
}

/** Значения по умолчанию для нового сервера — как в форме кабинета. */
export function defaults(type: ServerType): Json {
  if (type === 'heartbeat') return { confirm_delay: 300 }
  return { interval: 300, ...(type === 'http' || type === 'keyword' ? { method: 'GET', follow_redirects: true } : {}) }
}
