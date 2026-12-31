import type { EngineInterface } from 'claude-code'
import type { Job } from '../types'
import { pump } from './jobs'
import { runRouting } from './loaders'
import { SHADOW_PROMPT_MAX, enqueueShadow, reviewJobs, shadowQueue, shadowWaiting, shadowsOn } from './shadows'
import { autoOpen, briefOf, delegateOf, isLive, otherDir, patchJob, poolOf, queue, readJobs, run, shortId, started, updateJobs } from './state'
import type { Delegate, Pending, Spec } from './state'
import { openWindow } from './window'

// Starting a job: by kind of work (scripts/routing.mjs chooses) or by name, and handing it to the next provider
// when one refuses it for quota, overload or a missing sign-in.
export const WORK = ['feature', 'hard', 'review', 'research', 'small', 'ui']
const NAME: Record<string, string> = { codex: 'Codex', agy: 'AGY', vibe: 'Vibe', pi: 'pi' }
const MAX_MOVES = 2
// Its prompt is one command-line argument: ~128 KB, on Windows 32,767 characters for the whole line.
function agyPromptMax($: EngineInterface): number { return /^[A-Za-z]:[\\/]/.test($.plugin.root) ? 24_000 : 118_000 }

export type DispatchInput = {
  /** The kind of work: without `delegate` the plugin chooses who does it. */
  work?: string
  delegate?: Delegate; prompt: string; model?: string; effort?: string; edit?: boolean
  /** The job whose code this one reviews: another provider than its writer gets it. */
  reviewOf?: string
  /** Security, secrets, permissions: no edit run without a sandbox. */
  sensitive?: boolean
  sandbox?: string; label?: string; cwd?: string; timeout?: number
  worktree?: boolean; maxTokens?: number
  /** "none": stay with the named provider. A model id: agy only, the model its runner takes when the pool is empty. */
  fallback?: string
  /** pi only: the loop guard's step cap, and how often a checkpoint wakes the chat. */
  maxSteps?: number; checkpoint?: number
  /** The Claude subagent that called dispatch (tool.call's agentId); its row folds into this job. */
  parent?: string
  /** The dispatch tool sets it: with setting 8 on, a pi shadow runs beside this job and both are recorded. */
  shadow?: boolean
}
type Choice = { provider: Delegate; pool: string; model: string; name: string; effort: string | null; rating: number; why: string }
type Picked = { order: Choice[]; left: { provider: string; why: string }[]; delegation?: { on: boolean; by: string } }

// A wallet known to be empty refuses the dispatch HERE: a job that only fails its preflight still
// costs a worktree, a wake and a turn, and several were dispatched in a row before the first
// refusal came back. Two sources: the wallet itself, read live (`--fresh`; the cache when that fails), and
// `quotaHit` — a job of this chat that just ended QUOTA, which the cache may not know yet.
export const quotaHit = new Map<string, { at: number; until: number; room?: boolean }>()   // pool → refused at, blocked until (ms)
export const QUOTA_HOLD_MS = 600_000   // a refusal that named no time
export const ROOM_HOLD_MS = 180_000    // room=no: pool frees up when running jobs end, not at reset
const NEAR_FULL = 90
export type Headroom = {
  readAt?: Record<string, number> | null
  codex?: { windows?: { label: string; pct: number | null }[]; exhausted?: boolean; until?: number | null; source?: string } | null
  agy?: Record<string, { fiveHour: number | null; weekly: number | null; exhausted?: boolean; until?: number | null; fiveHourReset?: number | null; weeklyReset?: number | null }> | null
  vibe?: { pct: number | null; exhausted?: boolean; reset?: number | null } | null
}
const untilText = (ms: number | null | undefined, now: number) => {
  if (!ms || ms <= now) return ''
  const min = Math.round((ms - now) / 60_000), d = new Date(ms).toISOString()
  return ` until ${min < 24 * 60 ? d.slice(11, 16) + ' UTC' : d.slice(0, 10)} (in ${min < 90 ? min + ' min' : min < 48 * 60 ? Math.round(min / 60) + ' h' : Math.round(min / 1440) + ' d'})`
}
// → `out`: this wallet is empty (and until when) · `deny`: the same as a refusal · `note`, `near`: nearly empty.
async function walletGate($: EngineInterface, delegate: Job['delegate'], model: string, hasFallback: boolean, waitMs = 7_000): Promise<{ deny?: string; note?: string; near?: string; out?: { pool: string; text: string; until: number } }> {
  if (delegate === 'pi' || delegate === 'claude') return {}
  const pool = delegate === 'agy' ? poolOf(model) : delegate
  let f: Headroom = {}
  // --fresh: this wallet is read live (Codex about a second, AGY two), the others come from the cache.
  const facts = async (args: string[], timeoutMs: number) => {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/usage-snapshot.mjs`, '--json', ...args], { timeoutMs })
    if (r.exitCode !== 0 || !r.stdout.trim()) throw new Error('no figures')
    return JSON.parse(r.stdout) as Headroom
  }
  try { f = await facts(['--fresh', pool], waitMs) } catch { try { f = await facts([], 1_500) } catch { /* the runner's preflight still stands */ } }
  const now = Date.now()
  for (const [k, t] of quotaHit) if (t.until <= now) quotaHit.delete(k)
  // Codex itself said AFTER the refusal that there is room again (a reset used, credits bought): it is history (not for room=no).
  if (pool === 'codex' && f.codex?.source === 'live' && !f.codex.exhausted && !quotaHit.get('codex')?.room && (f.readAt?.codex ?? 0) > (quotaHit.get('codex')?.at ?? 0)) quotaHit.delete('codex')
  const pct = (n: number | null | undefined) => (n == null ? '?' : Math.round(n) + '%')
  const a = f.agy?.[pool]
  // undefined = not blocked · null = blocked, end unknown · number = blocked until then
  const cached = pool === 'codex' ? (f.codex?.exhausted ? f.codex.until ?? null : undefined)
    : pool === 'vibe' ? (f.vibe?.exhausted ? f.vibe.reset ?? null : undefined)
    : a?.exhausted ? a.until ?? ((a.fiveHour ?? 0) >= 100 ? a.fiveHourReset : a.weeklyReset) ?? null : undefined
  const hit = quotaHit.get(pool), blocked = cached !== undefined ? cached : hit?.until
  const state = cached === undefined && hit?.room ? 'has no room for another job beside the running ones' : 'is out of quota'
  const name = pool === 'codex' ? 'Codex' : pool === 'vibe' ? 'Vibe' : `AGY ${pool}`
  const free = [
    pool !== 'codex' && f.codex && !f.codex.exhausted && !quotaHit.has('codex') && f.codex.windows?.length ? `Codex ${f.codex.windows.map(w => `${w.label} ${pct(w.pct)}`).join(' / ')}` : '',
    ...Object.entries(f.agy ?? {}).filter(([k, p]) => k !== pool && !p.exhausted && !quotaHit.has(k)).map(([k, p]) => `AGY ${k} 5h ${pct(p.fiveHour)} / wk ${pct(p.weekly)}`),
    pool !== 'vibe' && f.vibe && f.vibe.pct != null && !f.vibe.exhausted && !quotaHit.has('vibe') ? `Vibe mo ${pct(f.vibe.pct)}` : '',
  ].filter(Boolean)
  const others = free.length ? ` Wallets with room (% used): ${free.join(' · ')}.` : ''
  if (blocked !== undefined && !(delegate === 'agy' && hasFallback)) {
    return { out: { pool, until: blocked || now + QUOTA_HOLD_MS, text: `${name} ${state}${untilText(blocked, now)}` }, deny: `dispatch refused — nothing was started: the ${name} wallet ${state}${untilText(blocked, now)}. ${pool === 'codex' ? 'Every Codex model shares it' : pool === 'vibe' ? 'Every Vibe tier shares it' : `Every ${pool}-pool AGY model shares it`}, so another model or effort of the same wallet fails the same way; do not dispatch to it again before then.${others} Leave out fallback: "none" to let the next provider take it, or do it yourself.` }
  }
  const top = pool === 'codex' ? Math.max(-1, ...(f.codex?.windows ?? []).map(w => w.pct ?? -1)) : pool === 'vibe' ? f.vibe?.pct ?? -1 : Math.max(a?.fiveHour ?? -1, a?.weekly ?? -1)
  return top >= NEAR_FULL ? { near: pool, note: `\nHeadroom: the ${name} wallet is at ${Math.round(top)}% used — this job may end QUOTA part-way. Keep it small.${others}` } : {}
}

// A provider whose sign-in was missing a moment ago: not chosen again for 10 minutes.
const signedOut = new Map<string, number>()

const bytes = (t: string) => { let n = 0; for (const c of t) { const x = c.codePointAt(0) ?? 0; n += x < 0x80 ? 1 : x < 0x800 ? 2 : x < 0x10000 ? 3 : 4 } return n }
// One choice at a time, and each sees the ones before it: several dispatches of one turn spread out.
let picking: Promise<unknown> = Promise.resolve()
const reserved = new Map<string, { delegate: string; work: string }>()
async function pick($: EngineInterface, s: Spec, id: string): Promise<Picked | null> {
  const now = Date.now()
  for (const [k, t] of quotaHit) if (t.until <= now) quotaHit.delete(k)
  for (const [k, t] of signedOut) if (t <= now) signedOut.delete(k)
  const argv = ['pick', s.kind]
  if (s.edits) argv.push('--edit')
  if (s.sensitive) argv.push('--sensitive')
  if (s.reviewOf) argv.push('--review-of', s.reviewOf)
  const not = new Map<string, string>([...signedOut.keys()].map(k => [k, 'signed out']))
  if (bytes(s.input.prompt) > agyPromptMax($)) not.set('agy', 'the prompt is too long for its command line')
  for (const [k, why] of s.not) not.set(k, why)
  for (const [k, why] of not) argv.push('--not', `${k}:${why}`)
  if (otherDir(s.input.cwd)) argv.push('--cwd', String(s.input.cwd))   // that folder's switch counts too
  for (const [pool, t] of [...quotaHit].map(([k, t]) => [k, t.until] as const).concat([...s.full])) argv.push('--full', `${pool}:${t}`)
  const before = picking
  let done: () => void = () => undefined
  picking = new Promise<void>(r => { done = r })
  try {
    await before
    const live = [...queue, ...started.values()].filter(p => p.spec?.auto).map(p => [p.id, { delegate: p.delegate, work: p.spec?.kind ?? '' }] as const)
    const pending = [...new Map([...live, ...reserved])].filter(([k]) => k !== id).map(([k, v]) => `${k}:${v.delegate}:${v.work}`)
    if (pending.length) argv.push('--pending', pending.join(','))
    const r = await runRouting($, argv, 6_000)
    const p = JSON.parse(r.stdout) as Picked
    if (p.order[0]) reserved.set(id, { delegate: p.order[0].provider, work: s.kind })
    return p
  } catch { return null } finally { done() }
}
// Who takes the job now: the choice, checked against its wallet read live. `until`: when the caller must have an answer.
async function place($: EngineInterface, s: Spec, id: string, until: number): Promise<{ choice: Choice; others: Choice[]; note: string } | { deny: string }> {
  const near = new Set<string>()
  try {
    for (let i = 0; i < 8; i++) {
      const p = await pick($, s, id)
      if (!p) return { deny: 'dispatch: the choice of a provider failed (scripts/routing.mjs). Name one: delegate "codex", "agy" or "vibe".' }
      if (p.delegation && !p.delegation.on) {   // a named job that its provider refuses is not handed to somebody nobody named
        const off = `dispatch: delegation is switched off for this project${p.delegation.by === 'CLAUDE.md' ? ' (CLAUDE.md says "orchestrate: off")' : ' (/multiclaude models)'}`
        return { deny: s.named ? `${off}, so the job goes to no other provider by itself. Do it yourself, or ask the person which provider to take.` : `${off}. Do the work yourself. Only a job the person asks for by name runs: pass delegate.` }
      }
      const c = p.order[0]
      if (!c) return { deny: `dispatch: nobody can take this now. ${p.left.map(l => `${NAME[l.provider] ?? l.provider}: ${l.why}`).join(' · ')}. Do it yourself, or name a provider.` }
      const wait = until - Date.now()
      const gate = wait > 1_500 ? await walletGate($, c.provider, c.model, false, Math.min(7_000, wait)) : {}   // else the runner's own check stands
      if (gate.near) {   // 90 % or more gets nothing unasked. The live figures are kept now, so the next choice knows them
        if (near.has(gate.near)) s.full.set(gate.near, Date.now() + QUOTA_HOLD_MS)
        near.add(gate.near)
        continue
      }
      if (!gate.out) return { choice: c, others: p.order.slice(1), note: '' }
      if (s.full.has(gate.out.pool)) s.not.set(c.provider, 'out of quota')
      s.full.set(gate.out.pool, gate.out.until)
    }
    return { deny: 'dispatch: nobody has quota left. Do it yourself.' }
  } finally { reserved.delete(id) }
}

const title = (d: string, name: string, effort?: string | null) => `${NAME[d] ?? d} ${name}${effort ? '@' + effort : ''}`
// The runner's command line and the row of one start. A moved job starts again through here.
async function start($: EngineInterface, s: Spec, id: string, c: { delegate: Delegate; model?: string; name?: string; effort?: string; chosen: boolean }) {
  const { input } = s, d = c.delegate, own = s.edits && !s.named && input.worktree !== false
  const argv = ['node', `${$.plugin.root}/scripts/dispatch.mjs`, d, '--job', id, '--label', s.label, '--no-shadow-request']   // this module decides a tool job's shadow itself
  if (c.model) argv.push('--model', c.model)
  if (c.effort) argv.push('--effort', c.effort)   // pi: the runner drops it for an id that carries its effort
  if (d !== 'codex' && s.edits) argv.push('--edit')
  const sandbox = c.chosen ? (s.edits ? 'workspace-write' : 'read-only') : input.sandbox
  if (d === 'codex' && sandbox) argv.push('--sandbox', String(sandbox))
  if (input.timeout) argv.push('--timeout', String(Math.round(input.timeout)))
  if (own) argv.push('--worktree', '--from-tree')
  else if (input.worktree) argv.push('--worktree')
  if (d !== 'codex' && input.maxTokens != null) argv.push('--max-tokens', String(Math.round(input.maxTokens)))
  if (d === 'pi' && input.maxSteps != null) argv.push('--max-steps', String(Math.max(0, Math.round(input.maxSteps))))
  if (d === 'pi' && input.checkpoint != null) argv.push('--checkpoint', String(Math.max(0, Math.round(input.checkpoint))))
  if (d === 'agy' && !c.chosen && input.fallback && input.fallback !== 'none') argv.push('--fallback', String(input.fallback))
  if (input.work) argv.push('--work', s.kind)
  if (c.chosen && input.work) argv.push('--auto')
  const shadowIt = !!input.shadow && !s.moves.length && d !== 'pi' && d !== 'vibe' && shadowsOn() && run.piReady === true && input.prompt.length <= SHADOW_PROMPT_MAX && shadowQueue.length < shadowWaiting()
  if (shadowIt) { s.shadowed = true; argv.push('--reference') }
  else if (s.shadowed && d !== 'pi' && d !== 'vibe') argv.push('--reference-of', s.moves[0]!.id)   // its shadow is paired with the first id
  const job: Job = {
    id, delegate: d, model: c.model ?? '(default)', effort: c.effort, label: s.label, brief: briefOf(input.prompt),
    startedAt: Date.now(), status: 'queued', step: 'queued', proof: '', source: 'tool',
    ...(input.parent ? { parent: input.parent } : {}),
    ...(otherDir(input.cwd) ? { cwd: String(input.cwd) } : {}),
  }
  await updateJobs($, list => [...list.filter(j => j.id !== id), job].slice(-80))
  const p: Pending = { id, argv, cwd: input.cwd ? String(input.cwd) : undefined, prompt: input.prompt, delegate: d, label: s.label, spec: { ...s, auto: c.chosen && !!input.work }, who: title(d, c.name ?? jobName(job)), ownWorktree: own || !!input.worktree, dropAfter: own }
  if (s.moves.length) queue.unshift(p); else queue.push(p)
  if (autoOpen(run.cfg.openOnDispatch)) void openWindow($, 'jobs').catch(() => undefined)
  pump($)
  return { job, shadowIt }
}
const jobName = (j: Job) => (j.model.startsWith('(') ? j.model.slice(1, -1) : j.model)

export async function enqueueDispatch($: EngineInterface, input: DispatchInput): Promise<{ deny: string } | { id: string; text: string }> {
  const asked = Date.now(), prompt = String(input.prompt ?? '')
  if (!prompt.trim()) return { deny: 'dispatch: empty prompt' } as const
  if (input.work ? !WORK.includes(input.work) : !input.delegate) return { deny: `dispatch needs \`work\`, one of ${WORK.join(', ')} (the plugin then chooses who does it), or a named \`delegate\`.` } as const
  const named = !!input.delegate, delegate = delegateOf(input.delegate)
  const label = (input.label ?? prompt.replace(/\s+/g, ' ').slice(0, 60)).slice(0, 60)
  const edits = named && delegate === 'codex' ? input.sandbox !== 'read-only' : !!input.edit
  const spec: Spec = {
    input: { ...input, prompt }, label, named, edits, sensitive: !!input.sensitive, kind: input.work ?? (edits ? 'feature' : 'review'),
    reviewOf: input.reviewOf ? await latestId($, String(input.reviewOf)) : '', auto: false, not: new Map(), full: new Map(), moves: [],
  }
  const id = shortId(), before = await readJobs($)
  let c: Parameters<typeof start>[3], note = '', why = '', first = ''
  if (named) {
    c = { delegate, model: input.model ? String(input.model) : undefined, effort: input.effort ? String(input.effort) : undefined, chosen: false }
    const gate = await walletGate($, delegate, c.model ?? '(default)', !!input.fallback && input.fallback !== 'none')
    note = gate.note ?? ''
    if (gate.out) {
      if (input.fallback === 'none') return { deny: gate.deny ?? '' } as const
      spec.full.set(gate.out.pool, gate.out.until)
      first = `${gate.out.text}, so the next one took it: `
    }
  } else c = { delegate, chosen: true }
  if (!named || first) {
    const p = await place($, spec, id, asked + 8_500)
    if ('deny' in p) return { deny: first ? `${first.split(',')[0]}. ${p.deny}` : p.deny } as const
    c = { delegate: p.choice.provider, model: p.choice.model, name: p.choice.name, effort: p.choice.effort ?? undefined, chosen: true }
    note = p.note
    why = `\nChosen for ${spec.kind}: ${p.choice.why}.${p.others.length ? ` Takes over if it refuses: ${p.others.map(o => title(o.provider, o.name)).join(', ')}.` : ''}`
  }
  const { job, shadowIt } = await start($, spec, id, c)
  const poolFor = (d: Job['delegate'], model: string) => (d === 'codex' || d === 'pi' || d === 'vibe' ? d : poolOf(model))
  const pool = poolFor(job.delegate, job.model)
  const sharing = before.filter(j => isLive(j) && j.delegate !== 'claude' && poolFor(j.delegate, j.model) === pool)
  const shadowId = shadowIt
    ? await enqueueShadow($, { of: id, prompt, label, cwd: input.cwd ? String(input.cwd) : undefined, asOf: Date.now(), deadline: asked + 9000, edit: edits }).catch(() => null)
    : null
  return {
    id,
    text:
    `dispatched job ${id}: ${first}${c.chosen ? title(c.delegate, c.name ?? '', c.effort) : `${job.delegate} ${job.model}${job.effort ? '@' + job.effort : ''}`} — ${label}${why}\n` +
    'Running in the background on the delegate\'s quota. You will be woken with the proof line + answer when it finishes; ' +
    `do not poll. Progress + transcript: dispatch_status({ id: "${id}" }). Cancel: dispatch_cancel({ id: "${id}" }).` +
    (spec.edits && !named && input.worktree !== false ? '\nIt edits in a worktree of its own, started from the files as they are now. Files git ignores (node_modules, .venv) are not in it.' : '') +
    (sharing.length ? `\nNote: ${sharing.length} other job(s) already draw on the same quota (${sharing.map(j => j.id).join(', ')}). Parallel agentic runs drain it fast.` : '') +
    (shadowId
      ? `\nShadow: pi job ${shadowId} runs the same task for the record (setting 8). It works in a throwaway worktree or read-only, changes nothing in your tree, never wakes you and needs no grade — do not wait for it or use its result.`
      : '') +
    note +
    (job.delegate === 'pi'
      ? `\nTRIAL delegate: you are woken at every checkpoint to judge the run (cancel one that is going nowhere), and its result must pass your gates and be graded — dispatch_grade({ id: "${id}", grade }).`
      : ''),
  }
}

// ── handing over ──
// Why a run was refused, in words, or '' when it was not: only quota, overload and a missing sign-in count. A bad
// result is Claude's to judge.
export function refusal(proof: string, diag: string): string {
  const status = /\bstatus=([A-Z_]+)/.exec(proof)?.[1] ?? ''
  if (status === 'QUOTA') return /\broom=no\b/.test(proof) ? 'no room beside its running jobs' : 'out of quota'
  if (status === 'CAPACITY') return 'overloaded'
  if (status === 'AUTH' || (!proof && /is not signed in/.test(diag))) return 'signed out'
  return ''
}
// Jobs between two providers: neither queued nor running, but still to be cancelled.
export const handing = new Map<string, { cancelled: boolean }>()
// The refused job's file, whose runner has ended, says where it goes: the live view, herdr and `--cancel` read it.
async function markFile($: EngineInterface, id: string, more: { moving?: number; movedTo?: string }) {
  const file = `${run.jobsDir}/${id}.json`
  if (run.jobsDir) await $.fs.read(file).then(t => $.fs.write(file, JSON.stringify({ ...JSON.parse(t), ...more }) + '\n')).catch(() => undefined)
}
// → 'moved' (nobody is woken), 'cancelled', or what to add to the wake.
export async function handOver($: EngineInterface, p: Pending, proof: string, diag: string): Promise<'moved' | 'cancelled' | string> {
  const said = proof.replace(/"[^"]*"/g, '""')   // without the provider's own words
  const s = p.spec, why = refusal(proof, diag)
  if (!s || !why || p.delegate === 'pi') return ''
  if (why === 'signed out') signedOut.set(p.delegate, Date.now() + QUOTA_HOLD_MS)
  const moves = [...s.moves, { id: p.id, who: p.who ?? p.delegate, why }]
  const told = moves.length > 1 ? `\nWho refused: ${moves.map(m => `${m.who}: ${m.why}`).join(' · ')}.` : ''
  if (s.input.fallback === 'none') return ''
  const changed = /\bchanged=(\d+|\?)/.exec(said)?.[1], config = /\benvChanged=(\S+)/.exec(said)?.[1]
  const apart = p.ownWorktree && /\bworktree=\//.test(said.replace(/=[A-Za-z]:[\\/]/g, '=/'))   // asked for one, and it was made
  if (s.edits && !apart && !/ dur=\S+ preflight\b/.test(said) && (changed !== '0' || config)) {
    return `${told}\nThe job was not moved on: it ${config ? `had changed local config (${config})` : changed && changed !== '?' ? `had changed ${changed} file(s) here` : 'may have made changes here'}, and a second one must not start on top of them. Look at git status, keep or undo the changes, then dispatch the rest.`
  }
  if (moves.length > MAX_MOVES) return told
  // Quota is one pool's; overload and a missing sign-in are the whole provider's.
  const pool = p.delegate === 'agy' ? /\bpool=(\w+)/.exec(proof)?.[1] ?? poolOf(/\bmodel=([^\s@]+)/.exec(proof)?.[1] ?? '') : p.delegate
  const next: Spec = { ...s, not: new Map(s.not), full: new Map(s.full), moves }
  const hold = /\broom=no\b/.test(proof) ? ROOM_HOLD_MS : QUOTA_HOLD_MS
  if (/\bstatus=QUOTA\b/.test(proof)) next.full.set(pool, quotaHit.get(pool)?.until ?? Date.now() + hold)
  else next.not.set(p.delegate, why)
  const id = `${moves[0]?.id ?? p.id}-${moves.length + 1}`
  const between = { cancelled: false }
  handing.set(p.id, between)
  await markFile($, p.id, { moving: Date.now() })
  const to = await place($, next, id, Date.now() + 30_000).finally(() => handing.delete(p.id))
  if (between.cancelled || 'deny' in to) await markFile($, p.id, { moving: 0 })
  if (between.cancelled) return 'cancelled'
  if ('deny' in to) return `${told}\nNobody else could take it. ${to.deny.replace(/^dispatch: /, '')}`
  if (p.dropAfter) void $.process.run(['node', `${$.plugin.root}/scripts/dispatch.mjs`, '--drop', p.id], { timeoutMs: 30_000 }).catch(() => undefined)
  if (reviewJobs.delete(p.id)) reviewJobs.add(id)
  const who = title(to.choice.provider, to.choice.name)
  await patchJob($, p.id, j => ({ ...j, movedTo: id, step: `${why}: moved to ${who} (${id})` }))
  await markFile($, p.id, { movedTo: id })
  $.ui.toast(`${p.who ?? p.delegate} ${why}: ${s.label} goes to ${who}`)
  await start($, next, id, { delegate: to.choice.provider, model: to.choice.model, name: to.choice.name, effort: to.choice.effort ?? undefined, chosen: true })
  return 'moved'
}
// The id a job runs under now: a job that was handed over goes on under a new one.
export async function latestId($: EngineInterface, id: string): Promise<string> {
  const list = await readJobs($), has = (x: string) => list.some(j => j.id === x)
  for (let i = 0; i < 4; i++) { const to = list.find(j => j.id === id)?.movedTo; if (!to) break; id = to }
  // Its row was cleared: the replacements are named after the first id, and each has its job file.
  if (/^[A-Za-z0-9_.]+$/.test(id) && !has(id)) {
    for (let n = MAX_MOVES + 1; n > 1; n--) if (has(`${id}-${n}`) || run.jobsDir && await $.fs.read(`${run.jobsDir}/${id}-${n}.json`).then(() => true, () => false)) return `${id}-${n}`
  }
  return id
}
