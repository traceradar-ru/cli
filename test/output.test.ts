import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { clean, cleanText, clip, duration, palette, plural, table, toJson, width } from '../src/output.js'
import { run } from './helpers.js'
import { Mock } from './mock.js'

const mock = new Mock()
before(() => mock.start())
after(() => mock.stop())

test('недоверенный текст: без управляющих, bidi и невидимых символов', () => {
  assert.equal(clean('a\u001b[31mb\u009b2J\u0007'), 'a[31mb2J')
  assert.equal(clean('x\u202egnp.\u200b\u2066\ufeff\u{e0041}y'), 'xgnp.y')
  assert.equal(clean('две\r\nстроки\tтут'), 'две строки тут')
  assert.equal(cleanText('a\r\nb\u001b]0;t\u0007\n\tc'), 'a\nb]0;t\n    c')
})

test('JSON: те же данные, опасные символы экранированы', () => {
  const v = { a: 'x\u001b\u009b\u202e\u{e0041}Привет', b: '\n' }
  const s = toJson(v)
  assert.deepEqual(JSON.parse(s), v)
  assert.doesNotMatch(s.replaceAll('\n', ''), /[\p{Cc}\p{Cf}]/u)
  assert.match(s, /Привет/)
})

test('таблица ровная с кириллицей, широкими и составными символами', () => {
  assert.equal(width('Ёж'), 2)
  assert.equal(width('漢字'), 4)
  assert.equal(width('е\u0308'), 1)
  const t = table(['Имя', 'X'], [['Сайт', '1'], ['漢', '2'], ['ё'.normalize('NFD') + 'ж', '3']], palette(false)).split('\n')
  assert.equal(new Set(t.map((l) => width(l.slice(0, -1)))).size, 1)
  assert.equal(clip('привет', 4), 'при…')
})

test('цвет: только в терминале, NO_COLOR выключает', async () => {
  const esc = /\u001b\[/
  assert.match((await run(mock, ['servers', 'list'], { tty: true })).out, esc)
  assert.doesNotMatch((await run(mock, ['servers', 'list'])).out, esc)
  assert.doesNotMatch((await run(mock, ['servers', 'list'], { tty: true, env: { NO_COLOR: '1' } })).out, esc)
  assert.doesNotMatch((await run(mock, ['servers', 'list', '--json'], { tty: true })).out, esc)
})

test('название сервера не управляет терминалом', async () => {
  mock.servers = [{ id: 'x', name: '\u001b]0;взлом\u0007\u202eСайт\nвторая', type: 'http', target: 'https://a.ru', interval: 60, status: 'up', regions: [] }]
  const r = await run(mock, ['servers', 'list'])
  assert.doesNotMatch(r.out, /[\u001b\u0007\u202e]/)
  assert.match(r.out, /Сайт вторая/)
  mock.servers = undefined
})

test('длительность и числа', () => {
  assert.equal(duration(1970), '32 мин 50 с')
  assert.equal(duration(90061), '1 д 1 ч')
  assert.equal(duration(0), '0 с')
  assert.deepEqual([1, 3, 11, 25].map((n) => plural(n, 'сервер', 'сервера', 'серверов')), ['1 сервер', '3 сервера', '11 серверов', '25 серверов'])
})
