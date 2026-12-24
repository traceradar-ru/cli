import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { configPath } from '../src/config.js'
import { run, tempDir } from './helpers.js'
import { KEY, Mock } from './mock.js'

const mock = new Mock()
const home = tempDir()
before(() => mock.start())
after(async () => {
  await mock.stop()
  rmSync(home, { recursive: true })
})
const file = join(home, '.config/traceradar/config.json')
const env = { TRACERADAR_API_KEY: undefined }

test('login: из stdin, файл 0600, whoami, logout', async () => {
  const bad = await run(mock, ['login'], { home, env, stdin: 'traceradar_WrongWrongWrong\n' })
  assert.equal(bad.code, 3)
  assert.equal(existsSync(file), false)

  const r = await run(mock, ['login'], { home, env, stdin: `${KEY}\n` })
  assert.equal(r.code, 0, r.err)
  assert.doesNotMatch(r.out + r.err, new RegExp(KEY))
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(join(home, '.config/traceradar')).mode & 0o777, 0o700)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).api_key, KEY)
  assert.match((await run(mock, ['whoami'], { home, env })).out, /servers\.read/)

  chmodSync(file, 0o644)
  assert.match((await run(mock, ['whoami'], { home, env })).err, /chmod 600/)

  // Сохранённый ключ не уходит на другой адрес
  const other = await run(mock, ['whoami'], { home, env: { ...env, TRACERADAR_API_URL: 'https://evil.example.ru/v1' } })
  assert.equal(other.code, 3)
  assert.match(other.err, /сохранён для/)

  assert.equal((await run(mock, ['logout'], { home, env })).code, 0)
  assert.equal(existsSync(file), false)
  assert.equal((await run(mock, ['whoami'], { home, env })).code, 3)
})

test('login в терминале: ввод скрыт, Backspace и Ctrl-C работают', async () => {
  const r = await run(mock, ['login'], { home, env, tty: true, stdin: `${KEY}X\u007f\r` })
  assert.equal(r.code, 0, r.err)
  assert.doesNotMatch(r.err, new RegExp(KEY.slice(0, 20)))
  assert.equal((await run(mock, ['login'], { home, env, tty: true, stdin: 'trace\u0003' })).code, 130)
})

test('путь к файлу', () => {
  const p = (platform: string, e: Record<string, string>): string => configPath({ platform, home: '/home/u', env: e })
  assert.equal(p('linux', {}), '/home/u/.config/traceradar/config.json')
  assert.equal(p('linux', { XDG_CONFIG_HOME: '/x' }), '/x/traceradar/config.json')
  assert.equal(p('linux', { XDG_CONFIG_HOME: 'rel' }), '/home/u/.config/traceradar/config.json')
  assert.match(p('win32', { APPDATA: '/AppData' }), /^\/AppData.traceradar.config\.json$/)
})
