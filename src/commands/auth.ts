import { parseJson } from '../client.js'
import type { Command } from '../command.js'
import { DEFAULT_API_URL, apiUrl, checkKey, configPath, removeConfig, writeConfig } from '../config.js'
import { UsageError } from '../errors.js'
import { readJson, source, writeFile } from '../input.js'
import { clean, duration, facts, toJson, when } from '../output.js'

const login: Command = {
  name: 'login',
  summary: 'Сохранить ключ API на этой машине',
  details:
    'Ключ создаётся в кабинете, в разделе API нужного проекта. Он вводится без показа на экране или читается из stdin,\n' +
    'проверяется запросом к API и сохраняется в файл, доступный только вам. Аргументом ключ не передаётся:\n' +
    'аргументы видны в истории команд и в списке процессов.',
  examples: ['traceradar login', 'traceradar login < key.txt'],
  async run(ctx) {
    let raw: string
    if (ctx.io.stdin.isTTY) raw = await ctx.readLine('Ключ API (кабинет → раздел API, на экране не показывается): ', true)
    else raw = await ctx.readStdin()
    const key = checkKey(raw)
    const url = ctx.io.env['TRACERADAR_API_URL'] ? apiUrl(ctx.io.env['TRACERADAR_API_URL']) : DEFAULT_API_URL
    const info = parseJson(await ctx.clientFor(key, url).send('GET', '/key'))
    const file = writeConfig(ctx.place, { api_key: key, api_url: url })
    if (ctx.io.env['TRACERADAR_API_KEY']) ctx.warn('задана переменная TRACERADAR_API_KEY — пока она есть, используется ключ из неё')
    ctx.out({ ...info, config: file }, () => `Готово: ключ «${ctx.pal.bold(clean(info.name))}» проверен.\nСохранён в ${file}`)
  },
}

const logout: Command = {
  name: 'logout',
  summary: 'Удалить сохранённый ключ',
  async run(ctx) {
    const removed = removeConfig(ctx.place)
    if (ctx.io.env['TRACERADAR_API_KEY']) ctx.warn('ключ в переменной TRACERADAR_API_KEY остался')
    ctx.out({ removed }, () => (removed ? 'Ключ удалён с этой машины. Отозвать его совсем можно в кабинете, в разделе API.' : 'Сохранённого ключа нет.'))
  },
}

const whoami: Command = {
  name: 'whoami',
  summary: 'Проект, права и срок ключа',
  async run(ctx) {
    const k = await ctx.api.call('getKey')
    const { source, apiUrl: url } = ctx.cred
    const left = k.expires_at ? (Date.parse(k.expires_at) - Date.now()) / 1000 : 0
    ctx.out(k, () =>
      facts(
        [
          ['Ключ', k.name],
          ['ID ключа', k.id],
          ['Проект', k.project_id],
          ['Права', (k.scopes ?? []).join('\n')],
          ['Действует', k.expires_at ? `до ${when(k.expires_at)} (ещё ${duration(left)})` : 'бессрочно'],
          ['Откуда ключ', source === 'env' ? 'переменная TRACERADAR_API_KEY' : configPath(ctx.place)],
          ...(url === DEFAULT_API_URL ? [] : [['Адрес API', url] as [string, string]]),
        ],
        ctx.pal,
      ),
    )
  },
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

/** «servers?x=1» → путь внутри API; выйти за его пределы нельзя. */
export function apiPath(raw: string, base: string): string {
  const bad = (): UsageError => new UsageError('Путь — внутри API, например /servers или "/incidents?status=open"')
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//') || /[\s\\#]/.test(raw)) throw bad()
  const url = base + (raw.startsWith('/') ? raw : `/${raw}`)
  if (!URL.canParse(url)) throw bad()
  const u = new URL(url)
  const root = new URL(base)
  if (u.origin !== root.origin || !u.pathname.startsWith(`${root.pathname.replace(/\/$/, '')}/`) || /%2e|%2f|%5c/i.test(u.pathname)) throw bad()
  return u.href.slice(base.length)
}

const api: Command = {
  name: 'api',
  summary: 'Любой запрос к API',
  args: ['<метод>', '<путь>'],
  options: {
    data: { desc: 'тело — JSON: текст, @файл или - (stdin)', value: 'json|@файл|-', short: 'd' },
    output: { desc: 'записать ответ в файл', value: 'файл', short: 'o' },
    force: { desc: 'заменить файл, если он уже есть' },
    yes: { desc: 'DELETE без вопроса', short: 'y' },
  },
  details: 'Путь — от базового адреса, как в документации: https://traceradar.ru/docs/api',
  examples: ['traceradar api GET /servers', `traceradar api PUT /servers/ID/paused --data '{"paused": true}'`, 'traceradar api POST /webhooks --data @webhook.json'],
  async run(ctx, a) {
    const method = a.pos(0).toUpperCase()
    if (!METHODS.includes(method)) throw new UsageError(`Метод — ${METHODS.join(', ')}`)
    const path = apiPath(a.pos(1), ctx.cred.apiUrl)
    const data = a.str('data')
    let body: string | undefined
    if (data !== undefined) {
      if (method === 'GET') throw new UsageError('У GET нет тела: параметры — в пути')
      const text = data === '-' ? await ctx.readStdin() : data.startsWith('@') ? await source(ctx, data.slice(1)) : data
      body = JSON.stringify(readJson(text, 'Тело запроса'))
    }
    if (method === 'DELETE') await ctx.confirm(`Запрос DELETE ${path}.`, a.flag('yes'))
    const res = await ctx.api.send(method, path, body)
    const file = a.str('output')
    if (file) {
      writeFile(file, res.data, a.flag('force'))
      ctx.note(`Записано в ${file}, ${res.data.length} байт`)
    } else if (/json/.test(res.type) || res.data.length === 0) {
      const v = parseJson(res)
      if (v !== undefined) ctx.out(v, () => toJson(v))
      else ctx.note('Готово, ответ без тела')
    } else throw new UsageError(`Ответ — не JSON (${res.data.length} байт): сохраните его флагом --output`)
  },
}

export default [login, logout, whoami]
export { api }
