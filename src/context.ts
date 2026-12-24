// Окружение команды: ввод-вывод, клиент API, вопросы пользователю.

import type { Readable, Writable } from 'node:stream'
import { Client } from './client.js'
import { credentials, mask, type Credentials, type Env, type Place } from './config.js'
import { CliError, EXIT, UsageError } from './errors.js'
import { clean, palette, toJson, type Palette } from './output.js'

export type Input = Readable & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown }
export type Output = Writable & { isTTY?: boolean }

export interface IO {
  stdin: Input
  stdout: Output
  stderr: Output
  env: Env
  home: string
  platform: string
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
}

const MAX_STDIN = 4 * 1024 * 1024

export class Context {
  readonly pal: Palette
  private cached: { client: Client; cred: Credentials } | undefined

  constructor(
    readonly io: IO,
    readonly json: boolean,
    readonly debug: boolean,
    readonly version: string,
  ) {
    this.pal = palette(!json && colored(io.stdout, io.env))
  }

  get place(): Place {
    return { env: this.io.env, home: this.io.home, platform: this.io.platform }
  }

  /** Результат: JSON — данные как есть, иначе — готовый текст. */
  out(data: unknown, text: () => string): void {
    this.io.stdout.write((this.json ? toJson(data) : text()) + '\n')
  }

  /** Пояснение — в stderr, чтобы не мешать данным. */
  note(s: string): void {
    this.io.stderr.write(mask(s, this.cached?.cred.key) + '\n')
  }

  warn(s: string): void {
    this.note(`Внимание: ${s}`)
  }

  get cred(): Credentials {
    return this.connect().cred
  }

  get api(): Client {
    return this.connect().client
  }

  private connect(): { client: Client; cred: Credentials } {
    if (!this.cached) {
      const cred = credentials(this.place, (s) => this.warn(s))
      this.cached = { cred, client: this.clientFor(cred.key, cred.apiUrl) }
    }
    return this.cached
  }

  clientFor(key: string, baseUrl: string): Client {
    return new Client({
      baseUrl,
      key,
      version: this.version,
      fetch: this.io.fetch,
      sleep: this.io.sleep,
      log: (l) => {
        if (this.debug) this.io.stderr.write(mask(`[debug] ${clean(l)}`, key) + '\n')
      },
    })
  }

  /** Весь stdin текстом. */
  async readStdin(): Promise<string> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const c of this.io.stdin) {
      const b = Buffer.from(c as Uint8Array)
      size += b.length
      if (size > MAX_STDIN) throw new UsageError('Слишком большой ввод')
      chunks.push(b)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  /** Удаление: --yes, иначе вопрос; без терминала — отказ. */
  async confirm(question: string, yes: boolean): Promise<void> {
    if (yes) return
    if (!this.io.stdin.isTTY || !this.io.stderr.isTTY)
      throw new UsageError('Удаление без терминала — только с флагом --yes')
    const answer = (await this.readLine(`${question} Восстановить будет нельзя. Удалить? [y/N] `, false)).trim().toLowerCase()
    if (!['y', 'yes', 'д', 'да'].includes(answer)) throw new CliError('Отменено', EXIT.fail, { type: 'cancelled' })
  }

  /** Строка с клавиатуры; hidden — без показа на экране (ключ). */
  readLine(prompt: string, hidden: boolean): Promise<string> {
    const { stdin, stderr } = this.io
    return new Promise((resolve, reject) => {
      let text = ''
      if (hidden) stdin.setRawMode?.(true) // до вопроса: вставленное сразу после него тоже не покажется
      stderr.write(prompt)
      const done = (end: () => void): void => {
        stdin.off('data', onData)
        stdin.off('end', onEnd)
        if (hidden) {
          stdin.setRawMode?.(false)
          stderr.write('\n')
        }
        stdin.pause()
        end()
      }
      const onEnd = (): void => done(() => resolve(text))
      const onData = (chunk: Buffer | string): void => {
        for (const ch of chunk.toString()) {
          if (ch === '\r' || ch === '\n' || ch === '\u0004') return done(() => resolve(text))
          if (ch === '\u0003') return done(() => reject(new CliError('Отменено', 130, { type: 'cancelled' })))
          if (ch === '\u007f' || ch === '\b') text = text.slice(0, -1)
          else text += ch
        }
      }
      stdin.on('data', onData)
      stdin.on('end', onEnd)
      stdin.resume()
    })
  }
}

export function colored(s: Output, env: Env): boolean {
  return s.isTTY === true && !env['NO_COLOR'] && env['TERM'] !== 'dumb'
}
