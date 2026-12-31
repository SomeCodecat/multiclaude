#!/usr/bin/env node
// multiclaude:usage-snapshot — compact, CACHED wallet-headroom line for the hooks
// (SessionStart + PreToolUse on Agent|Task|Workflow|mcp__multiclaude__dispatch). Never blocks a dispatch on
// the network: serves whatever is cached IMMEDIATELY and kicks off a detached
// background refresh when stale. The slow reads are ccusage (Claude block, needs
// network) and `agy -p /usage` (a few seconds); Codex is an instant local file.
// Vibe's interpreter reads its monthly budget in the refresh worker only.
//
//   plain text by default;  --hook <EVENT>  wraps the line as additionalContext
//   JSON for that hook event;  --statusline  prints the wallet rows for a status
//   line (usage bars stretched to the terminal width: Claude on row 1, Codex + AGY
//   on row 2, or on rows 2 and 3 when the terminal is narrow; --row N prints one
//   row, for a ccstatusline custom-command widget per line; --session puts the
//   session line Model | Ctx | branch | changes on top, from the statusLine JSON
//   on stdin);  --refresh  is the internal background worker.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, rmdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { stamp, fmtDur, inHerdr, which } from './lib/mc.mjs';
import { agyModels } from './lib/models.mjs';
import { cacheDir as cacheDirOf } from './lib/dirs.mjs';
import { delegation } from './lib/delegation.mjs';
import { dirLock, mtimeMs as mtime, publish, readJson, sleep, writeAtomic } from './lib/files.mjs';
import { tokens } from './lib/format.mjs';
import { piOn } from './lib/addons.mjs';
import { codexUsage, codexWallet, codexState, claudeUsage, claudeLimits, hasCredits, jobsThatFit, agyWallet, agyPoolState, settleFacts, FULL_AT, HOLD_MS, vibeUsage, vibeSummary, vibePct, vibeMoney, piUsage, usdShort } from './lib/wallets.mjs';
import { refreshPrices } from './lib/prices.mjs';
import { refreshUsage as accountsRefresh, snapshot as accountsSnapshot } from './lib/accounts.mjs';

const TTL = +(process.env.MULTICLAUDE_USAGE_TTL || 300);
const cacheDir = cacheDirOf();
const cacheFile = path.join(cacheDir, 'usage.txt');
const lockDir = path.join(cacheDir, 'refresh.lock');
const factsFile = path.join(cacheDir, 'usage.json');   // raw figures for --statusline
const rowsOffFile = path.join(cacheDir, 'statusline.off');   // present = the wallet rows are switched off (/multiclaude settings 7)
const steerFile = path.join(cacheDir, 'steer');   // /multiclaude settings 0, absent = advise
const facts = { readAt: {} };   // readAt: when each wallet was read
try { mkdirSync(cacheDir, { recursive: true }); } catch { /* ignore */ }

const args = process.argv.slice(2);
const hi = args.indexOf('--hook');
const hookEvent = hi >= 0 ? (args[hi + 1] || '') : '';
const isRefresh = args.includes('--refresh');
const isStatusline = args.includes('--statusline');
const isJson = args.includes('--json');   // raw cached figures for the Wallets tab
// --fresh <codex|vibe|an AGY pool>: with --json, read THAT wallet live now (dispatch asks before it starts a job).
const freshOf = args.includes('--fresh') ? args[args.indexOf('--fresh') + 1] || '' : '';
const isForce = args.includes('--force');   // with --json: refresh NOW and print the new figures (a pane's Refresh)

// --herdr: prints `herdr` when running inside herdr, else `no` (the hooks module asks at session.start).
if (args.includes('--herdr')) { console.log(inHerdr() ? 'herdr' : 'no'); process.exit(0); }

// --wallet-rows on|off: the settings toggle. Off writes a flag the status-line
// modes honour (the rows print nothing; a --session line still shows); on removes it.
const wr = args.indexOf('--wallet-rows');
if (wr >= 0) {
  const on = args[wr + 1] !== 'off';
  if (on) rmSync(rowsOffFile, { force: true }); else publish(rowsOffFile, new Date().toISOString() + '\n');
  console.log(on ? 'wallet rows on' : 'wallet rows off');
  process.exit(0);
}

// The module mirrors its setting here so the command hook can read it without $.store.
const steer = args.indexOf('--steer');
if (steer >= 0) {
  const mode = args[steer + 1];
  if (!['off', 'advise', 'enforce'].includes(mode)) {
    console.error('usage: usage-snapshot.mjs --steer off|advise|enforce');
    process.exit(2);
  }
  writeAtomic(steerFile, mode + '\n');
  process.exit(0);
}

// What Claude Code hands a hook on stdin. Where delegation is switched off the hook has nothing to say.
let input = null;
if (hookEvent) {
  try { if (!process.stdin.isTTY) input = JSON.parse(readFileSync(0, 'utf8')); } catch { /* called by hand */ }
  if (!delegation({ session: input?.session_id }).on) process.exit(0);
}

function subagentAdvice() {
  const tool = input?.tool_name;
  const unnamedAgent = (tool === 'Agent' || tool === 'Task') && !input.tool_input?.model;
  if (!unnamedAgent && tool !== 'Workflow') return '';
  let mode = 'advise';
  try { mode = readFileSync(steerFile, 'utf8').trim(); } catch { /* default */ }
  if (mode === 'off') return '';
  if (tool === 'Workflow') return "Workflow cost: every node is a Claude model on Claude's quota, this chat's model when it names none. Also with ultracode on, nodes are messengers: model 'haiku' and one `dispatch.mjs auto` command each, so the work goes to the other providers (orchestrate §7). A node does the work itself only when nobody has room.";
  return mode === 'enforce'
    ? 'Subagent cost: this subagent names no model; from a Fable / Mythos / Opus chat it will run on sonnet (a read-only search agent on haiku). Name a model to choose otherwise.'
    : `Subagent cost: this subagent names no model, so it runs on this chat's model. Pass model "haiku" for lookups, searches and mechanical edits, "sonnet" for ordinary work; keep this chat's model only for a task that needs it.`;
}

// How much to start: the runner refuses a job that no longer fits beside the running ones.
// Not said on a nearly spent week: that one ends first, and nobody knows what a job takes of it.
const fit = (pool, pct, week) => {
  if (week >= 90) return '';
  const n = jobsThatFit(pool, pct);
  return n ? ` (~${n} more job${n === 1 ? ' fits' : 's fit'})` : ' (no room for another job)';
};
const reset = (sec) => (sec == null ? '' : sec < 0 ? ' (reset now)' : ` (reset ${fmtDur(sec)})`);

// ── compact one-liners ──────────────────────────────────
// Windows are labelled by their real length (5h / wk) — the CLI logs whichever
// window(s) the plan has, and a Plus plan may show only the weekly one.
function codexCompact(c) {
  const st = codexState(c);
  facts.codex = c.ok || st.out ? { windows: (c.windows || []).map((w) => ({ label: w.label, pct: w.pct, reset: w.resetSec != null ? Date.now() + w.resetSec * 1000 : null })), exhausted: st.out, until: st.until, source: c.source ?? 'logs', ...(c.resets ? { resets: c.resets } : {}) } : null;
  // Out of quota: say so first — a refused run logs no new window %, so the figures alone would read as headroom.
  const out = st.out ? `EXHAUSTED${st.until ? reset(Math.round((st.until - Date.now()) / 1000)) : ''}` : '';
  facts.readAt.codex = c.readAt ?? Date.now();
  if (!c.ok) return `CODEX ${out ? out + ' — do not dispatch Codex' : c.msg}`;
  const parts = c.windows.map((w) => `${w.label} ${Math.round(w.pct)}%${reset(w.resetSec)}`);
  const short = c.windows.find((w) => w.label === '5h' && w.pct != null);
  let s = 'CODEX ' + (out || parts.join(' / ') || 'no limits') + (short && !out && !hasCredits(c.credits) ? fit('codex', short.pct, c.windows.find((w) => w.label === 'wk')?.pct) : '');
  if (c.plan) s += ` / ${c.plan}`;
  if (out) s += ' — do not dispatch Codex';
  return s;
}
// Lead with the OFFICIAL utilization % (the headroom signal that matters for
// routing), same source as /usage; ccusage adds cost/burn detail when available.
// Several stored Claude accounts are ONE wallet (scripts/lib/accounts.mjs): the
// line shows the pool's mean used % per window, plus the active account, since
// auto-switch moves work between accounts before any one of them hits its line.
async function claudePoolCompact() {
  let s;
  try { await accountsRefresh(); s = accountsSnapshot(); } catch { return null; }
  if (!s || s.accounts.length < 2 || !s.pool) return null;
  const p = s.pool, a = s.accounts.find((x) => x.active);
  facts.claude = { pool: p.accounts, fiveHour: p.fiveHour, sevenDay: p.sevenDay, fiveHourReset: p.fiveHourReset, sevenDayReset: p.sevenDayReset, active: a ? a.slot : null, auto: !!s.config.auto.enabled };
  facts.readAt.claude = Date.now();
  const r5 = p.fiveHourReset ? reset(Math.round((p.fiveHourReset - Date.now()) / 1000)) : '';
  const act = a && a.usage ? ` · active #${a.slot} 5h ${Math.round(a.usage.fiveHour?.pct ?? 0)}%/wk ${Math.round(a.usage.sevenDay?.pct ?? 0)}%` : '';
  return `CLAUDE pool of ${p.accounts} acct 5h ${Math.round(p.fiveHour ?? 0)}%${r5} / wk ${Math.round(p.sevenDay ?? 0)}%${act}${s.config.auto.enabled ? ' · auto-switch on' : ''}`;
}
async function claudeCompact() {
  const pooled = await claudePoolCompact();
  if (pooled) return pooled;
  const lim = await claudeLimits();
  if (lim.ok) facts.readAt.claude = Date.now();
  if (lim.ok) facts.claude = { pool: 1, fiveHour: lim.fiveHour?.pct, sevenDay: lim.sevenDay?.pct, fiveHourReset: lim.fiveHour?.resetSec != null ? Date.now() + lim.fiveHour.resetSec * 1000 : null, sevenDayReset: lim.sevenDay?.resetSec != null ? Date.now() + lim.sevenDay.resetSec * 1000 : null };
  const c = await claudeUsage();
  const parts = [];
  if (lim.ok) {
    if (lim.fiveHour) parts.push(`5h ${Math.round(lim.fiveHour.pct)}%${reset(lim.fiveHour.resetSec)}`);
    if (lim.sevenDay) parts.push(`wk ${Math.round(lim.sevenDay.pct)}%`);
    const pm = [];
    if (lim.sevenDayOpus) pm.push(`opus ${Math.round(lim.sevenDayOpus.pct)}%`);
    if (lim.sevenDaySonnet) pm.push(`sonnet ${Math.round(lim.sevenDaySonnet.pct)}%`);
    if (pm.length) parts.push(`wk by model ${pm.join('/')}`);
  }
  if (c.ok) {
    parts.push(`blk $${c.costUSD.toFixed(2)}`);
    if (c.tokensPerMin) parts.push(c.tokensPerMin >= 1000 ? `${Math.round(c.tokensPerMin / 1000)}k tok/min` : `${Math.round(c.tokensPerMin)} tok/min`);
  }
  if (!parts.length) return `CLAUDE ${lim.ok ? 'no limit data' : (c.ok ? 'ok' : c.msg)}`;
  return 'CLAUDE ' + parts.join(' / ');
}
// AGY — PROACTIVE since agy 1.4: `agy -p /usage` reports each pool's 5h + weekly
// used %. Three pools: gemini (Flash + Pro), claude (Claude Opus/Sonnet + GPT-OSS)
// and, on paid plans, a separate argon bucket (Gemini 4 Argon). Falls back to the
// reactive 429-log status when the CLI is offline / not logged in.
function agyCompact(a) {
  const at = (w) => (w && w.resetSec != null ? Date.now() + w.resetSec * 1000 : null);
  // Without /usage the logs only know the pools that are spent.
  const known = Object.entries(a.pools || {}).filter(([, p]) => a.proactive || p.exhausted).map(([k, p]) => {
    const st = agyPoolState(p);
    return [k, { fiveHour: p.fiveHour?.pct ?? null, weekly: p.weekly?.pct ?? null, fiveHourReset: at(p.fiveHour), weeklyReset: at(p.weekly), exhausted: st.exhausted, until: st.exhausted ? at(st) : null }];
  });
  facts.agy = known.length ? Object.fromEntries(known) : null;
  facts.readAt.agy = a.readAt ?? Date.now();
  delete facts.agyStale;
  if (a.stale || !a.proactive) facts.agyStale = a.stale || a.msg || 'agy /usage unavailable';
  if (!a.proactive) {
    if (!a.haveLogs) return `AGY ${a.msg || 'no data'} (reactive)`;
    const pool = (name) => { const s = a.pools[name]; return s.exhausted ? `${name} EXHAUSTED${reset(s.resetSec)}` : `${name} avail`; };
    return `AGY ${Object.keys(a.pools).map(pool).join(' · ')} (reactive — /usage unavailable: ${a.msg})`;
  }
  const seg = (k) => {
    const p = a.pools[k]; if (!p) return null;
    const parts = [];
    if (p.fiveHour && p.fiveHour.pct != null) parts.push(`5h ${Math.round(p.fiveHour.pct)}%`);
    if (p.weekly && p.weekly.pct != null) parts.push(`wk ${Math.round(p.weekly.pct)}%`);
    const st = agyPoolState(p);
    return `${k} ${parts.join('/') || 'n/a'}${st.exhausted ? ` EXHAUSTED${reset(st.resetSec)}` : p.fiveHour?.pct != null ? fit(k, p.fiveHour.pct, p.weekly?.pct) : ''}`;
  };
  return 'AGY ' + [seg('gemini'), seg('claude'), seg('argon')].filter(Boolean).join(' · ') + (a.stale ? ` (as of ${new Date(a.asOf).toISOString().slice(11, 16)} UTC, /usage unavailable)` : '');
}
// pi (only with its add-on on): no quota to show — an unlimited wallet with its spend. Only when pi is installed or
// has run this week; the line says trial, so "headroom" never routes work to it (§10).
function piCompact() {
  if (!piOn()) { facts.pi = null; return ''; }
  const p = piUsage();
  facts.pi = p;
  if (!p.installed && !p.d7.runs) return '';
  return ` | PI no quota · ${usdShort(p.today)} today / ${usdShort(p.d7)} 7d (${p.d7.runs} run${p.d7.runs === 1 ? '' : 's'}) — trial, orchestrate §10 only: unlimited is not a reason to route there`;
}
async function generate(mode) {
  const full = mode === 'full', asked = Date.now();
  let prev = null;   // the snapshot before this one: a failed read keeps its figures for a while
  if (full) prev = readJson(factsFile);
  // All providers at once: the slowest one sets the time, not the sum.
  const [cx, ag, v, cl] = await Promise.all([
    full ? codexWallet() : codexUsage(), full ? agyWallet() : null,
    vibeUsage(full ? { last: prev?.vibe } : { cached: null }), full ? claudeCompact() : 'CLAUDE refreshing',
  ]);
  const c = codexCompact(cx);
  const pi = piCompact();
  facts.vibe = v;
  facts.readAt.vibe = asked;
  const vibe = v ? ` | VIBE ${vibeSummary(v)}` : '';
  const a = full ? agyCompact(ag) : 'AGY refreshing';
  if (full && !facts.claude) {
    const readAt = prev?.readAt?.claude ?? prev?.at, hold = prev?.claude && Date.now() - readAt < HOLD_MS;
    if (hold) facts.claude = { ...prev.claude, stale: true };
    facts.readAt.claude = hold ? readAt : Date.now();
  }
  // Every % on the line is USED (agy's own /usage prints REMAINING — opposite).
  return `[multiclaude wallets @ ${stamp()} · all % = USED] ${c} | ${cl} | ${a}${vibe}${pi}. `
    + 'Bias dispatch to the wallet with headroom; do not start work a 5h, weekly or monthly '
    + 'window cannot finish before its reset (orchestrate §5).';
}

function emit(text) {
  if (hookEvent) {
    // Advice belongs to this call only, independent of the age of the wallet snapshot.
    const advice = hookEvent === 'PreToolUse' ? subagentAdvice() : '';
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: hookEvent, additionalContext: advice ? text + '\n' + advice : text },
      suppressOutput: true,
    }));
  } else {
    console.log(text);
  }
}


// Several processes write usage.json, each with some wallets read later than the others: under a
// short lock, the newer reading of each wallet stays. `only`: the one wallet this process read.
// A read that failed never replaces figures that are still good.
const empty = { codex: (v) => !v, agy: (v) => !v, claude: (v) => !v, vibe: (v) => !v || !!(v.budgetError && v.pct == null) };
async function saveFacts(mine, only) {
  let unlock = null;
  try { unlock = dirLock(factsFile + '.lock', { staleMs: 5000, waitMs: only ? 500 : 2000 }); } catch { /* no cache folder */ }
  try {
    const disk = readJson(factsFile);
    const out = only ? { ...disk, readAt: { ...disk?.readAt } } : { ...mine, readAt: { ...mine.readAt }, at: Date.now() };
    for (const k of only ? [only] : ['codex', 'agy', 'vibe', 'claude']) {
      const theirs = disk?.readAt?.[k] ?? 0;
      const old = theirs > (mine.readAt[k] ?? 0) || (empty[k](mine[k]) && !empty[k](disk?.[k]) && Date.now() - (disk[k].budgetAt ?? theirs) < HOLD_MS);
      const from = old ? disk : mine;
      out[k] = from[k]; out.readAt[k] = from.readAt?.[k];
      if (k === 'agy') out.agyStale = from.agyStale;
    }
    publish(factsFile, JSON.stringify(out) + '\n');
    return out;
  } finally { unlock?.(); }
}
async function writeSnapshot() {
  try { publish(cacheFile, await generate('full') + '\n'); } catch { /* ignore */ }
  await saveFacts(facts);
}

// ── internal background worker ──────────────────────────
if (isRefresh) {
  await writeSnapshot();
  try { rmdirSync(lockDir); } catch { /* ignore */ }
  // The runner prices a run off the cached list-price table (cost≈$… on the proof line); keep it
  // at most a day old here too, so that works without the usage tracker ever having run.
  try { await refreshPrices(); } catch { /* offline: the old table stays */ }
  if (which('agy')) agyModels();   // the choice of a provider reads the kept list only
  process.exit(0);
}

// One wallet, read now and merged into the snapshot; the others keep their figures. The provider is
// asked once per FRESH_MS however many jobs start together.
// The whole check has to end within the 7 s the dispatch tool gives it.
const FRESH_MS = 45_000, FRESH_TIMEOUT = 4500;
async function freshWallet(name, f) {
  const old = f || {};
  Object.assign(facts, old, { readAt: { ...old.readAt } });
  if (name === 'codex') codexCompact(await codexWallet({ maxAgeMs: FRESH_MS, timeout: FRESH_TIMEOUT }));
  else if (name === 'vibe') { if (empty.vibe(old.vibe) || Date.now() - (old.readAt?.vibe ?? 0) > FRESH_MS) { const asked = Date.now(); facts.vibe = await vibeUsage({ last: old.vibe, retry: false, timeout: FRESH_TIMEOUT }); facts.readAt.vibe = asked; } }
  else agyCompact(await agyWallet({ maxAgeMs: FRESH_MS, timeout: FRESH_TIMEOUT }));
  return saveFacts(facts, name === 'codex' || name === 'vibe' ? name : 'agy');
}

function clearStaleLock() {
  const made = mtime(lockDir);
  if (made && Date.now() - made > 180_000) {
    try { rmdirSync(lockDir); } catch { /* ignore */ }
  }
}
// single-flight detached refresh (clear a stale lock first)
function startRefresh() {
  clearStaleLock();
  try { mkdirSync(lockDir); } catch { return false; }   // another refresh already running
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    return true;
  } catch {
    try { rmdirSync(lockDir); } catch { /* ignore */ }
    return false;
  }
}
// An old line sends work to a wallet that has filled up since, so the hook gives the refresh (its
// own or one already running) a few seconds before it settles for the old figures.
const HOOK_WAIT_MS = +(process.env.MULTICLAUDE_HOOK_WAIT ?? 4000);
async function refreshed() {
  const since = mtime(cacheFile);
  if (!startRefresh() && !existsSync(lockDir)) return mtime(cacheFile) > since;
  const until = Date.now() + HOOK_WAIT_MS;
  while (Date.now() < until) {
    await sleep(100);
    if (mtime(cacheFile) > since) return true;
  }
  return false;
}

// ── serve cache, refresh in background ──────────────────
const age = existsSync(cacheFile) ? (Date.now() - mtime(cacheFile)) / 1000 : Infinity;

// Wallets tab: the cached figures as JSON (+ ageSec, ttlSec); never the network,
// a stale cache refreshes in the background.
if (isJson) {
  // --force (a pane's Refresh): plain --json only serves the cache and refreshes it in the
  // background, so the pane kept its old figures until a later poll. Refresh in this process
  // instead; if a refresh is already running, wait for it (up to 120 s) and serve its result.
  if (isForce) {
    clearStaleLock();
    let mine = false;
    try { mkdirSync(lockDir); mine = true; } catch { /* another refresh is running */ }
    if (mine) {
      try { await writeSnapshot(); } finally { try { rmdirSync(lockDir); } catch { /* ignore */ } }
    } else {
      const until = Date.now() + 120_000;
      while (existsSync(lockDir) && Date.now() < until) await sleep(250);
    }
  }
  let f = null;
  try { f = settleFacts(JSON.parse(readFileSync(factsFile, 'utf8'))); } catch { /* cold */ }
  if (freshOf) f = settleFacts(await freshWallet(freshOf, f));
  const fAge = f?.at ? Math.round((Date.now() - f.at) / 1000) : null;
  if (f?.vibe) f.vibe.name = 'Vibe';   // also for caches written before the wallet had a name
  if (f?.pi && !piOn()) delete f.pi;   // figures kept from before the add-on was switched off
  console.log(JSON.stringify({ ...(f || {}), ageSec: fAge, ttlSec: TTL }));
  if (!isForce && (!f?.at || age > TTL || fAge > TTL)) startRefresh();
  process.exit(0);
}

// Status-line widget (our own; usable as a statusLine command or a custom-command widget): the wallet
// line — one bar per metered window, stretched to the terminal width — from the cache, never the
// network; a stale cache refreshes in the background. The width comes from the statusLine JSON on
// stdin (ccstatusline forwards it to custom-command widgets, with terminal_width), else the tty.
// --session adds the session line above it (the launcher passes it; a widget must not, or the
// ccstatusline line above would be drawn twice).
if (isStatusline) {
  let f = null;
  try { f = settleFacts(JSON.parse(readFileSync(factsFile, 'utf8'))); } catch { /* cold */ }
  const fAge = f?.at ? (Date.now() - f.at) / 1000 : Infinity;
  let j = null;
  try { if (!process.stdin.isTTY) j = JSON.parse(readFileSync(0, 'utf8')); } catch { /* no JSON on stdin */ }
  if (!j || typeof j !== 'object') j = null;
  // ccstatusline passes terminal_width and keeps ~6 columns for itself; Claude Code's own statusLine passes none.
  const width = +(j?.terminal_width || process.stdout.columns || process.env.COLUMNS || 120);
  const W = Math.max(24, width - 6);
  // 256-colour palette borrowed from ccstatusline (docs/references.md): provider labels cyan, separators grey,
  // every window / pool name in its own colour, the bar and the % in the usage tone (green → yellow → red).
  const c = (n, t) => `\x1b[38;5;${n}m${t}\x1b[39m`;
  const label = (t) => c(30, t), dim = (t) => c(59, t), sep = dim(' | '), gap = '  ';
  const NAME = { claude: 74, codex: 114, gem: 69, cl: 173, arg: 141, vibe: 214, pi: 210 };   // pi: 210 = the 256-colour cell nearest its logo coral #f09082
  const tone = (v) => (v >= 85 ? 167 : v >= 60 ? 178 : 71);
  const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, '').length;
  // Timers, no word: a 5h window counts down (29m); a weekly one names the weekday and hour it resets (Fri 14:00).
  const at = (ms) => { const d = new Date(ms); return `${d.toLocaleDateString('en', { weekday: 'short' })} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const when = (name, ms) => (!ms || ms <= Date.now() ? '' : dim(' ' + (/h$/.test(name) ? fmtDur((ms - Date.now()) / 1000) : at(ms))));
  // One metric = name + bar + % (+ timer). The bar width is chosen per row so that the row fills W.
  const metric = (bw, color, name, v, { out = false, after = '', text = null } = {}) => {
    if (v == null && !out) return `${c(color, name)} ${dim('–')}${after}`;
    const p = out ? 100 : Math.max(0, Math.min(100, v)), n = Math.round((p / 100) * bw);
    const bar = bw > 0 ? c(color, '█'.repeat(n)) + dim('░'.repeat(bw - n)) + ' ' : '';   // the bar in the name's colour, the % in the usage tone
    return `${c(color, name)} ${bar}${c(tone(p), out ? 'out' : text ?? `${Math.round(p)}%`)}${after}`;
  };
  // Each segment: { build(bw) → text, bars } — the bar count sizes the row.
  const segs = {};
  if (f?.claude) {
    const k = f.claude;
    const who = k.pool > 1 ? dim(`${gap}#${k.active ?? '?'}/${k.pool}${k.auto ? ' auto' : ''}`) : '';
    segs.claude = { bars: 2, build: (bw) => `${label('Claude')} ${metric(bw, NAME.claude, '5h', k.fiveHour, { after: when('5h', k.fiveHourReset) })}${gap}${metric(bw, NAME.claude, 'wk', k.sevenDay, { after: when('wk', k.sevenDayReset) })}${who}` };
  }
  if (f?.codex?.windows?.length) {
    const ws = f.codex.windows;
    segs.codex = { bars: ws.length, build: (bw) => `${label('Codex')} ${ws.map((w) => metric(bw, NAME.codex, w.label, w.pct, { out: !!f.codex.exhausted && w.pct >= FULL_AT, after: when(w.label, w.reset) })).join(gap)}` };
  } else if (f?.codex?.exhausted) {
    segs.codex = { bars: 1, build: (bw) => `${label('Codex')} ${metric(bw, NAME.codex, 'quota', 100, { out: true, after: f.codex.until ? when('wk', f.codex.until) : '' })}` };
  }
  if (f?.agy && Object.keys(f.agy).length) {
    const short = { gemini: 'gem', claude: 'cl', argon: 'arg' };
    const pools = Object.entries(f.agy);
    segs.agy = { bars: pools.length, build: (bw) => `${label('Antigravity')} ${pools.map(([k, p]) => { const n = short[k] || k; const wk = (p.weekly ?? 0) >= (p.fiveHour ?? 0); return metric(bw, NAME[n] || 59, n, Math.max(p.fiveHour ?? 0, p.weekly ?? 0), { out: !!p.exhausted, after: when(wk ? 'wk' : '5h', wk ? p.weeklyReset : p.fiveHourReset) }); }).join(gap)}` };
  }
  const v = f?.vibe;
  if (v?.pct != null) {
    const date = (vibeMoney(v, true) ? dim(' ' + vibeMoney(v, true)) : '') + (v.reset ? dim(' ' + new Date(v.reset).toISOString().slice(5, 10)) : '');
    segs.vibe = { bars: 1, build: (bw) => metric(bw, NAME.vibe, 'Vibe mo', v.pct, { out: v.exhausted, after: date, text: `${vibePct(v.pct)}%` }) };
  } else if (v?.today && v.d7) {
    const count = (b) => `${b.runs}/${b.tokens} tok`;
    segs.vibe = { bars: 0, build: () => `${c(NAME.vibe, 'Vibe ?')} ${count(v.today)} today · ${count(v.d7)} 7d` };
  }
  // pi has no window, so no bar: ∞ and the spend, longest form that fits (see below).
  const piForms = [];
  if (piOn() && f?.pi && (f.pi.installed || f.pi.d7?.runs)) {
    const inf = `${label('pi')} ${c(NAME.pi, '∞')}`, t = f.pi.today || { usd: 0 }, w = f.pi.d7 || { usd: 0 };
    piForms.push(`${inf} ${c(NAME.pi, usdShort(t))}${dim(' today · ')}${c(NAME.pi, usdShort(w))}${dim(' 7d')}`, `${inf} ${c(NAME.pi, usdShort(t))}`, inf);
  }
  const join = (...xs) => ({ bars: xs.reduce((n, x) => n + x.bars, 0), build: (bw) => xs.map((x) => x.build(bw)).join(sep) });
  // Stretch a segment to W: every bar adds bw + 1 columns; below 3 cells a bar says nothing, so it goes.
  const fit = (x) => {
    const fixed = visible(x.build(0));
    const bw = x.bars ? Math.min(40, Math.floor((W - fixed) / x.bars) - 1) : 0;
    return x.build(bw >= 3 ? bw : 0);
  };
  const fits = (x, bw) => visible(x.build(0)) + x.bars * (bw + 1) <= W;
  // Rows: Claude + Codex on top, Antigravity on its own row below. When the top row has no
  // room for 3-cell bars Codex takes a row of its own, so a narrow terminal gets one per provider.
  const rows = [];
  // Off when switched off in /multiclaude settings, or inside herdr (its own panels show the wallets;
  // lib/mc.mjs inHerdr). MULTICLAUDE_WALLET_ROWS=on|off overrides both.
  const force = (process.env.MULTICLAUDE_WALLET_ROWS || '').toLowerCase();
  const rowsOff = force === 'on' ? false : force === 'off' ? true : inHerdr() || existsSync(rowsOffFile);   // no rows, no refresh
  if (rowsOff) { /* nothing */ }
  else {
    const top = [segs.claude, segs.codex].filter(Boolean), specs = [];
    if (top.length === 2 && fits(join(...top), 3)) specs.push(join(...top));
    else specs.push(...top);
    if (segs.agy) specs.push(segs.agy);
    // Put Vibe where the most room remains. At most three widgets.
    if (segs.vibe) {
      const room = specs.map((s, i) => ({ i, width: visible(s.build(3)) })).sort((a, b) => a.width - b.width);
      const slot = room.find(({ i }) => fits(join(specs[i], segs.vibe), 3));
      if (slot) specs[slot.i] = join(specs[slot.i], segs.vibe);
      else if (specs.length < 3 && fits(segs.vibe, 0)) specs.push(segs.vibe);
      else if (room.length && fits(join(specs[room[0].i], segs.vibe), 0)) specs[room[0].i] = join(specs[room[0].i], segs.vibe);
    }
    // pi rides at the end of the last row (ccstatusline has a widget per row, three of them): the
    // longest form that leaves the row 8-cell bars, else the longest that leaves it 3-cell ones,
    // or nothing on a terminal too narrow for any.
    if (piForms.length) {
      const last = specs[specs.length - 1], forms = piForms.map((t) => ({ bars: 0, build: () => t }));
      const form = last ? [8, 3].map((bw) => forms.find((x) => fits(join(last, x), bw))).find(Boolean) : forms.find((x) => fits(x, 0));
      if (form) specs.splice(Math.max(0, specs.length - 1), 1, last ? join(last, form) : form);
    }
    rows.push(...specs.map(fit));
    if (!rows.length) rows.push(dim('multiclaude wallets: refreshing…'));
    else if (fAge > TTL && Number.isFinite(fAge)) rows[rows.length - 1] += dim(`${gap}${fAge < 5400 ? Math.round(fAge / 60) + 'm' : Math.round(fAge / 3600) + 'h'} old`);
  }
  const ri = args.indexOf('--row'), row = ri >= 0 ? +args[ri + 1] : 0;
  if (row > 0) { if (rows[row - 1]) console.log(rows[row - 1]); }
  else {
    const session = args.includes('--session') && j ? sessionLine(j, sep) : '';
    const lines = session ? [session, ...rows] : rows;
    if (lines.length) console.log(lines.join('\n'));
  }
  if (!rowsOff && (!f || age > TTL || fAge > TTL)) startRefresh();
  process.exit(0);
}
// The session line in ccstatusline's design (docs/references.md), from the statusLine JSON:
// Model: … | Ctx: … | branch | (+ins,-del), its default widget colours, no branch icon.
function sessionLine(j, sep) {
  const a = (n, t) => `\x1b[${n}m${t}\x1b[39m`;   // ccstatusline's widget colours: cyan / brightBlack / magenta / yellow
  const parts = [];
  const model = j.model?.display_name || j.model?.id;
  if (model) parts.push(a(36, `Model: ${model}`));
  const n = j.context_window?.total_input_tokens;
  if (n != null) parts.push(a(90, `Ctx: ${tokens(n)}`));
  const cwd = j.workspace?.current_dir || j.cwd || process.cwd();
  const git = (...args) => {
    try {
      const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 1500, windowsHide: true });
      return r.status === 0 ? r.stdout.trim() : null;
    } catch { return null; }
  };
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch) {
    parts.push(a(35, branch === 'HEAD' ? (git('rev-parse', '--short', 'HEAD') || 'HEAD') : branch));
    const stat = git('diff', 'HEAD', '--shortstat') || '';
    const ins = +(stat.match(/(\d+) insertion/) || [])[1] || 0, del = +(stat.match(/(\d+) deletion/) || [])[1] || 0;
    parts.push(a(33, `(+${ins},-${del})`));
  }
  return parts.join(sep);
}

if (existsSync(cacheFile) && age <= TTL) {
  emit(readFileSync(cacheFile, 'utf8').trim());            // fresh — nothing slow
} else if (await refreshed()) {
  emit(readFileSync(cacheFile, 'utf8').trim());
} else if (existsSync(cacheFile)) {
  // stale and the refresh is slow — show it with its age
  emit(readFileSync(cacheFile, 'utf8').trim() + ` [snapshot ${age < 5400 ? Math.round(age / 60) + ' min' : Math.round(age / 3600) + ' h'} old — refreshing]`);
} else {
  emit(await generate('fast'));                            // cold — Codex now, Claude + AGY next time
}
