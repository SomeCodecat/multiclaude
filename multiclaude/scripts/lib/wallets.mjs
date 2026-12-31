// multiclaude wallet readers — one source of truth for each wallet's data, shared
// by the full quota report and the compact hook snapshot. Each returns plain data;
// the callers format it. Cross-platform, no python3.
import { readFileSync, readdirSync, mkdirSync, rmdirSync, appendFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { HOME, run, runAsync, mtimeMs, publish, which } from './mc.mjs';
import { spawnable } from './spawn.mjs';
import { vibeAccount, vibeDate } from './vibe.mjs';
import { loginStore } from './claudelogin.mjs';
export { agyModels as agyTiers, resolveAgyTiers as resolveTiers } from './models.mjs';

// A wallet this full has no room for a job: started at 99 %, it is refused part-way.
export const FULL_AT = 98;
// How long the last good figures stand in for a read that fails.
export const HOLD_MS = 30 * 60_000;

// ── ROOM — how much of a short window the running jobs still take, and whether another one fits.
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
/** The parsed lines of a .jsonl file; a missing file is empty, a broken line is left out. */
export function readJsonl(p) {
  let text = ''; try { text = readFileSync(p, 'utf8'); } catch { /* none yet */ }
  const out = [];
  for (const l of text.split('\n')) { try { if (l.trim()) out.push(JSON.parse(l)); } catch { /* cut off */ } }
  return out;
}
function appendCapped(p, line, { maxBytes }) {
  mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  if ((statSync(p, { throwIfNoEntry: false })?.size ?? 0) > maxBytes) {
    const l = readFileSync(p, 'utf8').split('\n').filter(Boolean);
    publish(p, l.slice(Math.floor(l.length / 2)).join('\n') + '\n', 0o600);
  }
  appendFileSync(p, line + '\n', { mode: 0o600 });
}
function median(list) {
  const l = [...list].sort((a, b) => a - b);
  return l.length ? (l.length % 2 ? l[(l.length - 1) / 2] : (l[l.length / 2 - 1] + l[l.length / 2]) / 2) : null;
}
const POOL_USE_DAYS = 14;
const RESET_SLOP_MS = 5 * 60_000;
const DEFAULT_POINTS_PER_JOB = 5;
const MIN_LEARNED_RUNS = 5;
const MARGIN = 1.2;          // jobs differ in size: a refused one goes elsewhere, one cut off halfway is wasted
export const DEFAULT_TYPICAL_MS = 5 * 60_000;

/** AGY model id → its quota pool (`argon`, `claude` or `gemini`). */
export const poolOf = (id) => {
  const s = String(id || '');
  return /argon/i.test(s) ? 'argon' : /^(claude|gpt)/i.test(s) ? 'claude' : 'gemini';
};

const tsOf = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' ? Date.parse(v) : NaN);
const roundPct = (n) => Math.round(n * 100) / 100;
const sameReset = (a, b) => {
  const ta = tsOf(a), tb = tsOf(b);
  if (!Number.isFinite(ta) && !Number.isFinite(tb)) return true;
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  return Math.abs(ta - tb) <= RESET_SLOP_MS;
};
// Record live short-window readings to <cache>/multiclaude/pool-use.jsonl, skipping unchanged lines.
function recordPoolUse(entries, file = cacheFile('pool-use.jsonl')) {
  if (!entries?.length) return;
  try {
    const lastByPool = new Map();
    for (const r of readJsonl(file)) if (r && r.pool) lastByPool.set(r.pool, r);
    for (const e of entries) {
      const prev = lastByPool.get(e.pool);
      if (prev && prev.pct === e.pct && sameReset(prev.reset, e.reset)) continue;
      appendCapped(file, JSON.stringify(e), { maxBytes: 2 * 1024 * 1024 });
      lastByPool.set(e.pool, e);
    }
  } catch { /* never disturb the wallet reading */ }
}

/** Learned percentage points a job takes on `pool` over the last 14 days (clamped 1..25, default 5 when < 5 runs). */
export function pointsPerJob({ readings = [], runs = [], pool, now = Date.now() } = {}) {
  const cutoff = now - POOL_USE_DAYS * 86400_000;
  const rs = (readings || [])
    .map((r) => ({ at: tsOf(r?.at), pool: r?.pool, pct: r?.pct, reset: tsOf(r?.reset) }))
    .filter((r) => r.pool === pool && Number.isFinite(r.at) && r.at >= cutoff && typeof r.pct === 'number' && Number.isFinite(r.pct))
    .sort((a, b) => a.at - b.at);
  const groups = [];
  for (const r of rs) {
    const g = groups[groups.length - 1];
    if (g && Number.isFinite(g[0].reset) && Number.isFinite(r.reset) && Math.abs(r.reset - g[0].reset) <= RESET_SLOP_MS) g.push(r);
    else groups.push([r]);
  }
  let delta = 0;
  const spans = [];
  for (const g of groups) {
    if (g.length < 2) continue;
    for (let i = 1; i < g.length; i++) {
      const d = g[i].pct - g[i - 1].pct;
      if (d > 0) delta += d;
    }
    spans.push([g[0].at, g[g.length - 1].at]);
  }
  if (!spans.length) return DEFAULT_POINTS_PER_JOB;
  const runPool = (r) => (r?.delegate === 'agy' ? poolOf(r.model) : r?.delegate);
  const poolRuns = (runs || [])
    .filter((r) => runPool(r) === pool && !r.background && !(r.dur === 0 && !r.tokens))
    .map((r) => tsOf(r.ts))
    .filter((ts) => Number.isFinite(ts) && ts >= cutoff);
  let count = 0;
  for (const [first, last] of spans) {
    for (const ts of poolRuns) if (ts >= first && ts <= last) count++;
  }
  if (count < MIN_LEARNED_RUNS) return DEFAULT_POINTS_PER_JOB;
  return Math.max(1, Math.min(25, delta / count));
}

/** Median duration (ms) of finished runs on `pool`, or 5 minutes when unknown. */
// Only lines that say whether they were background work: older ones do not, and most of those can be half-minute judges.
export function typicalDurationMs({ runs = [], pool } = {}) {
  const runPool = (r) => (r?.delegate === 'agy' ? poolOf(r.model) : r?.delegate);
  const durs = (runs || [])
    .filter((r) => runPool(r) === pool && r.background === null && r.status === 'SUCCESS' && typeof r.dur === 'number' && r.dur > 0)
    .map((r) => r.dur * 1000);
  return median(durs) ?? DEFAULT_TYPICAL_MS;
}

/** Filter running jobs to non-background jobs that started before `self` (startedAt, then id). */
export function liveBefore(live, self) {
  const list = (live || []).filter((j) => j && !j.background);
  if (!self) return list;
  const at = tsOf(self.startedAt) || 0, id = String(self.id ?? '');
  return list.filter((j) => {
    const jid = String(j.id ?? '');
    if (id && jid === id) return false;
    const jat = tsOf(j.startedAt) || 0;
    return jat < at || (jat === at && jid < id);
  });
}

const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/** The jobs running on a pool, however they were started: [{ id, startedAt }]. Background jobs and pi's are small. */
export function liveOnPool(pool, except = null, dir = cacheFile('jobs')) {
  const out = [];
  let files = []; try { files = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { /* no job yet */ }
  for (const f of files) {
    const m = readJson(path.join(dir, f));
    if (!m || m.id === except || m.status !== 'running' || m.background || m.delegate === 'pi') continue;
    if (!m.updatedAt || Date.now() - m.updatedAt > 15 * 60_000 || !m.pid || !pidAlive(m.pid)) continue;
    if ((m.delegate === 'agy' ? poolOf(m.model) : m.delegate) === pool) out.push({ id: m.id, startedAt: m.startedAt || m.updatedAt });
  }
  return out;
}

/** What the running jobs still take, and whether another one fits. With no running job it always fits. */
export function roomFor({ pct, perJob = DEFAULT_POINTS_PER_JOB, live = [], typicalMs = DEFAULT_TYPICAL_MS, now = Date.now(), self } = {}) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return { fits: true, expected: null };
  const counted = liveBefore(live, self);
  const durMs = typeof typicalMs === 'number' && typicalMs > 0 ? typicalMs : DEFAULT_TYPICAL_MS;
  let need = 0;
  const each = perJob * MARGIN;
  for (const j of counted) {
    const s = tsOf(j.startedAt);
    const elapsed = Number.isFinite(s) ? Math.max(0, now - s) : 0;
    need += each * Math.max(0.25, 1 - elapsed / durMs);
  }
  const expected = pct + need + each;
  return { fits: !counted.length || expected <= 100, expected, need, more: Math.max(0, Math.floor((100 - pct - need) / each)) };
}
/** How many more jobs fit a pool's short window now, for the line Claude reads. */
export function jobsThatFit(pool, pct, now = Date.now()) {
  const runs = readJsonl(cacheFile('runs.jsonl'));
  return roomFor({ pct, perJob: pointsPerJob({ readings: readJsonl(cacheFile('pool-use.jsonl')), runs, pool, now }), live: liveOnPool(pool), typicalMs: typicalDurationMs({ runs, pool }), now }).more;
}

// A live answer is shared between processes for a moment (<cache>/<name>.json, `{ at, value }`), so
// several jobs started together ask the provider once. Relative resets are moved on by the age;
// `readAt` is when the provider was asked, so a reused answer never passes for a new one.
const cacheFile = (name) => path.join(process.env.XDG_CACHE_HOME || path.join(HOME, '.cache'), 'multiclaude', name);
const cached = (name) => { try { return JSON.parse(readFileSync(cacheFile(name), 'utf8')); } catch { return null; } };
function recall(name, maxAgeMs) {
  const { at, value } = cached(name) || {}, age = Date.now() - at;
  if (!value || !(age >= 0 && age < maxAgeMs)) return null;
  const shift = (o) => { for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object') shift(v); else if (k === 'resetSec' && v != null) o[k] = v - Math.round(age / 1000); };
  shift(value);
  return { ...value, readAt: at };
}
function keep(name, value, at) {
  if (cached(name)?.at > at) return;   // a slower, older request must not undo a newer answer
  publish(cacheFile(name), JSON.stringify({ at, value }), 0o600);
}
const LOCK_STALE_MS = 10_000, LOCK_WAIT_MS = 3000;
function tryLock(dir) {
  try { mkdirSync(dir); return 'mine'; } catch (e) { if (e.code !== 'EEXIST') return 'none'; }
  const made = mtimeMs(dir);   // 0: given back just now, so it is not this one that is old
  if (made && Date.now() - made > LOCK_STALE_MS) try { rmdirSync(dir); } catch { /* someone else did */ }
  return 'busy';
}
// The answer of `read(timeoutMs)` (null = it failed). An answer up to `maxAgeMs` old will do, and
// while another process is asking, this one waits a moment for that answer instead of asking too; a
// lock left behind by a killed process must leave time for a read of its own.
async function shared(name, { maxAgeMs, timeout }, read) {
  const end = Date.now() + timeout, wait = Date.now() + Math.min(LOCK_WAIT_MS, timeout / 2), dir = cacheFile(name) + '.lock';
  try { mkdirSync(path.dirname(dir), { recursive: true }); } catch { /* no cache then */ }
  let lock = 'none';
  if (maxAgeMs > 0) for (;;) {
    const held = recall(name, maxAgeMs);
    if (held) { if (lock === 'mine') try { rmdirSync(dir); } catch { /* gone */ } return held; }
    if (lock === 'mine' || Date.now() > wait) break;
    if ((lock = tryLock(dir)) === 'none') break;
    if (lock === 'busy') await new Promise((r) => setTimeout(r, 100));
  }
  try {
    const at = Date.now(), v = await read(Math.max(1000, end - at));
    if (!v) return null;
    keep(name, v, at);
    return { ...v, readAt: at };
  } finally { if (lock === 'mine') try { rmdirSync(dir); } catch { /* gone */ } }
}

// ── CODEX — live: the CLI's app-server answers `account/rateLimits/read` (about a second, no model
// run, no tokens). The session logs below only change when Codex runs, so they are the fallback.
const codexHome = () => path.resolve(process.env.CODEX_HOME || path.join(HOME, '.codex'));
// Another CODEX_HOME is another login: its answer is its own.
const codexCache = () => (codexHome() === path.join(HOME, '.codex') ? 'codex-usage.json' : `codex-usage-${createHash('sha256').update(codexHome()).digest('hex').slice(0, 8)}.json`);
export function codexLive({ timeout = 5000 } = {}) {
  const found = which('codex');
  if (!found) return Promise.resolve({ error: 'codex not found' });
  return new Promise((done) => {
    let buf = '', over = false, child, timer;
    // It ends when stdin closes or on the first signal; one that does neither is killed, and the
    // caller (which may exit right after) waits for that.
    const end = (r) => {
      if (over) return; over = true; clearTimeout(timer);
      if (!child || child.exitCode != null || child.signalCode || !child.pid) { done(r); return; }
      let gone = false;
      const out = () => { if (gone) return; gone = true; clearTimeout(hard); for (const io of [child.stdin, child.stdout]) io.destroy(); child.unref(); done(r); };
      const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } out(); }, 300);
      child.once('exit', out);
      try { child.stdin.end(); child.kill(); } catch { /* gone */ }
    };
    const [bin, argv] = spawnable(found, ['app-server']);
    try { child = spawn(bin, argv, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); } catch (e) { end({ error: e.message }); return; }
    const say = (o) => child.stdin.write(JSON.stringify(o) + '\n');
    timer = setTimeout(() => end({ error: `no answer in ${timeout} ms` }), timeout);
    child.on('error', (e) => end({ error: e.message }));
    child.on('close', () => end({ error: 'app-server ended without an answer' }));
    child.stdin.on('error', () => { /* it ended: close reports it */ });
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1 && !m.error) { say({ method: 'initialized' }); say({ id: 2, method: 'account/rateLimits/read' }); }
        else if (m.id === 1 || m.id === 2) end(m.result ? { result: m.result } : { error: m.error?.message || 'refused' });
      }
    });
    say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'multiclaude', title: 'multiclaude', version: '1' } } });
  });
}
export const hasCredits = (c) => !!c && (c.unlimited === true || ((c.has_credits ?? c.hasCredits) === true && Number(c.balance) !== 0));
/** The live answer in the shape of codexUsage(). */
export function codexFromLive(r, now = Date.now()) {
  const rl = r?.rateLimitsByLimitId?.codex || r?.rateLimits;
  if (!rl) return null;
  const windows = [rl.primary, rl.secondary].filter((w) => typeof w?.usedPercent === 'number').map((w) => ({
    label: windowLabel(w.windowDurationMins), pct: w.usedPercent, minutes: w.windowDurationMins || null,
    resetSec: w.resetsAt ? Math.round(w.resetsAt - now / 1000) : null,
  })).sort((a, b) => (a.minutes || 0) - (b.minutes || 0));
  const credits = rl.credits ? { has_credits: rl.credits.hasCredits, unlimited: rl.credits.unlimited, balance: rl.credits.balance } : null;
  // The backend's own word counts, not the percentages; null = it did not say.
  const shut = rl.spendControlReached === true || (!hasCredits(credits)
    && (r.ordinaryUsageAllowed === false || (r.ordinaryUsageAllowed == null && !!rl.rateLimitReachedType)));
  const frees = windows.filter((w) => w.pct >= FULL_AT && w.resetSec > 0).map((w) => now + w.resetSec * 1000);
  const find = (l) => windows.find((w) => w.label === l) || null;
  const rs = r.rateLimitResetCredits;
  return {
    ok: true, source: 'live', windows, primary: find('5h'), secondary: find('wk'), plan: rl.planType || null, sessionTokens: null, credits,
    blocked: shut ? { until: frees.length ? Math.max(...frees) : null, at: now, msg: rl.rateLimitReachedType || 'usage limit reached' } : null,
    resets: rs?.availableCount > 0 ? { count: rs.availableCount, expiresAt: Math.min(...(rs.credits || []).map((c) => (c.expiresAt || Infinity) * 1000)) } : null,
  };
}
/** Codex's wallet: live (an answer at most `maxAgeMs` old will do), else what the logs say. */
export async function codexWallet({ maxAgeMs = 0, timeout = 5000 } = {}) {
  const asked = Date.now();
  let error;
  const c = await shared(codexCache(), { maxAgeMs, timeout }, async (ms) => {
    const r = await codexLive({ timeout: ms });
    error = r.error;
    if (!r.result) return null;
    const now = Date.now(), live = codexFromLive(r.result, now);
    if (live) {
      const w = (live.windows || []).filter((x) => typeof x.pct === 'number' && Number.isFinite(x.pct))
        .sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity))[0];
      if (w) recordPoolUse([{ at: now, pool: 'codex', pct: roundPct(w.pct), reset: w.resetSec != null ? now + w.resetSec * 1000 : null }]);
    }
    return live;
  });
  if (c) return c;
  // The logs do not change while Codex is refused, so they would show the room of an earlier run:
  // the last live answer stands for a while, with a refusal the logs saw after it.
  const logs = codexUsage(), liveError = error || 'an answer without limits', last = recall(codexCache(), HOLD_MS);
  if (!last) return { ...logs, source: 'logs', liveError, readAt: asked };
  return { ...last, ...(logs.blocked?.at > last.readAt ? { blocked: logs.blocked } : {}), liveError };
}

// ── CODEX fallback — newest rate_limits snapshot across recent ~/.codex/sessions/**/*.jsonl ──
// The CLI logs `rate_limits` with a `limit_id` ("codex" = the plan's windows,
// "premium" = credits) and windows carrying `window_minutes` (300 = 5-hour,
// 10080 = weekly). A session may log only one window, and the newest file may be
// a credits-only snapshot — so scan the last few sessions and label each window
// by its real length instead of assuming primary=5h / secondary=weekly.
function recentSessionFiles(root, n) {
  const files = [];
  const stack = [root];
  while (stack.length) {
    let ents; const d = stack.pop();
    try { ents = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) files.push({ p, m: mtimeMs(p) });
    }
  }
  return files.sort((a, b) => b.m - a.m).slice(0, n).map((f) => f.p);
}
function windowLabel(min) {
  if (!min) return 'win';
  if (min <= 360) return '5h';
  if (min >= 10000 && min <= 10200) return 'wk';
  return min % 1440 === 0 ? `${min / 1440}d` : `${Math.round(min / 60)}h`;
}
// A run refused for quota logs NO new window snapshot — only a premium/credits
// one and a task_complete error "You've hit your usage limit … try again at
// Nov 11th, 2026 1:28 PM" (codex_error_info usage_limit_exceeded). The last
// window % is then stale (it can read 16% while the plan is shut), so the error
// itself is the signal: blocked until that time, unless a later run logged real
// window figures again (credits bought, plan upgraded).
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function parseRetryAt(msg) {   // the CLI prints local time
  const m = /try again at\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})\s*([AP]M)?/i.exec(String(msg || ''));
  if (!m) return null;
  const mon = MONTHS.indexOf(m[1].toLowerCase());
  if (mon < 0) return null;
  let h = +m[4];
  if (m[6]) { const pm = /p/i.test(m[6]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  const t = new Date(+m[3], mon, +m[2], h, +m[5]).getTime();
  return Number.isFinite(t) ? t : null;
}
const isLimitHit = (c) => c && c.error && typeof c.error === 'object'
  && (c.error.codex_error_info === 'usage_limit_exceeded' || /hit your usage limit/i.test(c.error.message || ''));
const hasWindows = (rl) => !!(rl && (rl.primary || rl.secondary));

export function codexUsage() {
  const files = recentSessionFiles(path.join(codexHome(), 'sessions'), 12);
  if (!files.length) return { ok: false, msg: 'no Codex session yet (run codex once)', blocked: null };
  const now = Date.now() / 1000;
  const byWindow = new Map();   // label → {pct, resetSec, minutes}   newest wins
  let plan = null, sessionTokens = null, credits = null, sawAny = false;
  let hit = null, sawWindows = false;   // newest usage-limit error, counted only if no real window snapshot is newer
  for (const f of files) {                 // newest file first
    let data; try { data = readFileSync(f, 'utf8'); } catch { continue; }
    const lines = data.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {   // newest line first
      const ln = lines[i];
      if (!ln.includes('"rate_limits"') && !ln.includes('"total_token_usage"') && !ln.includes('usage limit') && !ln.includes('usage_limit_exceeded')) continue;
      let o; try { o = JSON.parse(ln); } catch { continue; }
      const st = [o];
      while (st.length) {
        const c = st.pop();
        if (c && typeof c === 'object' && !Array.isArray(c)) {
          if (!hit && !sawWindows && isLimitHit(c)) {
            const ts = Date.parse(o.timestamp) || mtimeMs(f) || Date.now();
            hit = { at: ts, until: parseRetryAt(c.error.message), msg: String(c.error.message || 'usage limit') };
          }
          if (c.rate_limits && typeof c.rate_limits === 'object') {
            const rl = c.rate_limits;
            sawAny = true;
            if (hasWindows(rl)) sawWindows = true;
            if (rl.plan_type && !plan) plan = rl.plan_type;
            if (rl.credits && credits == null) credits = rl.credits;
            for (const w of [rl.primary, rl.secondary]) {
              if (!w || typeof w.used_percent !== 'number') continue;
              const lab = windowLabel(w.window_minutes);
              if (!byWindow.has(lab)) byWindow.set(lab, { label: lab, pct: w.used_percent, resetSec: w.resets_at ? Math.round(w.resets_at - now) : null, minutes: w.window_minutes || null });
            }
          }
          if (c.total_token_usage && typeof c.total_token_usage === 'object' && sessionTokens == null) sessionTokens = c.total_token_usage.total_tokens || 0;
          st.push(...Object.values(c));
        } else if (Array.isArray(c)) st.push(...c);
      }
    }
    if (byWindow.has('5h') && byWindow.has('wk')) break;
  }
  // blocked: the newest limit error has no real window snapshot after it and its
  // retry time (else ~1 h after the error) is still ahead.
  let blocked = null;
  if (hit) {
    const until = hit.until || hit.at + 3600_000;
    if (until > Date.now()) blocked = { until, at: hit.at, msg: hit.msg };
  }
  if (!sawAny) return { ok: false, msg: blocked ? 'usage limit hit' : 'no rate-limit snapshot in recent sessions', blocked };
  const windows = [...byWindow.values()].sort((a, b) => (a.minutes || 0) - (b.minutes || 0));
  for (const w of windows) if (w.resetSec != null && w.resetSec <= 0) { w.pct = 0; w.resetSec = null; }   // logged before its reset: that window is over
  if (blocked) {   // the window that resets at the retry time is the one that is spent
    for (const w of windows) if (w.resetSec != null && Math.abs(now + w.resetSec - blocked.until / 1000) < 2 * 3600) { w.pct = 100; w.stale = true; }
  }
  const find = (l) => windows.find((w) => w.label === l) || null;
  return { ok: true, windows, primary: find('5h'), secondary: find('wk'), plan, sessionTokens, credits, blocked };
}

// Codex preflight verdict (dispatch.mjs, probe): out = do not start a run.
export function codexState(c = codexUsage(), cap = FULL_AT) {
  if (c && c.blocked && !(c.blocked.until && c.blocked.until <= Date.now())) return { out: true, until: c.blocked.until, why: 'usage limit hit', msg: c.blocked.msg };
  // Several full windows: the one that resets last decides. Bought credits carry on past a full window.
  const full = c && c.ok && !hasCredits(c.credits) ? c.windows.filter((w) => w.pct >= cap && (w.resetSec == null || w.resetSec > 0))
    .sort((a, b) => (b.resetSec ?? 0) - (a.resetSec ?? 0))[0] : null;
  if (full) return { out: true, until: full.resetSec != null ? Date.now() + full.resetSec * 1000 : null, why: `${full.label} window ${Math.round(full.pct)}% used`, msg: null };
  return { out: false, until: null, why: null, msg: null };
}

// ── CLAUDE — active 5h block via ccusage (needs network; bunx then npx) ──
export async function claudeUsage() {
  let r = await runAsync('bunx', ['ccusage@latest', 'blocks', '--active', '--json'], { timeout: 90000 });
  if (!r.ok || !r.stdout.trim()) r = await runAsync('npx', ['-y', 'ccusage@latest', 'blocks', '--active', '--json'], { timeout: 90000 });
  if (!r.ok || !r.stdout.trim()) return { ok: false, msg: 'ccusage unavailable (needs network for bunx/npx)' };
  let d; try { d = JSON.parse(r.stdout); } catch { return { ok: false, msg: 'ccusage returned no parseable data' }; }
  const bl = (d.blocks || []).filter((b) => b.isActive);
  if (!bl.length) return { ok: false, msg: 'no active block — idle' };
  const b = bl[0], tc = b.tokenCounts || {}, pr = b.projection || {}, br = b.burnRate || {};
  const tokens = Object.values(tc).filter((v) => typeof v === 'number').reduce((a, c) => a + c, 0);
  return {
    ok: true,
    costUSD: b.costUSD || 0,
    tokens,
    projCost: pr.totalCost || 0,
    projTokens: pr.totalTokens || 0,
    tokensPerMin: br.tokensPerMinute || null,
    remainingMin: pr.remainingMinutes != null ? pr.remainingMinutes : null,
    models: b.models || [],
  };
}

// ── CLAUDE limits — the OFFICIAL utilization % the `/usage` command shows, read
// from the same first-party endpoint with the OAuth token Claude Code stores at
// ~/.claude/.credentials.json (or Windows Credential Manager). Returns 5-hour + 7-day (and per-model 7-day) used%
// with reset times. The token only goes to api.anthropic.com (same as the app),
// is refreshed whenever Claude Code runs, and the call degrades cleanly (offline,
// expired, or — on macOS — creds kept in the Keychain rather than this file). ──
const CLAUDE_CREDS_FILE = path.join(HOME, '.claude', '.credentials.json');
// The file, or Windows Credential Manager where Claude Code keeps the login there (lib/claudelogin.mjs).
function claudeLoginText() {
  const dir = path.dirname(CLAUDE_CREDS_FILE);
  const legacy = path.join(dir, '.config.json');
  let cfgPath = path.join(HOME, '.claude.json');
  try { if (readFileSync(legacy, 'utf8').trim()) cfgPath = legacy; } catch { /* absent */ }
  return loginStore(dir, { cfgPath, viaEnv: false }).read();
}
const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export async function claudeLimits() {
  let cred;
  try { cred = JSON.parse(claudeLoginText()).claudeAiOauth; }
  catch { return { ok: false, reason: 'no-creds' }; }   // e.g. macOS Keychain — caller falls back
  const at = cred && cred.accessToken;
  if (!at) return { ok: false, reason: 'no-creds' };
  if (cred.expiresAt && cred.expiresAt <= Date.now()) return { ok: false, reason: 'expired' };
  let res;
  try {
    res = await fetch(CLAUDE_USAGE_URL, {
      headers: { Authorization: `Bearer ${at}`, 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-cli' },
      signal: AbortSignal.timeout(8000),
    });
  } catch { return { ok: false, reason: 'network' }; }
  if (res.status === 401) return { ok: false, reason: 'expired' };   // token went stale mid-flight
  if (!res.ok) return { ok: false, reason: `http-${res.status}` };
  let d; try { d = await res.json(); } catch { return { ok: false, reason: 'parse' }; }
  const now = Date.now() / 1000;
  const win = (w) => (w && typeof w.utilization === 'number'
    ? { pct: w.utilization, resetSec: w.resets_at ? Math.round(new Date(w.resets_at).getTime() / 1000 - now) : null }
    : null);
  const ex = d.extra_usage && d.extra_usage.is_enabled ? d.extra_usage : null;
  return {
    ok: true,
    fiveHour: win(d.five_hour),
    sevenDay: win(d.seven_day),
    sevenDayOpus: win(d.seven_day_opus),
    sevenDaySonnet: win(d.seven_day_sonnet),
    extra: ex ? { used: ex.used_credits, limit: ex.monthly_limit, currency: ex.currency || '' } : null,
    plan: cred.subscriptionType || null,
    tier: cred.rateLimitTier || null,
  };
}

// ── AGY — PROACTIVE quota via the CLI's own `/usage` slash command ──
// `agy -p /usage --output-format json` (agy ≥1.4) returns, at zero token cost,
// the real pooled buckets: per group ("Gemini Models" = Flash + Pro, "Claude and
// GPT models", and on paid plans a separate "Gemini 4 Argon" bucket) a weekly
// and a 5-hour `remaining_fraction` + `reset_time`. This replaces the old
// reactive-only 429 log scan (kept below as a fallback for when the CLI is
// offline / not logged in). The dead-end backend RPCs (retrieveUserQuota
// reports legacy buckets; retrieveUserQuotaSummary 403s) stay dead — the slash
// command is the supported surface.
function agyGroupKey(g) {
  const ids = (g.buckets || []).map((b) => String(b.id || '')).join(' ');
  const nm = String(g.name || '');
  if (/argon/i.test(ids + ' ' + nm)) return 'argon';
  if (/(^|\s)3p-/i.test(ids) || /claude|gpt/i.test(ids + ' ' + nm)) return 'claude';
  if (/gemini/i.test(ids + ' ' + nm)) return 'gemini';
  return nm.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
const AGY_USAGE = ['-p', '/usage', '--output-format', 'json'];
export const agyUsage = ({ timeout = 30000 } = {}) => agyFrom(run('agy', AGY_USAGE, { timeout }));
// /usage did not answer: a pool that was spent must not turn free because of it. The last figures
// stand for a while, with what the 429 logs know on top.
/** AGY's wallet without blocking; a live answer at most `maxAgeMs` old will do. `stale` = why the
 *  figures are older ones (`asOf`). */
export async function agyWallet({ maxAgeMs = 0, timeout = 30000 } = {}) {
  const asked = Date.now();
  let failed;
  const u = await shared('agy-usage.json', { maxAgeMs, timeout }, async (ms) => {
    const a = agyFrom(await runAsync('agy', AGY_USAGE, { timeout: ms }));
    if (a.proactive) {
      const now = Date.now(), entries = [];
      for (const [pool, p] of Object.entries(a.pools || {})) {
        const w = p?.fiveHour;
        if (w && typeof w.pct === 'number' && Number.isFinite(w.pct)) {
          entries.push({ at: now, pool, pct: roundPct(w.pct), reset: w.resetSec != null ? now + w.resetSec * 1000 : null });
        }
      }
      recordPoolUse(entries);
      return a;
    }
    failed = a; return null;
  });
  if (u) return u;
  const last = recall('agy-usage.json', HOLD_MS);
  if (!last) return { ...failed, readAt: asked };
  for (const [k, p] of Object.entries(failed.pools || {})) if (p.exhausted) last.pools[k] = { name: k, note: '', fiveHour: null, weekly: null, ...last.pools[k], ...p };
  return { ...last, stale: failed.msg, asOf: last.readAt, readAt: asked };   // the logs were read now
}
function agyFrom(r) {
  let env = null;
  if (r.ok && r.stdout.trim()) {
    const ln = r.stdout.trim().split('\n').find((l) => l.startsWith('{'));
    try { env = ln ? JSON.parse(ln) : null; } catch { env = null; }
  }
  const groups = env && env.command && env.command.data && Array.isArray(env.command.data.groups) ? env.command.data.groups : null;
  if (!groups) {
    const fb = agyUsageFromLogs();
    return { ...fb, proactive: false, msg: fb.msg || ((r.stderr || r.stdout || '').trim().split('\n')[0] || 'agy /usage unavailable') };
  }
  const now = Date.now() / 1000;
  const pools = {};
  for (const g of groups) {
    const key = agyGroupKey(g);
    const pool = { name: g.name, note: g.description || '', fiveHour: null, weekly: null };
    for (const b of g.buckets || []) {
      const rem = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : null;
      const w = {
        id: b.id, pct: rem == null ? null : Math.max(0, Math.min(100, (1 - rem) * 100)),
        resetSec: b.reset_time ? Math.round(new Date(b.reset_time).getTime() / 1000 - now) : null,
      };
      if (/weekly/i.test(b.window || b.id)) pool.weekly = w;
      else if (/5h|five/i.test(b.window || b.id)) pool.fiveHour = w;
      else pool[b.id] = w;
    }
    pools[key] = pool;
  }
  const fb = agyUsageFromLogs();
  return { ok: true, proactive: true, pools, email: fb.email || null, loggedIn: true, haveLogs: fb.haveLogs };
}
// Compact per-pool verdict for routing: "exhausted" when any window is ≥ cap. A window past its
// reset is over; with several full windows the last reset is the one that frees the pool.
export function agyPoolState(pool, cap = FULL_AT) {
  if (!pool) return { exhausted: false, pct: null, resetSec: null };
  // `exhausted` on the pool itself comes from the 429 logs.
  const wins = [pool.exhausted ? { pct: 100, resetSec: pool.resetSec ?? null } : null, pool.fiveHour, pool.weekly].filter((w) => w && w.pct != null && !(w.resetSec <= 0 && w.resetSec != null));
  const full = wins.filter((w) => w.pct >= cap).sort((a, b) => (b.resetSec ?? 0) - (a.resetSec ?? 0));
  const worst = full[0] || wins.sort((a, b) => b.pct - a.pct)[0] || null;
  return worst ? { exhausted: worst.pct >= cap, pct: worst.pct, resetSec: worst.resetSec } : { exhausted: false, pct: null, resetSec: null };
}

// The snapshot's facts (absolute reset times) as they stand NOW: a window past its reset is empty
// again and blocks nothing, however old the snapshot is. Every reader of the cache goes through it.
export function settleFacts(f, now = Date.now()) {
  if (!f) return f;
  const over = (t) => t != null && t <= now;
  // The named end has passed: what counts now is whether a window is still full.
  const again = (w, wins) => {
    const full = wins.filter(([pct]) => (pct ?? 0) >= FULL_AT);
    w.exhausted = full.length > 0;
    w.until = Math.max(0, ...full.map(([, r]) => r ?? 0)) || null;
  };
  if (f.codex) {
    for (const w of f.codex.windows || []) if (over(w.reset)) { w.pct = 0; w.reset = null; }
    if (over(f.codex.until)) again(f.codex, (f.codex.windows || []).map((w) => [w.pct, w.reset]));
  }
  for (const p of Object.values(f.agy || {})) {
    for (const [k, r] of [['fiveHour', 'fiveHourReset'], ['weekly', 'weeklyReset']]) if (over(p[r])) { p[k] = 0; p[r] = null; }
    if (over(p.until) || p.until == null) again(p, [[p.fiveHour, p.fiveHourReset], [p.weekly, p.weeklyReset]]);
  }
  if (f.vibe && over(f.vibe.reset)) Object.assign(f.vibe, { pct: 0, used: 0, exhausted: false, reset: null });
  if (f.claude) for (const [k, r] of [['fiveHour', 'fiveHourReset'], ['sevenDay', 'sevenDayReset']]) if (!(f.claude.pool > 1) && over(f.claude[r])) { f.claude[k] = 0; f.claude[r] = null; }
  return f;
}

// Fallback: reactive status from the 429s AGY logs (~/.gemini/antigravity-cli/log),
// attributed to the Gemini/Claude pool by the active model label preceding each.
const TS = /^[EWIF](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})/;
const LAB = /label="([^"]+)"/;
// ── pi: a wallet with no quota ──────────────────────────
// pi runs on whatever provider the person configured (typically self-hosted): there is no
// window to fill, so the wallet reads ∞ and what there is to show is spend — today (local
// day) and the last 7 days (today + 6 back, like the usage tracker), off the runner's run
// log. `usd` adds what each run cost: what pi's provider reported, else the tokens at list
// price (`approx`: at least one run was priced that way); a run with no price adds tokens only.
function runUsage(delegate, { now = Date.now(), file = path.join(process.env.XDG_CACHE_HOME || path.join(HOME, '.cache'), 'multiclaude', 'runs.jsonl') } = {}) {
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  const d7 = new Date(d0); d7.setDate(d7.getDate() - 6);
  const mk = () => ({ usd: 0, runs: 0, tokens: 0, approx: false });
  const today = mk(), week = mk();
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { /* no run yet */ }
  for (const line of text.split('\n')) {
    if (!line.includes(`"${delegate}"`)) continue;
    let r; try { r = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(r?.ts);
    if (r?.delegate !== delegate || !(ts >= d7.getTime())) continue;
    for (const b of ts >= d0.getTime() ? [today, week] : [week]) {
      b.runs++; b.tokens += +r.tokens || 0; b.usd += +r.cost || 0;
      if (r.cost > 0 && r.costKind === 'list') b.approx = true;
    }
  }
  for (const b of [today, week]) b.usd = +b.usd.toFixed(6);
  return { installed: !!which(delegate), today, d7: week };
}
export const piUsage = (opts) => ({ ...runUsage('pi', opts), unlimited: true });

// One monthly Vibe budget, including third-party models. The hook's fast
// path and the probe card read local data only.
// A full read (no `cached`) tries the budget twice. When it still fails, `last` —
// the wallet as the previous snapshot had it — keeps its budget for VIBE_HOLD_MS,
// marked `stale`: one lost read is not "budget unknown". `budgetAt` = when the
// budget shown was read, `budgetError` = why the newest read failed (vibe.mjs).
// Signed out is a state, not a failed read: nothing is kept then.
export const VIBE_HOLD_MS = 30 * 60_000;
const BUDGET_KEYS = ['pct', 'reset', 'payg', 'exhausted', 'plan', 'used', 'amount', 'currency'];
export async function vibeUsage({ cached, last, retry = true, timeout, now = Date.now(), account = vibeAccount, ...opts } = {}) {
  const runs = runUsage('vibe', { now, ...opts });
  const acct = cached !== undefined ? { budget: cached } : await account({ retry, timeout });
  let { budget } = acct, extra = budget ? { budgetAt: now } : {};
  if (!budget && acct.signedIn === false) extra = { signedIn: false };
  else if (!budget && acct.error) {
    extra = { budgetError: acct.error };
    if (last?.pct != null && now - (last.budgetAt ?? 0) < VIBE_HOLD_MS) {
      budget = Object.fromEntries(BUDGET_KEYS.filter((k) => last[k] !== undefined).map((k) => [k, last[k]]));
      extra = { ...extra, budgetAt: last.budgetAt, stale: true };
    }
  }
  if (!runs.installed && !runs.d7.runs && !budget) return null;
  return { ...budget, ...runs, pct: budget?.pct ?? null, ...extra };
}
// One decimal below 10 %: a fresh monthly budget would read 0% for days.
export const vibePct = (p) => (p > 0 && p < 9.95 ? p.toFixed(1) : String(Math.round(p)));
const CUR = { EUR: '€', USD: '$', GBP: '£' };
const money = (n, cur) => `${CUR[cur] ?? (cur ? cur + ' ' : '')}${n >= 100 || Number.isInteger(n) ? Math.round(n) : n.toFixed(2)}`;
// "€0.45 of €255" (short: "€0.45") — '' when the account gave no amounts.
export const vibeMoney = (v, short = false) => (Number.isFinite(v?.used) && v.amount > 0
  ? money(v.used, v.currency) + (short ? '' : ` of ${money(v.amount, v.currency)}`) : '');
export function vibeSummary(v) {
  const why = v.budgetError ? `read failed: ${v.budgetError.kind}` : '';
  if (v.pct != null) return `mo ${vibePct(v.pct)}%${vibeMoney(v) ? ` · ${vibeMoney(v)}` : ''} (reset ${vibeDate(v.reset)})${v.exhausted ? ' EXHAUSTED' : v.payg ? ' · PAYG on' : ''}`
    + (v.stale ? ` · as of ${new Date(v.budgetAt).toISOString().slice(11, 16)} UTC, ${why}` : '');
  const count = (b) => `${b.runs} run${b.runs === 1 ? '' : 's'} / ${b.tokens} tok`;
  return `budget unknown${why ? ` (${why})` : v.signedIn === false ? ' (signed out)' : ''} · ${count(v.today)} today · ${count(v.d7)} 7d`;
}
// "$0.20" / "≈$0.20" — 4 decimals below one cent, like the proof line.
export const usdShort = (b) => `${b.approx ? '≈' : ''}$${b.usd > 0 && b.usd < 0.01 ? b.usd.toFixed(4) : b.usd.toFixed(2)}`;

const RST = /Resets in ([0-9hms]+)/;
function parseReset(s) {
  let sec = 0;
  for (const m of s.matchAll(/(\d+)([hms])/g)) sec += (+m[1]) * ({ h: 3600, m: 60, s: 1 }[m[2]]);
  return sec;
}
export function agyUsageFromLogs() {
  const logdir = path.join(HOME, '.gemini', 'antigravity-cli', 'log');
  let files;
  try { files = readdirSync(logdir).filter((f) => f.endsWith('.log')).map((f) => path.join(logdir, f)); }
  catch { return { ok: false, haveLogs: false, msg: 'no AGY logs yet (run agy / log in)' }; }
  if (!files.length) return { ok: false, haveLogs: false, msg: 'no AGY logs yet (run agy / log in)' };
  files = files.map((p) => ({ p, m: mtimeMs(p) })).sort((a, b) => a.m - b.m).slice(-40).map((x) => x.p);

  const now = Date.now() / 1000, yr = new Date().getFullYear();
  const reset = { gemini: 0, claude: 0, argon: 0 };
  let email = null, loggedIn = false;
  for (const fp of files) {
    let cur = 'gemini', data;
    try { data = readFileSync(fp, 'utf8'); } catch { continue; }
    for (const ln of data.split('\n')) {
      if (ln.includes('authenticated successfully as')) {
        loggedIn = true;
        const m = ln.match(/as (\S+@\S+)/); if (m) email = m[1].replace(/\.$/, '');
      } else if (ln.includes('Propagating selected model override')) {
        const m = ln.match(LAB); if (m) cur = /argon/i.test(m[1]) ? 'argon' : /claude|gpt/i.test(m[1]) ? 'claude' : 'gemini';
      } else if (ln.includes('RESOURCE_EXHAUSTED') && ln.includes('Resets in')) {
        const tm = ln.match(TS), rm = ln.match(RST);
        if (tm && rm) {
          const [, mo, da, hh, mi, ss] = tm;
          let t = new Date(yr, +mo - 1, +da, +hh, +mi, +ss).getTime() / 1000;
          if (t > now + 86400) t = new Date(yr - 1, +mo - 1, +da, +hh, +mi, +ss).getTime() / 1000; // year-boundary
          const rep = t + parseReset(rm[1]);
          if (rep > reset[cur]) reset[cur] = rep;
        }
      }
    }
  }
  const pool = (k) => (reset[k] > now ? { exhausted: true, resetSec: Math.round(reset[k] - now) } : { exhausted: false, resetSec: null });
  return { ok: true, haveLogs: true, loggedIn, email, pools: { gemini: pool('gemini'), claude: pool('claude'), ...(reset.argon > now ? { argon: pool('argon') } : {}) } };
}
