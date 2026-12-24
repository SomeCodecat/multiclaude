import { atom, read, update } from 'claude-code'
import type { EngineInterface, MatchedEvent } from 'claude-code'
import type { Job, Settings, Tab, View, UsagePeriod } from '../types'
import { checkPi, readAddons } from './shadows'
import { usd as dollars } from '../scripts/lib/format.mjs'
import type { DispatchInput } from './dispatch'

/** What a pane's drawing gets. */
export type PaneRender = MatchedEvent<'ui.render', { component: 'Pane'; requestId: string }>

export const PANE = 'multiclaude'
export const PANE_TITLE = 'multiclaude'
export const MAX_RUNNING = 6
export const WAKE_INLINE_CHARS = 6000
const LOG_KEEP = 400
export const TAIL_LINES = 15
// Change the tag when a job's fields change: it declines what an earlier
// version stored, which outlives a reload.
export const jobs = atom({ plugin: 'multiclaude', key: 'jobs' } as const, [] as Job[], {
  shape: 'jobs-5',
})
// Pane settings ($.store 'settings' across sessions; this atom is what the pane draws from).
export const SETTINGS_KEY = 'settings'
export type HerdrDoc = 'activity' | 'inbox' | 'status'
// `sent`: the last one written, `at` left out ('' = none yet). `gap`: the shortest time between two writes from a hook;
// a change inside it is written by the tick. `rest`: seconds the tick lets pass before the next write: after a failed
// one (no hc, herdr-core down), and between two of the machine's status. `chain`: writes
// go out in order, so a late one never lands after the null at the end.
export type DocState = { on: boolean; sent: string; busy: boolean; writes: number; dirty: boolean; wroteAt: number; rest: number; gap: number; chain: Promise<unknown> }
const docState = (gap: number): DocState => ({ on: false, sent: '', busy: false, writes: 0, dirty: false, wroteAt: 0, rest: 0, gap, chain: Promise.resolve() })
export const DEFAULT_SETTINGS: Settings = { openOnOrchestrate: true, openOnDispatch: true, autoClose: 0, show: 'all', tail: 2, steer: 'advise' }
export const settings = atom({ plugin: 'multiclaude', key: 'settings' } as const, DEFAULT_SETTINGS, { shape: 'settings-2' })
export const view = atom({ plugin: 'multiclaude', key: 'view' } as const, { tab: 'models' } as View, { shape: 'view-2' })
// When "clear finished" was last pressed: the scan no longer folds in a job file
// that had ended by then (the files stay on disk for dispatch_status).
export const cleared = atom({ plugin: 'multiclaude', key: 'cleared' } as const, 0, { shape: 'cleared-1' })
export const autoOpen = (setting: boolean | undefined) => !!setting && !run.inHerdr
export async function saveSettings($: EngineInterface, patch: Partial<Settings>) {
  run.settingsSaving++
  run.settingsRev++
  try {
    const saved = await $.store.get(SETTINGS_KEY).catch(() => undefined) as Partial<Settings> | undefined
    run.cfg = { ...run.cfg, ...(saved && typeof saved === 'object' ? saved : {}), ...patch }
    await update($, settings, () => run.cfg).catch(() => undefined)
    await $.store.set(SETTINGS_KEY, run.cfg).catch(() => undefined)
  } finally { run.settingsSaving-- }
  if ('statusline' in patch) later({ do: 'wallet-rows' })
  if ('steer' in patch) later({ do: 'steer' })
  if (patch.shadow) { run.piOn ??= true; run.piReady = null; later({ do: 'check-pi' }) }
}
// Each session holds its own copy of the settings and the store is the one thing they share, so the
// copy is read again every few seconds (the runner tick). Without it a setting changed in one chat —
// /multiclaude shadow on — reached no chat that was already open until its next reload: the switch
// was stored and confirmed, and no shadow ever started. A save of this session's own goes first.
export async function syncSettings($: EngineInterface) {
  if (run.settingsSaving) return
  const rev = run.settingsRev
  const saved = await $.store.get(SETTINGS_KEY).catch(() => undefined) as Partial<Settings> | undefined
  if (run.settingsSaving || rev !== run.settingsRev || !saved || typeof saved !== 'object') return
  const next: Settings = { ...run.cfg, ...saved }
  if ((Object.keys(next) as (keyof Settings)[]).every(k => next[k] === run.cfg[k])) return
  const shadowOn = !!next.shadow && !run.cfg.shadow
  run.cfg = next
  await update($, settings, () => run.cfg).catch(() => undefined)
  if (shadowOn) { run.piReady = null; void readAddons($).then(() => checkPi($)) }   // asked here, in the tick: never inside a tool.call hook
}
// Setting 7 lives outside the module too: the status-line script reads a flag file
// (statusline.off in the cache dir), so Claude Code's statusLine and ccstatusline's
// widgets see the switch on their next redraw. The script owns the file.
export async function syncWalletRows($: EngineInterface) {
  try { await $.process.run(['node', `${$.plugin.root}/scripts/usage-snapshot.mjs`, '--wallet-rows', run.cfg.statusline === false ? 'off' : 'on'], { timeoutMs: 15_000 }) } catch { /* next save */ }
}
// The PreToolUse command hook cannot read $.store. Keep its cache file in sync even for the default.
export async function syncSteer($: EngineInterface) {
  try { await $.process.run(['node', `${$.plugin.root}/scripts/usage-snapshot.mjs`, '--steer', run.cfg.steer], { timeoutMs: 15_000 }) } catch { /* next save */ }
}

export type Pending = {
  id: string
  argv: string[]
  cwd?: string
  prompt: string
  delegate: Delegate
  label: string
  /** A shadow run (addons/pi/shadow.mjs): for the record only — no wake, no toast, no status line. */
  shadow?: boolean
  /** What was asked, so a refused job can go to the next provider. */
  spec?: Spec
  /** "Codex GPT-6 Luna": who does it, for texts. */
  who?: string
  /** It works in a worktree, so a refused edit job may move on whatever it had changed; `dropAfter`: ours to remove. */
  ownWorktree?: boolean
  dropAfter?: boolean
  /** Cancelled between leaving the queue and the start of its runner. */
  cancelled?: boolean
}
/** One dispatch call, kept through every hand-over (hooks/dispatch.ts). */
export type Spec = {
  input: DispatchInput
  label: string
  /** The call named the provider. */
  named: boolean
  edits: boolean
  sensitive: boolean
  kind: string
  reviewOf: string
  /** Counts for its provider's share of this kind of work. */
  auto: boolean
  not: Map<string, string>
  full: Map<string, number>
  moves: { id: string; who: string; why: string }[]
  /** A pi shadow runs beside it. */
  shadowed?: boolean
}
/** The external delegates the runner knows. pi is the TRIAL one: checkpoints wake the chat and every run is graded. */
export type Delegate = 'agy' | 'codex' | 'pi' | 'vibe'
export const delegateOf = (d: unknown): Delegate => (d === 'codex' || d === 'pi' || d === 'vibe' ? d : 'agy')
// Module-level: lives as long as the loaded module (a reload drops queued work;
// `$.state` keeps the rows, so the pane still shows them as failed).
export const queue: Pending[] = []
// Jobs whose runner is up, until their wake is written.
export const started = new Map<string, Pending>()
export const running = new Map<string, { stop: () => void }>()
// A cancel asks the runner first (an <id>.cancel request it polls for every 2 s): it stops the delegate,
// records CANCELLED in the job file and the run log, and prints a proof line. Killing the runner outright
// leaves none of that where a kill is not a signal (Windows): the job file said `running` for good and the
// delegate lived on. The kill is the net: `hardKill` runs from the tick if the runner has not ended by then.
export const CANCEL_GRACE_MS = 15_000
export const hardKill = new Map<string, { at: number; kill: () => void }>()
export const logs = new Map<string, string[]>()
export const answers = new Map<string, { code: number | null; answer: string; proof: string; tail: string[] }>()

export const fmtDur = (sec: number) =>
  sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, '0')}s` : `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}m`
export const stripStamp = (line: string) => line.replace(/^\[\+\d+s\]\s*/, '').trim()
// The first line of a prompt that says what to do: skips headings, fences, rules and blank lines.
export const briefOf = (prompt: string) => {
  const line = prompt.split('\n').map(l => l.replace(/^[\s>*-]+|[*_`]/g, '').trim())
    .find(l => l.length > 12 && !/^(#|```|---|===|\[)/.test(l))
  return line ? (line.length > 160 ? line.slice(0, 159) + '…' : line) : undefined
}
// `[dispatch agy model=… status=SUCCESS tokens=14,196 (…) dur=7.0s … cost≈$0.31]` → `SUCCESS · 14,196 tokens · 7.0s · ≈$0.31`
// (cost=$… is what the provider billed, cost≈$… the tokens at API list price)
export const proofShort = (proof: string) => {
  const st = /status=(\S+)/.exec(proof)?.[1]
  if (!st) return proof
  const tok = /tokens=([\d,]+)/.exec(proof)?.[1]
  const dur = /dur=([\d.]+s)/.exec(proof)?.[1]
  const cost = /cost([=≈])(\$[\d.]+)/.exec(proof)
  return [st, tok && `${tok} tokens`, dur, cost && `${cost[1] === '≈' ? '≈' : ''}${cost[2]}`].filter(Boolean).join(' · ')
}
export const shortId = () => `j${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`
export const elapsed = (j: Job, now = Date.now()) => Math.max(0, Math.round(((j.endedAt ?? now) - j.startedAt) / 1000))
export const isLive = (j: Job) => j.status === 'running' || j.status === 'queued'
// Which AGY quota pool a model id draws on (same rule as dispatch.mjs).
export const poolOf = (model: string) => (/argon/i.test(model) ? 'argon' : /^(claude|gpt)/i.test(model) ? 'claude' : 'gemini')
export const jobModel = (j: { tier?: string; model: string | null }) => j.tier ? `${j.tier} (${j.model})` : j.model
export const summary = (j: Job, now = Date.now()) =>
  `${j.id} · ${j.status} · ${j.delegate} ${jobModel(j)}${j.effort ? '@' + j.effort : ''} · ${fmtDur(elapsed(j, now))} · ${j.label}${j.source === 'runner' ? ' · (runner job)' : ''}` +
  (isLive(j) ? ` · ${j.step}` : j.proof ? `\n    ${j.proof}` : '')
export const logPush = (id: string, line: string) => {
  const l = logs.get(id) ?? []
  l.push(line)
  if (l.length > LOG_KEEP) l.splice(0, l.length - LOG_KEEP)
  logs.set(id, l)
}
export function patchJob($: EngineInterface, id: string, fn: (j: Job) => Job) {
  return update($, jobs, list => list.map(j => (j.id === id ? fn(j) : j))).catch(() => undefined)
}
export const costText = (usd: number) => dollars(usd, { approx: true })
export const withCost = (line: string, cost?: string) => { const base = line.replace(/ · ≈\$[\d.]+$/, ''); return cost ? `${base} · ${cost}` : base }

// Fold in runner jobs launched outside the tool (Bash, workflow nodes, forwarders):
// each wrote <id>.json under the jobs dir. Only files from this chat: written since it started and,
// when the runner stamped one, carrying this session's id.
export type RunnerMeta = {
  id: string; delegate: Delegate; model: string | null; effort?: string | null; label: string
  tier?: string; family?: string; publisher?: string
  status: Job['status']; startedAt: number; endedAt?: number; step?: string; proof?: string; updatedAt?: number
  /** The Claude Code session that started it (MC_SESSION_ID / CLAUDE_CODE_SESSION_ID); null from an older runner. */
  session?: string | null
  /** A shadow run: the job or agent id it runs beside (dispatch.mjs --shadow-of). */
  shadowOf?: string
  /** The project directory of the session that started it, and where the delegate works (may be anywhere). */
  project?: string | null
  cwd?: string | null
  /** The plugin's own work (a shadow review, a judge call), not a job of the chat. */
  background?: string
}
/** Which chat and project a script works for. */
export const chatEnv = () => ({ ...(run.mySession ? { MC_SESSION_ID: run.mySession } : {}), ...(run.myProject ? { MC_PROJECT_DIR: run.myProject } : {}) })
const dirKey = (d: string) => d.replace(/[\\/]+$/, '')
export const otherDir = (cwd?: string | null, project: string | null | undefined = run.myProject) =>
  cwd && dirKey(String(cwd)) !== dirKey(project || '') ? String(cwd) : undefined
// As the pane writes it: relative under the project, else the last three folders.
export function dirShort(cwd: string, project = run.myProject) {
  const c = dirKey(cwd), p = dirKey(project)
  if (p && (c.startsWith(p + '/') || c.startsWith(p + '\\'))) return '.' + c.slice(p.length)
  const parts = c.split(/[\\/]/).filter(Boolean)
  return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : c
}
export function readJobs($: EngineInterface): Promise<Job[]> {
  return read($, jobs) as Promise<Job[]>
}
export function updateJobs($: EngineInterface, fn: (v: Job[]) => Job[]) {
  return update($, jobs, fn)
}
export function readSettings($: EngineInterface): Promise<Settings> {
  return read($, settings) as Promise<Settings>
}
export function updateSettings($: EngineInterface, fn: (v: Settings) => Settings) {
  return update($, settings, fn as (v: unknown) => never)
}
export function readView($: EngineInterface): Promise<View> {
  return read($, view) as Promise<View>
}
export function updateView($: EngineInterface, fn: (v: View) => View) {
  return update($, view, fn)
}
export function readCleared($: EngineInterface): Promise<number> {
  return read($, cleared) as Promise<number>
}
export function updateCleared($: EngineInterface, fn: (v: number) => number) {
  return update($, cleared, fn)
}
/** Something a key press asks for. The tick does it (later.ts). */
export type Later = { do: 'wallets' | 'review-pairs' | 'check-pi' | 'wallet-rows' | 'steer' | 'look' } | { do: 'account'; said: string; args: string[] }
  | { do: 'usage'; period: UsagePeriod; scan?: boolean } | { do: 'review-failures'; period: UsagePeriod } | { do: 'rate'; id: string; grade: string } | { do: 'setup'; id: string; args: string[] } | { do: 'delegation'; on: boolean }
export const later = (x: Later) => { run.later.push(x) }
// What the module instance keeps while it runs. One object, because a module cannot assign to another
// module's variables.
export const run = {
  // Mirrors for the timer (no read while ticking): the settings in force, whether the pane had
  // the keyboard at its last draw, and when this module last opened it.
  cfg: DEFAULT_SETTINGS as Settings,
  paneFocused: false,
  tab: 'models' as Tab,   // the tab last up in this session: a bare /multiclaude opens it again
  later: [] as Later[],
  clearedAt: 0,
  byModel: false,   // the Models tab: model → work instead of work → models
  tabDue: null as Tab | null,   // the tab just opened: the tick reads its figures at once
  paneOpenedAt: 0,
  // Setup tab: ticks until it is read again (Infinity = the tab is not up), what a press asked for, and `v`.
  setupIn: Infinity,
  setupBusy: false,
  setupAgain: null as { fresh?: boolean } | null,   // asked for while a look was running
  setupFixing: false,
  setupChecks: false,
  // Inside herdr (asked once at session.start: usage-snapshot.mjs --herdr) its own panels already
  // show the jobs and wallets, so the window opens only when the person asks for it.
  inHerdr: false,
  // The store is shared by every session: a save takes what is stored now (another session may have
  // changed a setting since this one started) and changes only the keys of the patch.
  settingsSaving: 0,
  settingsRev: 0,
  // The automatic review of the unrated shadow pairs (shadow.mjs auto): asked every 10 min while shadows are
  // on; the script decides whether one is due (6 unrated pairs, at most hourly) and holds a machine-wide lock.
  autoReviewBusy: false,
  // `/multiclaude shadow auto --force` hands its run to the tick: a process started from a command hook
  // ends with that hook, and a review takes minutes.
  autoReviewAsked: null as string[] | null,
  shadowLive: 0,
  piOn: null as boolean | null,   // the pi add-on (scripts/lib/addons.mjs): only `true` shows pi; null = not known, which blocks no typed command
  piReady: null as boolean | null,
  piCheckAt: 0,   // a "not ready" is asked again every 5 minutes: pi installed, or logged in, after the session began
  shadowCount: 0,
  jobsDir: '',
  sessionStartedAt: Date.now(),
  pumping: false,
  scanning: false,
  // This chat's session id: the pane shows only jobs this chat started.
  mySession: '',   // read with knowChat(): a /clear or a resume goes on under a new id, with no session.start
  myChats: new Set<string>(),   // every id this window had: a job started before the /clear is still ours
  // This chat's project directory. A job belongs to the chat that started it wherever its delegate
  // works: the working directory is a detail of the job (`cwd`), shown when it is another one.
  myProject: '',
  // A runner job started outside the dispatch tool (backgrounded Bash, an mc-* forwarder, a script) leaves
  // <id>.shadow-request; this chat's module takes its own (shadow.mjs claim) and queues the shadow.
  claiming: false,
  walletsBusy: false,
  walletsNextAt: 0,
  // The documents for herdr (herdr.ts): which ones this chat may keep (asked once at session.start), and each one's state.
  herdrDocs: [] as HerdrDoc[],
  herdrEnded: false,   // the session is over: nothing is written any more
  docs: { activity: docState(400), inbox: docState(1000), status: docState(0) } as Record<HerdrDoc, DocState>,
  mainLabel: 'chat',
  ctxPct: undefined as number | undefined,
  inboxNextMeta: false,   // the next turn was started by a prompt the person did not type (a wake, a notice)
  inboxPlanFile: '',   // where the main chat's plan is kept (from its plan_mode rows); ExitPlanMode's input has no plan text
  usageBusy: false,
  usageNextAt: 0,
  usagePending: null as { period: UsagePeriod; scan: boolean } | null,
  walletsAgain: null as { refresh?: boolean } | null,
  // ── Claude accounts auto-switch (scripts/accounts.mjs) ──
  // Every 60 s: `accounts.mjs auto --once --json` balances the accounts' weekly
  // usage (the login goes to the account furthest behind an even weekly pace) and
  // moves the default login away from an account at its line. The script holds when fewer than two accounts are
  // usable or auto-switch is off; then the tick backs off to every 10 min.
  autoNextAt: Date.now() + 20_000,
  autoBusy: false,
}

export async function knowChat($: EngineInterface) {
  const id = await $.session.id().catch(() => '')
  if (id) { run.mySession = id; run.myChats.add(id) }
}
