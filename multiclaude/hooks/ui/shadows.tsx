import type { EngineInterface } from 'claude-code'
import { reviewPairs } from '../commands'
import { forget, pairText, rateRun, rulesText, shadowsOf } from '../loaders'
import { shadowParallel } from '../shadows'
import { fmtDur, readSettings, readView, run, saveSettings } from '../state'
import type { PaneRender } from '../state'
import { showTab } from '../window'
import { confirmed } from './confirm'
import { cell, gap, meter, note, row, section } from './kit'
import type { Key, Ui } from './kit'

const GRADES = [['pass', 'accepted as it is'], ['rework', 'usable after a fix'], ['fail', 'thrown away']] as const

export async function shadowsTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const v = await readView($)
  const s = await readSettings($)
  const back: Key = { do: 'back', onPress: () => { void showTab($, { tab: 'shadows' }) } }
  if (v.id === 'rules') {
    const r = rulesText()
    return { state: 'the working rules pi gets with every task', keys: [back], body: r.data ? <Text wrap="wrap">{r.data}</Text> : note(ui, r.error ? 'error' : 'loading', r.error ?? 'Reading the rules') }
  }
  if (v.id) {
    const r = pairText(v.id)
    return {
      state: `pair ${v.id}`, keys: [back],
      body: (
        <Box flexDirection="column">
          {section(ui, 'Rate this pi run')}
          {GRADES.map(([g, what], i) => row(ui, { key: `rate-${g}`, at: i, name: g, width: 9, hint: what, onPress: () => { void rateRun($, v.id!, g) } }))}
          {gap(ui)}
          {r.data ? <Text wrap="wrap">{r.data}</Text> : note(ui, r.error ? 'error' : 'loading', r.error ?? 'Reading the pair')}
        </Box>
      ),
    }
  }
  const r = shadowsOf(), d = r.data, n = shadowParallel(s.shadowParallel)
  const steps = [1, 2, 4, 8]
  const keys: Key[] = [
    { do: 'shadows', label: `turn ${s.shadow ? 'off' : 'on'}`, onPress: () => { void saveSettings($, { shadow: !s.shadow }) } },
    { do: 'parallel', label: `${n} at once`, onPress: () => { void saveSettings($, { shadowParallel: steps[(steps.indexOf(n) + 1) % steps.length]! }) } },
    { do: 'auto', label: `automatic review ${s.shadowAutoReview === false ? 'on' : 'off'}`, onPress: () => { void saveSettings($, { shadowAutoReview: s.shadowAutoReview === false }) } },
    { do: 'rules', onPress: () => { void showTab($, { tab: 'shadows', id: 'rules' }) } },
    ...(d?.pairs.length ? [{ do: 'review' as const, ...confirmed($, 'review-pairs', 'ask AGY to review the pairs', 'press g again: one AGY job gets the newest pairs (its quota)', () => { void reviewPairs($, []).then(t => $.ui.toast(t.split('\n')[0]!)) }) }] : []),
    { do: 'refresh', onPress: () => { forget($, 'shadow.mjs') } },
  ]
  const NAME = Math.max(20, Math.min(40, e.props.bodyColumns - 36))
  return {
    state: `${s.shadow ? `on · ${n} at once` : 'off'} · automatic review ${s.shadowAutoReview === false ? 'off' : 'on'}${d ? ` · ${d.total} recorded, ${d.unrated} not rated` : ''}`, keys,
    body: (
      <Box flexDirection="column">
        {run.piReady === false && s.shadow ? note(ui, 'error', 'pi is not installed or lists no model, so no shadow run starts.', 'pi --list-models in a terminal shows what pi can reach.') : null}
        {r.error && note(ui, 'error', `The records could not be read: ${r.error}`, 'r reads them again.')}
        {!d && !r.error && note(ui, 'loading', 'Reading the records')}
        {d && !d.total && note(ui, 'empty', 'No shadow runs recorded in the last 30 days.', 'While shadows are on, every job another agent does also runs once on pi, for the record. Nothing of it is used.')}
        {d && d.rows.length > 0 && section(ui, 'Per model and rules version', 'passed = share of the rated runs')}
        {d?.rows.map(x => (
          <Box flexDirection="row"><Text>{cell(` ${x.model} · ${x.rules ?? '–'}`, NAME)}</Text>{meter(ui, x.rated - x.notModel > 0 ? (x.ratedPass / (x.rated - x.notModel)) * 100 : null, 8, 'good')}<Text dimColor>{`  ${x.runs} runs · ${x.rated} rated${x.dur != null ? ` · ${fmtDur(Math.round(x.dur))}` : ''}`}</Text></Box>
        ))}
        {d && d.pairs.length > 0 && gap(ui)}
        {d && d.pairs.length > 0 && section(ui, 'Newest pairs', 'a number opens one')}
        {d?.pairs.slice(0, 9).map((p, i) => row(ui, {
          key: `pair-${p.pair}`, at: i, name: p.label || p.pair, width: NAME, value: p.grade ?? p.status, tone: p.grade === 'pass' ? 'good' : p.grade === 'fail' ? 'bad' : p.grade === 'rework' ? 'warn' : 'neutral',
          hint: p.reference ? `beside ${p.reference}` : 'alone', onPress: () => { void showTab($, { tab: 'shadows', id: p.pair }) },
        }))}
      </Box>
    ),
  }
}
