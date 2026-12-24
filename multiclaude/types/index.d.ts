// Type contract for the multiclaude hooks module (hooks/register.tsx): the
// values it keeps in `$.state`, declared under the plugin's name.
export type Job = {
  id: string
  /** 'claude' = a Claude Code subagent (Agent tool), shown beside the external delegates. */
  /** 'pi' = the pi harness on a self-hosted model (a trial delegate: checkpoints, graded runs). */
  delegate: 'agy' | 'codex' | 'pi' | 'vibe' | 'claude'
  model: string
  /** Vibe's runner resolves a tier or alias to the canonical model id. */
  tier?: string
  family?: string
  publisher?: string
  effort?: string
  label: string
  /** One line from the prompt saying what the delegate was asked (the pane shows it under the label). */
  brief?: string
  startedAt: number
  endedAt?: number
  status: 'queued' | 'running' | 'done' | 'denied' | 'failed' | 'timeout' | 'usage' | 'cancelled'
  /** The latest progress line the runner printed (one per delegate step). */
  step: string
  /** The runner's final proof line: `[dispatch agy model=… status=… tokens=… out=…]`. */
  proof: string
  /** Where the runner wrote the full answer (from the proof line's out=…). */
  outFile?: string
  /** 'tool' = started by the dispatch tool; 'runner' = folded in from a <id>.json the runner wrote (Bash / workflow / forwarder); 'agent' = a Claude subagent row (id = its agentId). */
  source?: 'tool' | 'runner' | 'agent'
  /** On a dispatch job: the agentId of the Claude subagent that called dispatch (its driver row folds into this job). */
  parent?: string
  /** On a Claude subagent row: its subagent type (general-purpose, Explore, a plugin agent …). */
  agentType?: string
  /** Parent family → chosen model when steering changed the spawn. */
  steered?: string
  /** Where the delegate works, set only when that is not this chat's project directory (a `cwd` given to dispatch, a runner's `--cd`). The job is this chat's all the same; the pane shows the directory as a detail. */
  cwd?: string
  /** On a shadow run (a pi run of a task another agent is doing for real; recorded, never used): the id of the job or Claude subagent it runs beside. The pane folds it under that row. */
  shadowOf?: string
  /** A job its provider refused (quota, overload, sign-in): the id it went on under. */
  movedTo?: string
}

/** The settings, kept in `$.store` ('settings') across sessions and edited on the Settings tab. */
export type Settings = {
  /** Open the pane when the orchestrate skill is loaded (typed /multiclaude:orchestrate or run by the model). */
  openOnOrchestrate: boolean
  /** Open the pane whenever a dispatch is queued. */
  openOnDispatch: boolean
  /** Close the pane this many seconds after the last job ends (0 = never). Only after a job ended while it was open, never while it has focus. */
  autoClose: number
  /** 'all' jobs of this chat, or 'recent' = running + the last 5 finished. */
  show: 'all' | 'recent'
  /** Live transcript lines shown under each running job in the list (0–5). */
  tail: number
  /** List Claude subagents (Agent tool) beside the delegates; absent = on. */
  claude?: boolean
  /** Show the wallet rows in the status line; absent = on. Off writes ~/.cache/multiclaude/statusline.off, which the status-line script honours. */
  statusline?: boolean
  /** Inside herdr: publish what every agent of this chat is doing (docs/herdr.md); absent = on. */
  herdrActivity?: boolean
  /** Inside herdr: publish the chat's last prompt, answer and open question; absent = on. */
  herdrInbox?: boolean
  /** Start a pi shadow run beside every dispatch (Codex / AGY) and every Claude subagent, and record both results (addons/pi/shadow.mjs); absent = off. */
  shadow?: boolean
  /** Concurrent shadows per chat, clamped to 1–8; absent = 1. */
  shadowParallel?: number
  /** Subagents without an explicit model get cost advice by default. Enforce also chooses a model under a top-tier parent. */
  steer: 'off' | 'advise' | 'enforce'
  /** While shadows are on, rate the unrated pairs with one AGY job when enough wait (shadow.mjs auto); absent = on. */
  shadowAutoReview?: boolean
}

/** The window's tabs. `shadows` only with the pi add-on. */
export type Tab = 'models' | 'jobs' | 'wallets' | 'usage' | 'results' | 'settings' | 'setup' | 'help' | 'shadows'
/** What the window shows: the tab, and the row opened on it (a job, a shadow pair). */
export type View = { tab: Tab; id?: string }

/** `cleared`: epoch ms of the last "clear finished"; job files that ended before it stay out of the pane. */

/** One used-% window: `pct` 0–100 (null = unknown), `resetsAt` epoch ms. */
export type Window = { pct: number | null; resetsAt?: number | null }
/** The Wallets tab's figures: from `usage-snapshot.mjs --json` (cache only) and `accounts.mjs list --json`. */
export type Wallets = {
  readAt: number
  /** Age of the cached figures, seconds (null = no cache yet). */
  ageSec: number | null
  /** The last read failed: these are the figures from before. */
  error?: string
  claude: { pool: number; fiveHour: Window; sevenDay: Window; active: string | null; auto: boolean } | null
  accounts: { slot: string; label: string; active: boolean; disabled: boolean; fiveHour: Window; sevenDay: Window }[]
  codex: { label: string; pct: number | null; reset?: number | null }[]
  /** Set when Codex refuses runs (usage limit hit / a window full); `until` = the retry time, ms. */
  codexOut?: { until: number | null } | null
  agy: { pool: string; fiveHour: number | null; weekly: number | null; fiveHourReset?: number | null; weeklyReset?: number | null; exhausted: boolean }[]
  /** Vibe has one monthly pool. Unknown budget → local run totals. */
  vibe?: { name: string; installed: boolean; pct: number | null; reset?: number | null; payg?: boolean; exhausted?: boolean; plan?: string | null; used?: number; amount?: number; currency?: string; budgetAt?: number; stale?: boolean; signedIn?: false; budgetError?: { kind: string; code?: number; ms?: number; detail?: string; tries: number; at: number }; today: PiSpend; d7: PiSpend } | null
  /** pi has no quota (an unlimited wallet): its spend instead. Absent / null when pi is not installed and has not run this week. */
  pi?: { installed: boolean; today: PiSpend; d7: PiSpend } | null
}
/** pi spend over a period: `usd` = what the provider reported per run, else tokens at list price (`approx`: at least one run priced that way). */
export type PiSpend = { usd: number; runs: number; tokens: number; approx: boolean }

/** One usage bucket from `tracker.mjs --json`: `input` = all input (fresh + cache reads + cache writes), `cached` = the cache part, `usd` ≈ API list price (`unpriced` = tokens with no known price). */
export type UsageRow = { input: number; cached: number; out: number; total: number; usd: number; unpriced: number; calls: number }
export type UsagePeriod = 'today' | '7d' | '30d' | 'all'
/** The Wallets tab's usage section: tokens and ≈ API spend per wallet, account and model over one period. */
export type Usage = {
  readAt: number
  period: UsagePeriod
  /** First day counted (YYYY-MM-DD); for 'all' the first day with history. */
  from: string | null
  scannedAt: number | null
  totals: UsageRow
  wallets: (UsageRow & { wallet: string })[]
  accounts: (UsageRow & { wallet: string; label: string })[]
  /** Top models by spend (at most 12). */
  models: (UsageRow & { wallet: string; model: string; tier?: string; family?: string; priced: boolean })[]
  modelCount: number
  error?: string
}
/** How the usage section shows: the period, and in/out combined (total) or split (input · cached · output). Kept in `$.store` ('usageView'). */
export type UsageView = { period: UsagePeriod; split: boolean }

/** The Setup tab: `setup.mjs status --json` (scripts/lib/setup-rows.mjs). A row that is not ready has exactly one fix. */
export type SetupRow = {
  id: string; group: 'providers' | 'claude' | 'addons' | 'herdr'; name: string; state: 'ready' | 'needs-you' | 'off'; why: string
  /** `run`: a press does it. `paste`: only the person can, `text` is the line for a terminal. */
  fix: { kind: 'run' | 'paste'; label: string; text: string } | null
}
export type Setup = {
  readAt: number
  rows: SetupRow[]
  /** The checks that passed, and hints that need no action. */
  fine: string[]; notes: string[]
  /** At least one provider can take work. */
  ready: boolean
  /** The row a press is at work on ('all' = every row). */
  busy?: string
  /** The last action's output (one line). */
  note?: string
  error?: string
}

/** The Models tab: `routing.mjs --json`. */
export type Routing = {
  asOf: string
  delegation: { on: boolean; by: 'chat' | 'CLAUDE.md' | 'flag' | 'default'; file?: string; project?: string }
  /** Per kind of work: who takes the next job, then who takes over; `left`: who cannot, and why. */
  kinds: Record<string, { what: string; order: { provider: string; name: string; model: string; effort: string | null; rating: number; own: number; passed: number; why: string }[]; left: { provider: string; why: string }[] }>
  models: { id: string; provider: string; name: string; good: string; watch: string; ratings?: Record<string, number>; thin?: string[]; people?: number; current: boolean }[]
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    multiclaude: { jobs: Shaped<Job[]>; settings: Shaped<Settings>; view: Shaped<View>; cleared: Shaped<number>; wallets: Shaped<Wallets | null>; usage: Shaped<Usage | null>; usageView: Shaped<UsageView>; setup: Shaped<Setup | null>; routing: Shaped<Routing | null> }
  }
}
