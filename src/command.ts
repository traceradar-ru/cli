// Описание команд и разбор аргументов. Из одного дерева строятся разбор, справка и автодополнение.

import { parseArgs, type ParseArgsConfig } from 'node:util'
import type { Context } from './context.js'
import { UsageError } from './errors.js'
import { clean } from './output.js'

export interface Option {
  desc: string
  /** Есть value — у флага есть значение; нет — это переключатель. */
  value?: string
  short?: string
  many?: boolean
  /** Переключатель с парой --no-… */
  negatable?: boolean
  choices?: readonly string[]
}

export interface Command {
  name: string
  summary: string
  /** Позиционные аргументы: «<id>», «[id…]» — как показываются в справке. */
  args?: string[]
  options?: Record<string, Option>
  /** После «--» идёт чужая команда. */
  rest?: string
  details?: string
  examples?: string[]
  hidden?: boolean
  commands?: Command[]
  run?: (ctx: Context, a: Args) => Promise<number | void>
}

export const GLOBAL: Record<string, Option> = {
  json: { desc: 'чистый JSON в stdout, ошибки — JSON в stderr' },
  debug: { desc: 'показать запросы к API (без ключа)' },
  help: { desc: 'справка', short: 'h' },
}

export const YES: Record<string, Option> = { yes: { desc: 'удалить без вопроса', short: 'y' } }
export const PAGING: Record<string, Option> = {
  page: { desc: 'номер страницы', value: 'N' },
  'per-page': { desc: 'записей на странице, до 100', value: 'N' },
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function uuid(v: string, what = 'ID'): string {
  if (!UUID.test(v)) throw new UsageError(`${what} — UUID вида 01a23f10-7c2d-7a4b-8e1f-3b5c6d7e8f90, а не «${clean(v).slice(0, 60)}»`)
  return v.toLowerCase()
}

/** Разобранные аргументы. */
export class Args {
  constructor(
    readonly positionals: string[],
    private readonly values: Record<string, unknown>,
    readonly rest: string[] = [],
  ) {}

  pos(i: number): string {
    const v = this.positionals[i]
    if (v === undefined) throw new Error(`нет аргумента ${i}`)
    return v
  }
  id(i: number, what?: string): string {
    return uuid(this.pos(i), what)
  }
  has(name: string): boolean {
    return this.values[name] !== undefined || this.values[`no-${name}`] !== undefined
  }
  str(name: string): string | undefined {
    return this.values[name] as string | undefined
  }
  need(name: string): string {
    const v = this.str(name)
    if (v === undefined) throw new UsageError(`Нужен флаг --${name}`)
    return v
  }
  list(name: string): string[] | undefined {
    return this.values[name] as string[] | undefined
  }
  /** Список, где значения можно писать и через запятую. */
  csv(name: string): string[] | undefined {
    return this.list(name)
      ?.flatMap((v) => v.split(','))
      .map((v) => v.trim())
      .filter(Boolean)
  }
  flag(name: string): boolean {
    return this.values[name] === true
  }
  /** --x → true, --no-x → false, не задан → undefined. */
  tri(name: string): boolean | undefined {
    const on = this.values[name] === true
    const off = this.values[`no-${name}`] === true
    if (on && off) throw new UsageError(`--${name} и --no-${name} вместе не задаются`)
    return on ? true : off ? false : undefined
  }
  int(name: string, min: number, max: number): number | undefined {
    const v = this.str(name)
    if (v === undefined) return undefined
    const n = Number(v)
    if (!/^\d+$/.test(v) || n < min || n > max) throw new UsageError(`--${name} — целое число от ${min} до ${max}`)
    return n
  }
}

export interface Parsed {
  path: string[]
  command: Command
  args: Args
  json: boolean
  debug: boolean
  help: boolean
}

/** Найти команду по первым словам; флаги до имени команды (--json servers list) пропускаются. */
export function parse(root: Command, argv: string[]): Parsed {
  const cut = argv.indexOf('--')
  const own = cut < 0 ? argv : argv.slice(0, cut)
  const after = cut < 0 ? [] : argv.slice(cut + 1)

  let command = root
  const path: string[] = []
  const left: string[] = []
  let i = 0
  for (; i < own.length && command.commands; i++) {
    const word = own[i] as string
    if (word.startsWith('-')) {
      left.push(word)
      continue
    }
    const next: Command | undefined = command.commands.find((c) => c.name === word)
    if (!next) {
      const near = command.commands.filter((c) => !c.hidden && distance(c.name, word) <= 2).map((c) => c.name)
      throw new UsageError(
        `Нет команды «${clean([...path, word].join(' ')).slice(0, 60)}»${near.length ? ` — возможно, ${near.join(' или ')}` : ''}`,
        `Список команд: ${['traceradar', ...path, '--help'].join(' ')}`,
      )
    }
    command = next
    path.push(word)
  }
  left.push(...own.slice(i))

  const options = { ...GLOBAL, ...command.options }
  const spec: NonNullable<ParseArgsConfig['options']> = {}
  for (const [name, o] of Object.entries(options)) {
    spec[name] = { type: o.value ? 'string' : 'boolean', ...(o.short ? { short: o.short } : {}), ...(o.many ? { multiple: true } : {}) }
    if (o.negatable) spec[`no-${name}`] = { type: 'boolean' }
  }
  let values: Record<string, unknown>
  let positionals: string[]
  try {
    const r = parseArgs({ args: left, options: spec, allowPositionals: true, strict: true })
    values = r.values
    positionals = r.positionals
  } catch (e) {
    throw badArgs(e as Error & { code?: string }, left, options, path)
  }

  const help = values['help'] === true
  const json = values['json'] === true
  if (!help && command.run) {
    for (const [name, o] of Object.entries(command.options ?? {}))
      if (o.choices && values[name] !== undefined)
        for (const v of [values[name]].flat() as string[])
          if (!o.choices.includes(v)) throw new UsageError(`--${name}: допустимо ${o.choices.join(', ')}`, hint(path))
    checkCount(command, positionals, path)
    if (command.rest && !after.length) throw new UsageError(`После «--» нужна команда`, hint(path))
    if (!command.rest && after.length) positionals.push(...after)
    if (!command.rest && after.length) checkCount(command, positionals, path)
  }
  return { path, command, args: new Args(positionals, values, after), json, debug: values['debug'] === true, help }
}

const hint = (path: string[]): string => `Справка: ${['traceradar', ...path, '--help'].join(' ')}`

function checkCount(c: Command, got: string[], path: string[]): void {
  const args = c.args ?? []
  const min = args.filter((a) => a.startsWith('<')).length
  const max = args.some((a) => a.includes('…')) ? Infinity : args.length
  if (got.length < min) throw new UsageError(`Не хватает аргумента ${args[got.length] ?? args[0]}`, hint(path))
  // Сам лишний аргумент не печатаем: вдруг это ключ
  if (got.length > max) throw new UsageError('Лишний аргумент', hint(path))
}

function badArgs(e: Error & { code?: string }, args: string[], options: Record<string, Option>, path: string[]): UsageError {
  const name = (a: string): string => (a.split('=')[0] as string).replace(/^--?/, '')
  if (e.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const known = new Set(Object.entries(options).flatMap(([n, o]) => [n, ...(o.short ? [o.short] : []), ...(o.negatable ? [`no-${n}`] : [])]))
    const bad = args.find((a) => a.startsWith('-') && a !== '-' && !known.has(name(a)))
    const secret = bad && /key|token|secret/i.test(name(bad))
    return new UsageError(
      `Нет флага ${bad ? clean(bad.split('=')[0]).slice(0, 40) : ''}${secret ? ': ключ не передаётся аргументом — traceradar login или TRACERADAR_API_KEY' : ''}`,
      hint(path),
    )
  }
  if (e.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    const m = /--([\w-]+)/.exec(e.message)
    const o = m?.[1] ? options[m[1]] : undefined
    return new UsageError(
      o?.value ? `Флагу --${m?.[1]} нужно значение (начинается с «-» — пишите --${m?.[1]}=…)` : `Флаг --${m?.[1] ?? ''} — без значения`,
      hint(path),
    )
  }
  return new UsageError('Не удалось разобрать аргументы', hint(path))
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length] ?? 0
}

/** Справка команды. */
export function helpText(c: Command, path: string[]): string {
  const name = ['traceradar', ...path].join(' ')
  const out: string[] = [c.summary, '']
  const pad = (rows: [string, string][]): string[] => {
    const w = Math.min(34, Math.max(...rows.map(([a]) => a.length)))
    return rows.map(([a, b]) => (a.length > w ? `  ${a}\n  ${' '.repeat(w)}  ${b}` : `  ${a.padEnd(w)}  ${b}`))
  }
  if (c.commands) {
    out.push(`Использование: ${name} <команда> [флаги]`, '', 'Команды:')
    out.push(...pad(c.commands.filter((x) => !x.hidden).map((x) => [x.name, x.summary])))
  } else {
    out.push(`Использование: ${[name, ...(c.args ?? []), '[флаги]', ...(c.rest ? ['--', c.rest] : [])].join(' ')}`)
  }
  if (c.details) out.push('', c.details)
  const rows = (o: Record<string, Option>): [string, string][] =>
    Object.entries(o).map(([n, x]) => [
      `${x.short ? `-${x.short}, ` : ''}--${x.negatable ? '[no-]' : ''}${n}${x.value ? ` <${x.value}>` : ''}`,
      x.desc + (x.choices ? `: ${x.choices.join(', ')}` : '') + (x.many ? ' (можно повторять)' : ''),
    ])
  if (c.options && Object.keys(c.options).length) out.push('', 'Флаги:', ...pad(rows(c.options)))
  out.push('', 'Общие флаги:', ...pad(rows(GLOBAL)))
  if (c.examples) out.push('', 'Примеры:', ...c.examples.map((e) => `  ${e}`))
  if (c.commands) out.push('', `Подробнее о команде: ${name} <команда> --help`)
  return out.join('\n')
}
