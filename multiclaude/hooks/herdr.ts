import type { EngineInterface } from 'claude-code'
import type { Job } from '../types'
import { agentRows } from './agents'
import { isLive, readJobs, run } from './state'
import type { Delegate, DocState, HerdrDoc } from './state'

// ── herdr (docs/herdr.md) ──
// Inside herdr three documents are kept in herdr-core for whatever draws them there: what every actor of this chat
// is doing (mc-activity-<terminal>), what the chat last did and waits on (mc-inbox-<terminal>), and once per machine
// the wallets, who does what and the add-ons (mc-status). They draw nothing here, so they are on by default; Settings
// switches the first two off. One writer for all: only on a change, at most every `gap` ms, retried after a failure.
const RETRY_S = 30, STATUS_S = 60
function writeDoc($: EngineInterface, name: HerdrDoc, value: unknown, key: string): Promise<unknown> {
  const d = run.docs[name]
  d.busy = true
  const turn = ++d.writes   // busy until the last one asked for is through
  d.wroteAt = Date.now()
  if (name === 'status') d.rest = STATUS_S
  const later = () => { if (value !== null && d.on) d.dirty = true; d.rest = RETRY_S }
  const p = d.chain.then(async () => {
    try {
      const r = await $.process.run(['node', `${$.plugin.root}/scripts/herdr-activity.mjs`, 'set', ...(name === 'activity' ? [] : ['--doc', name])], { ...(name === 'status' ? {} : { stdin: JSON.stringify(value) }), timeoutMs: 30_000 })
      if (r.exitCode === 0) { d.sent = key; if (name !== 'status') d.rest = 0 }
      else later()
    } catch { later() } finally { if (d.writes === turn) d.busy = false }
  })
  d.chain = p.catch(() => undefined)
  return p
}
const mayWrite = (d: DocState) => d.on && !d.busy && d.rest <= 0
// Session start: which documents this chat may keep. The environment does not change while it runs.
export async function startHerdr($: EngineInterface, cwd: string) {
  run.herdrEnded = false
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/herdr-activity.mjs`, '--documents'], { timeoutMs: 15_000 })
    run.herdrDocs = r.exitCode === 0 ? r.stdout.trim().split(/\s+/).filter((x): x is HerdrDoc => x in run.docs) : []
  } catch { run.herdrDocs = [] }
  if (run.herdrEnded) { run.herdrDocs = []; return }   // over before the answer came: nobody would clear them
  inbox.cwd = cwd
  await syncHerdr($)
}
// Settings can change at any time, in this chat or another one: the tick calls this.
async function syncHerdr($: EngineInterface) {
  const want = { activity: run.cfg.herdrActivity !== false, inbox: run.cfg.herdrInbox !== false, status: true }
  for (const name of run.herdrDocs) {
    if (run.herdrEnded) return
    const d = run.docs[name]
    if (d.on === want[name]) continue
    d.on = want[name]
    if (!d.on) { d.sent = ''; actorsClear(name); void writeDoc($, name, null, 'null').catch(() => undefined) }
    else if (name === 'activity') setActor('main', { state: 'greeting', detail: '' }, $)
    else if (name === 'inbox') {
      const [session, model] = await Promise.all([$.session.id().catch(() => ''), $.session.model().catch(() => '')])
      setInbox($, { session: session || '', model: model || '' })
    }
  }
}
const actorsClear = (name: HerdrDoc) => { if (name === 'activity') { actors.clear(); thinkLater.clear() } }
// The 1 s tick.
export async function publishHerdr($: EngineInterface, poll: boolean) {
  for (const d of Object.values(run.docs)) if (d.rest > 0) d.rest--
  await syncHerdr($)
  await Promise.all([publishActivity($, poll), publishInbox($), mayWrite(run.docs.status) ? writeDoc($, 'status', undefined, '') : undefined])
}
// The session ends: its two documents go, the machine's stays. After a /clear or a resume the same terminal goes
// on under a new session id with no session.start: both start over.
export async function endHerdr($: EngineInterface, goesOn: boolean) {
  if (goesOn) {
    run.ctxPct = undefined; run.inboxPlanFile = ''; run.inboxNextMeta = false
    if (run.docs.activity.on) { actorsClear('activity'); setActor('main', { state: 'greeting', detail: '' }, $) }
    if (run.docs.inbox.on) setInbox($, { session: await $.session.id().catch(() => ''), prompt: '', promptFrom: 'unknown', outcome: '', final: '', ask: null },
      { n: 0, state: 'ended', startedAt: null, endedAt: null, reason: null })
    return
  }
  run.herdrEnded = true
  const names = ['activity', 'inbox'] as const, open = names.filter(n => run.docs[n].on)
  run.herdrDocs = []
  for (const d of Object.values(run.docs)) { d.on = false; d.sent = '' }
  await Promise.all(names.map(n => (open.includes(n) ? writeDoc($, n, null, 'null').catch(() => undefined) : run.docs[n].chain)))   // one just switched off may still be on its way out
}

// ── activity: every actor of this chat — the chat, each Claude subagent, each job — with what it is doing.
// Time rules (done → idle → asleep) are the drawing side's; this side only reports.
export type MascotActor = {
  id: string; kind: 'main' | 'subagent' | Delegate; parent: string | null
  tier?: string; family?: string
  label: string; model: string; state: string; detail: string; since: number; ended: number | null
  /** A pi shadow: the id of the actor (job or subagent) whose task it repeats for the record. */
  shadowOf?: string
  /** A job whose delegate works outside this chat's project: that directory. The job is still this chat's. */
  cwd?: string
}
export const actors = new Map<string, MascotActor>()
const jobSince = new Map<string, { state: string; since: number }>()
// The tick samples once a second, so a quick tool (a Read) would never be seen: a tool's state
// stays up at least this long before the actor goes back to thinking (a newer state replaces it).
export const MASCOT_HOLD_MS = 1500
export const thinkLater = new Map<string, { at: number; since: number }>()
const TEST_CMD = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:pytest|vitest|jest|mocha|go\s+test|cargo\s+test|dotnet\s+test|plugin\s+test|rspec|phpunit|tox|ctest)\b/i
const COMMIT_CMD = /\bgit\s+(?:commit|push|tag)\b|\bgh\s+(?:pr\s+create|release\s+create)\b/i
const SERVE_CMD = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve)\b|\b(?:vite|next\s+(?:dev|start)|expo\s+start|http-server)\b/i
const READ_CMD = /^\s*(?:cat|head|tail|less|bat|nl|wc|type|Get-Content|sed\s+-n)\b/i
const SEARCH_CMD = /^\s*(?:rg|grep|ag|find|fd|git\s+grep|ls|tree)\b/i
const commandState = (cmd: string) =>
  TEST_CMD.test(cmd) ? 'testing' : COMMIT_CMD.test(cmd) ? 'committing' : SERVE_CMD.test(cmd) ? 'server-running'
    : READ_CMD.test(cmd) ? 'reading' : SEARCH_CMD.test(cmd) ? 'searching-code' : 'running-commands'
/** A Claude Code tool call (main chat or subagent) → mascot state. */
export const toolState = (tool: string, e: Record<string, unknown>): string => {
  if (/^(?:Read|NotebookRead|Skill)$/.test(tool)) return 'reading'
  if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) return 'writing'
  if (/^(?:Grep|Glob|LSP)$/.test(tool)) return 'searching-code'
  if (/^(?:WebSearch|WebFetch)$/.test(tool)) return 'searching-web'
  if (/^(?:Bash|PowerShell)$/.test(tool)) return commandState(String(e.command ?? ''))
  if (/^(?:Agent|Task|Workflow|SendMessage)$/.test(tool) || /^mcp__multiclaude__dispatch$/.test(tool)) return 'directing-helpers'
  if (/^(?:TodoWrite|TaskCreate|TaskUpdate)$/.test(tool) || /work_state_write$/.test(tool)) return 'plan-progress'
  if (/^(?:AskUserQuestion|ExitPlanMode)$/.test(tool)) return 'waiting-for-you'
  if (/^mcp__/.test(tool)) return /web|fetch|url|browse/i.test(tool) ? 'searching-web' : /search|query|find|outline|unfold/i.test(tool) ? 'searching-code' : 'using-tool'
  return 'using-tool'
}
/** A runner progress line (dispatch.mjs: `$ cmd`, `± files`, `⌕ web`, `⚙ tool arg`, `▸`/`💬` narration, `✗ error`) → mascot state. */
const stepState = (step: string): string => {
  const s = step.trim()
  if (s.startsWith('$ ')) return commandState(s.slice(2))
  if (s.startsWith('± ')) return 'writing'
  if (s.startsWith('⌕')) return 'searching-web'
  if (s.startsWith('✗')) return 'error'
  const m = /^⚙\s+(\S+)(?:\s+(.*))?$/u.exec(s)
  if (!m) return 'thinking'
  const name = m[1] ?? '', arg = m[2] ?? ''
  if (name === 'file_system.bash') return commandState(arg.replace(/^bash:\s*/, ''))
  if (/run_command|command|shell|exec|^bash$/i.test(name)) return commandState(arg)
  if (/view_file|read|list_dir|view_code|open|^ls$/i.test(name)) return 'reading'
  if (/write|replace|edit|create_file|patch/i.test(name)) return 'writing'
  if (/web|url|browser|fetch/i.test(name)) return 'searching-web'
  if (/grep|find|search|codebase/i.test(name)) return 'searching-code'
  return 'using-tool'
}
export const actorOf = (agentId: string | undefined) => (agentId === undefined ? 'main' : agentRows.has(agentId) ? agentId : undefined)
export function setActor(id: string | undefined, patch: Partial<MascotActor>, $: EngineInterface) {
  const d = run.docs.activity
  if (!d.on || !id) return
  const now = Date.now()
  const a = actors.get(id) ?? {
    id, kind: id === 'main' ? 'main' : 'subagent', parent: id === 'main' ? null : 'main',
    label: id === 'main' ? run.mainLabel : 'subagent', model: '', state: 'thinking', detail: '', since: now, ended: null,
  } as MascotActor
  const nextA: MascotActor = { ...a, ...patch }
  if (patch.state && patch.state !== a.state) nextA.since = now
  if (patch.detail !== undefined) nextA.detail = patch.detail.replace(/\s+/g, ' ').slice(0, 100)
  actors.set(id, nextA)
  d.dirty = true
  if (!d.busy && now - d.wroteAt >= d.gap) void publishActivity($, false).catch(() => undefined)
}
const jobActor = (j: Job, now: number): MascotActor | null => {
  if (j.source === 'agent' || j.delegate === 'claude') return null
  // A queued Vibe request may still be an alias or the default placeholder.
  if (j.delegate === 'vibe' && (!j.tier || !j.family)) return null
  const live = isLive(j)
  if (!live && now - (j.endedAt ?? now) > 60_000) return null
  const state = j.status === 'queued' ? 'thinking' : live ? stepState(j.step) : j.status === 'done' ? 'done'
    : /status=BUDGET/.test(j.proof) ? 'context-nearly-full' : 'error'
  const prev = jobSince.get(j.id)
  const since = prev && prev.state === state ? prev.since : now
  jobSince.set(j.id, { state, since })
  return {
    id: j.id, kind: j.delegate, parent: j.parent ?? 'main', label: j.label.slice(0, 60),
    ...(j.delegate === 'vibe' ? { model: j.model, tier: j.tier, family: j.family } : { model: j.model + (j.effort ? `@${j.effort}` : '') }),
    state, detail: j.step.replace(/\s+/g, ' ').slice(0, 100),
    since, ended: live ? null : (j.endedAt ?? now),
    ...(j.shadowOf ? { shadowOf: j.shadowOf } : {}),
    ...(j.cwd ? { cwd: j.cwd } : {}),
  }
}
// The tick: build the document (subagents + jobs from the jobs atom), write it when it changed.
async function publishActivity($: EngineInterface, poll: boolean) {
  const d = run.docs.activity
  if (!mayWrite(d)) return
  // A tool that ended inside its hold goes back to thinking now, unless something newer came.
  for (const [id, p] of thinkLater) {
    if (Date.now() < p.at) continue
    thinkLater.delete(id)
    const a = actors.get(id)
    if (a && a.since === p.since && a.ended == null) setActor(id, { state: 'thinking', detail: '' }, $)
  }
  if (!d.dirty && !poll) return
  d.dirty = false
  const now = Date.now()
  for (const [id, a] of actors) if (a.ended && now - a.ended > 60_000) actors.delete(id)
  const list = await readJobs($).catch(() => [] as Job[])
  const jobActors = list.map(j => jobActor(j, now)).filter((a): a is MascotActor => !!a)
  const doc = {
    v: 1, terminal: '', at: now,
    actors: [...actors.values(), ...jobActors].sort((a, b) => (a.id === 'main' ? -1 : b.id === 'main' ? 1 : 0)),
    ...(run.ctxPct !== undefined ? { context: { usedPct: run.ctxPct } } : {}),
  }
  const key = JSON.stringify({ ...doc, at: 0 })
  if (key === d.sent || d.busy || !d.on) return
  await writeDoc($, 'activity', doc, key)
}
// ── inbox: the main chat's last prompt, what its last ended turn answered, and what it waits on from the person
// (a question, a permission, a plan). Subagents and jobs leave it alone.
export type InboxAsk =
  | { kind: 'question'; since: number; questions: unknown[] }
  | { kind: 'permission'; since: number; tool: string; detail: string }
  | { kind: 'plan'; since: number; plan: string }
export type InboxTurn = { n: number; state: 'working' | 'ended' | 'waiting'; startedAt: number | null; endedAt: number | null; reason: string | null }
export type InboxBody = {
  session: string; cwd: string; model: string; turn: InboxTurn
  prompt: string; promptFrom: 'person' | 'peer' | 'unknown'; outcome: string; final: string; ask: InboxAsk | null
}
export const inbox: InboxBody = {
  session: '', cwd: '', model: '', turn: { n: 0, state: 'ended', startedAt: null, endedAt: null, reason: null },
  prompt: '', promptFrom: 'unknown', outcome: '', final: '', ask: null,
}
const PEER_NOTE = /^\s*<(?:hc|cross-session-message|teammate-message)\b[^>]*\bfrom=/i
/** At most n characters, cut at a paragraph end, else a sentence end, else a space, when one is in the last half. */
const cutText = (s: string, n: number): string => {
  const t = s.trim()
  if (t.length <= n) return t
  const head = t.slice(0, n)
  const para = head.lastIndexOf('\n\n')
  if (para >= n / 2) return head.slice(0, para).trimEnd() + ' …'
  let sent = -1
  for (const m of head.matchAll(/[.!?…:](?=\s)/g)) sent = (m.index ?? -1) + 1
  if (sent >= n / 2) return head.slice(0, sent) + ' …'
  const sp = head.lastIndexOf(' ')
  return (sp >= n / 2 ? head.slice(0, sp) : head).trimEnd() + ' …'
}
/** What a permission ask is about: the command, path, url or pattern, one line, ≤ 300 characters. */
const askDetail = (input: unknown): string => {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const v = i.command ?? i.file_path ?? i.notebook_path ?? i.path ?? i.url ?? i.pattern ?? i.query ?? i.description
  const s = typeof v === 'string' ? v : (() => { try { return JSON.stringify(input) ?? '' } catch { return '' } })()
  return s.replace(/\s+/g, ' ').trim().slice(0, 300)
}
function setInbox($: EngineInterface, patch: Partial<InboxBody>, turn?: Partial<InboxTurn>) {
  const d = run.docs.inbox
  if (!d.on) return
  Object.assign(inbox, patch)
  if (turn) inbox.turn = { ...inbox.turn, ...turn }
  d.dirty = true
  if (!d.busy && Date.now() - d.wroteAt >= d.gap) void publishInbox($).catch(() => undefined)
}
function openAsk($: EngineInterface, ask: InboxAsk) {
  return setInbox($, { ask }, { state: 'waiting' })
}
function closeAsk($: EngineInterface, kind?: InboxAsk['kind']) {
  if (inbox.ask && (!kind || inbox.ask.kind === kind)) setInbox($, { ask: null }, inbox.turn.state === 'waiting' ? { state: 'working' } : undefined)
}
async function publishInbox($: EngineInterface) {
  const d = run.docs.inbox
  if (!mayWrite(d) || !d.dirty) return
  d.dirty = false
  const doc = { v: 1, terminal: '', at: Date.now(), ...inbox }
  const key = JSON.stringify({ ...doc, at: 0 })
  if (key !== d.sent) await writeDoc($, 'inbox', doc, key)
}
// What the shared hooks call (main chat only; each a no-op while the inbox is off, never throws).
export function inboxTurnStart($: EngineInterface, text: string) {
  if (!run.docs.inbox.on) return
  try {
    // A continued turn ("" here) keeps the prompt that started the work; the last outcome stays until the turn ends.
    const from: InboxBody['promptFrom'] = PEER_NOTE.test(text) ? 'peer' : run.inboxNextMeta ? 'unknown' : 'person'
    run.inboxNextMeta = false
    setInbox($, { ask: null, ...(text.trim() ? { prompt: text.trim().slice(0, 500), promptFrom: from } : {}) },
      { state: 'working', startedAt: Date.now(), endedAt: null, reason: null })
    void $.session.model().then(m => { if (m && m !== inbox.model) setInbox($, { model: m }) }).catch(() => undefined)
  } catch { /* the turn runs regardless */ }
}
// A real call of the main chat put to the person (a bare $.tool.check query has no tool_use_id).
// A question or a plan is the tool.call's to report.
export function inboxCheck($: EngineInterface, tool: string, input: unknown, useId: string | undefined, decision: string) {
  if (!run.docs.inbox.on || !useId || decision !== 'ask' || /^(?:AskUserQuestion|ExitPlanMode)$/.test(tool)) return
  try { openAsk($, { kind: 'permission', since: Date.now(), tool, detail: askDetail(input) }) } catch { /* never block a check */ }
}
export function inboxCallStart($: EngineInterface, tool: string, rec: Record<string, unknown>) {
  if (!run.docs.inbox.on) return
  try {
    closeAsk($, 'permission')   // a new call: an earlier permission ask was answered
    if (tool === 'AskUserQuestion') openAsk($, { kind: 'question', since: Date.now(), questions: Array.isArray(rec.questions) ? rec.questions as unknown[] : [] })
    else if (tool === 'ExitPlanMode') {
      const given = typeof rec.plan === 'string' ? rec.plan : ''
      const ask: InboxAsk = { kind: 'plan', since: Date.now(), plan: cutText(given, 2000) }
      openAsk($, ask)
      // This build passes no plan in the input: read the plan file the engine named, and fill it in while the ask is open.
      if (!given && run.inboxPlanFile) {
        void $.fs.read(run.inboxPlanFile).then(text => {
          if (inbox.ask === ask && typeof text === 'string' && text.trim()) setInbox($, { ask: { ...ask, plan: cutText(text, 2000) } })
        }).catch(() => undefined)
      }
    }
  } catch { /* the tool runs regardless */ }
}
// The call returned: answered, approved and run, or refused.
export function inboxCallEnd($: EngineInterface) { if (run.docs.inbox.on) try { closeAsk($) } catch { /* never change the result */ } }
export async function inboxTurnEnd($: EngineInterface, answer: string, reason: string, model?: string) {
  if (!run.docs.inbox.on) return
  try {
    let text = answer.trim()
    if (!text) {
      const last = (await $.session.messages().catch(() => [])).at(-1) as { role?: string; text?: string } | undefined
      if (last && last.role === 'assistant' && typeof last.text === 'string') text = last.text.trim()
    }
    setInbox($, { outcome: cutText(text, 1200), final: text.slice(0, 4000), ask: null, ...(model ? { model } : {}) },
      { n: inbox.turn.n + 1, state: 'ended', endedAt: Date.now(), reason })
  } catch { /* the turn has ended regardless */ }
}
