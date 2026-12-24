// Сигналы heartbeat. Адрес сигнала — секрет, он не печатается ни в ошибках, ни в --debug. Ключ API здесь не нужен.

import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import type { Args, Command } from '../command.js'
import { explain } from '../client.js'
import { isSafeUrl } from '../config.js'
import type { Context } from '../context.js'
import { CliError, EXIT, NetworkError, UsageError } from '../errors.js'
import { clean } from '../output.js'

const BASE = 'https://hb.traceradar.ru/p/'
const MAX_LOG = 4000

/** Токен или адрес целиком → адрес сигнала. */
export function signalUrl(raw: string): string {
  const bad = (): UsageError =>
    new UsageError('Нужен токен (32 символа 0-9a-f) или адрес сигнала https://hb.traceradar.ru/p/… — он на странице сервера и в servers get')
  const v = raw.trim()
  if (/^[0-9a-f]{32}$/.test(v)) return BASE + v
  if (!URL.canParse(v)) throw bad()
  const u = new URL(v)
  const local = u.protocol === 'http:' // только localhost — см. isSafeUrl
  if (!isSafeUrl(u) || (!local && u.host !== new URL(BASE).host) || u.search || u.hash || !/^\/p\/[0-9a-f]{32}\/?$/.test(u.pathname)) throw bad()
  return u.origin + u.pathname.replace(/\/$/, '')
}

const TOKEN = 'токен'
const ENV = 'TRACERADAR_HEARTBEAT'

function urlFrom(ctx: Context, a: Args): string {
  const raw = a.positionals[0] ?? ctx.io.env[ENV]
  if (!raw) throw new UsageError(`Нужен токен или адрес сигнала — аргументом или в переменной ${ENV}`)
  return signalUrl(raw)
}

/** Отправить сигнал; повторять можно: повтор чаще раза в 10 секунд в журнал не пишется. */
export async function send(ctx: Context, url: string, suffix: string, body: string | undefined, tries: number, timeoutMs: number): Promise<void> {
  for (let i = 1; ; i++) {
    let problem: CliError
    let retry = true
    try {
      const r = await ctx.io.fetch(url + suffix, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': `traceradar-cli/${ctx.version}`, ...(body === undefined ? {} : { 'Content-Type': 'text/plain; charset=utf-8' }) },
        ...(body === undefined ? {} : { body }),
      })
      await r.body?.cancel()
      if (ctx.debug) ctx.note(`[debug] сигнал ${suffix || '/'} → ${r.status}`)
      if (r.ok) return
      retry = r.status === 429 || r.status >= 500
      problem = new CliError(
        r.status === 404 ? 'Сигнал не принят: такого адреса нет — возможно, его перевыпустили' : `Сигнал не принят: ответ ${r.status}`,
        EXIT.fail,
        { type: r.status === 404 ? 'heartbeat_not_found' : `http_${r.status}`, code: r.status },
      )
    } catch (e) {
      const why = explain(e)
      retry = why.retry
      problem = new NetworkError(`Сигнал не отправлен: ${why.text}`)
    }
    if (!retry || i >= tries) throw problem
    await ctx.io.sleep(1000 * i)
  }
}

const signal = (name: string, summary: string, suffix: string, done: string): Command => ({
  name,
  summary,
  args: [`[${TOKEN}|адрес]`],
  options: {
    message: { desc: 'текст в журнал запусков', value: 'текст', short: 'm' },
    ...(name === 'ping' ? { code: { desc: 'код выхода задачи: 0 — успех, 1–255 — сбой', value: 'N' } } : {}),
  },
  details: `Без аргумента адрес берётся из переменной ${ENV}. Текст — до ${MAX_LOG} символов.`,
  async run(ctx, a) {
    const code = name === 'ping' ? a.int('code', 0, 255) : undefined
    await send(ctx, urlFrom(ctx, a), code === undefined ? suffix : `/${code}`, a.str('message')?.slice(-MAX_LOG), 3, 10_000)
    ctx.out({ sent: name, ...(code === undefined ? {} : { exit_code: code }) }, () => done)
  },
})

const run: Command = {
  name: 'run',
  summary: 'Выполнить команду и отправить её код выхода',
  args: [`[${TOKEN}|адрес]`],
  rest: 'команда [аргументы…]',
  options: { log: { desc: 'отправить конец вывода команды в журнал запусков' } },
  details:
    'Отправляет /start, выполняет команду и отправляет её код выхода. Возвращает код самой команды: если сигнал\n' +
    'не ушёл, это только предупреждение. Команда запускается напрямую, без shell; для «|», «&&» и переменных\n' +
    `вызовите shell сами: -- sh -c '…'. Без аргумента адрес берётся из переменной ${ENV}.`,
  examples: ['traceradar heartbeat run TOKEN -- /usr/local/bin/backup.sh', `traceradar heartbeat run TOKEN --log -- sh -c 'pg_dump shop | gzip > shop.gz'`],
  async run(ctx, a) {
    const url = urlFrom(ctx, a)
    const quiet = async (suffix: string, body: string | undefined, tries: number, ms: number): Promise<void> => {
      try {
        await send(ctx, url, suffix, body, tries, ms)
      } catch (e) {
        ctx.warn(e instanceof CliError ? e.message : 'сигнал не отправлен') // мониторинг не должен ронять задачу
      }
    }
    await quiet('/start', undefined, 2, 5_000)
    const { code, tail } = await execute(ctx, a.rest, a.flag('log'))
    await quiet(`/${code}`, a.flag('log') ? tail : undefined, 3, 10_000)
    return code
  },
}

function execute(ctx: Context, argv: string[], log: boolean): Promise<{ code: number; tail: string }> {
  return new Promise((resolve) => {
    const [file, ...args] = argv as [string, ...string[]]
    let tail = ''
    const child = spawn(file, args, { shell: false, stdio: log ? ['inherit', 'pipe', 'pipe'] : 'inherit', env: ctx.io.env })
    const forward = (s: NodeJS.Signals): void => void child.kill(s)
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP']
    for (const s of signals) process.on(s, forward)
    if (log)
      for (const [from, to] of [[child.stdout, ctx.io.stdout], [child.stderr, ctx.io.stderr]] as const) {
        from?.setEncoding('utf8')
        from?.on('data', (d: string) => {
          tail = (tail + d).slice(-MAX_LOG)
          to.write(d)
        })
      }
    let finished = false
    const done = (code: number): void => {
      if (finished) return
      finished = true
      for (const s of signals) process.off(s, forward)
      resolve({ code, tail })
    }
    child.on('error', (e: NodeJS.ErrnoException) => {
      const text = e.code === 'ENOENT' ? `Команда не найдена: ${clean(file)}` : `Не удалось запустить ${clean(file)} (${e.code})`
      ctx.note(text)
      tail = text
      done(e.code === 'ENOENT' ? 127 : 126)
    })
    const result = (code: number | null, sig: NodeJS.Signals | null): number => code ?? 128 + (sig ? constants.signals[sig] : 0)
    // close — вывод дочитан. Если его держит открытым фоновый процесс, ждём после выхода команды не дольше 2 секунд
    child.on('close', (code, sig) => done(result(code, sig)))
    child.on('exit', (code, sig) => {
      if (log) setTimeout(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        done(result(code, sig))
      }, 2_000).unref()
    })
  })
}

export const heartbeat: Command = {
  name: 'heartbeat',
  summary: 'Сигналы из cron-задач и скриптов',
  commands: [
    signal('ping', 'Задача выполнена', '', 'Сигнал отправлен.'),
    signal('start', 'Задача началась', '/start', 'Сигнал о начале отправлен.'),
    signal('fail', 'Задача упала — сбой откроется сразу', '/fail', 'Сигнал об ошибке отправлен.'),
    run,
  ],
}
