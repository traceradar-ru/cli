import { GLOBAL, type Command } from '../command.js'
import { UsageError } from '../errors.js'

/** Варианты для последнего слова. words — всё после «traceradar», последнее — то, что дописывается. */
export function complete(root: Command, words: string[]): string[] {
  const last = words.at(-1) ?? ''
  const before = words.slice(0, -1)
  if (before.includes('--')) return []
  let c = root
  for (const w of before) {
    const next = c.commands?.find((x) => x.name === w)
    if (next) c = next
  }
  const options = { ...GLOBAL, ...c.options }
  const prev = before.at(-1)
  const waiting = prev?.startsWith('--') ? options[prev.slice(2)] : undefined
  let list: string[]
  if (waiting?.value) list = [...(waiting.choices ?? [])]
  else if (last.startsWith('-'))
    list = Object.entries(options).flatMap(([n, o]) => (o.negatable ? [`--${n}`, `--no-${n}`] : [`--${n}`]))
  else list = (c.commands ?? []).filter((x) => !x.hidden).map((x) => x.name)
  return list.filter((x) => x.startsWith(last))
}

const SCRIPTS: Record<string, string> = {
  bash: `_traceradar() {
  local -a words
  words=("\${COMP_WORDS[@]:1:COMP_CWORD}")
  local IFS=$'\\n'
  COMPREPLY=($(traceradar __complete -- "\${words[@]}" 2>/dev/null))
}
complete -o default -F _traceradar traceradar`,
  zsh: `#compdef traceradar
_traceradar() {
  local -a items
  items=("\${(@f)$(traceradar __complete -- "\${(@)words[2,CURRENT]}" 2>/dev/null)}")
  if [[ -n "$items[1]" ]]; then compadd -- "\${items[@]}"; else _files; fi
}
compdef _traceradar traceradar`,
  fish: `complete -c traceradar -a '(traceradar __complete -- (commandline -opc)[2..] (commandline -ct) 2>/dev/null)'`,
}

export const completion: Command = {
  name: 'completion',
  summary: 'Скрипт автодополнения для bash, zsh или fish',
  args: ['<bash|zsh|fish>'],
  details: 'Добавьте вывод в настройки оболочки — примеры ниже.',
  examples: [
    `echo 'eval "$(traceradar completion bash)"' >> ~/.bashrc`,
    `echo 'eval "$(traceradar completion zsh)"' >> ~/.zshrc     # после compinit`,
    'traceradar completion fish > ~/.config/fish/completions/traceradar.fish',
  ],
  async run(ctx, a) {
    const script = SCRIPTS[a.pos(0)]
    if (!script) throw new UsageError('Оболочка — bash, zsh или fish')
    ctx.io.stdout.write(script + '\n')
  },
}
