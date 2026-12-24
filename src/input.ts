// Значения из файлов, stdin и окружения.

import { readFileSync, writeFileSync } from 'node:fs'
import type { Args } from './command.js'
import type { Context } from './context.js'
import { UsageError } from './errors.js'

export function readFile(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    throw new UsageError(code === 'ENOENT' ? `Нет файла ${path}` : `Не удалось прочитать ${path} (${code})`)
  }
}

/** Записать новый файл; существующий — только с force. */
export function writeFile(path: string, data: string | Buffer, force: boolean): void {
  try {
    writeFileSync(path, data, { flag: force ? 'w' : 'wx' })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    throw new UsageError(code === 'EEXIST' ? `Файл ${path} уже есть — добавьте --force, чтобы заменить` : `Не удалось записать ${path} (${code})`)
  }
}

export function readJson(text: string, what: string): any {
  try {
    return JSON.parse(text.replace(/^\ufeff/, ''))
  } catch (e) {
    // Текст ошибки содержит кусок файла, а там может быть секрет — показываем только место
    const at = /line \d+ column \d+/.exec((e as Error).message)?.[0]?.replace('line', 'строка').replace(' column', ', столбец')
    throw new UsageError(`${what} — не JSON${at ? ` (${at})` : ''}`)
  }
}

export const source = (ctx: Context, path: string): Promise<string> =>
  path === '-' ? ctx.readStdin() : Promise.resolve(readFile(path))

/** Текст аргументом или из --file (— «-» — stdin). */
export async function textArg(ctx: Context, a: Args, value: string | undefined, what: string): Promise<string> {
  const file = a.str('file')
  if (value !== undefined && file !== undefined) throw new UsageError(`${what}: задайте текст или --file, не вместе`)
  const text = value ?? (file === undefined ? undefined : await source(ctx, file))
  if (text === undefined) throw new UsageError(`${what}: нужен текст или --file`)
  if (!text.trim()) throw new UsageError(`${what}: пустой текст`)
  return text.replace(/\r\n/g, '\n').trimEnd()
}

/** «30s», «5m», «2h», «1d», «1h30m» или число секунд. */
export function seconds(v: string, flag: string): number {
  if (/^\d+$/.test(v)) return Number(v)
  const m = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(v)
  if (!m || !v) throw new UsageError(`--${flag}: секунды или 30s, 5m, 2h, 1h30m`)
  const [d, h, min, s] = m.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number]
  return d * 86400 + h * 3600 + min * 60 + s
}

/** Время ISO 8601 с часовым поясом или now → UTC. */
export function moment(v: string, flag: string): string {
  const iso = (d: Date): string => d.toISOString().replace(/\.\d+Z$/, 'Z')
  if (v === 'now') return iso(new Date())
  const d = new Date(v)
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(v) || Number.isNaN(d.getTime()))
    throw new UsageError(`--${flag}: время с часовым поясом, например 2026-12-20T03:00+03:00, или now`)
  return iso(d)
}
