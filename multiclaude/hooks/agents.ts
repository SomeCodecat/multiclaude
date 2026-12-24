import type { EngineInterface } from 'claude-code'
import type { Job, Settings } from '../types'
import { READ_ONLY_AGENT } from './shadows'
import { openWindow } from './window'
import { autoOpen, costText, isLive, patchJob, readJobs, run, updateJobs, withCost } from './state'

// Orchestration requested: open the Jobs tab, when the setting allows. Typed
// (/multiclaude:orchestrate …) it arrives as command.run; loaded by the model, as a Skill
// tool call (the tool.call hook). Not skill.prompt: a built-in plugin keeps that event from
// other plugins.
export function orchestrateAsked($: EngineInterface) {
  if (autoOpen(run.cfg.openOnOrchestrate)) void openWindow($, 'jobs').catch(() => undefined)
}

// ── Claude subagents (Agent tool) as rows beside the delegates ──
// The mc-agy / mc-codex / mc-vibe forwarders are skipped: their runner job is already the row.
// A subagent that calls dispatch (a workflow node / driver) folds into that job's row.
export const FORWARDER = /^(?:multiclaude:)?mc-(agy|codex|pi|vibe)$/
export const topFamily = (parent: string | null | undefined) =>
  /(?:^|\bclaude[- ](?:\d+[- ])*)(fable|mythos|opus)\b/i.exec(parent?.trim() ?? '')?.[1]?.toLowerCase()
export function steerModel(parent: string | null | undefined, asked: string | null | undefined, type: string | null | undefined, mode: Settings['steer']) {
  if (mode !== 'enforce' || asked || FORWARDER.test(type ?? '') || !topFamily(parent)) return null
  return READ_ONLY_AGENT.test(type ?? '') ? 'haiku' : 'sonnet'
}
export const isAgentRow = (j: Job) => j.source === 'agent'
export const rowTag = (j: Job) => (j.shadowOf ? ' ·shadow' : j.source === 'runner' ? ' ·bash' : isAgentRow(j) ? ` ·${j.agentType ?? 'agent'}` : '')
export const agentRows = new Set<string>()   // agentIds this module instance tracks
export const agentStepAt = new Map<string, number>()   // last step write per agent (≤ 1/s)
// What a Claude subagent's tokens come to at API list price: scripts/price.mjs --usage over the
// counts its turn.complete carries (summed over the turn's requests) → `≈$0.42` at the end of
// the row's result line. A subagent sent a follow-up runs another turn: the figures add up.
// (Not classic.SubagentStop + the transcript: a built-in plugin keeps that event from other plugins.)
export type TurnTokens = { model?: string; input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
export const agentUsd = new Map<string, number>()
export async function priceAgent($: EngineInterface, id: string, u: TurnTokens) {
  try {
    const rec = { model: u.model, input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0, cache_read_input_tokens: u.cache_read_input_tokens ?? 0, cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0 }
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/price.mjs`, '--usage', JSON.stringify(rec)], { timeoutMs: 15_000 })
    const usd = r.exitCode === 0 ? Number((JSON.parse(r.stdout) as { usd?: number | null }[])[0]?.usd) : NaN
    if (!(usd > 0)) return
    const sum = (agentUsd.get(id) ?? 0) + usd
    agentUsd.set(id, sum)
    const cost = costText(sum)
    await patchJob($, id, j => (isLive(j) ? j : { ...j, step: withCost(j.step, cost), proof: withCost(j.proof, cost) }))
  } catch { /* no figure for this row */ }
}
export const STEP_KEYS = ['command', 'file_path', 'pattern', 'url', 'query', 'description', 'path', 'label', 'skill', 'prompt'] as const
export const stepOf = (e: Record<string, unknown>) => {
  const tool = String(e.tool ?? '').replace(/^mcp__([^_]+(?:_[^_]+)*)__/, '')
  const arg = STEP_KEYS.map(k => e[k]).find(v => typeof v === 'string' && v.trim()) as string | undefined
  return `${tool}${arg ? ' ' + arg.replace(/\s+/g, ' ').slice(0, 100) : ''}`
}
export const agentEnd = (status: string | undefined): Job['status'] | undefined =>
  status === 'completed' ? 'done' : status === 'failed' ? 'failed' : status === 'killed' ? 'cancelled' : undefined
// Keep agent rows in step with $.agent.list(): a row whose turn.complete was missed ends,
// a background agent woken again (SendMessage) runs again.
export async function reconcileAgents($: EngineInterface) {
  const list = await readJobs($)
  if (!list.some(isAgentRow)) return
  const infos = new Map((await $.agent.list()).map(a => [a.id, a] as const))
  const now = Date.now()
  // Applied to the list as it is when the update runs, not as it was before the await above:
  // a job added or changed meanwhile (a dispatch, a scan, a turn) is kept.
  const fix = (j: Job): Job => {
    if (!isAgentRow(j)) return j
    const a = infos.get(j.id)
    if (!a) return j
    const end = agentEnd(a.status)
    if (end && isLive(j)) return { ...j, status: end, endedAt: now }
    if (!end && !isLive(j) && (a.status === 'running' || a.status === 'pending')) return { ...j, status: 'running', endedAt: undefined }
    return j
  }
  if (list.some(j => fix(j) !== j)) await updateJobs($, cur => cur.map(fix))
}
