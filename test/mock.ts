// Мок API: отвечает примерами из spec/openapi.json и отклоняет всё, чего в спецификации нет, — путь, метод,
// параметр запроса или поле тела. С option servers хранит серверы в памяти: так проверяются apply и пауза.

import { readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

export const KEY = 'traceradar_TestKeyTestKeyTestKeyTestKeyTestKey1'
export const TOKEN = '9f3c1a7e2b4d6f8a0c1e3b5d7f9a2c4e'

type Any = Record<string, any>
export const spec = JSON.parse(readFileSync('spec/openapi.json', 'utf8')) as Any

export interface Seen {
  method: string
  path: string
  /** «GET /servers/{server}» */
  op: string
  query: URLSearchParams
  body: any
  headers: IncomingMessage['headers']
}

export interface Reply {
  status: number
  body?: unknown
  headers?: Record<string, string>
}

interface Op {
  key: string
  pattern: RegExp
  names: string[]
  op: Any
}

export const ops: Op[] = Object.entries(spec['paths'] as Any).flatMap(([path, methods]) =>
  Object.entries(methods as Any).map(([method, op]) => ({
    key: `${method.toUpperCase()} ${path}`,
    pattern: new RegExp(`^${path.replace(/\{\w+\}/g, '([^/]+)')}$`),
    names: [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string),
    op: op as Any,
  })),
)

const schemaOf = (key: string): Any | undefined => ops.find((o) => o.key === key)?.op['requestBody']?.content['application/json'].schema

/** PUT сервера и номера: в спецификации — только version, а «все поля POST» описаны словами. Складываем. */
export function bodySchema(key: string): Any | undefined {
  const own = schemaOf(key)
  const base = key === 'PUT /servers/{server}' ? schemaOf('POST /servers') : key === 'PUT /calls/numbers/{number}' ? schemaOf('POST /calls/numbers') : undefined
  return own && base ? { ...own, properties: { ...base['properties'], ...own['properties'] }, required: [...base['required'], ...own['required']] } : own
}

export function checkBody(v: any, s: Any, at: string): string[] {
  const is = (t: string): boolean =>
    t === 'object' ? typeof v === 'object' && v !== null && !Array.isArray(v) : t === 'array' ? Array.isArray(v) : t === 'integer' ? Number.isInteger(v) : typeof v === t
  if (s['type'] && !is(s['type'])) return [`${at}: не ${s['type']}`]
  if (s['type'] === 'array') return (v as any[]).flatMap((x, i) => checkBody(x, s['items'] ?? {}, `${at}[${i}]`))
  if (!s['properties']) return []
  return [
    ...(s['required'] ?? []).filter((k: string) => v[k] === undefined).map((k: string) => `${at}.${k}: обязательное`),
    ...Object.entries(v).flatMap(([k, x]) => (s['properties'][k] ? checkBody(x, s['properties'][k], `${at}.${k}`) : [`${at}.${k}: нет в спецификации`])),
  ]
}

export const error = (status: number, type: string, extra: Any = {}): Reply => ({ status, body: { error: { code: status, type, message: type, ...extra } } })

const READONLY = { paused: false, status: 'pending', last_check: null, auth_password_set: false, created_at: '2026-12-09T10:20:00Z', updated_at: '2026-12-09T10:20:00Z' }

export class Mock {
  readonly seen: Seen[] = []
  readonly signals: { method: string; path: string; body: string }[] = []
  /** Всё, что мок счёл нарушением спецификации. Тест обязан убедиться, что список пуст. */
  readonly violations: string[] = []
  servers: Any[] | undefined
  overrides: Record<string, (s: Seen, n: number) => Reply | undefined> = {}
  signalStatus = 204
  private count: Record<string, number> = {}
  private http!: Server

  async start(): Promise<this> {
    this.http = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const r = this.handle(req, Buffer.concat(chunks).toString('utf8'))
        const bytes = Buffer.isBuffer(r.body) ? r.body : r.body === undefined ? undefined : Buffer.from(JSON.stringify(r.body))
        res.writeHead(r.status, { 'Content-Type': Buffer.isBuffer(r.body) ? 'image/jpeg' : 'application/json; charset=utf-8', ...r.headers })
        res.end(bytes)
      })
    })
    await new Promise<void>((ok) => this.http.listen(0, '127.0.0.1', ok))
    return this
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`
  }
  get url(): string {
    return `${this.origin}/api/external/v1`
  }
  stop(): Promise<void> {
    this.http.closeAllConnections()
    return new Promise((ok) => this.http.close(() => ok()))
  }

  private bad(why: string): Reply {
    this.violations.push(why)
    return error(400, 'mock_violation', { message: why })
  }

  private handle(req: IncomingMessage, text: string): Reply {
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname.startsWith('/p/')) {
      this.signals.push({ method: req.method ?? '', path: url.pathname, body: text })
      return { status: this.signalStatus }
    }
    const path = url.pathname.replace('/api/external/v1', '')
    const method = req.method ?? ''
    if (req.headers.authorization !== `Bearer ${KEY}`) return error(401, 'api_key_invalid')
    // Точный адрес важнее шаблона: /incidents/summary — не {incident}
    const found = ops.filter((o) => o.key.startsWith(`${method} `) && o.pattern.test(path)).sort((a, b) => a.names.length - b.names.length)[0]
    if (!found) return this.bad(`нет адреса ${method} ${path}`)
    const values = (found.pattern.exec(path) ?? []).slice(1)
    const params = (found.op['parameters'] ?? []) as Any[]
    for (const [i, name] of found.names.entries()) {
      const p = params.find((x) => x['in'] === 'path' && x['name'] === name)
      if (p?.['schema']?.format === 'uuid' && !/^[0-9a-f-]{36}$/.test(values[i] ?? '')) return this.bad(`${found.key}: ${name} — не UUID`)
    }
    for (const k of url.searchParams.keys()) if (!params.some((p) => p['in'] === 'query' && p['name'] === k)) return this.bad(`${found.key}: параметра ${k} нет`)

    let body: any
    const schema = bodySchema(found.key)
    if (schema) {
      if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return this.bad(`${found.key}: тело без Content-Type`)
      body = JSON.parse(text)
      const wrong = checkBody(body, schema, 'body')
      if (wrong.length) return this.bad(`${found.key}: ${wrong.join('; ')}`)
    } else if (text) return this.bad(`${found.key}: тело не нужно`)

    const seen: Seen = { method, path, op: found.key, query: url.searchParams, body, headers: req.headers }
    this.seen.push(seen)
    const n = (this.count[found.key] = (this.count[found.key] ?? 0) + 1)
    const forced = this.overrides[found.key]?.(seen, n)
    if (forced) return forced
    const own = this.servers && this.stateful(this.servers, seen, values[0])
    if (own) return own

    const [status, response] = Object.entries(found.op['responses'] as Any).find(([s]) => s.startsWith('2')) as [string, Any]
    if (status === '204') return { status: 204 }
    const content = response['content'] as Any
    if (content['image/jpeg']) return { status: 200, body: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) }
    return { status: Number(status), body: content['application/json'].example }
  }

  private stateful(list: Any[], s: Seen, id: string | undefined): Reply | undefined {
    const cur = list.find((x) => x['id'] === id)
    const save = (body: Any): Any => {
      const { auth_enabled, auth_password, version, ...rest } = body
      void auth_enabled
      void version
      return { ...rest, ...(auth_password ? { auth_password_set: true } : {}) }
    }
    if (s.op === 'GET /servers') return { status: 200, body: { servers: list, used: list.length, max: 50 } }
    if (s.op === 'POST /servers') {
      const n = String(list.length + 1).padStart(12, '0')
      const made = {
        ...READONLY,
        ...save(s.body),
        id: `01a24c5e-8f1a-7b2c-9d3e-${n}`,
        project_id: '01a236a3-5ff4-7e74-958e-7010eb613193',
        version: 1,
        ...(s.body.type === 'heartbeat' ? { heartbeat_url: `https://hb.traceradar.ru/p/${TOKEN}`, timezone: s.body.cron ? (s.body.timezone ?? 'Europe/Moscow') : undefined } : {}),
      }
      list.push(made)
      return { status: 201, body: made }
    }
    if (!s.op.includes('/servers/{server}') || s.op.endsWith('/report') || s.op.endsWith('/incidents')) return undefined
    if (!cur) return error(404, 'server_not_found')
    if (s.op === 'GET /servers/{server}') return { status: 200, body: cur }
    if (s.op === 'DELETE /servers/{server}') {
      list.splice(list.indexOf(cur), 1)
      return { status: 204 }
    }
    if (s.op === 'PUT /servers/{server}/paused') Object.assign(cur, { paused: s.body.paused, status: s.body.paused ? 'paused' : 'up' })
    else {
      if (s.body.version !== cur['version']) return error(409, 'server_changed')
      Object.assign(cur, save(s.body))
    }
    cur['version'] += 1
    return { status: 200, body: cur }
  }
}
