import assert from 'node:assert/strict'
import { after, afterEach, before, test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { apiPath } from '../src/commands/auth.js'
import { apiUrl, mask } from '../src/config.js'
import { run } from './helpers.js'
import { KEY, Mock, error } from './mock.js'

const mock = new Mock()
before(() => mock.start())
after(() => mock.stop())
afterEach(() => {
  mock.overrides = {}
})
const A = '01a236b8-2c4d-7e5f-8a9b-0c1d2e3f4a5b'

test('коды выхода: ключ — 3, API — 1, аргументы — 2', async () => {
  assert.equal((await run(mock, ['whoami'], { env: { TRACERADAR_API_KEY: undefined } })).code, 3)
  assert.equal((await run(mock, ['whoami'], { env: { TRACERADAR_API_KEY: 'мусор' } })).code, 3)
  const wrong = await run(mock, ['whoami'], { env: { TRACERADAR_API_KEY: KEY.replace('Test', 'Rest') } })
  assert.equal(wrong.code, 3)
  assert.match(wrong.err, /Ключ API не подходит/)
  mock.overrides['GET /servers'] = () => error(403, 'api_key_scope_missing', { details: { scope: 'servers.read' } })
  const scope = await run(mock, ['servers', 'list'])
  assert.equal(scope.code, 3)
  assert.match(scope.err, /servers\.read/)
  mock.overrides['GET /servers'] = () => error(403, 'plan_feature_unavailable')
  assert.equal((await run(mock, ['servers', 'list'])).code, 1)
  assert.equal((await run(mock, ['servers', 'get', 'не-uuid'])).code, 2)
  assert.equal((await run(mock, ['servers', 'lst'])).code, 2)
  assert.equal((await run(mock, ['servers'])).code, 2)
  assert.equal((await run(mock, ['servers', '--help'])).code, 0)
})

test('--json: ошибка — JSON в stderr, stdout пуст; поля ошибки сохранены', async () => {
  mock.overrides['GET /servers'] = () => error(422, 'unprocessable_entity', { fields: [{ field: 'name', message: 'Заполните поле' }] })
  const r = await run(mock, ['servers', 'list', '--json'])
  assert.equal(r.out, '')
  const e = JSON.parse(r.err).error
  assert.equal(e.type, 'unprocessable_entity')
  assert.equal(e.code, 422)
  assert.deepEqual(e.fields, [{ field: 'name', message: 'Заполните поле' }])
  assert.equal(JSON.parse((await run(mock, ['servers', 'get', 'x', '--json'])).err).error.type, 'usage')
})

test('429: ждёт Retry-After, не больше двух повторов и не дольше 60 с', async () => {
  mock.overrides['POST /incidents/{incident}/comments'] = (_, n) => (n === 1 ? { ...error(429, 'rate_limit_exceeded'), headers: { 'Retry-After': '7' } } : undefined)
  const ok = await run(mock, ['incidents', 'comment', A, 'текст'])
  assert.equal(ok.code, 0, ok.err)
  assert.deepEqual(ok.sleeps, [7000])
  mock.overrides['GET /servers'] = () => ({ ...error(429, 'rate_limit_exceeded'), headers: { 'Retry-After': '5' } })
  const twice = await run(mock, ['servers', 'list'])
  assert.deepEqual([twice.code, twice.sleeps], [1, [5000, 5000]])
  mock.overrides['GET /servers'] = () => ({ ...error(429, 'rate_limit_exceeded'), headers: { 'Retry-After': '900' } })
  const long = await run(mock, ['servers', 'list'])
  assert.deepEqual([long.code, long.sleeps], [1, []])
  assert.match(long.err, /через 900 с/)
})

test('5xx и обрыв связи: повтор только у GET', async () => {
  let n = 0
  mock.overrides['GET /servers'] = () => (++n < 3 ? error(502, 'bad_gateway') : undefined)
  assert.equal((await run(mock, ['servers', 'list'])).code, 0)
  assert.equal(n, 3)
  let posts = 0
  mock.overrides['POST /incidents/{incident}/comments'] = () => (posts++, error(500, 'internal_server_error', { error_id: 'e-17' }))
  const r = await run(mock, ['incidents', 'comment', A, 'текст'])
  assert.deepEqual([r.code, posts], [1, 1])
  assert.match(r.err, /e-17/)

  let calls = 0
  const broken = (async () => {
    calls++
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } })
  }) as unknown as typeof fetch
  await run(mock, ['servers', 'list'], { fetch: broken })
  assert.equal(calls, 3)
  calls = 0
  const post = await run(mock, ['incidents', 'comment', A, 'текст'], { fetch: broken })
  assert.equal(calls, 1)
  assert.match(post.err, /могло выполниться/)
})

test('ключ не уходит по перенаправлению', async () => {
  let leaked = false
  const other = createServer((_, res) => {
    leaked = true
    res.end('{}')
  })
  await new Promise<void>((ok) => other.listen(0, '127.0.0.1', ok))
  mock.overrides['GET /servers'] = () => ({ status: 307, headers: { Location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/` } })
  const r = await run(mock, ['servers', 'list'])
  other.close()
  assert.deepEqual([r.code, leaked], [1, false])
  assert.match(r.err, /перенаправлением/)
})

test('ключ не печатается: --debug, лишний аргумент, неизвестный флаг', async () => {
  for (const argv of [
    ['servers', 'list', '--debug'],
    ['login', KEY],
    ['whoami', `--api-key=${KEY}`],
    ['servers', 'get', KEY],
    [KEY],
    ['api', 'GET', `/servers?key=${KEY}`, '--debug'],
  ]) {
    const r = await run(mock, argv)
    assert.doesNotMatch(r.out + r.err, new RegExp(KEY), argv.join(' '))
  }
  assert.match((await run(mock, ['servers', 'list', '--debug'])).err, /GET \/servers → 200/)
  mock.violations.length = 0
  assert.equal(mask(`Bearer ${KEY}!`), 'Bearer traceradar_•••!')
})

test('адрес API: только https или localhost', () => {
  assert.equal(apiUrl('https://api.example.ru/v1/'), 'https://api.example.ru/v1')
  assert.equal(apiUrl('http://localhost:8080/v1'), 'http://localhost:8080/v1')
  for (const bad of ['http://api.traceradar.ru/v1', 'http://localhost.evil.ru', 'https://u:p@x.ru', 'ftp://x.ru', 'x', 'https://x.ru/?a=1']) assert.throws(() => apiUrl(bad), bad)
})

test('api: путь не выходит за пределы API', async () => {
  const base = 'https://api.traceradar.ru/api/external/v1'
  assert.equal(apiPath('/servers?x=1', base), '/servers?x=1')
  assert.equal(apiPath('servers', base), '/servers')
  for (const bad of ['https://evil.ru/', '//evil.ru/x', '/../../v1/user', '/%2e%2e/%2e%2e/x', '/..%2fuser', '@evil.ru\\x', '/a#b']) assert.throws(() => apiPath(bad, base), bad)
  const r = await run(mock, ['api', 'put', `/servers/${A}/paused`, '--data', '{"paused":true}'])
  assert.equal(r.code, 0, r.err)
  assert.equal(JSON.parse(r.out).paused, true)
  const stdin = await run(mock, ['api', 'PUT', `/servers/${A}/paused`, '-d', '-'], { stdin: '{"paused":false}' })
  assert.equal(stdin.code, 0, stdin.err)
  assert.equal((await run(mock, ['api', 'DELETE', `/servers/${A}`])).code, 2)
  assert.equal((await run(mock, ['api', 'DELETE', `/servers/${A}`, '--yes'])).code, 0)
  assert.equal((await run(mock, ['api', 'POST', '/webhooks', '--data', '{секрет'])).err.includes('секрет'), false)
})

test('удаление: без терминала — отказ, в терминале — вопрос', async () => {
  const count = (): number => mock.seen.filter((s) => s.method === 'DELETE').length
  const before = count()
  assert.equal((await run(mock, ['servers', 'delete', A])).code, 2)
  const no = await run(mock, ['servers', 'delete', A], { tty: true, stdin: 'n\n' })
  assert.equal(no.code, 1)
  assert.match(no.err, /Ночной бэкап базы/)
  assert.equal(count(), before)
  assert.equal((await run(mock, ['servers', 'delete', A], { tty: true, stdin: 'да\n' })).code, 0)
  assert.equal(count(), before + 1)
})
