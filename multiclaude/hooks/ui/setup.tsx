import type { EngineInterface } from 'claude-code'
import { companionAction, readCompanions, refreshCompanions } from '../loaders'
import type { PaneRender } from '../state'
import { gap, indent, note, row, section } from './kit'
import type { Ui } from './kit'

export async function setupTab($: EngineInterface, _e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const c = await readCompanions($)
  const keys = [{ do: 'refresh' as const, onPress: () => { void refreshCompanions($) } }]
  if (!c) return { state: 'reading…', keys, body: note(ui, 'loading', 'Reading what is installed') }
  return {
    state: `add-ons · optional, nothing here is needed${c.busy ? ` · working on ${c.busy}…` : ''}`, keys,
    body: (
      <Box flexDirection="column">
        {c.error && note(ui, 'error', c.error, 'r reads again.')}
        {c.list.map((x, i) => (
          <Box flexDirection="column">
            {x.section && x.section !== c.list[i - 1]?.section ? <Box flexDirection="column">{i > 0 ? gap(ui) : null}{section(ui, x.section)}</Box> : null}
            {row(ui, {
              key: `act-${x.name}`, at: i, name: x.name, width: 16, value: c.busy === x.name ? (x.installed ? 'removing…' : 'installing…') : x.state, tone: x.enabled ? (/missing|not found/.test(x.state) ? 'warn' : 'good') : 'neutral',
              hint: c.busy ? '' : x.installed ? 'press to remove' : 'press to install',
              onPress: c.busy ? undefined : () => { void companionAction($, x.installed ? 'remove' : 'add', x.name).catch(() => undefined) },
            })}
            {indent(ui, x.what)}
          </Box>
        ))}
        {c.note && gap(ui)}
        {c.note && <Text wrap="wrap">{c.note}</Text>}
        {gap(ui)}
        <Text dimColor wrap="wrap">{c.cli ? 'A plugin loads at the next start of Claude Code.' : 'The claude command is not on PATH: adding writes the plugin to settings.json and Claude Code installs it at its next start.'}</Text>
      </Box>
    ),
  }
}
