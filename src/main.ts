import { readFileSync } from 'node:fs'
import { helpText, parse, type Command } from './command.js'
import { activity } from './commands/activity.js'
import auth, { api } from './commands/auth.js'
import { calls } from './commands/calls.js'
import { code } from './commands/code.js'
import { complete, completion } from './commands/completion.js'
import { heartbeat } from './commands/heartbeat.js'
import { incidents } from './commands/incidents.js'
import { notifications } from './commands/notifications.js'
import { servers } from './commands/servers.js'
import { statusPages } from './commands/status-pages.js'
import { webhooks } from './commands/webhooks.js'
import { mask } from './config.js'
import { Context, colored, type IO } from './context.js'
import { CliError, EXIT } from './errors.js'
import { clean, cleanText, palette, toJson } from './output.js'

export const root: Command = {
  name: 'traceradar',
  summary: 'Трейс Радар — мониторинг серверов и сайтов из командной строки',
  details:
    'Переменные окружения:\n' +
    '  TRACERADAR_API_KEY    ключ API; важнее сохранённого командой login\n' +
    '  TRACERADAR_API_URL    адрес API, если он не обычный\n' +
    '  TRACERADAR_HEARTBEAT  адрес сигнала для команд heartbeat\n' +
    '  NO_COLOR              вывод без цвета\n\n' +
    'Коды выхода: 0 — успех, 1 — ошибка API или сети, 2 — неверные аргументы, 3 — нет ключа или он не подходит.',
  options: { version: { desc: 'версия утилиты' } },
  commands: [...auth, servers, ...code, heartbeat, incidents, statusPages, webhooks, notifications, calls, activity, api, completion],
}

export function version(): string {
  // package.json лежит рядом с dist, а в тестах — на уровень выше (.test-build/src)
  for (const up of ['../package.json', '../../package.json'])
    try {
      return (JSON.parse(readFileSync(new URL(up, import.meta.url), 'utf8')) as { version: string }).version
    } catch {
      // пробуем следующий путь
    }
  return '0.0.0'
}

/** Выполнить команду и вернуть код выхода. */
export async function main(argv: string[], io: IO): Promise<number> {
  if (argv[0] === '__complete') {
    const list = complete(root, argv[1] === '--' ? argv.slice(2) : argv.slice(1))
    if (list.length) io.stdout.write(list.join('\n') + '\n')
    return EXIT.ok
  }
  let json = argv.slice(0, argv.includes('--') ? argv.indexOf('--') : undefined).includes('--json')
  let debug = false
  try {
    if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-V')) {
      io.stdout.write(version() + '\n')
      return EXIT.ok
    }
    const p = parse(root, argv)
    json = p.json
    debug = p.debug
    if (p.help || !p.command.run) {
      const text = helpText(p.command, p.path) + '\n'
      // Не хватает команды — это ошибка: в скрипте она не должна выглядеть успехом
      ;(p.help ? io.stdout : io.stderr).write(text)
      return p.help ? EXIT.ok : EXIT.usage
    }
    return (await p.command.run(new Context(io, p.json, p.debug, version()), p.args)) ?? EXIT.ok
  } catch (e) {
    return report(e, io, json, debug)
  }
}

function report(e: unknown, io: IO, json: boolean, debug: boolean): number {
  const key = io.env['TRACERADAR_API_KEY']
  const safe = (s: string): string => mask(s, key && key.length >= 8 ? key : undefined)
  const err = e instanceof CliError ? e : new CliError('Внутренняя ошибка утилиты — сообщите нам: https://github.com/traceradar-ru/cli/issues', EXIT.fail, { type: 'internal' })
  if (json) {
    io.stderr.write(safe(toJson({ error: { ...err.info, message: err.message } })) + '\n')
  } else {
    const pal = palette(colored(io.stderr, io.env))
    const { fields, hint, error_id } = err.info
    const lines = [`${pal.red('Ошибка:')} ${cleanText(err.message)}`]
    if (err.info.code) lines[0] += pal.dim(` [${err.info.type}]`)
    for (const f of fields ?? []) lines.push(`  • ${clean(f.field)}: ${clean(f.message)}`)
    if (hint) lines.push(cleanText(hint))
    if (error_id) lines.push(`Номер ошибки для поддержки: ${clean(error_id)}`)
    io.stderr.write(safe(lines.join('\n')) + '\n')
  }
  if (debug && !(e instanceof CliError)) io.stderr.write(safe(cleanText((e as Error)?.stack ?? String(e))) + '\n')
  return err.exit
}
