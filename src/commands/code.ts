import type { Json } from '../client.js'
import type { Args, Command, Option } from '../command.js'
import type { Context } from '../context.js'
import { CliError, UsageError } from '../errors.js'
import { diffFields } from '../fields.js'
import { readFile, readJson, writeFile } from '../input.js'
import { clean, plural, toJson } from '../output.js'
import { exportServers, makePlan, parseFile, showValue, type FileServer, type Plan, type Step } from '../plan.js'
import { listServers } from './servers.js'

const FILE = 'traceradar.json'
const FROM: Record<string, Option> = {
  file: { desc: `файл с серверами (по умолчанию ${FILE})`, value: 'файл', short: 'f' },
  'update-secrets': { desc: 'отправить пароли и токены проверок заново, даже если остальное не менялось' },
}

async function load(ctx: Context, a: Args): Promise<{ plan: Plan; servers: FileServer[] }> {
  const path = a.str('file') ?? FILE
  const file = parseFile(readJson(readFile(path), `Файл ${path}`), ctx.io.env, path)
  if (file.projectId) {
    // Ключ от другого проекта: без этой проверки apply создал бы все серверы заново не там
    const key = await ctx.api.call('getKey')
    if (key.project_id !== file.projectId) throw new UsageError(`Файл ${path} — для проекта ${file.projectId}, а ключ — от проекта ${clean(key.project_id)}`)
  }
  const { servers } = await listServers(ctx)
  return { plan: makePlan(file, servers, path, a.flag('update-secrets')), servers: file.servers }
}

function planText(ctx: Context, p: Plan): string {
  const { green, yellow, dim, bold } = ctx.pal
  const out: string[] = []
  for (const s of p.steps) {
    if (s.kind === 'create') out.push(`${green('+')} создать ${bold(`«${clean(s.name)}»`)} (${clean(s.body['type'])})`)
    if (s.kind === 'update') {
      out.push(`${yellow('~')} изменить ${bold(`«${clean(s.name)}»`)}`)
      for (const c of s.changes) out.push(`    ${c.field}: ${c.hidden ? dim('изменится (значение скрыто)') : `${showValue(c.from)} → ${showValue(c.to)}`}`)
    }
  }
  for (const e of p.extra) out.push(dim(`? «${clean(e.name)}» (${e.id}) — нет в файле, останется как есть`))
  if (p.uncheckedPasswords.length)
    out.push(dim(`Пароли проверок не сравниваются (API их не возвращает): ${p.uncheckedPasswords.map((n) => `«${clean(n)}»`).join(', ')}. Отправить заново — --update-secrets`))
  const n = (k: Step['kind']): number => p.steps.filter((s) => s.kind === k).length
  out.push('', `Создать: ${n('create')}, изменить: ${n('update')}, без изменений: ${n('same')}, нет в файле: ${p.extra.length}.`)
  return out.join('\n').trimStart()
}

const planJson = (p: Plan): Json => ({
  create: p.steps.flatMap((s) => (s.kind === 'create' ? [{ name: s.name, type: s.body['type'] }] : [])),
  update: p.steps.flatMap((s) => (s.kind === 'update' ? [{ id: s.id, name: s.name, changes: s.changes }] : [])),
  unchanged: p.steps.filter((s) => s.kind === 'same').length,
  not_in_file: p.extra,
})

const exportCmd: Command = {
  name: 'export',
  summary: 'Выгрузить серверы проекта в файл',
  options: {
    output: { desc: 'файл; без флага — в stdout', value: 'файл', short: 'o' },
    force: { desc: 'заменить файл, если он уже есть' },
  },
  details:
    'Пароли проверок API не возвращает, а значения заголовков могут быть секретом: вместо них в файле ссылки\n' +
    '$ИМЯ на переменные окружения. Адрес, логин и тело запроса выгружаются как есть — проверьте файл перед коммитом.',
  examples: [`traceradar export -o ${FILE}`],
  async run(ctx, a) {
    const { servers } = await listServers(ctx)
    const { file, vars } = exportServers(servers)
    const path = a.str('output')
    if (path === undefined) ctx.out(file, () => toJson(file))
    else {
      writeFile(path, toJson(file) + '\n', a.flag('force'))
      ctx.out({ file: path, servers: servers.length, variables: vars.map((v) => v.name) }, () => `Записано в ${path}: ${plural(servers.length, 'сервер', 'сервера', 'серверов')}.`)
    }
    if (vars.length) ctx.note(`Для diff и apply задайте переменные:\n${vars.map((v) => `  ${v.name} — ${v.what}`).join('\n')}`)
  },
}

const diff: Command = {
  name: 'diff',
  summary: 'Показать, что изменит apply',
  options: FROM,
  async run(ctx, a) {
    const { plan } = await load(ctx, a)
    ctx.out(planJson(plan), () => planText(ctx, plan))
  },
}

const apply: Command = {
  name: 'apply',
  summary: 'Привести серверы проекта к файлу',
  options: { ...FROM, 'dry-run': { desc: 'только показать план, как diff' } },
  details:
    'Сервер узнаётся по id, а без него — по имени. Настройки, которых в файле нет, не меняются.\n' +
    'Файл целиком проверяется до первой записи. apply ничего не удаляет: лишние серверы только показывает.\n' +
    'Если запись остановилась на ошибке, повторный apply продолжит с этого места.',
  examples: ['traceradar apply --dry-run', 'traceradar apply'],
  async run(ctx, a) {
    const { plan, servers } = await load(ctx, a)
    const todo = plan.steps.filter((s) => s.kind !== 'same')
    if (a.flag('dry-run') || !todo.length) {
      ctx.out({ ...planJson(plan), dry_run: a.flag('dry-run') }, () => `${planText(ctx, plan)}\n${todo.length ? 'Это план (--dry-run): ничего не изменено.' : 'Проект уже совпадает с файлом.'}`)
      return
    }
    if (!ctx.json) ctx.io.stdout.write(planText(ctx, plan) + '\n\n')
    const created: Json[] = []
    const updated: Json[] = []
    const result = (pending: Step[]): Json => ({
      created,
      updated,
      unchanged: plan.steps.length - todo.length,
      pending: pending.map((s) => ({ name: s.name })),
      not_in_file: plan.extra,
    })
    for (const [i, s] of todo.entries()) {
      try {
        const saved: Json =
          s.kind === 'create'
            ? await ctx.api.call('createServer', { body: s.body })
            : await ctx.api.call('updateServer', { path: { server: (s as { id: string }).id }, body: (s as { body: Json }).body })
        const done = { id: saved['id'], name: saved['name'] }
        ;(s.kind === 'create' ? created : updated).push(done)
        if (!ctx.json) ctx.io.stdout.write(`${ctx.pal.green('✓')} ${s.kind === 'create' ? 'создан' : 'изменён'} «${clean(s.name)}»\n`)
        // API могло привести значение к своему виду — тогда следующий diff снова покажет разницу
        const source = servers.find((f) => f.name === s.name && (!f.id || f.id === saved['id']))
        const drift = source ? diffFields(saved, source.fields, source.secrets) : []
        if (drift.length) ctx.warn(`«${clean(s.name)}»: API сохранило иначе — ${drift.map((c) => (c.hidden ? c.field : `${c.field}: ${showValue(c.from)}`)).join('; ')}. Поправьте файл`)
      } catch (e) {
        if (ctx.json) ctx.io.stdout.write(toJson(result(todo.slice(i))) + '\n')
        if (e instanceof CliError)
          throw new CliError(`«${clean(s.name)}»: ${e.message}`, e.exit, {
            ...e.info,
            hint: `${e.info.hint ? `${e.info.hint}. ` : ''}Сделано ${i} из ${todo.length}; повторный apply продолжит с этого места`,
          })
        throw e
      }
    }
    if (ctx.json) ctx.io.stdout.write(toJson(result([])) + '\n')
    else ctx.io.stdout.write(`\nГотово: создано ${created.length}, изменено ${updated.length}.\n`)
  },
}

export const code = [exportCmd, diff, apply]
