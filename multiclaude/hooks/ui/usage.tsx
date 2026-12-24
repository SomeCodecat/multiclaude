import type { EngineInterface } from 'claude-code'
import type { UsageRow, UsageView } from '../../types'
import { dollars, nextPeriod, readUsage, readUsageView, setUsageView } from '../loaders'
import { later, run } from '../state'
import type { PaneRender } from '../state'
import { tokens } from '../../scripts/lib/format.mjs'
import { cell, gap, note, right, section } from './kit'
import type { Key, Ui } from './kit'

export async function usageTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const u = await readUsage($)
  const v: UsageView = await readUsageView($)
  const keys: Key[] = [
    { do: 'period', label: `period ${v.period}`, onPress: () => { void setUsageView($, { period: nextPeriod(v.period) }) } },
    { do: 'split', label: v.split ? 'in + out together' : 'in / out apart', onPress: () => { void setUsageView($, { split: !v.split }) } },
    { do: 'refresh', onPress: () => later({ do: 'usage', period: v.period }) },
  ]
  const busy = run.usageBusy ? ' · counting…' : ''
  if (!u) return { state: `${v.period}${busy}`, keys, body: note(ui, run.usageBusy ? 'loading' : 'empty', run.usageBusy ? 'Counting tokens (the first count reads the whole history)' : 'No figures yet.', run.usageBusy ? '' : 'Press r to count.') }
  // the figures up are the ones of u.period until the new ones are in
  const span = u.period === 'today' ? 'today' : u.period === 'all' ? `everything since ${u.from ?? '—'}` : `${u.period}, from ${u.from ?? '—'}`
  const COL = 9, heads = v.split ? ['input', 'cached', 'output', '≈ $'] : ['tokens', '≈ $']
  const NAME = Math.max(14, Math.min(38, e.props.bodyColumns - heads.length * COL - 1))
  const line = (name: string, r: UsageRow, bold = false) => (
    <Box flexDirection="row"><Text bold={bold}>{cell(name, NAME)}</Text><Text bold={bold}>{(v.split ? [tokens(r.input), tokens(r.cached), tokens(r.out), dollars(r)] : [tokens(r.total), dollars(r)]).map(t => right(t, COL)).join('')}</Text></Box>
  )
  const shared = u.accounts.filter(a => u.accounts.filter(b => b.wallet === a.wallet).length > 1)
  return {
    state: `${span}${busy && u.period !== v.period ? ` · counting ${v.period}…` : busy} · ≈ $ is the API list price of the same tokens, not a bill`, keys,
    body: (
      <Box flexDirection="column">
        {u.error && note(ui, 'error', `Counting failed: ${u.error}`, 'The figures below are the last ones that worked. r counts again.')}
        <Text dimColor>{' '.repeat(NAME) + heads.map(h => right(h, COL)).join('')}</Text>
        {line('All', u.totals, true)}
        {u.wallets.map(x => line(` ${x.wallet}`, x))}
        {shared.length > 0 && gap(ui)}
        {shared.length > 0 && section(ui, 'By account')}
        {shared.map(a => line(` ${a.wallet} ${a.label.split('@')[0] ?? a.label}`, a))}
        {u.models.length > 0 && gap(ui)}
        {u.models.length > 0 && section(ui, 'By model')}
        {u.models.map(m => line(` ${m.tier || m.model}${m.priced ? '' : ' (no price)'}`, m))}
        {u.modelCount > u.models.length && <Text dimColor>{` … and ${u.modelCount - u.models.length} more`}</Text>}
      </Box>
    ),
  }
}
