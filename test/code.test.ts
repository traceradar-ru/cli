import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { resolveRef } from '../src/plan.js'
import { run, tempDir, type Options, type Result } from './helpers.js'
import { Mock, error, spec } from './mock.js'

const mock = new Mock()
const dir = tempDir()
const file = join(dir, 'traceradar.json')
before(() => mock.start())
after(async () => {
  await mock.stop()
  rmSync(dir, { recursive: true })
})
const PROJECT = '01a236a3-5ff4-7e74-958e-7010eb613193'
const site = spec.paths['/servers'].get.responses['200'].content['application/json'].example.servers[0]
const backup = spec.paths['/servers/{server}'].get.responses['200'].content['application/json'].example
const REGIONS = site.regions
const write = (servers: unknown[], extra = {}): void => writeFileSync(file, JSON.stringify({ servers, ...extra }))
const cli = (argv: string[], o?: Options): Promise<Result> => run(mock, [...argv, '-f', file], o)
const writes = (): any[] => mock.seen.filter((s) => s.method !== 'GET')

beforeEach(() => {
  mock.overrides = {}
  mock.seen.length = 0
  mock.violations.length = 0
  mock.servers = [structuredClone(site), structuredClone(backup)]
})

test('export → diff: разницы нет, секреты — ссылками', async () => {
  Object.assign(mock.servers![0]!, {
    auth_type: 'bearer',
    auth_password_set: true,
    headers: [{ name: 'X-Token', value: 'очень-секретно' }, { name: 'Accept', value: '$x' }],
    ext: { rules: [], ssl_days: [14, 3], screenshot: true, ping_packets: 0, ip_version: '' },
  })
  const r = await run(mock, ['export', '-o', file, '--force'])
  assert.equal(r.code, 0, r.err)
  const text = readFileSync(file, 'utf8')
  assert.doesNotMatch(text, /очень-секретно|heartbeat_url|9f3c1a7e/)
  const data = JSON.parse(text)
  assert.equal(data.project_id, PROJECT)
  assert.deepEqual(data.servers[0].headers, [{ name: 'X-Token', value: '$SAYT_MAGAZINA_X_TOKEN' }, { name: 'Accept', value: '$$x' }])
  assert.deepEqual(data.servers[0].ext, { screenshot: true, ssl_days: [14, 3] })
  assert.equal('interval' in data.servers[1], false)
  assert.match(r.err, /SAYT_MAGAZINA_TOKEN/)
  assert.equal((await run(mock, ['export', '-o', file])).code, 2) // без --force не затирает

  const missing = await cli(['diff'])
  assert.equal(missing.code, 2)
  assert.match(missing.err, /переменная SAYT_MAGAZINA_X_TOKEN не задана/)
  const env = { SAYT_MAGAZINA_X_TOKEN: 'очень-секретно', SAYT_MAGAZINA_TOKEN: 't' }
  mock.overrides['GET /key'] = () => ({ status: 200, body: { project_id: PROJECT } })
  const d = await cli(['diff', '--json'], { env })
  assert.equal(d.code, 0, d.err)
  assert.deepEqual(JSON.parse(d.out), { create: [], update: [], unchanged: 2, not_in_file: [] })

  // Сменили секрет: видно, что изменится, но не значение
  const changed = await cli(['diff'], { env: { ...env, SAYT_MAGAZINA_X_TOKEN: 'новый-секрет' } })
  assert.match(changed.out, /headers: изменится/)
  assert.doesNotMatch(changed.out, /секрет[^а-я]|новый/)
  const forced = await cli(['apply', '--update-secrets'], { env })
  assert.equal(forced.code, 0, forced.err)
  assert.equal(writes()[0].body.auth_password, 't')
})

test('apply: создаёт, меняет, лишнее не трогает; повтор — без изменений', async () => {
  write([
    { name: 'Сайт магазина', type: 'http', target: 'https://SHOP.example.ru', interval: 30, success_codes: ['3XX', '2xx'], regions: [...REGIONS].reverse() },
    { name: 'Новый', type: 'tcp', target: 'db.example.ru', port: 5432, regions: REGIONS },
    { name: 'Поиск', type: 'keyword', target: 'https://a.ru', keyword: 'Корзина', regions: REGIONS },
    { name: 'Крон', type: 'heartbeat', cron: '0 3 * * *' },
  ])
  const dry = await cli(['apply', '--dry-run'])
  assert.equal(dry.code, 0, dry.err)
  assert.equal(writes().length, 0)
  assert.match(dry.out, /interval: 60 → 30/)
  assert.doesNotMatch(dry.out, /success_codes|regions|target/)
  assert.match(dry.out, /«Ночной бэкап базы».*нет в файле/)

  const r = await cli(['apply'])
  assert.equal(r.code, 0, r.err)
  assert.deepEqual(writes().map((s) => s.op), ['PUT /servers/{server}', 'POST /servers', 'POST /servers', 'POST /servers'])
  assert.equal(mock.servers!.length, 5)
  assert.equal(writes()[0].body.ssl_check, true) // чего в файле нет — осталось

  const again = await cli(['apply', '--json'])
  assert.equal(again.code, 0, again.err)
  assert.deepEqual([JSON.parse(again.out).unchanged, writes().length], [4, 4])
  assert.equal(again.err, '')
  assert.deepEqual(mock.violations, [])
})

test('apply продолжает после ошибки', async () => {
  write([1, 2, 3].map((n) => ({ name: `Сервер ${n}`, type: 'ping', target: `203.0.113.${n}`, regions: REGIONS })))
  let n = 0
  mock.overrides['POST /servers'] = () => (++n === 2 ? error(422, 'plan_limit_reached') : undefined)
  const r = await cli(['apply', '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.out)
  assert.deepEqual([out.created.length, out.pending.map((p: any) => p.name)], [1, ['Сервер 2', 'Сервер 3']])
  assert.match(JSON.parse(r.err).error.hint, /1 из 3/)
  const next = await cli(['apply'])
  assert.equal(next.code, 0, next.err)
  assert.equal(mock.servers!.length, 5)
})

test('ошибки файла — все сразу и до первой записи', async () => {
  write([
    { name: 'Хороший', type: 'ping', target: '203.0.113.1', regions: REGIONS },
    { name: 'A', type: 'http', target: 'https://a.ru', interval: '60', intreval: 5, regions: REGIONS },
    { name: 'B', type: 'ping', target: 'https://a.ru', port: 1 },
    { name: 'B', type: 'dns', target: 'a.ru', dns_checks: [{ record: 'Z' }] },
    { type: 'http' },
    { name: 'C', type: 'http', target: '$NO_SUCH_VAR', ext: { screenshot: 1, nope: 2 }, paused: true },
  ])
  const r = await cli(['apply'])
  assert.equal(r.code, 2)
  for (const m of [/interval: нужно целое число/, /intreval: неизвестное поле/, /port: не относится к виду ping/, /record: допустимо/, /servers\[4\]: name/, /NO_SUCH_VAR не задана/, /ext\.screenshot/, /ext\.nope/, /paused/, /«B» встречается дважды/])
    assert.match(r.err, m)
  assert.equal(mock.seen.length, 0)

  write([
    { name: 'Без региона', type: 'ping', target: '203.0.113.1' },
    { id: '01a23f10-7c2d-7a4b-8e1f-000000000099', name: 'Нет такого', type: 'ping', target: '203.0.113.2', regions: REGIONS },
    { name: 'Сайт магазина', type: 'ping', target: '203.0.113.2' },
    { name: 'Хороший', type: 'ping', target: '203.0.113.1', regions: REGIONS },
  ])
  const later = await cli(['apply'])
  assert.equal(later.code, 2)
  for (const m of [/хотя бы один регион/, /нет в проекте/, /вид проверки не меняется/]) assert.match(later.err, m)
  assert.equal(writes().length, 0)
})

test('ключ от другого проекта — отказ', async () => {
  write([], { project_id: '01a236a3-5ff4-7e74-958e-000000000000' })
  const r = await cli(['apply'])
  assert.equal(r.code, 2)
  assert.match(r.err, /а ключ — от проекта/)
})

test('переименование — по id; одинаковые имена — нужен id', async () => {
  write([{ id: site.id, name: 'Магазин', type: 'http', target: site.target }])
  assert.equal((await cli(['apply'])).code, 0)
  assert.equal(mock.servers![0]!['name'], 'Магазин')
  mock.servers!.push({ ...structuredClone(site), id: '01a23f10-7c2d-7a4b-8e1f-000000000001', name: 'Магазин' })
  write([{ name: 'Магазин', type: 'http', target: site.target }])
  assert.match((await cli(['diff'])).err, /несколько серверов с таким именем/)
})

test('API сохранило значение иначе — предупреждение', async () => {
  mock.overrides['POST /servers'] = (s) => ({ status: 201, body: { ...s.body, id: site.id, timeout: 29 } })
  write([{ name: 'Н', type: 'http', target: 'https://a.ru', timeout: 20, regions: REGIONS }])
  assert.match((await cli(['apply'])).err, /сохранило иначе — timeout: 29/)
})

test('ссылки на окружение', () => {
  assert.deepEqual(resolveRef('$A_1', { A_1: 'v' }), { value: 'v', ref: true })
  assert.deepEqual(resolveRef('$$5', {}), { value: '$5', ref: false })
  assert.deepEqual(resolveRef('a$b', {}), { value: 'a$b', ref: false })
  for (const bad of ['$', '$5', '$A-B', '$NONE', '$TRACERADAR_API_KEY']) assert.throws(() => resolveRef(bad, { TRACERADAR_API_KEY: 'k' }), bad)
})
