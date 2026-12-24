import type { EngineInterface } from 'claude-code'
import type { Job } from '../types'
import { pump } from './jobs'
import { runRouting } from './loaders'
import { briefOf, run, shortId, updateJobs } from './state'
import type { Pending } from './state'

// ── shadows: a pi run of a task another agent is doing for real, recorded and never used
// (addons/pi/shadow.mjs, /multiclaude shadow). 1–8 at once per chat (default 1), with
// max(12, 6 × parallel) waiting, and silent. Off unless setting 8
// is on and pi resolves its bands (asked in the background: session.start, the toggle).
export const shadowQueue: Pending[] = []
// the AGY jobs /multiclaude shadow review queued: the verdicts in their answer become ratings
export const reviewJobs = new Set<string>()
export async function autoReview($: EngineInterface, args: string[] = ['auto']) {
  if (run.autoReviewBusy) return
  run.autoReviewBusy = true
  try {
    const env = { ...(run.mySession ? { MC_SESSION_ID: run.mySession } : {}), ...(run.myProject ? { MC_PROJECT_DIR: run.myProject } : {}) }
    // A spawn, not process.run: a review takes up to ~20 min (one AGY job, then headless Claude) and
    // process.run takes no limit above 10 min — it refused the call, so no review ever started.
    const child = $.process.spawn({ argv: ['node', `${$.plugin.root}/scripts/shadow.mjs`, ...args], ...(Object.keys(env).length ? { env } : {}) })
    for await (const _ of child) { /* the script writes its own state; nothing to read here */ }
  } catch { /* the next round asks again */ } finally { run.autoReviewBusy = false }
}
// As many tasks as the hardware gets through: a long line (a waiting shadow starts from the tree its
// agent started from, --base), and big task texts too — hard tasks are where pi's limits show.
export const SHADOW_WAITING = 12
export const SHADOW_PROMPT_MAX = 150_000
export const shadowParallel = (value: unknown = run.cfg.shadowParallel): number =>
  typeof value === 'number' && !Number.isNaN(value) ? Math.max(1, Math.min(8, Math.trunc(value))) : 1
export const shadowWaiting = () => Math.max(SHADOW_WAITING, 6 * shadowParallel())
// Claude subagents with a shadow: what the reference record needs once the subagent answers.
export const shadowed = new Map<string, { prompt: string; label: string; type: string }>()
// A Workflow subagent ends on a StructuredOutput call and its turn's answer is empty: that call's input is
// its answer (the reference side of its shadow pair had none — the review could not hold the shadow against it).
export const structuredOut = new Map<string, string>()
// Agent ids already given a shadow. A subagent sent a follow-up (SendMessage, a task notification, a
// "your turn ended" poke) spawns again under the same id with a prompt that means nothing without the
// earlier turns: pi ran such pokes for 500–1100 s each (2026-11-14), and their reference replaced the
// first turn's in the pair. Only the first spawn of an id is shadowed.
export const shadowedOnce = new Set<string>()
export const PI_OFF = 'pi and shadow runs are an add-on, and it is off. Switch it on in /multiclaude setup, then restart Claude Code.'
export const shadowsOn = () => run.piOn === true && !!run.cfg.shadow
// Which add-ons are on. The first start of 3.0 switches pi on by itself where it was used before, and says so once.
export async function readAddons($: EngineInterface) {
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/addons.mjs`, 'start', ...(run.cfg.shadow ? ['--shadows'] : [])], { timeoutMs: 5_000 })
    const a = JSON.parse(r.stdout) as { pi?: boolean; switchedOn?: boolean }
    run.piOn = a.pi === true
    if (a.switchedOn) $.ui.toast('multiclaude: pi and shadow runs are an add-on now. You used them before, so they stay on.')
  } catch { run.piOn = run.cfg.shadow ? true : null }   // no answer: whoever has shadows on uses pi
}
export async function checkPi($: EngineInterface) {
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/shadow.mjs`, 'ready'], { timeoutMs: 60_000 })
    run.piReady = r.exitCode === 0
  } catch { run.piReady = false }
  run.piCheckAt = Date.now() + 300_000
  return run.piReady
}
// The pi band of a shadow: medium, every 5th one high — never low. The records showed the band, not the
// agent's tier, decides how a shadow goes: medium finished nearly everything it was given, high got stuck on
// 4 of 10 and spent 5–10× the tokens, low finished none (2026-11-15). The share on high keeps measuring it.
export type Band = 'lo' | 'med' | 'hi'
export const shadowBand = (n: number): Band => (n % 5 === 4 ? 'hi' : 'med')
// Subagents that get no shadow (nothing a coding model could repeat: the web, a hand-off to another CLI)
// and the ones that only read.
// The mc-* forwarders' runner asks for its own shadow, with the task text as the delegate gets it.
export const NO_SHADOW = /^(web-fetch|claude-code-guide|statusline-setup)$|(^|:)(agy|codex)-rescue$|(^|:)mc-(agy|codex|pi|vibe)$/
export const READ_ONLY_AGENT = /^(Explore|Plan|mythos-review)$/
// `deadline` (ms): a tool.call hook has 10 s in all, and the wallet check before this may have used most of them.
// `asOf` (ms): when the real agent got the task — the runner binds the task's scratchpad files as they were then.
export type ShadowOf = { of: string; prompt: string; label: string; edit: boolean; cwd?: string; base?: string | null; asOf?: number; deadline?: number }
export async function enqueueShadow($: EngineInterface, s: ShadowOf): Promise<string | null> {
  if (!shadowsOn() || run.piReady !== true || !s.prompt.trim() || s.prompt.length > SHADOW_PROMPT_MAX || shadowQueue.length >= shadowWaiting()) return null
  // Switched off for the project: its tasks and files go to nobody. No answer counts as off.
  try {
    for (const where of [[], ...(s.cwd && s.cwd !== run.myProject ? [['--cwd', s.cwd]] : [])]) {
      const d = JSON.parse((await runRouting($, ['delegation', 'status', '--json', ...where], 3_000)).stdout) as { on?: boolean }
      if (d.on !== true) return null
    }
  } catch { return null }
  const id = shortId()
  const band = shadowBand(run.shadowCount++)
  const label = `shadow · ${s.label}`.slice(0, 60)
  const argv = ['node', `${$.plugin.root}/scripts/dispatch.mjs`, 'pi', '--job', id, '--label', label, '--band', band, '--shadow-of', s.of,
    // Only a time limit, no step or token cap: a step cap stopped runs that were making progress (pi reads
    // several files per call, each one a step), and thinking is left uncapped on purpose, so the per-call
    // trace shows what a cap would have to be. A shadow wakes nobody: the runner extends it at 80% while it
    // is still working (dispatch.mjs: twice, +300 s each, so 600 s → 1200 s); after that the judge
    // (shadow.mjs judge: AGY, Claude as fallback) extends it by up to 600 s at a time to the ceiling
    // (40 min) or stops it with a cause.
    '--checkpoint', '0', '--timeout', '600']
  if (s.edit) argv.push('--edit', '--worktree')
  if (s.asOf && Number.isFinite(s.asOf)) argv.push('--as-of', String(Math.round(s.asOf)))
  // The tree the real agent starts from — uncommitted and untracked files included, as a snapshot commit
  // (shadow.mjs snap) — read-only shadows too: a shadow that waits its turn must not find the task done,
  // nor miss a file the agent has not committed. A snap that fell back to HEAD with an error passes no base:
  // the runner snaps again when the shadow starts and records why (`snapError`) — HEAD alone was how two
  // shadows went without the change their task was about.
  const snapMs = Math.min(6000, (s.deadline ?? Infinity) - Date.now())   // too little left: the runner takes its own base
  if (s.base && /^[0-9a-f]{7,40}$/.test(s.base)) argv.push('--base', s.base)
  else if (snapMs >= 1000) try {
    const snap = await $.process.run(['node', `${$.plugin.root}/scripts/shadow.mjs`, 'snap', ...(s.cwd ? ['--cwd', s.cwd] : [])], { timeoutMs: snapMs })
    let sc: { commit?: unknown; snapshot?: unknown; error?: unknown } = {}
    try { sc = JSON.parse(snap.stdout.trim()) } catch { /* not JSON */ }
    const sha = String(sc.commit || '')
    if (/^[0-9a-f]{7,40}$/.test(sha) && (sc.snapshot === true || !sc.error)) argv.push('--base', sha)
  } catch { /* not a repository, or the snap timed out: the runner takes its own base */ }
  const job: Job = {
    id, delegate: 'pi', model: `(${band} band)`, label, brief: briefOf(s.prompt),
    startedAt: Date.now(), status: 'queued', step: 'queued', proof: '', source: 'tool', shadowOf: s.of,
  }
  await updateJobs($, list => [...list.filter(j => j.id !== id), job].slice(-80))
  shadowQueue.push({ id, argv, cwd: s.cwd, prompt: s.prompt, delegate: 'pi', label, shadow: true })
  pump($)
  return id
}
// The real agent's side of a pair, when it is a Claude subagent (a runner job writes its own: --reference).
export async function recordReference($: EngineInterface, rec: Record<string, unknown>) {
  try { await $.process.run(['node', `${$.plugin.root}/scripts/shadow.mjs`, 'record'], { stdin: JSON.stringify(rec), timeoutMs: 30_000 }) } catch { /* the pair stays one-sided */ }
}
export async function claimShadowRequests($: EngineInterface) {
  const room = shadowWaiting() - shadowQueue.length
  if (run.claiming || !shadowsOn() || run.piReady !== true || room <= 0 || !run.jobsDir) return
  run.claiming = true
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/shadow.mjs`, 'claim', '--jobs-dir', run.jobsDir, '--max', String(room),
      ...(run.mySession ? ['--session', run.mySession] : [])], { timeoutMs: 15_000 })
    if (r.exitCode !== 0) return
    const reqs = JSON.parse(r.stdout.trim() || '[]') as Array<{ of: string; ts?: string; prompt: string; label?: string; delegate?: string; model?: string | null; effort?: string | null; edit?: boolean; cwd?: string; base?: string | null }>
    for (const q of reqs) {
      if (q.delegate === 'vibe') continue
      await enqueueShadow($, {
        of: q.of, prompt: String(q.prompt ?? ''), label: String(q.label ?? q.of),
        edit: !!q.edit, cwd: q.cwd || undefined, base: q.base ?? null, asOf: (q.ts && Date.parse(q.ts)) || undefined,
      }).catch(() => null)
    }
  } catch { /* the requests wait for the next scan (15 min at most) */ }
  finally { run.claiming = false }
}
