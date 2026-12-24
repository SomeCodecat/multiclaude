import type { EngineInterface } from 'claude-code'
import { failuresOf, forget, nextPeriod, readUsageView, scoreOf, setUsageView } from '../loaders'
import { fmtDur, later } from '../state'
import type { PaneRender } from '../state'
import { tokens, usd } from '../../scripts/lib/format.mjs'
import { TONES, cell, cut, gap, indent, meter, note, section, toneOf } from './kit'
import type { Key, Ui } from './kit'
import { confirmed } from './confirm'

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null)

export async function resultsTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const { period } = await readUsageView($)
  const score = scoreOf(period), failed = failuresOf(period)
  const review = confirmed($, 'review-failures', 'ask AGY why runs failed', 'press g again: one AGY job reads the failure log (its quota)', () => later({ do: 'review-failures', period }))
  const keys: Key[] = [
    { do: 'period', label: `period ${period}`, onPress: () => { void setUsageView($, { period: nextPeriod(period) }) } },
    { do: 'refresh', onPress: () => { forget($, 'scorecard.mjs'); forget($, 'failures.mjs') } },
    ...(failed.data?.length ? [{ do: 'review' as const, ...review }] : []),
  ]
  const rows = score.data?.rows ?? [], bad = failed.data ?? []
  const C = e.props.bodyColumns, NAME = Math.max(20, Math.min(34, C - 40)), BAR = C >= 100 ? 14 : 6
  const runs = rows.reduce((n, r) => n + r.runs, 0)
  const kinds = new Map<string, { n: number; why: string; fix: string }>()
  for (const f of bad) { const k = kinds.get(f.class) ?? { n: 0, why: f.why, fix: f.fix }; k.n++; kinds.set(f.class, k) }
  const many = (n: number, one: string, more: string) => (n ? `${n} ${n === 1 ? one : more}` : '')
  const extra = [many(score.data?.bakeoffs.length ?? 0, 'comparison of models on the same task', 'comparisons of models on the same task'), many(score.data?.ungraded.length ?? 0, 'run Claude has not checked', 'runs Claude has not checked')].filter(Boolean)
  return {
    state: `${period === 'all' ? 'all runs' : period} · ${runs} run${runs === 1 ? '' : 's'} · ${bad.length} failed${score.busy ? ' · reading…' : ''}`, keys,
    body: (
      <Box flexDirection="column">
        {section(ui, 'Models', 'passed = share of the runs Claude checked and accepted')}
        {score.error && note(ui, 'error', `The results could not be read: ${score.error}`, 'r reads them again.')}
        {!score.data && !score.error && note(ui, 'loading', 'Reading the results')}
        {score.data && !rows.length && note(ui, 'empty', 'No finished runs in this period.', 'p shows a longer one.')}
        {rows.length > 0 && <Text dimColor>{`${cell('', NAME)}${cell('passed', BAR + 7)}${cell('checked', 9)}${cell('runs', 6)}stuck`}</Text>}
        {rows.map(r => {
          const duel = score.data!.headToHead.find(x => x.delegate === r.delegate && x.model === r.model)
          const counted = r.runs - r.infra, stuck = pct(r.stuck, counted)
          return (
            <Box flexDirection="column">
              <Box flexDirection="row">
                <Text>{cell(` ${r.tier || r.model}`, NAME)}</Text>{meter(ui, pct(r.pass, r.graded), BAR, 'good')}
                <Text>{`  ${cell(String(r.graded), 9)}${cell(String(r.runs), 6)}`}</Text><Text color={TONES[stuck ? toneOf(stuck * 3, 'used') : 'neutral']}>{stuck == null ? '–' : `${stuck}%`}</Text>
              </Box>
              {C >= 100 || r.verdict ? <Text dimColor wrap="truncate-end">{`   ${[r.delegate, r.graded ? `${r.pass} passed, ${r.rework} reworked, ${r.fail} failed` : '', duel ? `same task as others: won ${duel.won}, tied ${duel.tied}, lost ${duel.lost}` : '', r.verdict ? `${r.verdict}${r.watched ? ' (information only)' : ''}${r.why ? ` — ${r.why}` : ''}` : '', r.medDur != null ? `usually ${fmtDur(Math.round(r.medDur))}` : '', r.medTokens != null ? `${tokens(r.medTokens)} tokens` : '', (r.cost ?? 0) > 0 ? `${r.costApprox ? '≈ ' : ''}${usd(r.cost!)} in all` : ''].filter(Boolean).join(' · ')}`}</Text> : null}
            </Box>
          )
        })}
        {extra.length > 0 && <Text dimColor>{` ${extra.join(' · ')}`}</Text>}
        {gap(ui)}
        {section(ui, 'Failed runs', bad.length ? 'why, and what to change' : '')}
        {failed.error && note(ui, 'error', `The failure log could not be read: ${failed.error}`, 'r reads it again.')}
        {failed.data && !bad.length && note(ui, 'empty', 'None in this period.')}
        {[...kinds].sort((a, b) => b[1].n - a[1].n).map(([k, x]) => (
          <Box flexDirection="column">
            <Text wrap="wrap">{` ${k} ×${x.n}  ${x.why}`}</Text>
            {indent(ui, `→ ${x.fix}`)}
          </Box>
        ))}
        {bad.length > 0 && gap(ui)}
        {bad.slice(0, 8).map(f => <Text dimColor wrap="truncate-end">{cut(` ${f.ts.slice(5, 16).replace('T', ' ')}  ${f.model}  ${f.class}  ${f.label || f.prompt || ''}`, C)}</Text>)}
      </Box>
    ),
  }
}
