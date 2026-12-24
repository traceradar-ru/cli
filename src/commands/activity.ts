import type { Json } from '../client.js'
import { PAGING, type Command } from '../command.js'
import { moment } from '../input.js'
import { clean, when } from '../output.js'
import { pageLine } from './incidents.js'

export const activity: Command = {
  name: 'activity',
  summary: 'История действий: кто, что и когда изменил',
  options: {
    section: { desc: 'раздел', value: 'раздел', choices: ['monitoring', 'incidents', 'status_pages', 'notifications', 'webhooks', 'api', 'team'] },
    action: { desc: 'одно действие, например server.paused', value: 'действие' },
    actor: { desc: 'ID участника, ID ключа или system', value: 'автор' },
    from: { desc: 'с этого момента: 2026-12-01T00:00+03:00', value: 'время' },
    to: { desc: 'до этого момента', value: 'время' },
    search: { desc: 'название объекта или ключа', value: 'текст' },
    ...PAGING,
  },
  examples: ['traceradar activity --section monitoring', 'traceradar activity --action server.deleted --json'],
  async run(ctx, a) {
    const time = (f: string): string | undefined => (a.str(f) === undefined ? undefined : moment(a.need(f), f))
    const r = await ctx.api.call('getActivity', {
      query: {
        section: a.str('section'),
        action: a.str('action'),
        actor: a.str('actor'),
        from: time('from'),
        to: time('to'),
        q: a.str('search'),
        page: a.int('page', 1, 10000),
        per_page: a.int('per-page', 1, 100),
      },
    })
    ctx.out(r, () => {
      if (!r.items.length) return 'Записей нет.'
      const { bold, dim } = ctx.pal
      const lines = r.items.map((i: Json) => {
        const who = i['actor']['type'] === 'system' ? 'система' : `${i['actor']['name'] ?? ''}${i['actor']['api_key_name'] ? ` (ключ «${i['actor']['api_key_name']}»)` : ''}`
        const head = `${dim(when(i['created_at']))}  ${bold(clean(i['title']))}${i['target'] ? clean(`: ${i['target']['label']}`) : ''} — ${clean(who)}`
        const changes = (i['changes'] ?? []).map((c: Json) => `    ${clean(c['label'])}: ${clean(c['before']) || '—'} → ${clean(c['after']) || '—'}`)
        return [head, ...changes].join('\n')
      })
      return `${lines.join('\n')}\n\n${pageLine(r)}`
    })
  },
}
