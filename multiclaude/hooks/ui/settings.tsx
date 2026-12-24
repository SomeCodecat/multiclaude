import type { EngineInterface } from 'claude-code'
import type { Settings } from '../../types'
import { shadowParallel } from '../shadows'
import { DEFAULT_SETTINGS, readSettings, run, saveSettings } from '../state'
import type { PaneRender } from '../state'
import { note, row } from './kit'
import type { Ui } from './kit'

type Opt = [value: string, label: string]
type Line = { n: string; name: string; now: string; opts: Opt[]; set: (v: string) => Partial<Settings>; pi?: true; herdr?: boolean }
const ON_OFF: Opt[] = [['on', 'on'], ['off', 'off']]
const on = (b: boolean) => (b ? 'on' : 'off')

// Every setting: its number, its value now, and the values a press goes round. The pane and the text print read this.
export function settingLines(s: Settings): Line[] {
  const lines: Line[] = [
    { n: '1', name: 'herdr: what each agent does', now: on(s.herdrActivity !== false), opts: ON_OFF, set: v => ({ herdrActivity: v === 'on' }), herdr: true },
    { n: '2', name: 'herdr: inbox', now: on(s.herdrInbox !== false), opts: ON_OFF, set: v => ({ herdrInbox: v === 'on' }), herdr: true },
    { n: '1', name: 'Open when orchestration starts', now: on(s.openOnOrchestrate), opts: ON_OFF, set: v => ({ openOnOrchestrate: v === 'on' }), herdr: false },
    { n: '2', name: 'Open on every dispatch', now: on(s.openOnDispatch), opts: ON_OFF, set: v => ({ openOnDispatch: v === 'on' }), herdr: false },
    { n: '3', name: 'Close when idle', now: String(s.autoClose), opts: [['0', 'never'], ['30', 'after 30 s'], ['120', 'after 2 min'], ['600', 'after 10 min']], set: v => ({ autoClose: Number(v) || 0 }) },
    { n: '4', name: 'Jobs listed', now: s.show, opts: [['all', 'all of this chat'], ['recent', 'running + last 5']], set: v => ({ show: v === 'recent' ? 'recent' : 'all' }) },
    { n: '5', name: 'Live lines per running job', now: String(s.tail), opts: ['0', '1', '2', '3', '5'].map((v): Opt => [v, v]), set: v => ({ tail: Number(v) || 0 }) },
    { n: '6', name: 'Show Claude subagents', now: on(s.claude !== false), opts: ON_OFF, set: v => ({ claude: v === 'on' }) },
    { n: '7', name: 'Wallet rows in the status line', now: on(s.statusline !== false), opts: ON_OFF, set: v => ({ statusline: v === 'on' }), herdr: false },
    { n: '8', name: 'Shadow runs on pi', now: on(!!s.shadow), opts: ON_OFF, set: v => ({ shadow: v === 'on' }), pi: true },
    { n: '9', name: 'Shadow runs at once', now: String(shadowParallel(s.shadowParallel)), opts: ['1', '2', '4', '8'].map((v): Opt => [v, v]), set: v => ({ shadowParallel: Number(v) }), pi: true },
    { n: '0', name: 'Subagent steering', now: s.steer, opts: ['off', 'advise', 'enforce'].map((v): Opt => [v, v]), set: v => ({ steer: v as Settings['steer'] }) },
  ]
  // herdr: true = only inside herdr, false = only outside it (herdr shows jobs and wallets itself)
  return lines.filter(l => (run.piOn || !l.pi) && (l.herdr === undefined || l.herdr === run.inHerdr))
}
const shown = (l: Line) => l.opts.find(o => o[0] === l.now)?.[1] ?? l.now
const next = (l: Line) => l.opts[(Math.max(0, l.opts.findIndex(o => o[0] === l.now)) + 1) % l.opts.length]![0]

const NOTES = [
  'Steering: advise suggests a cheaper model for Claude subagents. Enforce picks one (Haiku for read-only agents, Sonnet otherwise) when a Fable, Mythos or Opus chat names none.',
  'Close when idle waits until a job has ended while the window was open, and never closes it while it has the keyboard.',
]
export async function settingsTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const s = { ...DEFAULT_SETTINGS, ...(await readSettings($)) }
  const NAME = Math.min(36, e.props.bodyColumns - 20)
  return {
    state: 'a number changes the setting · kept for every session', keys: [],
    body: (
      <Box flexDirection="column">
        {settingLines(s).map(l => row(ui, { key: `set-${l.n}`, digit: l.n, name: l.name, width: NAME, value: shown(l), bold: true, onPress: () => { void saveSettings($, l.set(next(l))) } }))}
        <Text>{' '}</Text>
        {run.piOn && s.shadow && run.piReady === false ? note(ui, 'error', 'Shadow runs are on, but pi is not installed or lists no model, so none starts.', 'pi --list-models in a terminal shows what pi can reach.') : null}
        {run.inHerdr ? <Text dimColor wrap="wrap">herdr shows jobs and wallets itself: this window opens only when you ask for it, and the wallet rows stay hidden (MULTICLAUDE_HERDR=0 turns that off). The first two settings are what this chat tells herdr.</Text> : null}
        {NOTES.map(t => <Text dimColor wrap="wrap">{t}</Text>)}
      </Box>
    ),
  }
}
export const settingsText = (s: Settings) => settingLines({ ...DEFAULT_SETTINGS, ...s }).map(l => `  ${l.name.padEnd(36)}${shown(l)}`).join('\n')
