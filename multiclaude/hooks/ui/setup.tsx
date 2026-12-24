import type { EngineInterface } from 'claude-code'
import type { SetupRow } from '../../types'
import { askSetup, readSetup } from '../loaders'
import { later, run } from '../state'
import type { PaneRender } from '../state'
import { confirmed } from './confirm'
import { cut, gap, indent, note, row, section } from './kit'
import type { Key, Tone, Ui } from './kit'

const GROUPS: [SetupRow['group'], string, string][] = [
  ['providers', 'Providers', 'one is enough, all are used'], ['claude', 'Claude Code', ''], ['addons', 'Add-ons', 'optional, nothing here is needed'], ['herdr', 'herdr', ''],
]
const STATE: Record<SetupRow['state'], [string, Tone]> = { ready: ['ready', 'good'], 'needs-you': ['needs you', 'warn'], off: ['off', 'neutral'] }

export async function setupTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const s = await readSetup($)
  const look: Key = { do: 'refresh', label: 'check again', onPress: () => later({ do: 'look' }) }
  if (!s?.readAt) return { state: 'checking…', keys: [look], body: s?.error ? note(ui, 'error', s.error, 'r checks again.') : note(ui, 'loading', 'Checking what is installed and signed in') }
  const todo = s.rows.filter(r => r.state === 'needs-you'), canRun = todo.filter(r => r.fix?.kind === 'run')
  const keys: Key[] = [
    ...(canRun.length && !s.busy ? [{ do: 'fix' as const, onPress: () => { void askSetup($, 'all', ['fix', 'all']) } }] : []),
    { do: 'checks', label: run.setupChecks ? 'hide checks' : 'all checks', onPress: () => { run.setupChecks = !run.setupChecks; $.ui.invalidate('ui.render') } }, look,
  ]
  let at = 0
  const line = (r: SetupRow) => {
    const [word, tone] = STATE[r.state], fix = r.fix
    let hint = r.why, onPress: (() => void) | undefined
    if (s.busy === r.id || (s.busy === 'all' && canRun.includes(r))) hint = 'working on it…'
    else if (fix?.kind === 'run') { hint = r.state === 'off' ? `press to ${fix.label} · ${r.why}` : `press to ${fix.label}`; if (!s.busy) onPress = () => { void askSetup($, r.id, ['fix', r.id]) } }
    else if (fix) { hint = `press to copy the ${fix.label} line${r.state === 'off' && r.group !== 'providers' ? ` · ${r.why}` : ''}`; onPress = () => { void $.ui.copy({ text: fix.text }).then(c => $.ui.toast(c.isCopied ? `copied: ${fix.text}` : `run this in a terminal: ${fix.text}`)).catch(() => undefined) } }
    else if (!s.busy && (r.group === 'addons' || r.id === 'herdr-mascots')) {
      const c = confirmed($, `remove-${r.id}`, r.why, 'press again to remove it', () => { void askSetup($, r.id, ['addons', 'remove', r.id]) })
      hint = c.label; onPress = c.onPress
    }
    const n = onPress ? at++ : undefined
    if (n !== undefined && n > 9 && fix) hint = `${fix.kind === 'run' ? 'type' : 'in a terminal:'} ${fix.text}`   // the keys are used up
    return (
      <Box flexDirection="column">
        {row(ui, { key: `act-${r.id}`, at: n, name: r.name, width: 20, value: word.padEnd(9), tone, hint: cut(hint, Math.max(8, e.props.bodyColumns - 35)), onPress })}
        {r.state === 'needs-you' ? indent(ui, r.why) : null}
        {fix?.kind === 'paste' && r.group !== 'addons' ? indent(ui, `in a terminal:  ${fix.text}`) : null}
      </Box>
    )
  }
  return {
    state: `${s.ready ? (todo.length ? `works · ${todo.length} to do` : 'everything is ready') : 'no provider is ready yet: one of the three is enough'}${s.busy ? ' · working…' : ''}`,
    tone: (s.ready ? (todo.length ? 'warn' : 'good') : 'bad') as Tone, keys,
    body: (
      <Box flexDirection="column">
        {s.error && note(ui, 'error', s.error, 'r checks again.')}
        {GROUPS.filter(([g]) => s.rows.some(r => r.group === g)).map(([g, title, about], i) => (
          <Box flexDirection="column">{i > 0 ? gap(ui) : null}{section(ui, title, about)}{s.rows.filter(r => r.group === g).map(line)}</Box>
        ))}
        {s.note && gap(ui)}
        {s.note && <Text wrap="wrap">{s.note}</Text>}
        {gap(ui)}
        <Text dimColor wrap="wrap">{`Everything else is fine, ${s.fine.length} checks. This page looks again by itself; a plugin loads at the next start of Claude Code.`}</Text>
        {run.setupChecks ? <Box flexDirection="column">{s.fine.map(f => indent(ui, `✓ ${f}`))}</Box> : null}
        {s.notes.map(n => indent(ui, `· ${n}`, { by: 0 }))}
      </Box>
    ),
  }
}
