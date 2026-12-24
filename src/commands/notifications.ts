import type { Json } from '../client.js'
import type { Command } from '../command.js'
import { UsageError } from '../errors.js'
import { table, type Cell } from '../output.js'

const RULES: Record<string, string> = { availability: 'доступность', dns: 'записи DNS', ssl: 'сертификаты', domain: 'домены', weekly: 'недельный отчёт' }

const list: Command = {
  name: 'list',
  summary: 'Каналы и правила создателя ключа',
  async run(ctx) {
    const r = await ctx.api.call('getNotifications')
    ctx.out(r, () => {
      const names = new Map<string, string>(r.channels.map((c: Json) => [c['id'], c['label']]))
      const channels = r.channels.map((c: Json): Cell[] => [c['id'], c['label'], c['group'] ? 'группа' : 'личный', c['enabled']])
      const rules = r.rules.map((x: Json): Cell[] => [
        x['category'],
        RULES[x['category']] ?? '',
        x['enabled'],
        x['all'] ? 'во все каналы' : x['targets'].map((t: string) => names.get(t) ?? t).join(', '),
      ])
      return `${table(['ID канала', 'Канал', 'Вид', 'Включён'], channels, ctx.pal)}\n\n${table(['Правило', 'О чём', 'Включено', 'Куда'], rules, ctx.pal)}`
    })
  },
}

function channel(v: string): string {
  if (!/^(email:primary|(email|telegram|max):[0-9a-f-]{36})$/.test(v)) throw new UsageError('ID канала — email:primary, telegram:<uuid>, max:<uuid>: traceradar notifications list')
  return v
}

const toggle = (enabled: boolean): Command => ({
  name: enabled ? 'enable' : 'disable',
  summary: enabled ? 'Включить канал в проекте' : 'Выключить канал в проекте',
  args: ['<канал>'],
  examples: [`traceradar notifications ${enabled ? 'enable' : 'disable'} email:primary`],
  async run(ctx, a) {
    const id = channel(a.pos(0))
    await ctx.api.call('setChannel', { path: { channel: id }, body: { enabled } })
    ctx.out({ channel: id, enabled }, () => (enabled ? 'Канал включён.' : 'Канал выключен: уведомления этого проекта в него не придут.'))
  },
})

const rule: Command = {
  name: 'rule',
  summary: 'Изменить правило: включено ли и в какие каналы',
  args: ['<правило>'],
  options: {
    on: { desc: 'включить' },
    off: { desc: 'выключить' },
    all: { desc: 'слать во все каналы' },
    channel: { desc: 'слать только в этот канал', value: 'id', many: true },
  },
  details: `Правила: ${Object.entries(RULES).map(([k, v]) => `${k} (${v})`).join(', ')}.`,
  examples: ['traceradar notifications rule ssl --channel email:primary', 'traceradar notifications rule weekly --off'],
  async run(ctx, a) {
    const category = a.pos(0)
    if (!Object.hasOwn(RULES, category)) throw new UsageError(`Правило — ${Object.keys(RULES).join(', ')}`)
    const targets = a.csv('channel')?.map(channel)
    if (a.flag('on') && a.flag('off')) throw new UsageError('--on и --off вместе не задаются')
    if (a.flag('all') && targets) throw new UsageError('--all и --channel вместе не задаются')
    if (!a.flag('on') && !a.flag('off') && !a.flag('all') && !targets) throw new UsageError('Укажите, что изменить: --on, --off, --all или --channel')
    const cur = ((await ctx.api.call('getNotifications')).rules as Json[]).find((r) => r['category'] === category)
    const all = targets ? false : a.flag('all') || (cur?.['all'] ?? true)
    const body = {
      enabled: a.flag('on') ? true : a.flag('off') ? false : (cur?.['enabled'] ?? true),
      all,
      targets: all ? [] : [...new Set(targets ?? cur?.['targets'] ?? [])],
    }
    await ctx.api.call('setRule', { path: { category }, body })
    ctx.out({ category, ...body }, () => 'Правило изменено.')
  },
}

export const notifications: Command = {
  name: 'notifications',
  summary: 'Каналы и правила уведомлений создателя ключа',
  commands: [list, toggle(true), toggle(false), rule],
}
