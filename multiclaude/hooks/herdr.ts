import type { EngineInterface } from 'claude-code'
import type { Job } from '../types'
import { agentRows } from './agents'
import { isLive, readJobs, run } from './state'
import type { Delegate } from './state'

// ── herdr mascots (optional companion, docs/herdr-mascots.md) ──
// Inside herdr, with the companion on (scripts/herdr-activity.mjs enable), every actor of
// this chat — the chat itself, each Claude subagent, each external job — gets a
// mascot-studio state from what it is doing. The 1 s tick writes the document
// mc-activity-<HC_TERMINAL_ID> to herdr-core (only on a change, ≤ 1 write / s); a herdr-app
// mod draws it. Time rules (done → idle → asleep) are the mod's; this side only reports.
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
export const jobSince = new Map<string, { state: string; since: number }>()
// The tick samples once a second, so a quick tool (a Read) would never be seen: a tool's state
// stays up at least this long before the actor goes back to thinking (a newer state replaces it).
export const MASCOT_HOLD_MS = 1500
export const thinkLater = new Map<string, { at: number; since: number }>()
export const MASCOT_MIN_GAP_MS = 400
export const TEST_CMD = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\b(?:pytest|vitest|jest|mocha|go\s+test|cargo\s+test|dotnet\s+test|plugin\s+test|rspec|phpunit|tox|ctest)\b/i
export const COMMIT_CMD = /\bgit\s+(?:commit|push|tag)\b|\bgh\s+(?:pr\s+create|release\s+create)\b/i
export const SERVE_CMD = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:dev|start|serve)\b|\b(?:vite|next\s+(?:dev|start)|expo\s+start|http-server)\b/i
export const READ_CMD = /^\s*(?:cat|head|tail|less|bat|nl|wc|type|Get-Content|sed\s+-n)\b/i
export const SEARCH_CMD = /^\s*(?:rg|grep|ag|find|fd|git\s+grep|ls|tree)\b/i
export const commandState = (cmd: string) =>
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
export const stepState = (step: string): string => {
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
  if (!run.mascotsOn || !id) return
  const now = Date.now()
  const a = actors.get(id) ?? {
    id, kind: id === 'main' ? 'main' : 'subagent', parent: id === 'main' ? null : 'main',
    label: id === 'main' ? run.mainLabel : 'subagent', model: '', state: 'thinking', detail: '', since: now, ended: null,
  } as MascotActor
  const nextA: MascotActor = { ...a, ...patch }
  if (patch.state && patch.state !== a.state) nextA.since = now
  if (patch.detail !== undefined) nextA.detail = patch.detail.replace(/\s+/g, ' ').slice(0, 100)
  actors.set(id, nextA)
  run.mascotsDirty = true
  if (!run.mascotsBusy && now - run.mascotsWroteAt >= MASCOT_MIN_GAP_MS) void publishMascots($, false).catch(() => undefined)
}
export const jobActor = (j: Job, now: number): MascotActor | null => {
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
// Asked at session.start and every minute after (inside herdr only): the flag can be
// switched from the Setup pane or another session.
export async function checkMascots($: EngineInterface) {
  run.mascotsCheckAt = Date.now() + 60_000
  if (!run.inHerdr) { run.mascotsOn = false; return }
  let on = false
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/herdr-activity.mjs`, '--enabled'], { timeoutMs: 15_000 })
    on = r.exitCode === 0 && r.stdout.trim() === 'on'
  } catch { /* stays off */ }
  if (on && !run.mascotsOn) { run.mascotsOn = true; setActor('main', { state: 'greeting', detail: '' }, $) }
  else if (!on && run.mascotsOn) { run.mascotsOn = false; actors.clear(); await writeMascots($, null) }
}
export async function writeMascots($: EngineInterface, doc: unknown, key = JSON.stringify(doc)) {
  if (run.mascotsBusy || key === run.mascotsSent) return
  run.mascotsBusy = true
  run.mascotsWroteAt = Date.now()
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/herdr-activity.mjs`, 'set'], { stdin: JSON.stringify(doc), timeoutMs: 15_000 })
    if (r.exitCode === 0) run.mascotsSent = key
  } catch { /* next tick tries again */ } finally { run.mascotsBusy = false }
}
// The tick: build the document (subagents + jobs from the jobs atom), write it when it changed.
export async function publishMascots($: EngineInterface, poll: boolean) {
  if (!run.mascotsOn || run.mascotsBusy) return
  // A tool that ended inside its hold goes back to thinking now, unless something newer came.
  for (const [id, p] of thinkLater) {
    if (Date.now() < p.at) continue
    thinkLater.delete(id)
    const a = actors.get(id)
    if (a && a.since === p.since && a.ended == null) setActor(id, { state: 'thinking', detail: '' }, $)
  }
  if (!run.mascotsDirty && !poll) return
  run.mascotsDirty = false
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
  if (key === run.mascotsSent) return
  await writeMascots($, doc, key)
}
// ── herdr inbox (docs/herdr-inbox.md) ──
// Inside herdr (HC_TERMINAL_ID set), independent of the mascots flag: the main chat's last
// prompt, what its last ended turn answered, and what it is waiting on from the person (a
// question, a permission, a plan) go to the herdr-core document mc-inbox-<HC_TERMINAL_ID>; a
// herdr-app mod lists one card per chat. It draws nothing here, so it is on by default
// (MULTICLAUDE_INBOX=0 turns it off). Main chat only: subagents and delegate jobs leave it alone.
// Written only on a change, at most once a second; null at session.end.
export type InboxAsk =
  | { kind: 'question'; since: number; questions: unknown[] }
  | { kind: 'permission'; since: number; tool: string; detail: string }
  | { kind: 'plan'; since: number; plan: string }
export type InboxTurn = { n: number; state: 'working' | 'ended' | 'waiting'; startedAt: number | null; endedAt: number | null; reason: string | null }
export type InboxBody = {
  session: string; cwd: string; model: string; turn: InboxTurn
  prompt: string; promptFrom: 'person' | 'peer' | 'unknown'; outcome: string; final: string; ask: InboxAsk | null
}
export const INBOX_MIN_GAP_MS = 1000
export const inbox: InboxBody = {
  session: '', cwd: '', model: '', turn: { n: 0, state: 'ended', startedAt: null, endedAt: null, reason: null },
  prompt: '', promptFrom: 'unknown', outcome: '', final: '', ask: null,
}
export const PEER_NOTE = /^\s*<(?:hc|cross-session-message|teammate-message)\b[^>]*\bfrom=/i
/** At most n characters, cut at a paragraph end, else a sentence end, else a space, when one is in the last half. */
export const cutText = (s: string, n: number): string => {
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
export const askDetail = (input: unknown): string => {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const v = i.command ?? i.file_path ?? i.notebook_path ?? i.path ?? i.url ?? i.pattern ?? i.query ?? i.description
  const s = typeof v === 'string' ? v : (() => { try { return JSON.stringify(input) ?? '' } catch { return '' } })()
  return s.replace(/\s+/g, ' ').trim().slice(0, 300)
}
export function setInbox($: EngineInterface, patch: Partial<InboxBody>, turn?: Partial<InboxTurn>) {
  if (!run.inboxOn) return
  Object.assign(inbox, patch)
  if (turn) inbox.turn = { ...inbox.turn, ...turn }
  run.inboxDirty = true
  if (!run.inboxBusy && Date.now() - run.inboxWroteAt >= INBOX_MIN_GAP_MS) void publishInbox($).catch(() => undefined)
}
export function openAsk($: EngineInterface, ask: InboxAsk) {
  return setInbox($, { ask }, { state: 'waiting' })
}
export function closeAsk($: EngineInterface, kind?: InboxAsk['kind']) {
  if (inbox.ask && (!kind || inbox.ask.kind === kind)) setInbox($, { ask: null }, inbox.turn.state === 'waiting' ? { state: 'working' } : undefined)
}
// Asked once at session.start (inside herdr only): HC_TERMINAL_ID and MULTICLAUDE_INBOX do not change while the session runs.
export async function checkInbox($: EngineInterface, cwd: string) {
  if (!run.inHerdr) { run.inboxOn = false; return }
  let on = false
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/herdr-activity.mjs`, '--inbox-enabled'], { timeoutMs: 15_000 })
    on = r.exitCode === 0 && r.stdout.trim() === 'on'
  } catch { /* stays off */ }
  if (!on) { run.inboxOn = false; return }
  run.inboxOn = true
  const [session, model] = await Promise.all([
    $.session.id().catch(() => ''),
    $.session.model().catch(() => ''),
  ])
  setInbox($, { session: session || '', cwd, model: model || '' })
}
export function writeInbox($: EngineInterface, doc: unknown, key: string) {
  run.inboxBusy = true
  run.inboxWroteAt = Date.now()
  const p = run.inboxChain.then(async () => {
    try {
      const r = await $.process.run(['node', `${$.plugin.root}/scripts/herdr-activity.mjs`, 'set', '--doc', 'inbox'], { stdin: JSON.stringify(doc), timeoutMs: 15_000 })
      if (r.exitCode === 0) run.inboxSent = key
      else { run.inboxDirty = doc !== null; run.inboxRetryAt = Date.now() + 30_000 }
    } catch { run.inboxDirty = doc !== null; run.inboxRetryAt = Date.now() + 30_000 } finally { run.inboxBusy = false }
  })
  run.inboxChain = p.catch(() => undefined)
  return p
}
// From a hook (when the last write is ≥ 1 s old) and from the 1 s tick.
export async function publishInbox($: EngineInterface) {
  if (!run.inboxOn || run.inboxBusy || !run.inboxDirty || Date.now() < run.inboxRetryAt) return
  run.inboxDirty = false
  const doc = { v: 1, terminal: '', at: Date.now(), ...inbox }
  const key = JSON.stringify({ ...doc, at: 0 })
  if (key === run.inboxSent) return
  await writeInbox($, doc, key)
}
// What the shared hooks call (main chat only; each a no-op while the inbox is off, never throws).
export function inboxTurnStart($: EngineInterface, text: string) {
  if (!run.inboxOn) return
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
  if (!run.inboxOn || !useId || decision !== 'ask' || /^(?:AskUserQuestion|ExitPlanMode)$/.test(tool)) return
  try { openAsk($, { kind: 'permission', since: Date.now(), tool, detail: askDetail(input) }) } catch { /* never block a check */ }
}
export function inboxCallStart($: EngineInterface, tool: string, rec: Record<string, unknown>) {
  if (!run.inboxOn) return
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
export function inboxCallEnd($: EngineInterface) { if (run.inboxOn) try { closeAsk($) } catch { /* never change the result */ } }
export async function inboxTurnEnd($: EngineInterface, answer: string, reason: string, model?: string) {
  if (!run.inboxOn) return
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
