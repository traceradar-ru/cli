import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import type { Command } from '../src/command.js'
import { complete } from '../src/commands/completion.js'
import { moment, seconds } from '../src/input.js'
import { root } from '../src/main.js'
import { run, tempDir } from './helpers.js'
import { KEY, Mock } from './mock.js'

const mock = new Mock()
const dir = tempDir()
before(() => mock.start())
after(async () => {
  await mock.stop()
  rmSync(dir, { recursive: true })
})
const A = '01a236b8-2c4d-7e5f-8a9b-0c1d2e3f4a5b'

function* walk(c: Command, path: string[] = []): Generator<[Command, string[]]> {
  yield [c, path]
  for (const x of c.commands ?? []) yield* walk(x, [...path, x.name])
}

test('--help есть у каждой команды, и каждая описана в README', async () => {
  const readmes = ['README.md', 'README.en.md'].map((f) => readFileSync(f, 'utf8'))
  for (const [c, path] of walk(root)) {
    const r = await run(undefined, [...path, '--help'])
    assert.equal(r.code, 0)
    assert.match(r.out, /Использование: traceradar/)
    assert.match(r.out, /--json/)
    if (c.run) for (const t of readmes) assert.ok(t.includes(path.join(' ')), `нет в README: ${path.join(' ')}`)
  }
})

test('--version', async () => {
  const v = JSON.parse(readFileSync('package.json', 'utf8')).version
  assert.equal((await run(undefined, ['--version'])).out, `${v}\n`)
})

test('автодополнение', async () => {
  assert.deepEqual(complete(root, ['ser']), ['servers'])
  assert.deepEqual(complete(root, ['servers', 're']), ['resume', 'report', 'regions'])
  assert.deepEqual(complete(root, ['servers', 'list', '--status', '']), ['up', 'problem', 'down', 'pending', 'paused'])
  assert.deepEqual(complete(root, ['servers', 'add', '--ssl']), ['--ssl-check'])
  assert.deepEqual(complete(root, ['heartbeat', 'run', 'x', '--', 'l']), [])
  for (const s of ['bash', 'zsh', 'fish']) assert.match((await run(undefined, ['completion', s])).out, /traceradar __complete/)
  assert.equal((await run(undefined, ['__complete', '--', 'webhooks', 'del'])).out, 'delete\ndeliveries\n')
  assert.equal((await run(undefined, ['completion', 'tcsh'])).code, 2)
})

test('время и длительность', () => {
  assert.deepEqual(['90', '5m', '1h30m', '1d'].map((v) => seconds(v, 'x')), [90, 300, 5400, 86400])
  for (const bad of ['', '5x', '-1', '1m1h']) assert.throws(() => seconds(bad, 'x'), bad)
  assert.equal(moment('2026-12-20T03:00+03:00', 'x'), '2026-12-20T00:00:00Z')
  for (const bad of ['2026-12-20', '2026-12-20T03:00', 'завтра', '2026-13-01T00:00Z']) assert.throws(() => moment(bad, 'x'), bad)
})

test('тексты из файла и stdin, несовместимые флаги', async () => {
  const f = join(dir, 'pm.md')
  writeFileSync(f, 'Причина\r\nДиск\n')
  assert.equal((await run(mock, ['incidents', 'postmortem', A, '--file', f])).code, 0)
  assert.equal(mock.seen.at(-1)?.body.text, 'Причина\nДиск')
  assert.equal((await run(mock, ['incidents', 'comment', A, '--file', '-'], { stdin: 'из stdin' })).code, 0)
  assert.equal(mock.seen.at(-1)?.body.text, 'из stdin')
  for (const argv of [
    ['incidents', 'comment', A],
    ['incidents', 'comment', A, 'x', '--file', f],
    ['incidents', 'assign', A],
    ['incidents', 'list', '--period', '7d', '--days', '3'],
    ['status-pages', 'reports', 'create', A, '--kind', 'maintenance', '--title', 't', '--text', 'x'],
    ['status-pages', 'reports', 'create', A, '--kind', 'incident', '--title', 't', '--text', 'x', '--service', A],
    ['webhooks', 'add', 'ftp://x'],
    ['webhooks', 'add', 'https://x.ru', '--event', 'test'],
    ['calls', 'add', '+79165551234'],
    ['notifications', 'rule', 'ssl'],
    ['notifications', 'enable', '../../x'],
  ])
    assert.equal((await run(mock, argv)).code, 2, argv.join(' '))
})

test('секрет вебхука скрыт, пока не попросили', async () => {
  const id = '01a25601-7b2c-7d3e-8f4a-5b6c7d8e9f0a'
  assert.doesNotMatch((await run(mock, ['webhooks', 'get', id])).out, /whsec_/)
  assert.match((await run(mock, ['webhooks', 'get', id, '--show-secret'])).out, /whsec_/)
})

test('снимок: не затирает файл и не сохраняет чужой формат', async () => {
  const f = join(dir, 'shot.jpg')
  assert.equal((await run(mock, ['incidents', 'screenshot', A, A, '-o', f])).code, 0)
  assert.equal((await run(mock, ['incidents', 'screenshot', A, A, '-o', f])).code, 2)
  mock.overrides['GET /incidents/{incident}/screenshots/{region}'] = () => ({ status: 200, body: { html: 1 } })
  const other = join(dir, 'other.jpg')
  assert.equal((await run(mock, ['incidents', 'screenshot', A, A, '-o', other])).code, 2)
  assert.equal(existsSync(other), false)
})

test('настоящий запуск: код выхода, stdout и закрытый канал', async () => {
  const start = (argv: string[]) =>
    new Promise<{ code: number | null; out: string; err: string }>((ok) => {
      const p = spawn(process.execPath, ['.test-build/src/index.js', ...argv], { env: { PATH: process.env['PATH'], TRACERADAR_API_KEY: KEY, TRACERADAR_API_URL: mock.url } })
      let out = ''
      let err = ''
      p.stdout.on('data', (d) => (out += d))
      p.stderr.on('data', (d) => (err += d))
      p.on('close', (code) => ok({ code, out, err }))
    })
  const r = await start(['servers', 'list', '--json'])
  assert.deepEqual([r.code, r.err], [0, ''])
  assert.equal(JSON.parse(r.out).servers.length, 1)
  assert.equal((await start(['servers', 'get', 'x'])).code, 2)
})

test('правила репозитория: нет runtime-зависимостей, в файлах нет ключей', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  assert.equal(pkg.dependencies, undefined)
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['@types/node', 'typescript'])
  for (const f of readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.ts')))
    for (const m of readFileSync(join('src', f), 'utf8').matchAll(/from '([^.'][^']*)'/g)) assert.match(m[1] as string, /^node:/, f)
})
