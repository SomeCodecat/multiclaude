import type { EngineInterface } from 'claude-code'
import type { Tab } from '../../types'

// The one way a tab is drawn. A tab says WHAT it shows (state line, keys, rows); how a header, a row,
// a bar or a key line looks is decided here only. Colours carry a meaning, never a brand: the caller
// says whether a high figure is good (a pass rate) or bad (a used %), nothing guesses it from text.
export type Ui = ReturnType<EngineInterface['ui']['resolve']>
export type Tone = 'good' | 'warn' | 'bad' | 'neutral'
export const TONES: Record<Tone, string | undefined> = { good: 'success', warn: 'warning', bad: 'error', neutral: undefined }

// Every letter the window knows. A tab names the action, not the letter, so a letter means the same everywhere.
export const KEYS = {
  back: ['b', 'back'], refresh: ['r', 'refresh'], period: ['p', 'period'], split: ['i', 'in / out'],
  clear: ['c', 'clear finished'], cancel: ['x', 'cancel'], extend: ['e', '+5 min'], auto: ['a', 'auto-switch'],
  review: ['g', 'ask for a review'], rules: ['u', 'rules'], shadows: ['s', 'shadows'], parallel: ['n', 'at once'],
  turn: ['m', 'by model'], delegation: ['o', 'delegation'], fix: ['f', 'fix all'], checks: ['v', 'all checks'],
} as const
export type Action = keyof typeof KEYS
export type Key = { do: Action; label?: string; onPress: () => void }
/** What a tab hands to the frame. */
export type TabView = { state: string; tone?: Tone; keys: Key[]; body: JSX.Element }

export const cut = (t: string, n: number) => (t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t)
export const cell = (t: string, n: number) => cut(t, n - 1).padEnd(n)
export const right = (t: string, n: number) => cut(t, n).padStart(n)
const title = (t: string) => t[0]!.toUpperCase() + t.slice(1)

// The tab names that fit around the active one.
export function tabWindow(tabs: Tab[], active: Tab, columns: number): { shown: Tab[]; before: boolean; after: boolean } {
  let from = 0, to = tabs.length
  const width = () => tabs.slice(from, to).reduce((n, t) => n + t.length + 1, 1) + (from > 0 ? 2 : 0) + (to < tabs.length ? 2 : 0)
  const at = tabs.indexOf(active)
  while (width() > columns && to - from > 1) { if (to - 1 - at >= at - from) to--; else from++ }
  return { shown: tabs.slice(from, to), before: from > 0, after: to < tabs.length }
}

export function frame(ui: Ui, o: { tab: Tab; tabs: Tab[]; columns: number; go: (tab: Tab) => void; view: TabView; keysFirst?: boolean }): JSX.Element {
  const { Box, Text, Button } = ui
  const { tab, tabs, columns, go, view } = o
  const at = tabs.indexOf(tab)
  const w = tabWindow(tabs, tab, columns)
  const step = (by: number) => () => go(tabs[(at + by + tabs.length) % tabs.length]!)
  // the key line, broken where the pane ends
  const keys = view.keys.map(k => ({ ...k, letter: KEYS[k.do][0], text: k.label ?? KEYS[k.do][1] }))
  const lines: (typeof keys)[] = [[]]
  let used = 28   // `[: tab before   ]: tab after` in front
  for (const k of keys) {
    const n = k.text.length + 6
    if (used + n > columns && lines[lines.length - 1]!.length) { lines.push([]); used = 0 }
    lines[lines.length - 1]!.push(k); used += n
  }
  const keyLine = (
    <Box key="keys" flexDirection="column">
      {lines.map((line, i) => (
        <Box flexDirection="row">
          {i === 0 && <Button key="prev-tab" hotkey="[" label="tab before" plain onPress={step(-1)} />}
          {i === 0 && <Text>{'   '}</Text>}
          {i === 0 && <Button key="next-tab" hotkey="]" label="tab after" plain onPress={step(1)} />}
          {line.map(k => <Box flexDirection="row"><Text>{i === 0 || k !== line[0] ? '   ' : ''}</Text><Button key={k.do} hotkey={k.letter} label={k.text} plain onPress={k.onPress} /></Box>)}
        </Box>
      ))}
    </Box>
  )
  return (
    <Box flexDirection="column">
      <Box key="name" flexDirection="row"><Text bold>multiclaude</Text><Text dimColor>{'  delegates, wallets and models in one place'}</Text></Box>
      <Box key="tabs" flexDirection="row">
        {w.before && <Text dimColor>{'… '}</Text>}
        {w.shown.map(t => t === tab
          ? <Box key={`tab-${t}`} flexDirection="row"><Box key="active-tab"><Text bold inverse>{title(t)}</Text></Box><Text>{' '}</Text></Box>
          : <Box key={`tab-${t}`} flexDirection="row"><Button key={`go-${t}`} label={title(t)} plain onPress={() => go(t)} /><Text>{' '}</Text></Box>)}
        {w.after && <Text dimColor>…</Text>}
      </Box>
      <Box key="state" flexDirection="row"><Text color={TONES[view.tone ?? 'neutral']} dimColor={!view.tone || view.tone === 'neutral'} wrap="truncate-end">{cut(view.state, columns)}</Text></Box>
      {o.keysFirst ? keyLine : null}
      <Text>{' '}</Text>
      <Box key="body" flexDirection="column">{view.body}</Box>
      {o.keysFirst ? null : <Text>{' '}</Text>}
      {o.keysFirst ? null : keyLine}
    </Box>
  )
}

export function section(ui: Ui, name: string, hint = ''): JSX.Element {
  const { Box, Text } = ui
  return <Box flexDirection="row"><Text bold>{name}</Text>{hint ? <Text dimColor wrap="truncate-end">{`  ${hint}`}</Text> : null}</Box>
}
/** Text that wraps under its own start, `by` cells in. */
export function indent(ui: Ui, text: string, o: { by?: number; tone?: Tone } = {}): JSX.Element {
  const { Box, Text } = ui
  return <Box paddingLeft={o.by ?? 3}><Text color={o.tone ? TONES[o.tone] : undefined} dimColor={!o.tone} wrap="wrap">{text}</Text></Box>
}
export function gap(ui: Ui): JSX.Element {
  const { Text } = ui
  return <Text>{' '}</Text>
}

/** One line: `1: name  value  hint`. The number is there when a press does something (the first ten rows, 0 for the tenth, or `digit`). */
export function row(ui: Ui, o: { key: string; at?: number; digit?: string; name: string; width?: number; value?: string; tone?: Tone; hint?: string; dim?: boolean; bold?: boolean; onPress?: () => void }): JSX.Element {
  const { Box, Text, Button } = ui
  const digit = o.digit ?? (o.at !== undefined && o.at < 10 ? String((o.at + 1) % 10) : undefined)
  const name = o.width ? cell(o.name, o.width) : o.name
  return (
    <Box key={`row-${o.key}`} flexDirection="row">
      {o.onPress
        ? <Box flexDirection="row">{digit ? null : <Text>{'   '}</Text>}<Button key={o.key} hotkey={digit} label={name.trimEnd()} plain onPress={o.onPress} /><Text>{' '.repeat(name.length - name.trimEnd().length)}</Text></Box>
        : <Text dimColor={o.dim} bold={o.bold} wrap="truncate-end">{`   ${name}`}</Text>}
      {o.value ? <Text color={TONES[o.tone ?? 'neutral']} bold={o.tone !== undefined && o.tone !== 'neutral'} dimColor={o.dim} wrap="truncate-end">{o.value}</Text> : null}
      {o.hint ? <Text dimColor wrap="truncate-end">{`  ${o.hint}`}</Text> : null}
    </Box>
  )
}

/** The three states every tab has besides its data. `todo` = what the person can do about it. */
export function note(ui: Ui, kind: 'loading' | 'empty' | 'error', text: string, todo = ''): JSX.Element {
  const { Box, Text } = ui
  return (
    <Box flexDirection="column">
      <Text color={kind === 'error' ? TONES.bad : undefined} dimColor={kind !== 'error'} wrap="wrap">{kind === 'loading' ? `${text}…` : text}</Text>
      {todo ? <Text dimColor wrap="wrap">{todo}</Text> : null}
    </Box>
  )
}

export const toneOf = (pct: number | null | undefined, meaning: 'used' | 'good'): Tone =>
  pct == null ? 'neutral' : meaning === 'used' ? (pct >= 85 ? 'bad' : pct >= 60 ? 'warn' : 'good') : pct >= 70 ? 'good' : pct >= 50 ? 'warn' : 'bad'
export function meter(ui: Ui, pct: number | null | undefined, width: number, meaning: 'used' | 'good'): JSX.Element {
  const { Box, Text } = ui
  const n = pct == null ? 0 : Math.max(0, Math.min(width, Math.round((pct / 100) * width)))
  return (
    <Box flexDirection="row">
      <Text color={TONES[toneOf(pct, meaning)]}>{'█'.repeat(n)}</Text><Text dimColor>{'░'.repeat(width - n)}</Text>
      <Text color={TONES[toneOf(pct, meaning)]}>{pct == null ? '    –' : `${Math.round(pct)}%`.padStart(5)}</Text>
    </Box>
  )
}
