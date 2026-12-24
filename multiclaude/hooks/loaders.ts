import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { Job, Wallets, PiSpend, Usage, UsageRow, UsagePeriod, UsageView, Companions } from '../types'
import { isAgentRow } from './agents'
import { checkMascots } from './herdr'
import { run } from './state'
import { usd } from '../scripts/lib/format.mjs'

// The pane's scorecard view (key t): scripts/scorecard.mjs --json, kept 30 s per period; a new grade drops it.
export type ScoreRow = { delegate: string; model: string; tier?: string; family?: string; trial?: boolean; watched?: boolean; runs: number; ok: number; infra: number; stuck: number; failed: number; pass: number; rework: number; fail: number; cost?: number; costApprox?: boolean; graded: number; medDur?: number | null; medTokens?: number | null; verdict?: string; why?: string }
export type Score = { rows: ScoreRow[]; bakeoffs: unknown[]; ungraded: unknown[]; error?: string }
export const scoreCache = new Map<string, { at: number; score: Score }>()
export async function scoreOf($: EngineInterface, period: string): Promise<Score> {
  const hit = scoreCache.get(period)
  if (hit && Date.now() - hit.at < 30_000) return hit.score
  let score: Score = { rows: [], bakeoffs: [], ungraded: [] }
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/scorecard.mjs`, period, '--json'], { timeoutMs: 30_000 })
    const j = JSON.parse(r.stdout) as Partial<Score>
    score = { rows: Array.isArray(j.rows) ? j.rows : [], bakeoffs: Array.isArray(j.bakeoffs) ? j.bakeoffs : [], ungraded: Array.isArray(j.ungraded) ? j.ungraded : [] }
  } catch { score = { ...score, error: 'could not read the scorecard — /multiclaude:scorecard prints it' } }
  scoreCache.set(period, { at: Date.now(), score })
  return score
}
// A row's dollar figure: a runner job's proof line (cost=$… billed, cost≈$… at list price), a subagent's ≈$….
export const costOf = (j: Job): { usd: number; approx: boolean } | null => {
  const m = /cost([=≈])\$([\d.]+)/.exec(j.proof) ?? (isAgentRow(j) ? / · (≈)\$([\d.]+)$/.exec(j.proof) : null)
  const usd = +(m?.[2] ?? 0)
  return usd > 0 ? { usd, approx: m?.[1] === '≈' } : null
}
// $.store key (across sessions): set once the person has run /multiclaude:setup.
export const ONBOARDED = 'onboarded'
export const ONBOARD_TEXT = 'multiclaude is installed and has changed nothing in your setup. Run /multiclaude:setup for a read-only check; "setup apply --dry-run" lists what it would ADD (it never overwrites a value you set).'

// ── Wallets pane: cached figures only (usage-snapshot --json never hits the network;
// a stale cache refreshes in the background), re-read every 30 s while the pane is open.
export const WALLETS = 'wallets'
export const wallets = atom({ plugin: 'multiclaude', key: 'wallets' } as const, null as Wallets | null, { shape: 'wallets-1' })
export function openWallets($: EngineInterface) {
  void refreshWallets($)
  void read($, usageView).then(v => refreshUsage($, v.period)).catch(() => undefined)
  return $.ui.open({ id: WALLETS, title: 'Wallets' })
}
export async function refreshWallets($: EngineInterface, opts: { refresh?: boolean } = {}) {
  if (run.walletsBusy) return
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
      codex?: { windows: { label: string; pct: number | null }[]; exhausted?: boolean; until?: number | null } | null
      agy?: Record<string, { fiveHour: number | null; weekly: number | null; exhausted: boolean }> | null
      vibe?: Wallets['vibe']
      pi?: { installed?: boolean; today?: Partial<PiSpend>; d7?: Partial<PiSpend> } | null
    }
    const spend = (b?: Partial<PiSpend>): PiSpend => ({ usd: +(b?.usd ?? 0) || 0, runs: +(b?.runs ?? 0) || 0, tokens: +(b?.tokens ?? 0) || 0, approx: !!b?.approx })
    type Acc = { slot: string; email: string; alias?: string; active: boolean; disabled: boolean; dead?: boolean
      usage?: { fiveHour?: { pct: number; resetsAt: number | null }; sevenDay?: { pct: number; resetsAt: number | null } } | null }
    let f: Facts = {}
    try { f = JSON.parse(u?.stdout ?? '{}') } catch { /* cold */ }
    let accounts: Acc[] = []
    try { accounts = (JSON.parse(acc?.stdout ?? '{}').accounts ?? []) as Acc[] } catch { /* none */ }
    const k = f.claude
    const w: Wallets = {
      readAt: Date.now(),
      ageSec: f.ageSec ?? null,
      claude: k ? { pool: k.pool, fiveHour: { pct: k.fiveHour, resetsAt: k.fiveHourReset ?? null }, sevenDay: { pct: k.sevenDay }, active: k.active, auto: !!k.auto } : null,
      accounts: accounts.map(a => ({
        slot: String(a.slot), label: a.alias || a.email, active: !!a.active, disabled: !!a.disabled || !!a.dead,
        fiveHour: { pct: a.usage?.fiveHour?.pct ?? null, resetsAt: a.usage?.fiveHour?.resetsAt ?? null },
        sevenDay: { pct: a.usage?.sevenDay?.pct ?? null, resetsAt: a.usage?.sevenDay?.resetsAt ?? null },
      })),
      codex: f.codex?.windows ?? [],
      codexOut: f.codex?.exhausted ? { until: f.codex.until ?? null } : null,
      agy: Object.entries(f.agy ?? {}).map(([pool, p]) => ({ pool, fiveHour: p.fiveHour, weekly: p.weekly, exhausted: !!p.exhausted })),
      vibe: f.vibe ?? null,
      pi: f.pi && (f.pi.installed || (f.pi.d7?.runs ?? 0) > 0) ? { installed: !!f.pi.installed, today: spend(f.pi.today), d7: spend(f.pi.d7) } : null,
    }
    await update($, wallets, () => w).catch(() => undefined)
  } finally { run.walletsBusy = false }
}
// ── Setup pane: the companions menu (/multiclaude:setup companions). setup.mjs
// `companions --json` lists the optional extras (superpowers, claude-mem, the codex
// and agy plugins, ccstatusline; under "herdr" the herdr-mascots publisher) with their state; a key installs or removes one
// through `setup.mjs companions add|remove <name>` (plugins via the claude CLI,
// ccstatusline via apply --ccstatusline / our own status line back). Plugin
// changes load at the next Claude Code start; the pane says so.
export const COMPANIONS = 'multiclaude-setup'
export const companions = atom({ plugin: 'multiclaude', key: 'companions' } as const, null as Companions | null, { shape: 'companions-1' })
export function openCompanions($: EngineInterface) {
  void refreshCompanions($)
  return $.ui.open({ id: COMPANIONS, title: 'multiclaude setup — companions' })
}
export async function refreshCompanions($: EngineInterface, patch: Partial<Companions> = {}) {
  let next: Companions
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/setup.mjs`, 'companions', '--json'], { timeoutMs: 30_000 })
    if (r.exitCode !== 0) throw new Error((r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.exitCode}`)
    const j = JSON.parse(r.stdout) as { cli: boolean; companions: Companions['list'] }
    next = { readAt: Date.now(), cli: !!j.cli, list: j.companions ?? [], ...patch }
  } catch (err) {
    const prev = await read($, companions).catch(() => null)
    next = { ...(prev ?? { readAt: Date.now(), cli: false, list: [] }), busy: undefined, ...patch, error: err instanceof Error ? err.message : String(err) }
  }
  await update($, companions, () => next).catch(() => undefined)
}
export async function companionAction($: EngineInterface, action: 'add' | 'remove', name: string) {
  const cur = await read($, companions).catch(() => null)
  if (cur?.busy) return
  await update($, companions, c => ({ ...(c ?? { readAt: Date.now(), cli: false, list: [] }), busy: name, note: undefined, error: undefined })).catch(() => undefined)
  $.ui.status(`multiclaude: ${action === 'add' ? 'installing' : 'removing'} ${name}…`)
  let note: string
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/setup.mjs`, 'companions', action, name], { timeoutMs: 300_000 })
    const lines = (r.stdout + (r.exitCode === 0 ? '' : '\n' + r.stderr)).trim().split('\n').map(l => l.trim()).filter(Boolean)
    note = lines.slice(-2).join(' · ') || (r.exitCode === 0 ? 'done' : `exit ${r.exitCode}`)
    $.ui.toast(r.exitCode === 0 ? `${name}: ${action === 'add' ? 'installed' : 'removed'}` : `${name}: ${action} failed — ${lines.pop() ?? `exit ${r.exitCode}`}`)
  } catch (err) {
    note = `${action} ${name}: ${err instanceof Error ? err.message : String(err)}`
  } finally { $.ui.status(undefined) }
  if (name === 'herdr-mascots') await checkMascots($)   // on / off in this session right away
  await refreshCompanions($, { busy: undefined, note })
}
// ── Usage tracker (Wallets pane section + /multiclaude:usage): tracker.mjs scans what
// the CLIs recorded (incremental) and reports tokens + ≈ API list-price spend per
// wallet, account and model. Re-scanned every 5 min while the pane is open.
export const usage = atom({ plugin: 'multiclaude', key: 'usage' } as const, null as Usage | null, { shape: 'usage-1' })
export const USAGE_VIEW_KEY = 'usageView'
export const PERIOD_ORDER: UsagePeriod[] = ['today', '7d', '30d', 'all']
export const usageView = atom({ plugin: 'multiclaude', key: 'usageView' } as const, { period: '7d', split: false } as UsageView, { shape: 'usage-view-1' })
export async function refreshUsage($: EngineInterface, period: UsagePeriod, opts: { scan?: boolean } = {}) {
  if (run.usageBusy) { run.usagePending = period; return }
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
    if (run.usagePending) { const p = run.usagePending; run.usagePending = null; if (p !== (await read($, usage).catch(() => null))?.period) void refreshUsage($, p, { scan: false }) }
  }
}
export const dollars = (r: UsageRow) => (r.usd > 0 || !r.unpriced ? usd(r.usd) : '–') + (r.usd > 0 && r.unpriced ? '+' : '')
export const pctColor = (v: number | null) => (v == null ? 'subtle' : v >= 85 ? 'error' : v >= 60 ? 'warning' : 'success')
export const bar = (v: number | null, width: number) => {
  const n = v == null ? 0 : Math.max(0, Math.min(width, Math.round((v / 100) * width)))
  return ['█'.repeat(n), '░'.repeat(width - n)] as const
}
export const shortUntil = (at: number | null | undefined) => {
  if (!at || at <= Date.now()) return ''
  const m = Math.round((at - Date.now()) / 60_000)
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${Math.floor(m / 1440)}d${Math.floor((m % 1440) / 60)}h`
}

// `apply --set env.X="a b"` → ['apply', '--set', 'env.X=a b']
export const splitArgs = (args: string | undefined) =>
  ((args ?? "").match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []).map(t => t.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'))

// Run one of the plugin's report scripts and hand its output back as the
// command's text. `$.process.run` in flight does not count against the hook's
// own-time budget, so a slow read (ccusage, agy /usage, a smoke test) is fine.
export async function runScript($: EngineInterface, rel: string, args: string[], busy: string, timeoutMs: number) {
  $.ui.status(`multiclaude: ${busy}`)
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/${rel}`, ...args], { timeoutMs })
    // A multi-line block starts on its own line: the host draws the first line
    // after a `⎿ ` prefix, which would shift a leading rule to the right.
    const block = (s: string) => (s.includes('\n') ? '\n' + s : s)
    const out = block(r.stdout.trimEnd())
    const errTail = r.stderr.trim().split('\n').slice(-12).join('\n')
    if (r.exitCode === 0) return { text: out || errTail || '(no output)' }
    return { text: `${out}${out ? '\n\n' : ''}exit ${r.exitCode}${errTail ? '\n' + errTail : ''}` }
  } catch (err) {
    return { text: `${rel} did not finish: ${err instanceof Error ? err.message : String(err)}` }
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
export function readCompanions($: EngineInterface): Promise<Companions | null> {
  return read($, companions) as Promise<Companions | null>
}
export function updateCompanions($: EngineInterface, fn: (v: Companions | null) => Companions | null) {
  return update($, companions, fn)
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
