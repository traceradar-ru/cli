// Каждый запрос утилиты есть в спецификации — и каждый адрес спецификации доступен командой.
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { EXT, FIELDS } from '../src/fields.js'
import { operations } from '../src/operations.js'
import { run, tempDir } from './helpers.js'
import { Mock, bodySchema, ops } from './mock.js'

const mock = new Mock()
const dir = tempDir()
before(() => mock.start())
after(async () => {
  await mock.stop()
  rmSync(dir, { recursive: true })
})

const A = '01a236b8-2c4d-7e5f-8a9b-0c1d2e3f4a5b'
const B = '01a22f11-4c5d-7e6f-9a7b-8c9d0e1f2a3b'
const HOOK = '01a25601-7b2c-7d3e-8f4a-5b6c7d8e9f0a'
const NUMBER = '01a2f1c4-7b2e-7c1a-9d3e-5f6a7b8c9d01'

test('список адресов совпадает со спецификацией', () => {
  const ours = Object.values(operations).map(([m, p]) => `${m} ${p}`).sort()
  assert.deepEqual(ours, ops.map((o) => o.key).sort())
  assert.equal(ours.length, 46)
})

test('поля сервера совпадают со спецификацией', () => {
  const props = bodySchema('POST /servers')?.['properties'] as Record<string, any>
  const own = [...Object.keys(FIELDS), 'ext', 'auth_enabled', 'rkn_check'].sort() // auth_enabled выводится, rkn_check зарезервировано
  assert.deepEqual(own, Object.keys(props).sort())
  assert.deepEqual(Object.keys(EXT).sort(), Object.keys(props['ext'].properties).sort())
  for (const [table, schema] of [[FIELDS, props], [EXT, props['ext'].properties]] as const)
    for (const [k, f] of Object.entries(table)) {
      const kind = { string: 'string', int: 'integer', bool: 'boolean' }[f.kind as string] ?? 'array'
      assert.equal(schema[k].type, kind, k)
      if (f.item) assert.deepEqual(Object.keys(f.item).sort(), Object.keys(schema[k].items.properties).sort(), k)
    }
})

// Команда на каждый адрес. Мок сверяет путь, параметры, имена, типы и обязательные поля тела.
const COMMANDS: string[][] = [
  ['whoami'],
  ['servers', 'list'],
  ['servers', 'get', A],
  ['servers', 'add', 'https://shop.example.ru', '--ssl-check', '--header', 'X-Env: ci', '--success-codes', '2xx,301', '--ext', 'ssl_days=[14,3]', '--ext', 'screenshot=true'],
  ['servers', 'add', '203.0.113.10', '--region', A, '--ext', 'ping_packets=5'],
  ['servers', 'add', 'db.example.ru', '--type', 'tcp', '--port', '5432', '--region', `${A},${B}`],
  ['servers', 'add', 'example.ru', '--type', 'dns', '--dns', 'A=203.0.113.10', '--dns', 'TXT~=spf', '--dns', 'MX'],
  ['servers', 'add', 'https://shop.example.ru', '--type', 'keyword', '--keyword', 'Корзина', '--keyword-absent'],
  ['servers', 'add', '--type', 'heartbeat', '--name', 'Бэкап', '--cron', '0 3 * * *', '--max-duration', '1h', '--early-alert'],
  ['servers', 'update', A, '--interval', '1h', '--cron='],
  ['servers', 'pause', '01a23f10-7c2d-7a4b-8e1f-3b5c6d7e8f90'],
  ['servers', 'resume', '--all'],
  ['servers', 'resume', '01a23f10-7c2d-7a4b-8e1f-3b5c6d7e8f90'],
  ['servers', 'delete', A, '--yes'],
  ['servers', 'report', A, '--period', 'week', '--region', B],
  ['servers', 'incidents', A, '--period', '30d'],
  ['servers', 'regions'],
  ['export'],
  ['incidents', 'list', '--status', 'open,resolved', '--kind', 'outage', '--server', A, '--search', 'сайт', '--period', '7d', '--page', '1', '--per-page', '5'],
  ['incidents', 'list', '--days', '5'],
  ['incidents', 'get', A],
  ['incidents', 'summary', '--tz', 'Europe/Moscow'],
  ['incidents', 'comment', A, 'Смотрим'],
  ['incidents', 'assign', A, B],
  ['incidents', 'assign', A, '--none'],
  ['incidents', 'false-positive', A],
  ['incidents', 'false-positive', A, '--undo'],
  ['incidents', 'postmortem', A, 'Причина найдена'],
  ['incidents', 'postmortem', A, '--clear'],
  ['incidents', 'resolve', A],
  ['incidents', 'analyze', A],
  ['incidents', 'delete', A, '--yes'],
  ['incidents', 'screenshot', A, B, '-o', join(dir, 'shot.jpg')],
  ['status-pages', 'list'],
  ['status-pages', 'get', A],
  ['status-pages', 'publish', A],
  ['status-pages', 'unpublish', A],
  ['status-pages', 'reports', 'list', A, '--kind', 'maintenance'],
  ['status-pages', 'reports', 'get', A, B],
  ['status-pages', 'reports', 'create', A, '--kind', 'incident', '--title', 'Сбой', '--text', 'Выясняем', '--service', `${B}=degraded`, '--no-notify'],
  ['status-pages', 'reports', 'create', A, '--kind', 'maintenance', '--title', 'Работы', '--text', 'Обновление', '--starts-at', '2026-12-20T03:00+03:00', '--for', '1h', '--service', B],
  ['status-pages', 'reports', 'update', A, B, '--title', 'Перенос', '--starts-at', '2026-12-21T03:00+03:00', '--for', '2h'],
  ['status-pages', 'reports', 'add-update', A, B, '--status', 'completed', '--text', 'Готово'],
  ['status-pages', 'reports', 'delete', A, B, '--yes'],
  ['webhooks', 'list'],
  ['webhooks', 'get', HOOK],
  ['webhooks', 'add', 'https://bot.example.ru/hook', '--event', 'outage.opened', '--retry-count', '3', '--retry-interval', '2m', '--no-retry-growing'],
  ['webhooks', 'update', HOOK, '--name', 'CRM', '--retry-count', '4'],
  ['webhooks', 'enable', HOOK],
  ['webhooks', 'disable', HOOK],
  ['webhooks', 'delete', HOOK, '--yes'],
  ['webhooks', 'deliveries', HOOK],
  ['webhooks', 'retry', HOOK, A],
  ['notifications', 'list'],
  ['notifications', 'enable', 'telegram:01a2372f-8e3b-7c42-a9d1-5f7e0b3c6d28'],
  ['notifications', 'disable', 'email:primary'],
  ['notifications', 'rule', 'ssl', '--channel', 'email:primary'],
  ['notifications', 'rule', 'weekly', '--on', '--all'],
  ['calls', 'list'],
  ['calls', 'log', '--page', '1', '--per-page', '10'],
  ['calls', 'settings', '--attempts', '3'],
  ['calls', 'settings', '--mode', 'all'],
  ['calls', 'order', B, A],
  ['calls', 'add', '+7 916 555-12-34', '--user', A, '--days', '1-5,7', '--from', '09:00', '--to', '21:00', '--server', B, '--delay', '3'],
  ['calls', 'update', NUMBER, '--no-enabled', '--all-servers'],
  ['calls', 'delete', NUMBER, '--yes'],
  ['activity', '--section', 'monitoring', '--action', 'server.updated', '--actor', 'system', '--from', '2026-12-01T00:00Z', '--to', 'now', '--search', 'сайт', '--page', '1', '--per-page', '5'],
]

for (const argv of COMMANDS)
  for (const json of [false, true])
    test(`${argv.join(' ')}${json ? ' --json' : ''}`, async () => {
      if (argv[1] === 'screenshot') rmSync(join(dir, 'shot.jpg'), { force: true })
      const r = await run(mock, json ? [...argv, '--json'] : argv)
      assert.equal(r.code, 0, r.err)
      if (json) JSON.parse(r.out)
      else {
        assert.ok(r.out.trim())
        assert.doesNotMatch(r.out, /undefined|\[object|NaN/)
      }
      assert.doesNotMatch(r.out + r.err, /\u001b/)
    })

test('нарушений спецификации нет, проверен каждый адрес', () => {
  assert.deepEqual(mock.violations, [])
  assert.deepEqual([...new Set(mock.seen.map((s) => s.op))].sort(), ops.map((o) => o.key).sort())
})
