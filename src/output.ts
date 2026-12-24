// Вывод в терминал. Всё, что пришло из API, — недоверенный текст: перед печатью убираются управляющие, невидимые
// и меняющие направление символы, чтобы название сервера не могло подделать вывод или управлять терминалом.

const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029\u115f\u1160\u3164\uffa0]/gu
const BREAKS = /\r\n?|[\n\v\f\u0085\u2028\u2029]/g

/** Одна строка безопасного текста: переводы строк и табуляция — пробелы. */
export function clean(v: unknown): string {
  return String(v ?? '').replace(BREAKS, ' ').replace(/\t/g, ' ').replace(INVISIBLE, '')
}

/** Безопасный многострочный текст. */
export function cleanText(v: unknown): string {
  return String(v ?? '')
    .replace(BREAKS, '\n')
    .split('\n')
    .map((l) => l.replace(/\t/g, '    ').replace(INVISIBLE, ''))
    .join('\n')
}

/** JSON с теми же данными, но опасные для терминала символы — в виде \uXXXX. */
export function toJson(v: unknown): string {
  return JSON.stringify(v, null, 2).replace(INVISIBLE, (c) =>
    c === '\n'
      ? c
      : Array.from({ length: c.length }, (_, i) => '\\u' + c.charCodeAt(i).toString(16).padStart(4, '0')).join(''),
  )
}

const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}/u

/** Ширина строки в знакоместах терминала. */
export function width(s: string): number {
  let n = 0
  for (const ch of s) n += /\p{M}/u.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1
  return n
}

/** Обрезать до n знакомест с многоточием. */
export function clip(s: string, n: number): string {
  if (width(s) <= n) return s
  let out = ''
  let w = 0
  for (const ch of s) {
    w += width(ch)
    if (w > n - 1) break
    out += ch
  }
  return out + '…'
}

export type Paint = (s: string) => string

export interface Palette {
  bold: Paint
  dim: Paint
  red: Paint
  green: Paint
  yellow: Paint
}

export function palette(on: boolean): Palette {
  const c = (open: number, close: number): Paint => (s) => (on && s ? `\u001b[${open}m${s}\u001b[${close}m` : s)
  return { bold: c(1, 22), dim: c(2, 22), red: c(31, 39), green: c(32, 39), yellow: c(33, 39) }
}

/** Ячейка: данные API или готовый текст с цветом. */
export type Cell = string | number | boolean | null | undefined | { text: unknown; paint?: Paint | undefined }

const MAX_CELL = 60

/** Ровная таблица; ячейки очищаются здесь же. */
export function table(head: string[], rows: Cell[][], pal: Palette): string {
  const cells = rows.map((r) =>
    r.map((c) => {
      const raw = c !== null && typeof c === 'object' ? c.text : c
      const text = clip(clean(raw === true ? 'да' : raw === false ? 'нет' : raw), MAX_CELL) || '—'
      return { text, paint: c !== null && typeof c === 'object' ? c.paint : undefined }
    }),
  )
  const widths = head.map((h, i) => Math.max(width(h), ...cells.map((r) => width(r[i]?.text ?? ''))))
  const line = (r: { text: string; paint?: Paint | undefined }[]): string =>
    r
      .map((c, i) => {
        const pad = i === r.length - 1 ? '' : ' '.repeat((widths[i] ?? 0) - width(c.text))
        return (c.paint ? c.paint(c.text) : c.text) + pad
      })
      .join('  ')
      .trimEnd()
  return [line(head.map((text) => ({ text, paint: pal.dim }))), ...cells.map(line)].join('\n')
}

/** Список «подпись: значение», значения очищены; пустые строки пропускаются. */
export function facts(rows: [string, Cell][], pal: Palette): string {
  const list = rows.flatMap(([k, c]) => {
    const raw = c !== null && typeof c === 'object' ? c.text : c
    if (raw === undefined || raw === null || raw === '') return []
    const text = cleanText(raw === true ? 'да' : raw === false ? 'нет' : raw)
    return [{ k, text, paint: c !== null && typeof c === 'object' ? c.paint : undefined }]
  })
  const w = Math.max(0, ...list.map((r) => width(r.k)))
  return list
    .map(({ k, text, paint }) => {
      const pad = ' '.repeat(w - width(k) + 2)
      const body = text.split('\n').join('\n' + ' '.repeat(w + 3))
      return pal.dim(k + ':') + pad + (paint ? paint(body) : body)
    })
    .join('\n')
}

/** Дата API → местное время «2026-12-09 13:14». */
export function when(iso: unknown): string {
  if (typeof iso !== 'string' || !iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return clean(iso)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Секунды → «1 д 2 ч», «32 мин 50 с». */
export function duration(sec: unknown): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec)) return ''
  const s = Math.max(0, Math.round(sec))
  const parts: [number, string][] = [
    [Math.floor(s / 86400), 'д'],
    [Math.floor((s % 86400) / 3600), 'ч'],
    [Math.floor((s % 3600) / 60), 'мин'],
    [s % 60, 'с'],
  ]
  const shown = parts.filter(([n]) => n > 0).slice(0, 2)
  return shown.length ? shown.map(([n, u]) => `${n} ${u}`).join(' ') : '0 с'
}

/** «1 сервер», «2 сервера», «5 серверов». */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 100
  const b = n % 10
  return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many}`
}
