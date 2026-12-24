// Серверы как код: чтение traceradar.json, план «что изменит apply» и выгрузка. Файл целиком проверяется до
// первой записи; серверы, которых в файле нет, только показываются — apply ничего не удаляет.

import type { Json } from './client.js'
import type { Env } from './config.js'
import { UsageError } from './errors.js'
import {
  EXT,
  FIELDS,
  TYPES,
  canon,
  checkFields,
  checkServer,
  defaults,
  diffFields,
  merge,
  toInput,
  type Change,
  type ServerType,
} from './fields.js'
import { clean, cleanText } from './output.js'

export interface FileServer {
  id?: string
  name: string
  type: ServerType
  /** Поля из файла, ссылки $ИМЯ уже заменены значениями. */
  fields: Json
  /** Поля, где была ссылка: их значения не показываем. */
  secrets: Set<string>
}

export interface ServersFile {
  projectId?: string
  servers: FileServer[]
}

export type Step =
  | { kind: 'create'; name: string; body: Json }
  | { kind: 'update'; name: string; id: string; changes: Change[]; body: Json }
  | { kind: 'same'; name: string; id: string }

export interface Plan {
  steps: Step[]
  /** Есть в проекте, нет в файле. */
  extra: { id: string; name: string }[]
  /** Пароль задан в файле, но сравнить его нельзя: API его не возвращает. */
  uncheckedPasswords: string[]
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/**
 * Ссылка на окружение: «$ИМЯ» — значение переменной, «$$…» — обычная строка с «$» в начале.
 * Ключ API подставить нельзя: он ушёл бы на чужой адрес вместе с запросом проверки.
 */
export function resolveRef(v: string, env: Env): { value: string; ref: boolean } {
  if (!v.startsWith('$')) return { value: v, ref: false }
  if (v.startsWith('$$')) return { value: v.slice(1), ref: false }
  const name = v.slice(1)
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new UsageError('после «$» нужно имя переменной; строка с «$» в начале пишется как «$$…»')
  if (name === 'TRACERADAR_API_KEY') throw new UsageError('ключ API в настройки сервера подставлять нельзя')
  const value = env[name]
  if (!value) throw new UsageError(`переменная ${name} не задана`)
  return { value, ref: true }
}

function resolveAll(v: unknown, env: Env, onRef: () => void, onError: (m: string) => void): unknown {
  if (typeof v === 'string') {
    try {
      const r = resolveRef(v, env)
      if (r.ref) onRef()
      return r.value
    } catch (e) {
      onError((e as Error).message)
      return v
    }
  }
  if (Array.isArray(v)) return v.map((x) => resolveAll(x, env, onRef, onError))
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveAll(x, env, onRef, onError)]))
  return v
}

function fail(errors: string[], path: string): never {
  const shown = errors.slice(0, 30).map((e) => `  • ${clean(e)}`)
  if (errors.length > shown.length) shown.push(`  … и ещё ${errors.length - shown.length}`)
  throw new UsageError(`В файле ${path} ошибки, ничего не изменено:\n${shown.join('\n')}`)
}

export function parseFile(data: unknown, env: Env, path: string): ServersFile {
  const errors: string[] = []
  if (!isObject(data) || !Array.isArray(data['servers'])) throw new UsageError(`В файле ${path} нужен объект с полем servers — списком серверов`)
  for (const k of Object.keys(data)) if (k !== 'servers' && k !== 'project_id') errors.push(`${k}: неизвестное поле`)
  const projectId = data['project_id']
  if (projectId !== undefined && (typeof projectId !== 'string' || !UUID.test(projectId))) errors.push('project_id: нужен UUID')

  const servers: FileServer[] = []
  data['servers'].forEach((raw: unknown, i) => {
    const label = isObject(raw) && typeof raw['name'] === 'string' ? `servers[${i}] «${clean(raw['name']).slice(0, 80)}»` : `servers[${i}]`
    const add = (m: string): void => void errors.push(`${label}: ${m}`)
    if (!isObject(raw)) return add('нужен объект')
    const { id, ...rest } = raw
    if (id !== undefined && (typeof id !== 'string' || !UUID.test(id))) add('id: нужен UUID')
    if (typeof rest['name'] !== 'string' || !rest['name'].trim()) return add('name: обязательное поле')
    if (!TYPES.includes(rest['type'])) return add(`type: допустимо ${TYPES.join(', ')}`)
    if ('paused' in rest) {
      add('paused: паузу файл не описывает — traceradar servers pause / resume')
      delete rest['paused']
    }
    const secrets = new Set<string>()
    const fields: Json = {}
    for (const [k, v] of Object.entries(rest)) {
      if (k === 'ext' && isObject(v))
        fields[k] = Object.fromEntries(
          Object.entries(v).map(([e, x]) => [e, resolveAll(x, env, () => secrets.add(`ext.${e}`), (m) => add(`ext.${e}: ${m}`))]),
        )
      else fields[k] = resolveAll(v, env, () => secrets.add(k), (m) => add(`${k}: ${m}`))
    }
    const own: string[] = []
    checkFields(fields, rest['type'], own)
    own.forEach(add)
    servers.push({ ...(typeof id === 'string' ? { id: id.toLowerCase() } : {}), name: String(canon('name', fields['name'], {})), type: rest['type'], fields, secrets })
  })

  const twice = (list: (string | undefined)[], what: string): void => {
    const seen = new Set<string>()
    for (const v of list) {
      if (v === undefined) continue
      if (seen.has(v)) errors.push(`${what} «${v}» встречается дважды`)
      seen.add(v)
    }
  }
  twice(servers.map((s) => s.id), 'id')
  twice(servers.filter((s) => !s.id).map((s) => s.name), 'имя')
  if (errors.length) fail(errors, path)
  return { ...(projectId ? { projectId: projectId.toLowerCase() } : {}), servers }
}

/** Сравнить файл с проектом. Все ошибки — разом и до первой записи. */
export function makePlan(file: ServersFile, project: Json[], path: string, updateSecrets = false): Plan {
  const errors: string[] = []
  const used = new Set<string>()
  const steps: Step[] = []
  const uncheckedPasswords: string[] = []

  for (const s of file.servers) {
    const add = (m: string): void => void errors.push(`«${s.name}»: ${m}`)
    let current: Json | undefined
    if (s.id) {
      current = project.find((p) => p['id'] === s.id)
      if (!current) {
        add(`сервера с id ${s.id} нет в проекте — уберите id, чтобы создать новый`)
        continue
      }
    } else {
      const same = project.filter((p) => canon('name', p['name'], {}) === s.name)
      if (same.length > 1) {
        add('в проекте несколько серверов с таким именем — укажите id')
        continue
      }
      current = same[0]
    }

    const own: string[] = []
    if (!current) {
      const body = merge(defaults(s.type), s.fields)
      if (s.type !== 'heartbeat' && !(body['regions'] as string[] | undefined)?.length)
        own.push('regions: новому серверу нужен хотя бы один регион, иначе его некому проверять (ID — traceradar servers regions)')
      if (body['auth_type'] && !body['auth_password']) own.push('auth_password: нужен для нового сервера')
      checkServer(body, own)
      steps.push({ kind: 'create', name: s.name, body })
    } else {
      const id = String(current['id'])
      if (used.has(id)) {
        add('этот сервер описан в файле дважды — по id и по имени')
        continue
      }
      used.add(id)
      if (current['type'] !== s.type) {
        add(`вид проверки не меняется (${clean(current['type'])} → ${s.type}): удалите сервер и создайте новый`)
        continue
      }
      const changes = diffFields(current, s.fields, s.secrets)
      if (s.fields['auth_password'] !== undefined && !changes.some((c) => c.field === 'auth_password')) {
        if (updateSecrets) changes.push({ field: 'auth_password', hidden: true })
        else uncheckedPasswords.push(s.name)
      }
      const body = merge(toInput(current), s.fields)
      if (body['auth_type'] && body['auth_type'] !== current['auth_type'] && !s.fields['auth_password'])
        own.push('auth_password: нужен при смене auth_type')
      if (changes.length) {
        checkServer(body, own)
        steps.push({ kind: 'update', name: s.name, id, changes, body })
      } else steps.push({ kind: 'same', name: s.name, id })
    }
    own.forEach(add)
  }
  if (errors.length) fail(errors, path)
  return {
    steps,
    extra: project.filter((p) => !used.has(String(p['id']))).map((p) => ({ id: String(p['id']), name: String(p['name']) })),
    uncheckedPasswords,
  }
}

// Заголовки, в которых секретов не бывает: их значения выгружаются как есть, остальные — ссылкой на переменную
const PLAIN_HEADERS = ['accept', 'accept-language', 'accept-encoding', 'cache-control', 'content-type', 'origin', 'pragma', 'referer', 'user-agent']

const LATIN: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
}

/** «Сайт магазина» + «X-Token» → SAYT_MAGAZINA_X_TOKEN. */
function varName(...parts: string[]): string {
  const s = parts
    .join('_')
    .toLowerCase()
    .replace(/[а-яё]/g, (c) => LATIN[c] ?? '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase()
  return /^[A-Z]/.test(s) ? s : `TR_${s}`
}

const escape = (v: unknown): unknown =>
  typeof v === 'string'
    ? v.startsWith('$')
      ? '$' + v
      : v
    : Array.isArray(v)
      ? v.map(escape)
      : isObject(v)
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, escape(x)]))
        : v

/** Серверы проекта → содержимое traceradar.json и переменные, которые нужно задать для diff и apply. */
export function exportServers(project: Json[]): { file: Json; vars: { name: string; what: string }[] } {
  const vars: { name: string; what: string }[] = []
  const taken = new Set<string>()
  const ref = (what: string, ...parts: string[]): string => {
    const base = varName(...parts)
    let name = base
    for (let i = 2; taken.has(name); i++) name = `${base}_${i}`
    taken.add(name)
    vars.push({ name, what })
    return `$${name}`
  }
  const servers = project.map((s) => {
    const type = s['type'] as ServerType
    const name = String(s['name'])
    const out: Json = { id: s['id'], name: escape(name), type }
    const rules = s['ext']?.['rules'] as Json[] | undefined
    const empty = (v: unknown): boolean => v === undefined || v === '' || (Array.isArray(v) && !v.length)
    for (const [k, f] of Object.entries(FIELDS)) {
      const v = s[k]
      if (k in out || !f.types.includes(type) || k === 'auth_password' || empty(v)) continue
      if (k === 'interval' && s['cron']) continue // считается из cron
      if (k === 'slow_count' && !s['slow_ms']) continue
      if ((k === 'keyword' || k === 'keyword_absent') && rules?.length) continue // те же данные — в ext.rules
      if (k === 'headers')
        out[k] = (v as Json[]).map((h) => {
          const n = String(h['name'])
          return { name: n, value: PLAIN_HEADERS.includes(n.toLowerCase()) ? escape(h['value']) : ref(`заголовок ${clean(n)} — «${clean(name)}»`, name, n) }
        })
      else out[k] = escape(v)
    }
    if (s['auth_password_set']) out['auth_password'] = ref(`${s['auth_type'] === 'bearer' ? 'токен' : 'пароль'} проверки — «${clean(name)}»`, name, s['auth_type'] === 'bearer' ? 'token' : 'password')
    const ext = Object.fromEntries(
      Object.entries(EXT)
        .filter(([k, f]) => f.types.includes(type) && !empty(s['ext']?.[k]) && s['ext'][k] !== 0 && s['ext'][k] !== false)
        .map(([k]) => [k, escape(s['ext'][k])]),
    )
    if (Object.keys(ext).length) out['ext'] = ext
    return out
  })
  const projectId = project[0]?.['project_id']
  return { file: { ...(projectId ? { project_id: projectId } : {}), servers }, vars }
}

/** Значение поля в плане — коротко и одной строкой. */
export function showValue(v: unknown): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  const one = clean(cleanText(s ?? ''))
  return one === '' ? '""' : one.length > 80 ? one.slice(0, 79) + '…' : one
}
