import type { EngineInterface } from 'claude-code'
import type { Job } from '../../types'
import { isAgentRow, rowTag } from '../agents'
import { answerOf, canCancel, cancelJob, clearFinished, extendJob, resultLine, transcriptOf } from '../jobs'
import { costOf } from '../loaders'
import { DEFAULT_SETTINGS, TAIL_LINES, dirShort, elapsed, fmtDur, isLive, proofShort, readJobs, readSettings, readView, run, stripStamp } from '../state'
import type { PaneRender } from '../state'
import { showTab } from '../window'
import { TONES, cut, note, row } from './kit'
import type { Key, Tone, Ui } from './kit'

export const statusTone = (s: Job['status']): Tone => (s === 'running' ? 'warn' : s === 'done' ? 'good' : s === 'queued' || s === 'cancelled' ? 'neutral' : 'bad')
export const statusMark = (s: Job['status']) => (s === 'running' ? '●' : s === 'queued' ? '○' : s === 'done' ? '✓' : s === 'cancelled' ? '–' : '✗')
const who = (j: Job) => `${j.tier || j.model}${j.effort ? ' @' + j.effort : ''} · ${j.delegate}`

function spentOn(list: Job[]): string {
  const costs = list.map(costOf).filter((x): x is { usd: number; approx: boolean } => !!x)
  if (!costs.length) return ''
  const sum = costs.reduce((n, x) => n + x.usd, 0).toFixed(2), billed = costs.filter(x => !x.approx).length
  return billed === costs.length ? ` · $${sum} billed` : ` · ≈ $${sum} ${billed ? 'billed + API list price' : 'at API list price'}`
}

async function detail($: EngineInterface, ui: Ui, job: Job) {
  const { Box, Text, Markdown } = ui
  const live = isLive(job)
  const toast = (p: Promise<string>) => { void p.then(t => $.ui.toast(t)).catch(() => undefined) }
  const t = await transcriptOf($, job.id)
  const answer = live ? undefined : await answerOf($, job)
  const keys: Key[] = [{ do: 'back', onPress: () => { void showTab($, { tab: 'jobs' }) } }]
  if (canCancel(job)) keys.push({ do: 'cancel', onPress: () => toast(cancelJob($, job.id)) })
  if (live && !isAgentRow(job)) keys.push({ do: 'extend', onPress: () => toast(extendJob($, job.id, 300)) })
  const facts = [
    who(job),
    job.delegate === 'vibe' ? `id ${job.model} · tier ${job.tier || '—'} · family ${job.family || '—'} · publisher ${job.publisher || '—'}` : '',
    job.steered ? `steered ${job.steered}` : '',
    job.brief ?? '',
    job.cwd ? `cwd: ${dirShort(job.cwd)}` : '',
    `${job.id} · started ${new Date(job.startedAt).toLocaleTimeString()}`,
    job.proof,
  ].filter(Boolean)
  return {
    state: `${statusMark(job.status)} ${/status=LOOP\b/.test(job.proof) ? 'loop' : job.status} · ${fmtDur(elapsed(job))} · ${job.label}${rowTag(job)}`, tone: statusTone(job.status), keys,
    body: (
      <Box flexDirection="column">
        {facts.map(f => <Text dimColor wrap="wrap">{f}</Text>)}
        <Text>{' '}</Text>
        {live && <Text bold>{`live transcript (last ${Math.min(TAIL_LINES, t.length)} of ${t.length})`}</Text>}
        {live && t.slice(-TAIL_LINES).map(l => <Text dimColor wrap="truncate-end">{stripStamp(l)}</Text>)}
        {!live && (answer ? <Markdown text={answer.length > 20_000 ? answer.slice(0, 20_000) + `\n\n… ${answer.length - 20_000} more characters — dispatch_status({ id: "${job.id}" })` : answer} />
          : <Text dimColor>(no answer kept for this job)</Text>)}
        {!live && job.status !== 'done' && t.length > 0 && <Text bold>transcript tail</Text>}
        {!live && job.status !== 'done' && t.slice(-8).map(l => <Text dimColor wrap="truncate-end">{stripStamp(l)}</Text>)}
      </Box>
    ),
  }
}

export async function jobsTab($: EngineInterface, e: PaneRender, ui: Ui) {
  const { Box, Text } = ui
  const s = { ...DEFAULT_SETTINGS, ...(await readSettings($)) }
  const v = await readView($)
  // with the pi add-on off its older runs are not shown either
  const list = (await readJobs($)).filter(j => run.piOn === true || j.delegate !== 'pi')
  const job = v.id ? list.find(j => j.id === v.id) : undefined
  if (job) return detail($, ui, job)

  // A subagent that dispatched folds into its jobs (they say "via …"); Claude rows can be hidden.
  const parents = new Set(list.filter(j => j.parent).map(j => j.parent!))
  const drivers = new Map(list.filter(j => isAgentRow(j) && parents.has(j.id)).map(j => [j.id, j] as const))
  const listed = [...list].filter(j => !isAgentRow(j) || (s.claude !== false && !drivers.has(j.id))).sort((a, b) => b.startedAt - a.startedAt)
  // A shadow (a pi run beside another agent, for the record) is one line under the row it shadows;
  // it is a row of its own only when that row is not listed.
  const listedIds = new Set(listed.map(j => j.id))
  const shadows = new Map<string, Job[]>()
  for (const j of listed) if (j.shadowOf && listedIds.has(j.shadowOf)) shadows.set(j.shadowOf, [...(shadows.get(j.shadowOf) ?? []), j])
  const sorted = listed.filter(j => !(j.shadowOf && listedIds.has(j.shadowOf)))
  const live = sorted.filter(isLive), ended = sorted.filter(j => !isLive(j))
  const shown = (s.show === 'recent' ? [...live, ...ended.slice(0, 5)] : sorted).slice(0, 40)
  const tails = new Map<string, string[]>(), results = new Map<string, string>()
  if (s.tail > 0) for (const j of live) tails.set(j.id, (await transcriptOf($, j.id)).filter(l => !l.startsWith('[dispatch ')).map(stripStamp).filter(l => l && l !== j.step).slice(-s.tail))
  for (const j of shown) if (j.status === 'done') { const r = await resultLine($, j); if (r) results.set(j.id, r) }
  const IND = '      ', C = e.props.bodyColumns
  const now = Date.now()
  return {
    state: `${live.length} running · ${ended.length} finished${spentOn(listed)}`,
    keys: ended.length ? [{ do: 'clear' as const, onPress: () => { void clearFinished($).catch(() => undefined) } }] : [],
    body: (
      <Box flexDirection="column">
        {shown.length === 0 && note(ui, 'empty', 'No jobs in this chat yet.', s.claude === false ? 'A job Claude hands to Codex, AGY or Vibe is listed here while it runs and after.' : 'A job Claude hands to Codex, AGY or Vibe, and every Claude subagent, is listed here while it runs and after.')}
        {shown.map((j, i) => (
          <Box flexDirection="column">
            {row(ui, {
              key: `open-${j.id}`, at: i, name: cut(`${j.movedTo ? '→' : statusMark(j.status)} ${j.label}${rowTag(j)}`, Math.max(20, C - 14)), value: `  ${fmtDur(elapsed(j, now))}`, tone: j.movedTo ? 'neutral' : statusTone(j.status),
              onPress: () => { void showTab($, { tab: 'jobs', id: j.id }) },
            })}
            <Text dimColor wrap="truncate-end">{`${IND}${who(j)}${j.parent && drivers.has(j.parent) ? ` · via ${drivers.get(j.parent)!.agentType ?? 'subagent'} “${drivers.get(j.parent)!.label}”` : ''}${j.cwd ? ` · cwd: ${dirShort(j.cwd)}` : ''}`}</Text>
            {j.brief && j.brief !== j.label && <Text dimColor wrap="truncate-end">{IND + j.brief}</Text>}
            {isLive(j) && <Text color={TONES.warn} wrap="truncate-end">{`${IND}▸ ${j.step || j.status}`}</Text>}
            {isLive(j) && (tails.get(j.id) ?? []).map(l => <Text dimColor wrap="truncate-end">{`${IND}┊ ${l}`}</Text>)}
            {!isLive(j) && <Text color={TONES[j.movedTo ? 'neutral' : statusTone(j.status)]} wrap="truncate-end">{`${IND}${j.movedTo ? j.step : proofShort(j.proof || j.step || j.status)}`}</Text>}
            {results.get(j.id) && <Text wrap="truncate-end">{`${IND}→ ${results.get(j.id)}`}</Text>}
            {(shadows.get(j.id) ?? []).map(sh => (
              <Text dimColor wrap="truncate-end">{`${IND}◌ shadow · pi ${sh.model} · ${isLive(sh) ? sh.step || sh.status : proofShort(sh.proof || sh.step || sh.status)}`}</Text>
            ))}
          </Box>
        ))}
      </Box>
    ),
  }
}
