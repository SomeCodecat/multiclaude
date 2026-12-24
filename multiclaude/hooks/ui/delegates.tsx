import type { EngineInterface } from 'claude-code'
import type { Job, Settings, View } from '../../types'
import { isAgentRow, rowTag } from '../agents'
import { answerOf, canCancel, cancelJob, clearFinished, extendJob, resultLine, transcriptOf } from '../jobs'
import { costOf, scoreOf } from '../loaders'
import { shadowParallel } from '../shadows'
import { DEFAULT_SETTINGS, TAIL_LINES, delegateOf, dirShort, elapsed, fmtDur, isLive, proofShort, readJobs, readSettings, readView, run, saveSettings, stripStamp, updateView } from '../state'
import { MODEL_LEGEND, PI, PI_LOGO, modelColor, statusColor, statusMark, vibeColor } from './colors'
import { HELP } from './help'
import type { PaneRender } from '../state'

export async function drawDelegates($: EngineInterface, e: PaneRender) {
  const { Box, Text, Button, Markdown } = $.ui.resolve(e)
  run.paneFocused = e.props.isFocused
  const s = { ...DEFAULT_SETTINGS, ...((await readSettings($)) as Settings) }
  const v = (await readView($)) as View
  const list = await readJobs($)
  const now = Date.now()
  const go = (next: View) => () => { void updateView($, () => next).catch(() => undefined) }
  const toast = (p: Promise<string>) => { void p.then(t => $.ui.toast(t)).catch(() => undefined) }
  const modelText = (j: Job) => (
    <Box flexDirection="row">
      <Text color={statusColor(j.status)}>{`${statusMark(j.status)} `}</Text>
      <Text color={modelColor(j.delegate, j.model, j.family)} bold>{j.tier || j.model}</Text>
      <Text dimColor>{`${j.effort ? '@' + j.effort : ''} · ${j.delegate} · `}</Text>
      <Text>{`${fmtDur(elapsed(j, now))} `}</Text>
      <Text wrap="truncate-end">{`${j.label}${rowTag(j)}`}</Text>
    </Box>
  )

  if (v.mode === 'settings') {
    // Each setting is a button that cycles its value (every surface has Button; not every one has Select).
    type Opt = { label: string; value: string }
    const cycle = (n: string, label: string, cur: string, opts: Opt[], set: (x: string) => Partial<Settings>) => {
      const at = opts.findIndex(o => o.value === cur)
      const nextVal = opts[(Math.max(0, at) + 1) % opts.length]!.value
      return (
        <Box flexDirection="row">
          <Button key={`set-${n}`} hotkey={n} label={label} plain onPress={() => { void saveSettings($, set(nextVal)) }} />
          <Text>{'  '}</Text>
          <Text color="suggestion" bold>{opts[at]?.label ?? cur}</Text>
        </Box>
      )
    }
    const onOff: Opt[] = [{ value: 'on', label: 'on' }, { value: 'off', label: 'off' }]
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Button key="back" hotkey="b" label="back" plain onPress={go({ mode: 'list' })} />
          <Text bold>{'   Delegates settings — press a number to change'}</Text>
        </Box>
        {cycle('1', 'Open when orchestration starts', s.openOnOrchestrate ? 'on' : 'off', onOff, x => ({ openOnOrchestrate: x === 'on' }))}
        {cycle('2', 'Open on every dispatch', s.openOnDispatch ? 'on' : 'off', onOff, x => ({ openOnDispatch: x === 'on' }))}
        {cycle('3', 'Close when idle', String(s.autoClose),
          [{ value: '0', label: 'never' }, { value: '30', label: 'after 30 s' }, { value: '120', label: 'after 2 min' }, { value: '600', label: 'after 10 min' }],
          x => ({ autoClose: Number(x) || 0 }))}
        {cycle('4', 'Jobs listed', s.show, [{ value: 'all', label: 'all of this chat' }, { value: 'recent', label: 'running + last 5' }],
          x => ({ show: x === 'recent' ? 'recent' : 'all' }))}
        {cycle('5', 'Live lines per running job', String(s.tail), ['0', '1', '2', '3', '5'].map(n => ({ value: n, label: n })), x => ({ tail: Number(x) || 0 }))}
        {cycle('6', 'Show Claude subagents', s.claude === false ? 'off' : 'on', onOff, x => ({ claude: x === 'on' }))}
        {cycle('7', 'Wallet rows in the status line', s.statusline === false ? 'off' : 'on', onOff, x => ({ statusline: x === 'on' }))}
        {run.piOn && cycle('8', 'Shadow Codex, AGY and subagents with pi', s.shadow ? 'on' : 'off', onOff, x => ({ shadow: x === 'on' }))}
        {run.piOn && cycle('9', 'Parallel shadows', String(shadowParallel(s.shadowParallel)), ['1', '2', '4', '8'].map(n => ({ value: n, label: n })), x => ({ shadowParallel: Number(x) }))}
        {cycle('0', 'Subagent steering', s.steer, ['off', 'advise', 'enforce'].map(value => ({ value, label: value })), x => ({ steer: x as Settings['steer'] }))}
        <Text dimColor wrap="wrap">Advise suggests models. Under Fable / Mythos / Opus, enforce defaults to Haiku for read-only agents and Sonnet otherwise.</Text>
        {run.piOn && s.shadow ? <Text color={run.piReady === false ? 'error' : PI} wrap="wrap">{run.piReady === false
          ? 'Shadows are on, but pi is not installed or lists no model (pi --list-models): nothing is started.'
          : 'Shadows: every Codex / AGY job (dispatch tool, Bash runner, forwarder) and every Claude subagent also runs once on pi — 1–8 at once per chat (default 1; /multiclaude:shadow parallel N), max(12, 6 × parallel) waiting, a shell in a sandbox (bubblewrap on Linux, or your own sandbox command from pi.json) or, as the weaker fallback, behind the guard (no OS sandbox: logins, pushes, deploys and writes outside the worktree refused), edits only in a throwaway worktree — and both results are recorded. Each shadow is a paid pi run on the self-hosted model. /multiclaude:shadow shows the pairs.'}</Text> : null}
        {run.inHerdr ? <Text color="yellow">Inside herdr: 1, 2 and 7 are on hold. herdr's own panels show the jobs and wallets, so this pane opens only on /delegates and the wallet rows stay hidden (MULTICLAUDE_HERDR=0 turns this off).</Text> : null}
        <Text dimColor>Saved across sessions. Idle close waits until a job has ended while the pane was open, and never closes it while focused. The status line follows setting 7 at its next redraw.</Text>
      </Box>
    )
  }

  if (v.mode === 'scorecard') {
    const period = v.period ?? '7d'
    const sc = await scoreOf($, period)
    const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–')
    const kTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)))
    const verdictColor = (x?: string) => (x === 'VIABLE' ? 'success' : x === 'NOT VIABLE' ? 'error' : x === 'MARGINAL' ? 'warning' : undefined)
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Button key="back" hotkey="b" label="back" plain onPress={go({ mode: 'list' })} />
          <Text>{'   '}</Text>
          <Button key="period" hotkey="p" label={`period: ${period}`} plain onPress={go({ mode: 'scorecard', period: period === '7d' ? '30d' : period === '30d' ? 'all' : '7d' })} />
        </Box>
        <Text bold>{`Scorecard · ${period === 'all' ? 'all runs' : 'last ' + period}`}</Text>
        <Text dimColor wrap="wrap">◆ = on trial · ok / stuck / fail are the runner's outcomes · judged = the orchestrator's pass / rework / fail</Text>
        <Text>{' '}</Text>
        {sc.error && <Text color="warning" wrap="wrap">{sc.error}</Text>}
        {!sc.error && sc.rows.length === 0 && <Text dimColor>No finished runs in this period.</Text>}
        {sc.rows.map(x => {
          const counted = x.runs - x.infra
          const money = (x.cost ?? 0) > 0 ? ` · ${x.costApprox ? '≈' : ''}$${x.cost! < 0.01 ? x.cost!.toFixed(4) : x.cost!.toFixed(2)}` : ''
          return (
            <Box flexDirection="column">
              <Box flexDirection="row">
                <Text>{x.trial ? '◆ ' : '  '}</Text>
                <Text color={modelColor(delegateOf(x.delegate), x.model, x.family)} bold wrap="truncate-end">{x.tier || x.model}</Text>
                <Text dimColor>{` · ${x.delegate}`}</Text>
              </Box>
              <Text wrap="truncate-end">{`    ${x.runs} run${x.runs === 1 ? '' : 's'} · ok ${pct(x.ok, counted)} · stuck ${pct(x.stuck, counted)} · fail ${pct(x.failed, counted)}`}</Text>
              <Text dimColor wrap="truncate-end">{`    judged ${x.graded ? `${x.pass}/${x.rework}/${x.fail} · pass ${pct(x.pass, x.graded)}` : '–'}${x.medDur != null ? ' · ' + fmtDur(Math.round(x.medDur)) : ''}${x.medTokens != null ? ' · ' + kTok(x.medTokens) + ' tok' : ''}${money}`}</Text>
              {x.verdict && <Text color={verdictColor(x.verdict)} wrap="wrap">{`    ${x.verdict}${x.watched ? ' (information only)' : ''}${x.why ? ' — ' + x.why : ''}`}</Text>}
              <Text>{' '}</Text>
            </Box>
          )
        })}
        {(sc.bakeoffs.length > 0 || sc.ungraded.length > 0) && <Text dimColor wrap="wrap">{[sc.bakeoffs.length ? `${sc.bakeoffs.length} bake-off${sc.bakeoffs.length === 1 ? '' : 's'}` : '', sc.ungraded.length ? `${sc.ungraded.length} run${sc.ungraded.length === 1 ? '' : 's'} not graded yet` : ''].filter(Boolean).join(' · ') + ' — /multiclaude:scorecard prints the details'}</Text>}
      </Box>
    )
  }

  const job = v.mode === 'job' ? list.find(j => j.id === v.id) : undefined
  if (job) {
    const live = isLive(job)
    const t = await transcriptOf($, job.id)
    const answer = live ? undefined : await answerOf($, job)
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Button key="back" hotkey="b" label="back" plain onPress={go({ mode: 'list' })} />
          {canCancel(job) && <Text>{'   '}</Text>}
          {canCancel(job) && <Button key="cancel" hotkey="x" label="cancel" plain onPress={() => toast(cancelJob($, job.id))} />}
          {live && !isAgentRow(job) && <Text>{'   '}</Text>}
          {live && !isAgentRow(job) && <Button key="extend" hotkey="e" label="+5 min" plain onPress={() => toast(extendJob($, job.id, 300))} />}
        </Box>
        {modelText(job)}
        {job.delegate === 'vibe' && <Text dimColor wrap="wrap">{`id ${job.model} · tier ${job.tier || '—'} · family ${job.family || '—'} · publisher ${job.publisher || '—'}`}</Text>}
        {job.steered && <Text dimColor>{`steered ${job.steered}`}</Text>}
        {job.brief && <Text dimColor italic>{job.brief}</Text>}
        {job.cwd && <Text dimColor wrap="truncate-end">{`cwd: ${dirShort(job.cwd)}`}</Text>}
        <Text dimColor>{`${job.id} · ${/status=LOOP\b/.test(job.proof) ? 'loop' : job.status} · started ${new Date(job.startedAt).toLocaleTimeString()}`}</Text>
        {job.proof && <Text dimColor>{job.proof}</Text>}
        {live && <Text bold>{`live transcript (last ${Math.min(TAIL_LINES, t.length)} of ${t.length})`}</Text>}
        {live && t.slice(-TAIL_LINES).map(l => <Text dimColor wrap="truncate-end">{stripStamp(l)}</Text>)}
        {!live && (answer ? <Markdown text={answer.length > 20_000 ? answer.slice(0, 20_000) + `\n\n… ${answer.length - 20_000} more characters — dispatch_status({ id: "${job.id}" })` : answer} />
          : <Text dimColor>(no answer kept for this job)</Text>)}
        {!live && job.status !== 'done' && t.length > 0 && <Text bold>transcript tail</Text>}
        {!live && job.status !== 'done' && t.slice(-8).map(l => <Text dimColor wrap="truncate-end">{stripStamp(l)}</Text>)}
      </Box>
    )
  }

  // A subagent that dispatched folds into its jobs (they say "via …"); Claude rows can be hidden.
  const parents = new Set(list.filter(j => j.parent).map(j => j.parent!))
  const vibeLegend = new Map<string, string>()
  for (const j of list) if (j.delegate === 'vibe' && j.family) vibeLegend.set(j.family, vibeColor(j.family))
  const drivers = new Map(list.filter(j => isAgentRow(j) && parents.has(j.id)).map(j => [j.id, j] as const))
  const listed = [...list].filter(j => !isAgentRow(j) || (s.claude !== false && !drivers.has(j.id))).sort((a, b) => b.startedAt - a.startedAt)
  // A shadow (a pi run beside another agent, for the record) is one line under the row it shadows;
  // it is a row of its own only when that row is not listed.
  const listedIds = new Set(listed.map(j => j.id))
  const shadows = new Map<string, Job[]>()
  for (const j of listed) if (j.shadowOf && listedIds.has(j.shadowOf)) shadows.set(j.shadowOf, [...(shadows.get(j.shadowOf) ?? []), j])
  const sorted = listed.filter(j => !(j.shadowOf && listedIds.has(j.shadowOf)))
  const liveJobs = sorted.filter(isLive)
  const ended = sorted.filter(j => !isLive(j))
  const shown = (s.show === 'recent' ? [...liveJobs, ...ended.slice(0, 5)] : sorted).slice(0, 40)
  const tails = new Map<string, string[]>()
  if (s.tail > 0) for (const j of liveJobs) tails.set(j.id, (await transcriptOf($, j.id)).filter(l => !l.startsWith('[dispatch ')).map(stripStamp).filter(l => l && l !== j.step).slice(-s.tail))
  const results = new Map<string, string>()
  for (const j of shown) if (j.status === 'done') { const r = await resultLine($, j); if (r) results.set(j.id, r) }
  const IND = '    '
  const costs = listed.map(costOf).filter((x): x is { usd: number; approx: boolean } => !!x)
  const spent = costs.reduce((n, x) => n + x.usd, 0)
  const billed = costs.filter(x => !x.approx).length
  const spentNote = !costs.length ? '' : billed === costs.length ? `$${spent.toFixed(2)} billed for these jobs`
    : `≈ $${spent.toFixed(2)} for these jobs ${billed ? '(billed + API list price)' : 'at API list price'}`
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text bold>{`${liveJobs.length} running · ${ended.length} finished   `}</Text>
        <Button key="settings" hotkey="s" label="settings" plain onPress={go({ mode: 'settings' })} />
        <Text>{'   '}</Text>
        <Button key="scorecard" hotkey="t" label="scorecard" plain onPress={go({ mode: 'scorecard', period: '7d' })} />
        <Text>{'   '}</Text>
        <Button key="help" hotkey="h" label="help" plain onPress={() => { void $.ui.open({ id: HELP, title: 'multiclaude help' }).catch(() => undefined) }} />
        {ended.length > 0 && <Text>{'   '}</Text>}
        {ended.length > 0 && <Button key="clear" hotkey="c" label="clear finished" plain onPress={() => { void clearFinished($).catch(() => undefined) }} />}
      </Box>
      {spentNote ? <Text dimColor>{spentNote}</Text> : null}
      <Text>{' '}</Text>
      {shown.length === 0 && <Text dimColor>{s.claude === false ? 'No external dispatches yet — the dispatch tool lists them here.' : 'No external dispatches yet — dispatches (agy / codex / vibe / pi) and Claude subagents are listed here.'}</Text>}
      {shown.map((j, i) => {
        const live = isLive(j)
        return (
          <Box flexDirection="column">
            <Box flexDirection="row">
              <Button key={`open-${j.id}`} hotkey={i < 9 ? String(i + 1) : undefined} label={statusMark(j.status)} plain onPress={go({ mode: 'job', id: j.id })} />
              <Text>{' '}</Text>
              <Text bold wrap="truncate-end">{`${j.label}${rowTag(j)}`}</Text>
              <Text color={statusColor(j.status)}>{`  ${fmtDur(elapsed(j, now))}`}</Text>
            </Box>
            <Box flexDirection="row">
              <Text>{IND}</Text>
              <Text color={modelColor(j.delegate, j.model, j.family)} bold>{j.tier || j.model}</Text>
              <Text dimColor>{`${j.effort ? ' @' + j.effort : ''} · ${j.delegate}${j.parent && drivers.has(j.parent) ? ` · via ${drivers.get(j.parent)!.agentType ?? 'subagent'} “${drivers.get(j.parent)!.label}”` : ''}`}</Text>
            </Box>
            {j.brief && j.brief !== j.label && <Text dimColor italic wrap="truncate-end">{IND + j.brief}</Text>}
            {j.cwd && <Text dimColor wrap="truncate-end">{`${IND}cwd: ${dirShort(j.cwd)}`}</Text>}
            {live && <Text color="warning" wrap="truncate-end">{`${IND}▸ ${j.step || j.status}`}</Text>}
            {live && (tails.get(j.id) ?? []).map(l => <Text dimColor wrap="truncate-end">{`${IND}┊ ${l}`}</Text>)}
            {!live && <Text color={statusColor(j.status)} wrap="truncate-end">{`${IND}${proofShort(j.proof || j.step || j.status)}`}</Text>}
            {results.get(j.id) && <Text wrap="truncate-end">{`${IND}→ ${results.get(j.id)}`}</Text>}
            {(shadows.get(j.id) ?? []).map(sh => (
              <Text color={PI} dimColor={!isLive(sh)} wrap="truncate-end">{`${IND}◌ shadow · pi ${sh.model} · ${isLive(sh) ? sh.step || sh.status : proofShort(sh.proof || sh.step || sh.status)}`}</Text>
            ))}
            <Text>{' '}</Text>
          </Box>
        )
      })}
      {shown.length > 0 && <Box flexDirection="row">{[...MODEL_LEGEND.filter(([name]) => run.piOn || name !== 'pi'), ...vibeLegend].map(([name, c]) => (name === 'pi'
        ? <Box flexDirection="row">{PI_LOGO.map(k => <Text color={k}>▪</Text>)}<Text color={c}>{` ${name}  `}</Text></Box>
        : <Text color={c}>{`■ ${name}  `}</Text>))}</Box>}
    </Box>
  )
}
