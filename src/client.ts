// HTTP-клиент API: один адрес, один ключ, никаких перенаправлений. Ключ не попадает ни в ошибки, ни в журнал.

import { ApiError, CliError, EXIT, NetworkError, type ErrorField, type ErrorInfo } from './errors.js'
import { operations, type Operation } from './operations.js'
import { clean } from './output.js'

export type Json = Record<string, any>
export type Query = Record<string, string | number | undefined>

export interface ClientOptions {
  baseUrl: string
  key: string
  version: string
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
}

export interface RawResponse {
  status: number
  type: string
  data: Buffer
}

const TIMEOUT_MS = 30_000
const MAX_BYTES = 32 * 1024 * 1024
const MAX_WAIT_SEC = 60
const RETRIES = 2

export class Client {
  constructor(private readonly o: ClientOptions) {}

  /** Запрос к известному адресу; ответ — разобранный JSON (204 — undefined). */
  async call(op: Operation, req: { path?: Record<string, string>; query?: Query; body?: Json } = {}): Promise<any> {
    const res = await this.raw(op, req)
    return parseJson(res)
  }

  /** То же, но ответ — байты (снимок страницы). */
  async raw(op: Operation, req: { path?: Record<string, string>; query?: Query; body?: Json } = {}): Promise<RawResponse> {
    const [method, template] = operations[op]
    const path = template.replace(/\{(\w+)\}/g, (_, name: string) => {
      const v = req.path?.[name]
      if (!v || v === '.' || v === '..') throw new Error(`нет параметра ${name}`)
      return encodeURIComponent(v).replaceAll('%3A', ':') // ID канала — «telegram:<uuid>»: API ждёт «:» как есть
    })
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(req.query ?? {})) if (v !== undefined && v !== '') q.set(k, String(v))
    return this.send(method, path + (q.size ? `?${q}` : ''), req.body === undefined ? undefined : JSON.stringify(req.body))
  }

  /** Запрос по пути внутри API. path уже проверен и начинается с «/». */
  async send(method: string, path: string, body?: string): Promise<RawResponse> {
    const url = this.o.baseUrl + path
    const repeatable = method === 'GET' || method === 'HEAD'
    for (let attempt = 0; ; attempt++) {
      const started = Date.now()
      let res: RawResponse
      let retryAfter: string | null
      try {
        const r = await this.o.fetch(url, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: {
            Accept: 'application/json, image/jpeg',
            Authorization: `Bearer ${this.o.key}`,
            'User-Agent': `traceradar-cli/${this.o.version}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body }),
        })
        retryAfter = r.headers.get('retry-after')
        res = { status: r.status, type: r.headers.get('content-type') ?? '', data: await readBody(r) }
      } catch (e) {
        if (e instanceof CliError) throw e
        const { text, retry, sent } = explain(e)
        this.o.log(`${method} ${path} — ${text}`)
        if (repeatable && retry && attempt < RETRIES) {
          await this.o.sleep(500 * 3 ** attempt)
          continue
        }
        const unknown = !repeatable && sent
        throw new NetworkError(text + (unknown ? '. Изменение могло выполниться — проверьте состояние перед повтором' : ''), unknown)
      }
      this.o.log(`${method} ${path} → ${res.status}, ${Date.now() - started} мс`)
      if (res.status >= 200 && res.status < 300) return res

      const err = toApiError(res)
      if (attempt < RETRIES) {
        if (res.status === 429) {
          const wait = waitSeconds(retryAfter)
          if (wait <= MAX_WAIT_SEC) {
            this.o.log(`ждём ${wait} с (Retry-After)`)
            await this.o.sleep(wait * 1000)
            continue
          }
        } else if (res.status >= 500 && repeatable) {
          await this.o.sleep(500 * 3 ** attempt)
          continue
        }
      }
      if (res.status === 429 && !err.info.hint) err.info.hint = `Повторите через ${waitSeconds(retryAfter)} с`
      throw err
    }
  }
}

export function parseJson(res: RawResponse): any {
  if (res.status === 204 || res.data.length === 0) return undefined
  try {
    return JSON.parse(res.data.toString('utf8'))
  } catch {
    throw new CliError('Ответ API — не JSON: проверьте адрес API', EXIT.fail, { type: 'bad_response' })
  }
}

async function readBody(r: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  let size = 0
  if (r.body) {
    for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += c.length
      if (size > MAX_BYTES) throw new CliError('Ответ API слишком большой', EXIT.fail, { type: 'bad_response' })
      chunks.push(c)
    }
  }
  return Buffer.concat(chunks)
}

function waitSeconds(h: string | null): number {
  if (!h) return 1
  const n = Number(h)
  const sec = Number.isFinite(n) ? n : (Date.parse(h) - Date.now()) / 1000
  return Number.isFinite(sec) ? Math.max(1, Math.ceil(sec)) : 1
}

/** Причина сетевой ошибки словами. sent — запрос мог дойти до сервера. */
export function explain(e: unknown): { text: string; retry: boolean; sent: boolean } {
  const err = e as Error & { cause?: { code?: string; message?: string } }
  if (err.name === 'TimeoutError' || err.name === 'AbortError')
    return { text: 'Сервер не ответил вовремя', retry: true, sent: true }
  const code = err.cause?.code ?? ''
  if (/redirect/i.test(err.cause?.message ?? ''))
    return { text: 'Сервер ответил перенаправлением — такой ответ не принимается', retry: false, sent: true }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { text: 'Не удалось найти адрес в DNS', retry: true, sent: false }
  if (code === 'ECONNREFUSED') return { text: 'Соединение отклонено', retry: true, sent: false }
  if (/CERT|SELF_SIGNED|UNABLE_TO_/.test(code))
    return { text: `Сертификат сервера не прошёл проверку (${code})`, retry: false, sent: false }
  return { text: `Нет связи с сервером${code ? ` (${clean(code)})` : ''}`, retry: true, sent: true }
}

const MESSAGES: Record<string, string> = {
  unauthorized: 'API не принял ключ',
  api_key_invalid: 'Ключ API не подходит: он не найден, отозван или введён с ошибкой',
  api_key_expired: 'Срок действия ключа API закончился',
  api_key_scope_missing: 'У ключа API нет права на это действие',
  project_forbidden: 'У создателя ключа нет права на это действие в проекте',
  unprocessable_entity: 'Поля не прошли проверку',
  rate_limit_exceeded: 'Превышен лимит запросов',
}

export function toApiError(res: RawResponse): ApiError {
  let e: Json = {}
  try {
    e = (JSON.parse(res.data.toString('utf8')) as Json)['error'] ?? {}
  } catch {
    // не JSON — например, ответ прокси: показываем только статус
  }
  const type = typeof e['type'] === 'string' ? clean(e['type']) : `http_${res.status}`
  const info: ErrorInfo = { type }
  if (Array.isArray(e['fields']) && e['fields'].length)
    info.fields = e['fields'].map((f: Json): ErrorField => ({ field: String(f?.['field'] ?? ''), message: String(f?.['message'] ?? '') }))
  if (e['details'] && typeof e['details'] === 'object') info.details = e['details']
  if (e['error_id']) info.error_id = String(e['error_id'])

  const d = (info.details ?? {}) as Json
  if (type === 'api_key_scope_missing' && d['scope'])
    info.hint = `Нужно право ${clean(d['scope'])} — его задают при создании ключа, в разделе API кабинета`
  else if (type.startsWith('api_key_') || type === 'unauthorized') info.hint = 'Ключи проекта — в кабинете, в разделе API; сохранить новый — traceradar login'
  else if (/_(changed|conflict)$/.test(type)) info.hint = 'Данные успели измениться — повторите команду'
  else if (d['field']) info.hint = `Поле: ${clean(d['field'])}`

  const message = MESSAGES[type] ?? (clean(e['message']) || `API ответило ошибкой ${res.status}`)
  return new ApiError(res.status, message, info)
}
