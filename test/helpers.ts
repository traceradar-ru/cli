import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import type { Env } from '../src/config.js'
import type { IO, Input, Output } from '../src/context.js'
import { main } from '../src/main.js'
import { KEY, Mock } from './mock.js'

export interface Result {
  code: number
  out: string
  err: string
  sleeps: number[]
}

export interface Options {
  env?: Env
  stdin?: string
  tty?: boolean
  home?: string
  fetch?: typeof fetch
}

export const tempDir = (): string => mkdtempSync(join(tmpdir(), 'traceradar-cli-'))

class Sink extends Writable {
  text = ''
  isTTY = false
  override _write(c: Buffer, _: string, done: () => void): void {
    this.text += c.toString('utf8')
    done()
  }
}

/** Запустить утилиту в этом процессе. */
export async function run(mock: Mock | undefined, argv: string[], o: Options = {}): Promise<Result> {
  const stdin = new PassThrough() as unknown as PassThrough & Input
  const stdout = new Sink()
  const stderr = new Sink()
  const raw: boolean[] = []
  if (o.tty) {
    stdin.isTTY = stdout.isTTY = stderr.isTTY = true
    stdin.setRawMode = (on: boolean): void => void raw.push(on)
    if (o.stdin !== undefined) stdin.write(o.stdin)
  } else stdin.end(o.stdin ?? '')
  const sleeps: number[] = []
  const io: IO = {
    stdin,
    stdout: stdout as Output,
    stderr: stderr as Output,
    env: { PATH: process.env['PATH'], ...(mock ? { TRACERADAR_API_KEY: KEY, TRACERADAR_API_URL: mock.url } : {}), ...o.env },
    home: o.home ?? '/nonexistent',
    platform: 'linux',
    fetch: o.fetch ?? fetch,
    sleep: async (ms) => void sleeps.push(ms),
  }
  const code = await main(argv, io)
  if (raw.length && raw.at(-1) !== false) throw new Error('терминал остался в «сыром» режиме')
  return { code, out: stdout.text, err: stderr.text, sleeps }
}
