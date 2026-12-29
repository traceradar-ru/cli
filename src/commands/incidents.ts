import { existsSync } from 'node:fs'
import type { Json } from '../client.js'
import { PAGING, YES, uuid, type Command } from '../command.js'
import type { Context } from '../context.js'
import { UsageError } from '../errors.js'
import { textArg, writeFile } from '../input.js'
import { clean, cleanText, duration, facts, table, when, type Cell } from '../output.js'

const KIND: Record<string, string> = { outage: 'сбой', degradation: 'деградация' }
const EVENT: Record<string, string> = {
  check_failed: 'проверка не прошла',
  started: 'инцидент открыт',
  diagnostics: 'собрана диагностика',
  notified: 'уведомление',
  error_changed: 'сменилась причина',
  region_down: 'ещё регион видит сбой',
  region_up: 'регион в порядке',
  resolved: 'устранён',
  timeout: 'закрыт по таймауту',
  comment: 'комментарий',
  assigned: 'ответственный',
  false_positive: 'ложное срабатывание',
  postmortem: 'постмортем',
  manual_resolve: 'закрыт вручную',
}

function state(ctx: Context, i: Json): Cell {
  if (i['false_positive']) return { text: 'ложный', paint: ctx.pal.dim }
  if (i['status'] === 'open') return { text: 'идёт', paint: ctx.pal.red }
  return { text: i['status'] === 'timeout' ? 'закрыт по таймауту' : 'устранён', paint: ctx.pal.green }
}

export function incidentTable(ctx: Context, items: Json[], withServer = true): string {
  return table(
    ['ID', ...(withServer ? ['Сервер'] : []), 'Вид', 'Состояние', 'Причина', 'Начало', 'Длился'],
    items.map((i) => [
      i['id'],
      ...(withServer ? [i['server_name']] : []),
      KIND[i['kind']] ?? i['kind'],
      state(ctx, i),
      i['cause'],
      when(i['started_at']),
      duration(i['duration_sec']),
    ]),
    ctx.pal,
  )
}

export function pageLine(r: Json): string {
  const pages = Math.max(1, Math.ceil(r['total'] / r['per_page']))
  return `Всего ${r['total']}, страница ${r['page']} из ${pages}.`
}

const list: Command = {
  name: 'list',
  summary: 'Список инцидентов проекта',
  options: {
    status: { desc: 'open, resolved, false (ложные); можно через запятую', value: 'статус', many: true },
    kind: { desc: 'вид', value: 'вид', choices: ['outage', 'degradation'] },
    server: { desc: 'ID сервера, можно через запятую', value: 'id', many: true },
    search: { desc: 'часть названия сервера или причины', value: 'текст' },
    period: { desc: 'период (по умолчанию 30d)', value: 'период', choices: ['7d', '30d', '90d', 'all'] },
    days: { desc: 'за сколько дней, вместо --period', value: 'N' },
    ...PAGING,
  },
  examples: ['traceradar incidents list --status open', 'traceradar incidents list --kind outage --period 7d'],
  async run(ctx, a) {
    const status = a.csv('status')
    if (status?.some((s) => !['open', 'resolved', 'false'].includes(s))) throw new UsageError('--status: допустимо open, resolved, false')
    if (a.has('period') && a.has('days')) throw new UsageError('--period и --days вместе не задаются')
    const r = await ctx.api.call('listIncidents', {
      query: {
        servers: a.csv('server')?.map((s) => uuid(s, '--server')).join(','),
        status: status?.join(','),
        kind: a.str('kind'),
        q: a.str('search'),
        period: a.str('period'),
        days: a.int('days', 1, 3650),
        page: a.int('page', 1, 10000),
        per_page: a.int('per-page', 1, 100),
      },
    })
    ctx.out(r, () => (r.items.length ? `${incidentTable(ctx, r.items)}\n\n${pageLine(r)}` : 'Инцидентов нет.'))
  },
}

const getIncident = (ctx: Context, id: string): Promise<Json> => ctx.api.call('getIncident', { path: { incident: id } })

const get: Command = {
  name: 'get',
  summary: 'Инцидент: история и диагностика',
  args: ['<id>'],
  options: { full: { desc: 'диагностика целиком, а не первые строки' } },
  async run(ctx, a) {
    const r = await getIncident(ctx, a.id(0))
    ctx.out(r, () => {
      const i = r['incident'] as Json
      const names = (r['names'] ?? {}) as Record<string, string>
      const who = (id: unknown): string => (id ? (names[String(id)] ?? String(id)) : '')
      const { bold, dim } = ctx.pal
      const out = [
        facts(
          [
            ['Сервер', `${i['server_name']}${i['server_target'] ? ` (${i['server_target']})` : ''}`],
            ['ID', i['id']],
            ['Вид', KIND[i['kind']] ?? i['kind']],
            ['Состояние', state(ctx, i)],
            ['Причина', i['cause']],
            ['Начало', when(i['started_at'])],
            ['Закрыт', when(i['resolved_at'])],
            ['Длительность', duration(i['duration_sec'])],
            ['Ответственный', who(i['assignee_id'])],
            ['Постмортем', i['postmortem']],
          ],
          ctx.pal,
        ),
      ]
      const events = (r['events'] ?? []) as Json[]
      if (events.length)
        out.push(
          `${bold('История')}\n` +
            events
            .map((e) => {
              const p = (e['payload'] ?? {}) as Json
              const to = e['kind'] === 'notified' ? ` → ${p['to'] ?? p['channel'] ?? ''}${p['ok'] === false ? ` (не ушло: ${p['error'] ?? ''})` : ''}` : ''
              const by = e['actor_id'] ? `, ${who(e['actor_id'])}` : ''
              const target = e['kind'] === 'assigned' ? `: ${who(p['assignee']) || 'снят'}` : ''
              const text = e['text'] ? `: ${cleanText(e['text']).split('\n').join('\n    ')}` : ''
              return `  ${dim(when(e['at']))}  ${clean(`${EVENT[e['kind']] ?? e['kind']}${to}${by}${target}`)}${text}`
            })
            .join('\n'),
        )
      if (r['diagnostics_locked']) out.push('Диагностика недоступна в тарифе проекта.')
      for (const d of (r['diagnostics'] ?? []) as Json[]) {
        const lines = cleanText(d['output'] ?? '').trimEnd().split('\n')
        const cut = a.flag('full') ? lines : lines.slice(0, 15)
        out.push(
          [
            `${bold(`Диагностика: ${clean(d['kind'])}`)} ${dim(`(регион ${clean(d['region'])})`)}`,
            ...(d['command'] ? [dim(`  $ ${clean(d['command'])}`)] : []),
            ...(d['image'] ? [`  есть снимок страницы: traceradar incidents screenshot ${clean(i['id'])} ${clean(d['region'])}`] : []),
            ...(d['output'] ? cut.map((l) => `  ${l}`) : []),
            ...(cut.length < lines.length ? [dim(`  … ещё строк: ${lines.length - cut.length} (--full)`)] : []),
          ].join('\n'),
        )
      }
      return out.join('\n\n')
    })
  },
}

const summary: Command = {
  name: 'summary',
  summary: 'Сводка за 30 дней',
  options: { tz: { desc: 'часовой пояс для границ дней (по умолчанию — этой машины)', value: 'пояс' } },
  async run(ctx, a) {
    const r = await ctx.api.call('incidentsSummary', { query: { tz: a.str('tz') ?? Intl.DateTimeFormat().resolvedOptions().timeZone } })
    ctx.out(r, () => {
      const head = facts(
        [
          ['Инцидентов', `${r.total}, идут сейчас: ${r.open}`],
          ['Ложных', r.false_positive],
          ['Среднее время устранения', duration(r.mttr_sec)],
          ['Самый долгий', duration(r.longest_sec)],
          ['Простой', duration(r.downtime_sec)],
        ],
        ctx.pal,
      )
      const rows = r.servers.map((s: Json): Cell[] => [s['server_id'], s['name'], s['incidents'], duration(s['downtime_sec'])])
      const days = r.days.map((d: Json): Cell[] => [d['day'], d['outages'], d['degradations']])
      return [
        head,
        ...(days.length ? [table(['День', 'Сбоев', 'Деградаций'], days, ctx.pal)] : []),
        ...(rows.length ? [table(['ID сервера', 'Сервер', 'Инцидентов', 'Простой'], rows, ctx.pal)] : []),
      ].join('\n\n')
    })
  },
}

/** Версия инцидента для изменяющих запросов. */
const version = async (ctx: Context, id: string): Promise<number> => (await getIncident(ctx, id))['incident']['version']

const FILE = { file: { desc: 'текст из файла; - — stdin', value: 'файл' } }

const comment: Command = {
  name: 'comment',
  summary: 'Добавить комментарий',
  args: ['<id>', '[текст]'],
  options: FILE,
  examples: ['traceradar incidents comment ID "Перезапустили базу, наблюдаем"', 'git log -1 | traceradar incidents comment ID --file -'],
  async run(ctx, a) {
    const incident = a.id(0)
    const text = await textArg(ctx, a, a.positionals[1], 'Комментарий')
    const r = await ctx.api.call('commentIncident', { path: { incident }, body: { text } })
    ctx.out(r, () => 'Комментарий добавлен.')
  },
}

const assign: Command = {
  name: 'assign',
  summary: 'Назначить ответственного или снять его',
  args: ['<id>', '[id участника]'],
  options: { none: { desc: 'снять ответственного' } },
  details: 'Списка участников в API нет: ID видны в истории действий (traceradar activity --json, поле actors).',
  async run(ctx, a) {
    const incident = a.id(0)
    if (a.flag('none') === (a.positionals[1] !== undefined)) throw new UsageError('Укажите ID участника или --none')
    const assignee_id = a.flag('none') ? '' : a.id(1, 'ID участника')
    const r = await ctx.api.call('assignIncident', { path: { incident }, body: { assignee_id, version: await version(ctx, incident) } })
    ctx.out(r, () => (assignee_id ? 'Ответственный назначен, ему ушло уведомление.' : 'Ответственный снят.'))
  },
}

const falsePositive: Command = {
  name: 'false-positive',
  summary: 'Отметить ложным срабатыванием',
  args: ['<id>'],
  options: { undo: { desc: 'снять отметку' } },
  async run(ctx, a) {
    const incident = a.id(0)
    const value = !a.flag('undo')
    const r = await ctx.api.call('markFalsePositive', { path: { incident }, body: { value, version: await version(ctx, incident) } })
    ctx.out(r, () => (value ? 'Инцидент отмечен ложным: в аптайме и сводке он не учитывается.' : 'Отметка снята.'))
  },
}

const postmortem: Command = {
  name: 'postmortem',
  summary: 'Записать разбор инцидента',
  args: ['<id>', '[текст]'],
  options: { ...FILE, clear: { desc: 'убрать разбор' } },
  examples: ['traceradar incidents postmortem ID --file postmortem.md'],
  async run(ctx, a) {
    const incident = a.id(0)
    if (a.flag('clear') && (a.has('file') || a.positionals[1] !== undefined)) throw new UsageError('--clear — без текста')
    const text = a.flag('clear') ? '' : await textArg(ctx, a, a.positionals[1], 'Разбор')
    const r = await ctx.api.call('writePostmortem', { path: { incident }, body: { text, version: await version(ctx, incident) } })
    ctx.out(r, () => (text ? 'Разбор записан.' : 'Разбор убран.'))
  },
}

const resolve: Command = {
  name: 'resolve',
  summary: 'Закрыть идущий инцидент',
  args: ['<id>'],
  details: 'Если сбой продолжается, следующие проверки откроют новый инцидент.',
  async run(ctx, a) {
    const incident = a.id(0)
    const r = await ctx.api.call('resolveIncident', { path: { incident }, body: { version: await version(ctx, incident) } })
    ctx.out(r, () => `Инцидент закрыт, длился ${duration(r.duration_sec)}.`)
  },
}

const analyze: Command = {
  name: 'analyze',
  summary: 'Попросить разбор Трейс AI',
  args: ['<id>'],
  details: 'Новые инциденты разбираются сами. Просить нужно, если разбора нет, он не получился или с тех пор что-то изменилось: до пяти раз на инцидент.',
  async run(ctx, a) {
    const incident = a.id(0)
    const r = await ctx.api.call('analyzeIncident', { path: { incident } })
    ctx.out(r, () => `Разбор готовится, обычно до минуты. Готовый — в поле analysis: traceradar incidents get ${incident} --json`)
  },
}

const remove: Command = {
  name: 'delete',
  summary: 'Удалить завершённый инцидент',
  args: ['<id>'],
  options: YES,
  async run(ctx, a) {
    const incident = a.id(0)
    await ctx.confirm(`Инцидент ${incident} с историей и диагностикой будет удалён.`, a.flag('yes'))
    await ctx.api.call('deleteIncident', { path: { incident } })
    ctx.out({ deleted: incident }, () => 'Инцидент удалён.')
  },
}

const screenshot: Command = {
  name: 'screenshot',
  summary: 'Сохранить снимок страницы в момент сбоя',
  args: ['<id>', '[id региона]'],
  options: {
    output: { desc: 'куда сохранить (по умолчанию incident-<id>.jpg)', value: 'файл', short: 'o' },
    force: { desc: 'заменить файл, если он уже есть' },
  },
  async run(ctx, a) {
    const incident = a.id(0)
    const file = a.str('output') ?? `incident-${incident}.jpg`
    if (existsSync(file) && !a.flag('force')) throw new UsageError(`Файл ${file} уже есть — добавьте --force, чтобы заменить`)
    let region = a.positionals[1] === undefined ? undefined : a.id(1, 'ID региона')
    if (!region) {
      const shots = ((await getIncident(ctx, incident))['diagnostics'] as Json[]).filter((d) => d['image'])
      if (!shots.length) throw new UsageError('У инцидента нет снимков страницы')
      if (shots.length > 1) throw new UsageError(`Снимков несколько — укажите регион: ${shots.map((d) => clean(d['region'])).join(', ')}`)
      region = uuid(String(shots[0]?.['region']), 'ID региона')
    }
    const res = await ctx.api.raw('incidentScreenshot', { path: { incident, region } })
    if (res.data[0] !== 0xff || res.data[1] !== 0xd8) throw new UsageError('API прислало не снимок JPEG — файл не сохранён')
    writeFile(file, res.data, a.flag('force'))
    ctx.out({ file, bytes: res.data.length, region }, () => `Снимок сохранён в ${file} (${Math.ceil(res.data.length / 1024)} КБ).`)
  },
}

export const incidents: Command = {
  name: 'incidents',
  summary: 'Инциденты: список, история, комментарии, закрытие',
  commands: [list, get, summary, comment, assign, falsePositive, postmortem, resolve, analyze, screenshot, remove],
}
