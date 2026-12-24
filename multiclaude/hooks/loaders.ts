import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { Job, Wallets, PiSpend, Usage, UsageRow, UsagePeriod, UsageView, Routing, Setup } from '../types'
import { isAgentRow } from './agents'
import { checkMascots } from './herdr'
import { readAddons } from './shadows'
import { later, run } from './state'
import { usd } from '../scripts/lib/format.mjs'

// ── Script-backed data of the window. A tab asks while it draws and never waits: it gets what is there
// (old figures stay up while new ones are read, and when a read fails), one read per script and arguments
// at a time, and the window is drawn again when the answer is in.
export type Loaded<T> = { data: T | null; error?: string; busy: boolean; at: number; stale?: boolean }
const loaded = new Map<string, Loaded<unknown>>()
const asked = new Map<string, { script: string; args: string[]; parse: (out: string) => unknown }>()
export function want<T>(script: string, args: string[], parse: (out: string) => T, maxAgeMs = 30_000): Loaded<T> {
  const key = [script, ...args].join(' ')
  const now = (loaded.get(key) ?? { data: null, busy: false, at: 0 }) as Loaded<T>
  if (now.busy || (now.at && Date.now() - now.at < maxAgeMs)) return now
  const reading: Loaded<T> = { ...now, busy: true, stale: false }
  loaded.set(key, reading)
  asked.set(key, { script, args, parse })
  return reading
}
/** The tick reads what a tab asked for: a process started while drawing is stopped by the next draw. */
export function readAsked($: EngineInterface) {
  for (const [key, a] of asked) {
    asked.delete(key)
    const old = loaded.get(key)
    void $.process.run(['node', `${$.plugin.root}/scripts/${a.script}`, ...a.args], { timeoutMs: 60_000 })
      .then((r): Loaded<unknown> => {
        if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').pop() || `${a.script} exited ${r.exitCode}`)
        return { data: a.parse(r.stdout), busy: false, at: Date.now() }
      })
      .catch((err: unknown): Loaded<unknown> => ({ data: old?.data ?? null, error: err instanceof Error ? err.message : String(err), busy: false, at: Date.now() }))
      // forgotten while it was being read (a grade came in): these figures are shown, and read once more
      .then(next => { loaded.set(key, loaded.get(key)?.stale ? { ...next, at: 0 } : next); $.ui.invalidate('ui.render') })
  }
}
/** The next draw reads this script again. */
export function forget($: EngineInterface, script: string) {
  for (const [k, v] of loaded) if (k.startsWith(script)) loaded.set(k, { ...v, at: 0, stale: v.busy })
  $.ui.invalidate('ui.render')
}
export type ScoreRow = { delegate: string; model: string; tier?: string; family?: string; trial?: boolean; watched?: boolean; runs: number; ok: number; infra: number; stuck: number; failed: number; pass: number; rework: number; fail: number; cost?: number; costApprox?: boolean; graded: number; medDur?: number | null; medTokens?: number | null; verdict?: string; why?: string }
export type Score = { rows: ScoreRow[]; bakeoffs: unknown[]; headToHead: { delegate: string; model: string; won: number; tied: number; lost: number }[]; ungraded: unknown[] }
export function scoreOf(period: string): Loaded<Score> {
  return want('scorecard.mjs', [period, '--json'], out => { const j = JSON.parse(out) as Partial<Score>; return { rows: j.rows ?? [], bakeoffs: j.bakeoffs ?? [], headToHead: j.headToHead ?? [], ungraded: j.ungraded ?? [] } })
}
export type Failure = { ts: string; delegate: string; model: string; label?: string; prompt?: string; class: string; why: string; fix: string }
export function failuresOf(period: string): Loaded<Failure[]> {
  return want('failures.mjs', [period, '--json'], out => { const j = JSON.parse(out) as Failure[]; return Array.isArray(j) ? j : [] })
}
export type ShadowRow = { model: string; rules: string | null; runs: number; rated: number; ratedPass: number; notModel: number; dur: number | null }
export type ShadowPair = { pair: string; label?: string; status: string; grade?: string; reference?: string }
export function shadowsOf(): Loaded<{ total: number; unrated: number; rows: ShadowRow[]; pairs: ShadowPair[] }> {
  return want('shadow.mjs', ['30d', '9', '--json'], out => {
    type Side = { model: string; status: string }
    const j = JSON.parse(out) as { total?: number; unrated?: number; rows?: ShadowRow[]; pairs?: { pair: string; label?: string; shadow: Side; reference: Side | null; rating: { grade: string } | null }[] }
    return { total: j.total ?? 0, unrated: j.unrated ?? 0, rows: j.rows ?? [], pairs: (j.pairs ?? []).map(p => ({ pair: p.pair, label: p.label, status: p.shadow.status, grade: p.rating?.grade, reference: p.reference?.model })) }
  })
}
export function pairText(id: string): Loaded<string> { return want('shadow.mjs', ['pair', id], out => out.trimEnd(), 300_000) }
export function rulesText(): Loaded<string> { return want('shadow.mjs', ['rules'], out => out.trimEnd(), 300_000) }
export async function rateRun($: EngineInterface, id: string, grade: string) {
  const r = await $.process.run(['node', `${$.plugin.root}/scripts/shadow.mjs`, 'rate', id, grade], { timeoutMs: 20_000 }).catch((err: unknown) => ({ exitCode: 1, stdout: '', stderr: String(err) }))
  $.ui.toast(r.exitCode === 0 ? `${id}: ${grade} recorded` : `not recorded: ${(r.stderr || r.stdout).trim().split('\n').pop()}`)
  forget($, 'shadow.mjs')
}
// A row's dollar figure: a runner job's proof line (cost=$… billed, cost≈$… at list price), a subagent's ≈$….
export const costOf = (j: Job): { usd: number; approx: boolean } | null => {
  const m = /cost([=≈])\$([\d.]+)/.exec(j.proof) ?? (isAgentRow(j) ? / · (≈)\$([\d.]+)$/.exec(j.proof) : null)
  const usd = +(m?.[2] ?? 0)
  return usd > 0 ? { usd, approx: m?.[1] === '≈' } : null
}
// $.store key (across sessions): set once the person has run /multiclaude:setup.
export const ONBOARDED = 'onboarded'
export const ONBOARD_TEXT = 'multiclaude is installed and has changed nothing in your setup. /multiclaude setup shows what is ready and what is missing.'

// ── Wallets tab: cached figures only (usage-snapshot --json never hits the network;
// a stale cache refreshes in the background), read again every 30 s while the tab is up.
export const wallets = atom({ plugin: 'multiclaude', key: 'wallets' } as const, null as Wallets | null, { shape: 'wallets-1' })
export async function refreshWallets($: EngineInterface, opts: { refresh?: boolean } = {}) {
  if (run.walletsBusy) { run.walletsAgain = { refresh: opts.refresh || run.walletsAgain?.refresh }; return }
  run.walletsBusy = true
  run.walletsNextAt = Date.now() + 30_000
  try {
    // A Refresh re-reads every wallet now (usage-snapshot --force waits for the new figures);
    // plain --json only serves the cache, so the pane showed the old snapshot until a later poll.
    const node = (rel: string, ...a: string[]) => $.process.run(['node', `${$.plugin.root}/${rel}`, ...a], { timeoutMs: opts.refresh ? 150_000 : 20_000 })
    const [u, acc] = await Promise.all([
      node('scripts/usage-snapshot.mjs', '--json', ...(opts.refresh ? ['--force'] : [])).catch(() => null),
      node('scripts/accounts.mjs', 'list', '--json', ...(opts.refresh ? ['--refresh'] : [])).catch(() => null),
    ])
    type Facts = {
      ageSec?: number | null
      claude?: { pool: number; fiveHour: number | null; sevenDay: number | null; fiveHourReset?: number | null; active: string | null; auto: boolean }
      codex?: { windows: { label: string; pct: number | null; reset?: number | null }[]; exhausted?: boolean; until?: number | null } | null
      agy?: Record<string, { fiveHour: number | null; weekly: number | null; fiveHourReset?: number | null; weeklyReset?: number | null; exhausted: boolean }> | null
      vibe?: Wallets['vibe']
      pi?: { installed?: boolean; today?: Partial<PiSpend>; d7?: Partial<PiSpend> } | null
    }
    const spend = (b?: Partial<PiSpend>): PiSpend => ({ usd: +(b?.usd ?? 0) || 0, runs: +(b?.runs ?? 0) || 0, tokens: +(b?.tokens ?? 0) || 0, approx: !!b?.approx })
    type Acc = { slot: string; email: string; alias?: string; active: boolean; disabled: boolean; dead?: boolean
      usage?: { fiveHour?: { pct: number; resetsAt: number | null }; sevenDay?: { pct: number; resetsAt: number | null } } | null }
    let f: Facts = {}, accounts: Acc[] = [], auto: boolean | undefined
    try { f = JSON.parse(u?.stdout || '{}') } catch { /* cold */ }
    try { const a = JSON.parse(acc?.stdout || '{}') as { accounts?: Acc[]; config?: { auto?: { enabled?: boolean } } }; accounts = a.accounts ?? []; auto = a.config?.auto?.enabled } catch { /* none */ }
    const bad = [!u || u.exitCode !== 0 ? 'the wallets' : '', !acc || acc.exitCode !== 0 ? 'the Claude accounts' : ''].filter(Boolean).join(' and ')
    const before = await read($, wallets).catch(() => null)
    if (bad && before) { await update($, wallets, () => ({ ...before, error: `${bad} could not be read` })); return }
    const k = f.claude
    const w: Wallets = {
      readAt: Date.now(),
      ...(bad ? { error: `${bad} could not be read` } : {}),
      ageSec: f.ageSec ?? null,
      claude: k ? { pool: k.pool, fiveHour: { pct: k.fiveHour, resetsAt: k.fiveHourReset ?? null }, sevenDay: { pct: k.sevenDay }, active: k.active, auto: auto ?? !!k.auto } : null,
      accounts: accounts.map(a => ({
        slot: String(a.slot), label: a.alias || a.email, active: !!a.active, disabled: !!a.disabled || !!a.dead,
        fiveHour: { pct: a.usage?.fiveHour?.pct ?? null, resetsAt: a.usage?.fiveHour?.resetsAt ?? null },
        sevenDay: { pct: a.usage?.sevenDay?.pct ?? null, resetsAt: a.usage?.sevenDay?.resetsAt ?? null },
      })),
      codex: f.codex?.windows ?? [],
      codexOut: f.codex?.exhausted ? { until: f.codex.until ?? null } : null,
      agy: Object.entries(f.agy ?? {}).map(([pool, p]) => ({ pool, fiveHour: p.fiveHour, weekly: p.weekly, fiveHourReset: p.fiveHourReset ?? null, weeklyReset: p.weeklyReset ?? null, exhausted: !!p.exhausted })),
      vibe: f.vibe ?? null,
      pi: f.pi && (f.pi.installed || (f.pi.d7?.runs ?? 0) > 0) ? { installed: !!f.pi.installed, today: spend(f.pi.today), d7: spend(f.pi.d7) } : null,
    }
    await update($, wallets, () => w).catch(() => undefined)
  } finally {
    run.walletsBusy = false
    if (run.walletsAgain) { const o = run.walletsAgain; run.walletsAgain = null; void refreshWallets($, o) }
  }
}
// ── Setup tab: `setup.mjs status --json`, read again every 5 s while the tab is up, so a sign-in done in a
// terminal shows by itself. A press asks for `fix <id>` or `addons remove <name>`; the tick runs it.
export const setup = atom({ plugin: 'multiclaude', key: 'setup' } as const, null as Setup | null, { shape: 'setup-1' })
const EMPTY_SETUP: Setup = { readAt: 0, rows: [], fine: [], notes: [], ready: false }
export async function refreshSetup($: EngineInterface, o: { fresh?: boolean } = {}) {
  if (run.setupBusy) { run.setupAgain = { fresh: o.fresh || run.setupAgain?.fresh }; return }
  run.setupBusy = true
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/setup.mjs`, 'status', '--json', ...(o.fresh ? ['--fresh'] : [])], { timeoutMs: 60_000 })
    if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.exitCode}`)
    const j = JSON.parse(r.stdout) as Omit<Setup, 'readAt'>
    await update($, setup, s => ({ ...j, readAt: Date.now(), busy: s?.busy, note: s?.note }))
    void $.store.set(ONBOARDED, Date.now()).catch(() => undefined)
  } catch (err) {
    await update($, setup, s => ({ ...(s ?? EMPTY_SETUP), error: err instanceof Error ? err.message : String(err) })).catch(() => undefined)
  } finally {
    run.setupBusy = false
    if (run.tab === 'setup') run.setupIn = 5
    if (run.setupAgain) { const again = run.setupAgain; run.setupAgain = null; void refreshSetup($, again) }
  }
}
/** `args`: what setup.mjs is asked to do; `id`: the row it is for ('all' = every row). */
export async function askSetup($: EngineInterface, id: string, args: string[]) {
  if (run.setupFixing) return
  run.setupFixing = true
  await update($, setup, s => ({ ...(s ?? EMPTY_SETUP), busy: id, note: undefined, error: undefined })).catch(() => undefined)
  later({ do: 'setup', id, args })
}
/** An add-on switched on or off counts in this session right away, from a key press or a typed command. */
export async function syncAddons($: EngineInterface, args: string[]) {
  if (args.includes('herdr-mascots') || args.includes('all')) await checkMascots($)
  if (args.includes('pi') || args.includes('all')) await readAddons($)
}
export async function runSetupAsked($: EngineInterface, id: string, args: string[]) {
  let note: string
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/setup.mjs`, ...args], { timeoutMs: 300_000 })
    const lines = (r.stdout + (r.exitCode === 0 ? '' : '\n' + r.stderr)).trim().split('\n').map(l => l.trim()).filter(Boolean)
    note = lines.slice(-2).join(' · ') || (r.exitCode === 0 ? 'done' : `exit ${r.exitCode}`)
    if (r.exitCode !== 0) $.ui.toast(`setup: ${lines.pop() ?? `exit ${r.exitCode}`}`)
  } catch (err) { note = err instanceof Error ? err.message : String(err) }
  run.setupFixing = false
  await update($, setup, s => ({ ...(s ?? EMPTY_SETUP), busy: undefined, note })).catch(() => undefined)
  await syncAddons($, args)
  await refreshSetup($)
}
// ── Models tab: `routing.mjs --json`, from the figures the wallet hook keeps (no network, ~50 ms).
export const routing = atom({ plugin: 'multiclaude', key: 'routing' } as const, null as Routing | null, { shape: 'routing-1' })
export function readRouting($: EngineInterface): Promise<Routing | null> {
  return read($, routing) as Promise<Routing | null>
}
/** routing.mjs, told which chat and project it is for. */
export async function runRouting($: EngineInterface, args: string[], timeoutMs = 15_000) {
  const env = { ...(run.mySession ? { MC_SESSION_ID: run.mySession } : {}), ...(run.myProject ? { MC_PROJECT_DIR: run.myProject } : {}) }
  return $.process.run(['node', `${$.plugin.root}/scripts/routing.mjs`, ...args], { timeoutMs, ...(Object.keys(env).length ? { env } : {}) })
}
export async function refreshRouting($: EngineInterface) {
  try {
    const r = await runRouting($, ['--json'])
    if (r.exitCode !== 0) throw new Error(r.stderr.trim().split('\n').pop() || `exit ${r.exitCode}`)
    const j = JSON.parse(r.stdout) as Routing
    await update($, routing, () => j)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await update($, routing, s => ({ ...(s ?? { asOf: '', delegation: { on: true, by: 'default' as const }, kinds: {}, models: [] }), error })).catch(() => undefined)
  }
}
/** The Models tab's switch: for this project, here and in every chat of it. */
export async function switchDelegation($: EngineInterface, on: boolean) {
  const r = await runRouting($, ['delegation', on ? 'on' : 'off', ...(run.myProject ? ['--cwd', run.myProject] : [])]).catch(() => null)
  $.ui.toast(r?.exitCode === 0 ? `Delegation is ${on ? 'on' : 'off'} for this project` : `Delegation could not be switched: ${(r?.stderr ?? '').trim().split('\n').pop() || 'the script did not start'}`)
  await refreshRouting($)
}
// ── Usage tab: tracker.mjs scans what
// the CLIs recorded (incremental) and reports tokens + ≈ API list-price spend per
// wallet, account and model. Re-scanned every 5 min while the tab is up.
export const usage = atom({ plugin: 'multiclaude', key: 'usage' } as const, null as Usage | null, { shape: 'usage-1' })
export const USAGE_VIEW_KEY = 'usageView'
export const PERIOD_ORDER: UsagePeriod[] = ['today', '7d', '30d', 'all']
export const usageView = atom({ plugin: 'multiclaude', key: 'usageView' } as const, { period: '7d', split: false } as UsageView, { shape: 'usage-view-1' })
export const nextPeriod = (p: UsagePeriod): UsagePeriod => PERIOD_ORDER[(PERIOD_ORDER.indexOf(p) + 1) % PERIOD_ORDER.length]!
/** The period (shared by Usage and Results) and the split, kept across sessions. */
export async function setUsageView($: EngineInterface, patch: Partial<UsageView>) {
  const next = { ...(await read($, usageView)), ...patch }
  await update($, usageView, () => next).catch(() => undefined)
  await $.store.set(USAGE_VIEW_KEY, next).catch(() => undefined)
  if (patch.period) later({ do: 'usage', period: patch.period, scan: false })
}
export async function refreshUsage($: EngineInterface, period: UsagePeriod, opts: { scan?: boolean } = {}) {
  if (run.usageBusy) { run.usagePending = { period, scan: opts.scan !== false || !!run.usagePending?.scan }; return }
  run.usageBusy = true
  run.usageNextAt = Date.now() + 300_000
  try {
    $.ui.invalidate('ui.render')
    type Raw = { input: number; cacheRead: number; cacheWrite?: number; cacheWrite1h?: number; out: number; total: number; usd: number; unpriced: number; calls: number }
    const row = (x: Raw): UsageRow => ({ input: x.input, cached: x.cacheRead + (x.cacheWrite ?? 0) + (x.cacheWrite1h ?? 0), out: x.out, total: x.total, usd: x.usd, unpriced: x.unpriced, calls: x.calls })
    let next: Usage
    try {
      const r = await $.process.run(['node', `${$.plugin.root}/scripts/tracker.mjs`, period, '--json', ...(opts.scan === false ? ['--no-scan'] : [])], { timeoutMs: 180_000 })
      if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.exitCode}`)
      const j = JSON.parse(r.stdout) as {
        from?: string | null; firstDay?: string | null; scannedAt?: number | null; totals: Raw
        wallets: (Raw & { wallet: string })[]; accounts: (Raw & { wallet: string; label: string })[]; models: (Raw & { wallet: string; model: string; tier?: string; family?: string; priced: boolean })[]
      }
      next = {
        readAt: Date.now(), period, from: (period === 'all' ? j.firstDay : j.from) ?? null, scannedAt: j.scannedAt ?? null,
        totals: row(j.totals),
        wallets: j.wallets.map(w => ({ ...row(w), wallet: w.wallet })),
        accounts: j.accounts.map(a => ({ ...row(a), wallet: a.wallet, label: a.label })),
        models: j.models.slice(0, 12).map(m => ({ ...row(m), wallet: m.wallet, model: m.model, tier: m.tier, family: m.family, priced: !!m.priced })),
        modelCount: j.models.length,
      }
    } catch (err) {
      const prev = await read($, usage).catch(() => null)
      next = { ...(prev ?? { readAt: Date.now(), period, from: null, scannedAt: null, totals: { input: 0, cached: 0, out: 0, total: 0, usd: 0, unpriced: 0, calls: 0 }, wallets: [], accounts: [], models: [], modelCount: 0 }),
        error: err instanceof Error ? err.message : String(err) }
    }
    await update($, usage, () => next).catch(() => undefined)
  } finally {
    run.usageBusy = false
    $.ui.invalidate('ui.render')
    if (run.usagePending) { const p = run.usagePending; run.usagePending = null; if (p.scan || p.period !== (await read($, usage).catch(() => null))?.period) void refreshUsage($, p.period, { scan: p.scan }) }
  }
}
export const dollars = (r: UsageRow) => (r.usd > 0 || !r.unpriced ? usd(r.usd) : '–') + (r.usd > 0 && r.unpriced ? '+' : '')
export const shortUntil = (at: number | null | undefined) => {
  if (!at || at <= Date.now()) return ''
  const m = Math.round((at - Date.now()) / 60_000)
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${Math.floor(m / 1440)}d${Math.floor((m % 1440) / 60)}h`
}

// `apply --set env.X="a b"` → ['apply', '--set', 'env.X=a b']
export const splitArgs = (args: string | undefined) =>
  ((args ?? "").match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map(t => t.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'))

// Run one of the plugin's scripts for a typed command. `$.process.run` in flight does not count against the
// hook's own-time budget, so a slow read is fine. A script that fails is one line with its reason; one that
// answers and exits non-zero (setup check with something missing, accounts auto on hold) is an answer.
export async function runScript($: EngineInterface, script: string, args: string[], busy: string, timeoutMs: number): Promise<{ text: string; ok: boolean }> {
  $.ui.status(busy)
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/${script}`, ...args], { timeoutMs })
    const out = r.stdout.trimEnd(), err = r.stderr.trim().split('\n').pop() ?? ''
    if (r.exitCode !== 0 && (err || !out)) return { ok: false, text: `${out ? out + '\n\n' : ''}multiclaude: ${script} failed: ${err || `exit ${r.exitCode}`}` }
    // A multi-line block starts on its own line: the host draws the first line after a `⎿ ` prefix.
    return { ok: true, text: out ? (out.includes('\n') ? '\n' + out : out) : err || '(no output)' }
  } catch (err) {
    return { ok: false, text: `multiclaude: ${script} failed: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` }
  } finally {
    $.ui.status(undefined)
  }
}

// The card is optional. Older probes ignore --card and print the model's full block.
export async function probeCard($: EngineInterface) {
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/probe.mjs`, '--card'], { timeoutMs: 120_000 })
    if (r.exitCode !== 0 || /^\[multiclaude probe @ [^\]]+\]\s+orchestrate: (ON|OFF)\b/.test(r.stdout)) return ''
    return r.stdout.trimEnd()
  } catch { return '' }
}
// The model this chat is set to (read every tick, so /model counts at once) and
// the ones its subagents ran on lately: `--using` keeps the login off an account
// whose own window for one of them (e.g. Fable) is full.
export const modelsSeen = new Map<string, number>()
export const MODEL_FRESH_MS = 30 * 60_000
export function noteModel(m: unknown) {
  if (typeof m === 'string' && /^claude-|^(fable|mythos|opus|sonnet|haiku)\b/i.test(m)) modelsSeen.set(m, Date.now())
}
export async function autoSwitchTick($: EngineInterface) {
  if (run.autoBusy) return
  run.autoBusy = true
  run.autoNextAt = Date.now() + 60_000
  try {
    noteModel(await $.session.model().catch(() => ''))
    const now = Date.now()
    const using = [...modelsSeen].filter(([, t]) => now - t < MODEL_FRESH_MS).map(([m]) => m)
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/accounts.mjs`, 'auto', '--once', '--json', ...(using.length ? ['--using', using.join(',')] : [])], { timeoutMs: 45_000 })
    const line = r.stdout.trim().split('\n').pop() ?? ''
    let ev: { action?: string; to?: string; email?: string; reason?: string } = {}
    try { ev = JSON.parse(line) } catch { /* no JSON */ }
    if (ev.action === 'switch') $.ui.toast(`Claude account → #${ev.to} ${ev.email ?? ''} (${ev.reason ?? 'auto'})`)
    else if (/fewer than two|disabled/.test(ev.reason ?? '')) run.autoNextAt = Date.now() + 600_000
  } catch { run.autoNextAt = Date.now() + 300_000 }
  finally { run.autoBusy = false }
}
export function readWallets($: EngineInterface): Promise<Wallets | null> {
  return read($, wallets) as Promise<Wallets | null>
}
export function updateWallets($: EngineInterface, fn: (v: Wallets | null) => Wallets | null) {
  return update($, wallets, fn)
}
export function readSetup($: EngineInterface): Promise<Setup | null> {
  return read($, setup) as Promise<Setup | null>
}
export function readUsage($: EngineInterface): Promise<Usage | null> {
  return read($, usage) as Promise<Usage | null>
}
export function updateUsage($: EngineInterface, fn: (v: Usage | null) => Usage | null) {
  return update($, usage, fn)
}
export function readUsageView($: EngineInterface): Promise<UsageView> {
  return read($, usageView) as Promise<UsageView>
}
export function updateUsageView($: EngineInterface, fn: (v: UsageView) => UsageView) {
  return update($, usageView, fn)
}
