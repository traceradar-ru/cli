import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, beforeEach, before, test } from 'node:test'
import { guessType } from '../src/commands/servers.js'
import { run, tempDir } from './helpers.js'
import { Mock, error, spec } from './mock.js'

const mock = new Mock()
const dir = tempDir()
before(() => mock.start())
after(async () => {
  await mock.stop()
  rmSync(dir, { recursive: true })
})

const example = spec.paths['/servers'].get.responses['200'].content['application/json'].example.servers[0]
const ID = (n: number): string => `01a23f10-7c2d-7a4b-8e1f-00000000000${n}`
const last = (): any => mock.seen.at(-1)
beforeEach(() => {
  mock.overrides = {}
  mock.violations.length = 0
  mock.servers = [
    { ...structuredClone(example), id: ID(1), name: 'Сайт' },
    { ...structuredClone(example), id: ID(2), name: 'API', paused: true, status: 'paused' },
    { ...structuredClone(example), id: ID(3), name: 'Кабинет' },
  ]
})

test('вид по адресу', () => {
  assert.equal(guessType('https://a.ru'), 'http')
  assert.equal(guessType('203.0.113.1'), 'ping')
  assert.equal(guessType('2001:db8::1'), 'ping')
  assert.throws(() => guessType('example.ru'), /--type/)
})

test('add: регионы как у первого сервера, понятные отказы до запроса', async () => {
  const r = await run(mock, ['servers', 'add', 'https://shop.example.ru/x'])
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(last().body.regions, example.regions)
  assert.equal(last().body.name, 'shop.example.ru')
  assert.match(r.err, /Регионы — как у сервера «Сайт»/)

  const n = mock.seen.length
  for (const argv of [
    ['https://a.ru', '--port', '80'],
    ['a.ru', '--type', 'tcp'],
    ['https://a.ru', '--timeout', '60', '--interval', '30'],
    ['https://a.ru', '--header', 'Authorization: x'],
    ['https://a.ru', '--auth-type', 'bearer'],
    ['https://a.ru', '--auth-type', 'bearer', '--auth-password-env', 'NO_SUCH'],
    ['https://a.ru', '--header', 'X-Key: $TRACERADAR_API_KEY'],
    ['https://a.ru', '--body', 'x'],
    ['--type', 'heartbeat', '--name', 'x'],
    ['https://u:p@a.ru'],
  ]) {
    const bad = await run(mock, ['servers', 'add', ...argv, ...(argv.includes('heartbeat') ? [] : ['--region', ID(1)])])
    assert.equal(bad.code, 2, argv.join(' '))
  }
  assert.equal(mock.seen.length, n)
})

test('add --dry-run не добавляет и прячет секреты', async () => {
  const r = await run(mock, ['servers', 'add', 'https://a.ru', '--header', 'X-Key: $K', '--auth-type', 'bearer', '--auth-password-env', 'P', '--dry-run', '--json'], {
    env: { K: 'секрет-1', P: 'secret-2' },
  })
  assert.equal(r.code, 0, r.err)
  assert.doesNotMatch(r.out, /секрет|secret-2/)
  assert.equal(last().op, 'GET /servers')
})

test('update: читает сервер, меняет только указанное, шлёт все поля и version', async () => {
  const server = mock.servers![0]!
  Object.assign(server, { auth_type: 'basic', auth_user: 'u', auth_password_set: true, ext: { screenshot: true, ssl_days: [14] }, new_field_from_future: undefined })
  const r = await run(mock, ['servers', 'update', ID(1), '--interval', '5m', '--ext', 'redirect_domain=true'])
  assert.equal(r.code, 0, r.err)
  const b = last().body
  assert.equal(b.interval, 300)
  assert.equal(b.version, 3)
  assert.equal(b.auth_enabled, true)
  assert.equal('auth_password' in b, false)
  assert.deepEqual(b.ext, { screenshot: true, ssl_days: [14], redirect_domain: true })
  for (const k of ['name', 'type', 'target', 'method', 'regions', 'alert_mode', 'timeout', 'ssl_check', 'domain_check', 'success_codes', 'confirm_delay', 'follow_redirects']) assert.deepEqual(b[k], server[k], k)
  assert.equal('status' in b || 'id' in b, false)

  const n = mock.seen.length
  assert.match((await run(mock, ['servers', 'update', ID(1), '--interval', '300'])).out, /Менять нечего/)
  assert.match((await run(mock, ['servers', 'update', ID(1), '--interval', '60', '--dry-run'])).out, /interval: 300 → 60/)
  assert.equal(mock.seen.slice(n).every((s) => s.method === 'GET'), true)
  assert.deepEqual(mock.violations, [])
})

test('update: конфликт версий — ошибка с подсказкой', async () => {
  mock.overrides['PUT /servers/{server}'] = () => error(409, 'server_changed')
  const r = await run(mock, ['servers', 'update', ID(1), '--interval', '5m'])
  assert.equal(r.code, 1)
  assert.match(r.err, /повторите команду/)
})

test('update --keyword меняет правило, а не остаётся незамеченным', async () => {
  Object.assign(mock.servers![0]!, { type: 'keyword', keyword: 'Старый', ext: { rules: [{ text: 'Старый', absent: false, regex: false, case_sensitive: true }] } })
  const r = await run(mock, ['servers', 'update', ID(1), '--keyword', 'Новый'])
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(last().body.ext.rules, [{ text: 'Новый', absent: false, regex: false, case_sensitive: true }])
})

test('пауза на время деплоя: возобновляется только поставленное на паузу', async () => {
  const p = await run(mock, ['servers', 'pause', '--all', '--json'])
  assert.equal(p.code, 0, p.err)
  const data = JSON.parse(p.out)
  assert.deepEqual(data.paused.map((s: any) => s.id), [ID(1), ID(3)])
  assert.deepEqual(data.already_paused.map((s: any) => s.id), [ID(2)])
  const file = join(dir, 'paused.json')
  writeFileSync(file, p.out)
  const r = await run(mock, ['servers', 'resume', '--from', file])
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(mock.servers!.map((s) => s['paused']), [false, true, false])
})

test('пауза: ошибка одного не останавливает остальные; потерянный ответ попадает в файл', async () => {
  mock.overrides['PUT /servers/{server}/paused'] = (s) => (s.path.includes(ID(1)) ? error(500, 'internal_server_error') : undefined)
  const r = await run(mock, ['servers', 'pause', '--all', '--json'])
  assert.equal(r.code, 1)
  const data = JSON.parse(r.out)
  assert.deepEqual(data.paused.map((s: any) => [s.id, s.unconfirmed]), [[ID(1), true], [ID(3), undefined]])
  assert.equal(data.failed.length, 1)
  assert.equal(data.failed[0].error.type, 'internal_server_error')
})

test('пауза: чужой ID, пустой выбор и плохой файл — ошибка до изменений', async () => {
  const n = mock.seen.filter((s) => s.method !== 'GET').length
  assert.equal((await run(mock, ['servers', 'pause', ID(1), ID(9)])).code, 2)
  assert.equal((await run(mock, ['servers', 'pause'])).code, 2)
  assert.equal((await run(mock, ['servers', 'pause', ID(1), '--all'])).code, 2)
  assert.equal((await run(mock, ['servers', 'resume', '--from', '-'], { stdin: '{"servers":[]}' })).code, 2)
  assert.equal(mock.seen.filter((s) => s.method !== 'GET').length, n)
})
