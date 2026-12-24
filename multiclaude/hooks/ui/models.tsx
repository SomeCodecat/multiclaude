import type { EngineInterface } from 'claude-code'
import type { Routing } from '../../types'
import { readRouting } from '../loaders'
import { later, run } from '../state'
import type { PaneRender } from '../state'
import { cell, cut, gap, indent, note, row, section } from './kit'
import type { Key, Ui } from './kit'

const NAME: Record<string, string> = { agy: 'AGY', codex: 'Codex', vibe: 'Vibe', claude: 'Claude' }
const STAYS = 'the talk with you, decisions, edits of a few lines, checking every result, and whatever nobody else has room for.'
// "93 of 100 for review, 11 own grades · its turn" → "its turn": the figures have their own columns.
const reason = (why: string) => why.split(' · ').slice(1).join(' · ')

function byWork(ui: Ui, r: Routing, columns: number): JSX.Element {
  const { Box } = ui
  const left = new Map<string, string[]>()
  for (const [kind, k] of Object.entries(r.kinds)) for (const l of k.left) { const t = `${cell(NAME[l.provider] ?? l.provider, 7)}${l.why}`; left.set(t, [...(left.get(t) ?? []), kind]) }
  const kinds = Object.entries(r.kinds)
  return (
    <Box flexDirection="column">
      {kinds.map(([kind, k]) => (
        <Box flexDirection="column">
          {section(ui, kind, k.what)}
          {k.order.length === 0 ? note(ui, 'empty', '   nobody has room for this now: Claude does it') : k.order.map((o, i) => row(ui, {
            key: `${kind}-${i}`, name: o.name, width: Math.min(24, Math.max(18, columns - 60)), value: String(o.rating).padStart(3),
            hint: cut([(o.own ? `${o.passed} of ${o.own} passed` : '').padEnd(15), i === 0 ? `next${reason(o.why) ? `: ${reason(o.why)}` : ''}` : reason(o.why)].join('  ').trimEnd(), Math.max(10, columns - 32)),
          }))}
        </Box>
      ))}
      {left.size ? gap(ui) : null}
      {left.size ? section(ui, 'Left out now') : null}
      {[...left].map(([t, on]) => indent(ui, `${t}${on.length < kinds.length ? ` (${on.join(', ')})` : ''}`))}
      {gap(ui)}
      {section(ui, 'Stays with Claude')}
      {indent(ui, STAYS)}
      {gap(ui)}
      {indent(ui, `The number is what people say about the model for this work (0–100, ${r.asOf}), moved by your own grades. The next job goes to the best one that has quota to spare and has not had its share; when it refuses, the one below takes over.`, { by: 0 })}
    </Box>
  )
}
function byModel(ui: Ui, r: Routing): JSX.Element {
  const { Box } = ui
  const now = r.models.filter(m => m.current)
  return (
    <Box flexDirection="column">
      {now.map(m => (
        <Box flexDirection="column">
          {section(ui, m.name, NAME[m.provider] ?? m.provider)}
          {indent(ui, Object.keys(r.kinds).filter(k => m.ratings?.[k] != null).sort((a, b) => m.ratings![b]! - m.ratings![a]!).map(k => `${k} ${m.ratings![k]}${m.thin?.includes(k) ? '?' : ''}`).join(' · ') || 'not rated yet')}
          {indent(ui, `good at: ${m.good}`)}
          {indent(ui, `watch out: ${m.watch}`)}
        </Box>
      ))}
      {gap(ui)}
      {indent(ui, `? = few people wrote about it. ${r.models.length - now.length} more models are rated but not offered by your providers now.`, { by: 0 })}
    </Box>
  )
}

export async function modelsTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const r = await readRouting($)
  if (!r?.asOf) return { state: 'reading…', keys: [], body: r?.error ? note(ui, 'error', r.error, 'It is read again every 30 seconds.') : note(ui, 'loading', 'Reading models, grades and wallets') }
  const d = r.delegation, { Box } = ui
  const keys: Key[] = [{ do: 'turn', label: run.byModel ? 'by work' : 'by model', onPress: () => { run.byModel = !run.byModel; $.ui.invalidate('ui.render') } }]
  if (d.by !== 'CLAUDE.md') keys.push({ do: 'delegation', label: `switch delegation ${d.on && d.by !== 'chat' ? 'off' : 'on'} here`, onPress: () => later({ do: 'delegation', on: !(d.on && d.by !== 'chat') }) })
  return {
    state: `delegation ${d.on ? `on${d.by === 'chat' ? ' for this chat, off for the project' : ''}` : 'off for this project'} · ratings of ${r.asOf}`, tone: d.on ? 'neutral' as const : 'warn' as const, keys,
    body: (
      <Box flexDirection="column">
        {d.on ? null : indent(ui, d.by === 'CLAUDE.md' ? `${d.file} says "orchestrate: off". Remove that line to switch it on.` : 'Claude does everything itself here. A job you ask for by name still runs.', { by: 0, tone: 'warn' })}
        {d.on ? null : gap(ui)}
        {run.byModel ? byModel(ui, r) : byWork(ui, r, e.props.bodyColumns)}
      </Box>
    ),
  }
}
