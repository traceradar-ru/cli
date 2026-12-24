import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { after, before, beforeEach, test } from 'node:test'
import { signalUrl } from '../src/commands/heartbeat.js'
import { run } from './helpers.js'
import { Mock, TOKEN } from './mock.js'

const mock = new Mock()
let url = ''
before(async () => {
  await mock.start()
  url = `${mock.origin}/p/${TOKEN}`
})
after(() => mock.stop())
beforeEach(() => {
  mock.signals.length = 0
  mock.signalStatus = 204
})
const hb = (...argv: string[]) => run(undefined, ['heartbeat', ...argv]) // без ключа API
const sent = (): string[] => mock.signals.map((s) => `${s.method} ${s.path.replace(`/p/${TOKEN}`, '')}`)
const node = (code: string): string[] => ['--', process.execPath, '-e', code]

test('адрес: токен или https-адрес сервиса, чужие хосты — нет', () => {
  assert.equal(signalUrl(TOKEN), `https://hb.traceradar.ru/p/${TOKEN}`)
  assert.equal(signalUrl(`https://hb.traceradar.ru/p/${TOKEN}/`), `https://hb.traceradar.ru/p/${TOKEN}`)
  for (const bad of ['', 'abc', TOKEN.toUpperCase(), `http://hb.traceradar.ru/p/${TOKEN}`, `https://evil.ru/p/${TOKEN}`, `https://hb.traceradar.ru/p/${TOKEN}/fail`, `https://hb.traceradar.ru/p/${TOKEN}?x=1`])
    assert.throws(() => signalUrl(bad), bad)
})

test('ping, start, fail, код и текст', async () => {
  for (const argv of [['ping', url], ['start', url], ['fail', url, '-m', 'нет места'], ['ping', url, '--code', '3']]) assert.equal((await hb(...argv)).code, 0)
  assert.deepEqual(sent(), ['GET ', 'GET /start', 'POST /fail', 'GET /3'])
  assert.equal(mock.signals[2]?.body, 'нет места')
  assert.equal((await run(undefined, ['heartbeat', 'ping'], { env: { TRACERADAR_HEARTBEAT: url } })).code, 0)
  assert.equal((await hb('ping')).code, 2)
})

test('ошибки: 404 — сразу, 5xx — с повторами; адрес не печатается', async () => {
  mock.signalStatus = 404
  const r = await hb('ping', url, '--debug')
  assert.deepEqual([r.code, mock.signals.length], [1, 1])
  assert.doesNotMatch(r.out + r.err, new RegExp(TOKEN))
  mock.signalStatus = 503
  assert.equal((await hb('ping', url)).code, 1)
  assert.equal(mock.signals.length, 4)
})

test('run: возвращает и отправляет код команды', async () => {
  assert.equal((await hb('run', url, ...node('process.exit(0)'))).code, 0)
  assert.equal((await hb('run', url, ...node('process.exit(7)'))).code, 7)
  assert.deepEqual(sent(), ['GET /start', 'GET /0', 'GET /start', 'GET /7'])
  const none = await hb('run', url, '--', 'no-such-command-xyz')
  assert.equal(none.code, 127)
  assert.equal(sent().at(-1), 'GET /127')
  assert.equal((await hb('run', url)).code, 2)
})

test('run: аргументы доходят как есть, без shell', async () => {
  const r = await hb('run', url, '--log', '--', process.execPath, '-e', 'console.log(process.argv.slice(1).join("|"))', '--', '$(id)', '; ls', '--json')
  assert.equal(r.code, 0)
  assert.equal(r.out, '$(id)|; ls|--json\n')
  assert.equal(mock.signals[1]?.method, 'POST')
  assert.equal(mock.signals[1]?.body, '$(id)|; ls|--json\n')
})

test('run: мониторинг не отвечает — команда всё равно выполнена', async () => {
  mock.signalStatus = 500
  const r = await hb('run', url, ...node('process.exit(4)'))
  assert.equal(r.code, 4)
  assert.match(r.err, /Сигнал не принят/)
})

test('run: команда убита сигналом — код 128+N', { skip: process.platform === 'win32' }, async () => {
  assert.equal((await hb('run', url, ...node('process.kill(process.pid, "SIGKILL"); setTimeout(() => {}, 9e3)'))).code, 137)
  assert.equal(sent().at(-1), 'GET /137')
  assert.equal(spawnSync('true').status, 0)
})
