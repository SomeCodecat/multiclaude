// multiclaude usage tracker — tokens and ≈ API spend per wallet, account and model.
//
// It does not count on its own: it reads what each CLI already records, so the
// history that was spent before the tracker existed is in it from the first scan.
//   CLAUDE  <claude home>/projects/**/*.jsonl  (assistant messages: model + usage;
//           subagent transcripts included) and each `accounts run` profile's own
//           projects dir. Account: the profile's slot; for the default profile the
//           account active at that time, from the switch log (switches.jsonl, the
//           last switch in accounts.json, and the active login at every scan).
//           Default-profile history from before any of those points is "unattributed".
//   CODEX   <codex home>/sessions/**/*.jsonl and archived_sessions (token_count
//           events: cumulative totals, counted as deltas; model from turn_context).
//   AGY     the runner's job files (proof line: in/out/think/cached). AGY runs made
//           outside dispatch.mjs are not seen (agy keeps no readable token log).
//   VIBE / PI  runner jobs too, each its own wallet. Vibe includes cache reads in input.
// Scans are incremental (byte offset per file) and aggregate into day buckets in
// <cache>/multiclaude/tracker.json, so totals outlive the CLIs' own retention.
import { readFileSync, readdirSync, lstatSync, statSync, openSync, readSync, closeSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { activeSlot, paths as acctPaths } from './accounts.mjs';
import { vibeLabels } from './vibe.mjs';
import { loadPrices, costOf } from './prices.mjs';
import { piOn } from './addons.mjs';
import { cacheDir } from './dirs.mjs';
import { dirLock, readJson, writeAtomic } from './files.mjs';
import { parsePeriod } from './format.mjs';

const HOME = os.homedir();
const CACHE_DIR = cacheDir();
const STATE = path.join(CACHE_DIR, 'tracker.json');
const JOBS_DIR = path.join(CACHE_DIR, 'jobs');
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const DEDUPE_KEEP = 300;
// 'cost' = USD the provider itself reported for the run (pi / Vibe jobs), kept beside the tokens.
const FIELDS = ['in', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'out', 'reasoning', 'calls', 'cost'];

const dayOf = (ts) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const emptyState = () => ({ version: 1, startedAt: Date.now(), scannedAt: 0, files: {}, jobs: {}, anchors: [], days: {} });

function add(state, ts, wallet, account, model, u) {
  const day = dayOf(ts);
  if (!day) return;
  const key = `${wallet}\t${account}\t${model || '?'}`;
  const b = ((state.days[day] ||= {})[key] ||= {});
  for (const f of FIELDS) if (u[f]) b[f] = (b[f] || 0) + u[f];
}

// All *.jsonl under root (real dirs only below the root; symlinked history is counted at its source).
function jsonlFiles(root, out = []) {
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) jsonlFiles(p, out);
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// Bounded piece reader for transcripts (avoids ERR_STRING_TOO_LONG on huge files).
// Piece size and over-long line cap can be injected via opts ({ chunkBytes, maxLineBytes })
// or env (MULTICLAUDE_TRACKER_CHUNK_BYTES / MULTICLAUDE_TRACKER_MAX_LINE_BYTES) for tests.
export const DEFAULT_CHUNK_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_LINE_BYTES = 256 * 1024 * 1024;

function chunkLimits(opts = {}) {
  const envNum = (k) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
  const chunkBytes = Math.max(1, Math.floor(opts.chunkBytes || envNum('MULTICLAUDE_TRACKER_CHUNK_BYTES') || DEFAULT_CHUNK_BYTES));
  const maxLineBytes = Math.max(chunkBytes, Math.floor(opts.maxLineBytes || envNum('MULTICLAUDE_TRACKER_MAX_LINE_BYTES') || DEFAULT_MAX_LINE_BYTES));
  return { chunkBytes, maxLineBytes };
}

function readAt(fd, buf, len, pos) {
  let got = 0;
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, pos + got);
    if (n <= 0) break;
    got += n;
  }
  return got;
}

// Yields arrays of lines from `file` starting at `rec.off`, keeping memory bounded to one piece
// (or up to `maxLineBytes` for a single long line; lines over the cap are skipped).
function* readLineChunks(file, rec, opts = {}) {
  const { chunkBytes, maxLineBytes } = chunkLimits(opts);
  const includeTrailing = !!opts.includeTrailing;
  const st = statSync(file);
  if (st.size < rec.off) rec.off = 0;
  if (st.size === rec.off) return;
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(chunkBytes, st.size - rec.off));
    while (rec.off < st.size) {
      const rem = st.size - rec.off;
      const want = Math.min(buf.length, rem);
      const got = readAt(fd, buf, want, rec.off);
      if (got <= 0) break;
      const sub = buf.subarray(0, got);
      const lastNl = sub.lastIndexOf(0x0a);
      if (lastNl >= 0) {
        rec.off += lastNl + 1;
        yield sub.subarray(0, lastNl).toString('utf8').split('\n');
        continue;
      }
      if (rec.off + got >= st.size || got < want) {
        if (includeTrailing) {
          rec.off += got;
          yield [sub.toString('utf8')];
        }
        break;
      }
      // A single line longer than the piece: grow up to `maxLineBytes` (+1 for its '\n').
      const parts = [Buffer.from(sub)];
      let total = got, foundNl = -1, step = chunkBytes;
      const limit = maxLineBytes + 1;
      while (total < limit && rec.off + total < st.size) {
        const toRead = Math.min(step, DEFAULT_CHUNK_BYTES, limit - total, st.size - (rec.off + total));
        const next = Buffer.allocUnsafe(toRead);
        const n = readAt(fd, next, toRead, rec.off + total);
        if (n <= 0) break;
        const view = next.subarray(0, n);
        const nl = view.indexOf(0x0a);
        if (nl >= 0) {
          parts.push(view.subarray(0, nl));
          foundNl = total + nl;
          break;
        }
        parts.push(view);
        total += n;
        step = Math.min(step * 2, DEFAULT_CHUNK_BYTES);
      }
      if (foundNl >= 0) {
        rec.off += foundNl + 1;
        yield [Buffer.concat(parts).toString('utf8')];
        continue;
      }
      if (rec.off + total >= st.size) {
        if (includeTrailing && total <= maxLineBytes) {
          rec.off += total;
          yield [Buffer.concat(parts).toString('utf8')];
        }
        break;
      }
      // Line exceeds `maxLineBytes`: drop accumulated bytes and skip to the next '\n'.
      parts.length = 0;
      let pos = rec.off + total, skipped = false;
      const skipBuf = Buffer.allocUnsafe(Math.min(Math.max(chunkBytes, 65536), DEFAULT_CHUNK_BYTES));
      while (pos < st.size) {
        const n = readAt(fd, skipBuf, Math.min(skipBuf.length, st.size - pos), pos);
        if (n <= 0) break;
        const nl = skipBuf.subarray(0, n).indexOf(0x0a);
        if (nl >= 0) { rec.off = pos + nl + 1; skipped = true; break; }
        pos += n;
      }
      if (!skipped) {
        if (includeTrailing) rec.off = pos;
        break;
      }
    }
  } finally { closeSync(fd); }
}

// New complete lines of a file since its last scan, in bounded pieces; resets when the file shrank.
export function* newLines(state, file, opts = {}) {
  let st;
  try { st = statSync(file); } catch { return; }
  let rec = (state.files[file] ||= { off: 0 });
  if (st.size < rec.off) rec = state.files[file] = { off: 0 };
  if (st.size === rec.off) return;
  try {
    for (const lines of readLineChunks(file, rec, opts)) yield { rec, lines };
  } catch { /* file vanished or unreadable mid-scan */ }
}

// ── Claude ──
function claudeRoots() {
  const roots = [{ dir: path.join(acctPaths.claudeHome(), 'projects'), slot: null }];
  try {
    for (const n of readdirSync(acctPaths.sessions)) {
      const dir = path.join(acctPaths.sessions, n, 'projects');
      try { if (lstatSync(dir).isDirectory()) roots.push({ dir, slot: n }); } catch { /* none or symlinked to the default */ }
    }
  } catch { /* no profiles */ }
  return roots;
}
function slotTimeline(state) {
  const pts = [...state.anchors];
  for (const line of (existsSync(acctPaths.switches) ? readFileSync(acctPaths.switches, 'utf8') : '').split('\n')) {
    try { const s = JSON.parse(line); if (s && s.at && s.to != null) pts.push({ at: s.at, slot: String(s.to) }); } catch { /* skip */ }
  }
  const last = readJson(path.join(acctPaths.store, 'accounts.json'))?.lastSwitch;
  if (last?.at && last.to != null) pts.push({ at: last.at, slot: String(last.to) });
  return pts.sort((a, b) => a.at - b.at);
}
// One transcript line → { key, ts, model, u } when it is an assistant message with usage, else
// null. `key` identifies the message: one message is written once per content block.
function claudeMessage(line) {
  if (!line.includes('"usage"') || !line.includes('"assistant"')) return null;
  let d; try { d = JSON.parse(line); } catch { return null; }
  const m = d?.message;
  if (d?.type !== 'assistant' || !m?.usage || !m.model || m.model === '<synthetic>') return null;
  const u = m.usage;
  const w1h = u.cache_creation?.ephemeral_1h_input_tokens || 0;
  return {
    key: `${m.id || ''}:${d.requestId || ''}`, ts: Date.parse(d.timestamp) || Date.now(), model: m.model,
    u: {
      in: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0,
      cacheWrite: Math.max(0, (u.cache_creation_input_tokens || 0) - w1h), cacheWrite1h: w1h,
      out: u.output_tokens || 0, reasoning: u.output_tokens_details?.thinking_tokens || 0, calls: 1,
    },
  };
}
// Tokens and ≈ API list-price spend of whole Claude transcripts (a session's, or one
// subagent's `agent-*.jsonl`), read in full, nothing kept: for a caller that wants a
// dollar figure beside one agent. `usd` is null when no model in the file has a price.
export function priceTranscripts(files, prices = loadPrices(), opts = {}) {
  return files.map((file) => {
    const seen = new Set(), models = new Map(), tot = {};
    try {
      const rec = { off: 0 };
      for (const lines of readLineChunks(file, rec, { ...opts, includeTrailing: true })) {
        for (const line of lines) {
          const m = claudeMessage(line);
          if (!m || (m.key !== ':' && seen.has(m.key))) continue;
          seen.add(m.key);
          const b = models.get(m.model) || {};
          for (const f of FIELDS) if (m.u[f]) { b[f] = (b[f] || 0) + m.u[f]; tot[f] = (tot[f] || 0) + m.u[f]; }
          models.set(m.model, b);
        }
      }
    } catch (e) { return { file, error: e.code || e.message }; }
    let usd = null, unpriced = 0;
    const rows = [...models].map(([model, b]) => {
      const c = costOf(prices.lookup(model), b);
      if (c == null) unpriced += (b.in || 0) + (b.out || 0); else usd = (usd || 0) + c;
      return { model, usd: c == null ? null : +c.toFixed(6), in: b.in || 0, cacheRead: b.cacheRead || 0, cacheWrite: (b.cacheWrite || 0) + (b.cacheWrite1h || 0), out: b.out || 0, calls: b.calls || 0 };
    }).sort((a, b) => (b.usd || 0) - (a.usd || 0));
    const cacheWrite = (tot.cacheWrite || 0) + (tot.cacheWrite1h || 0);
    return {
      file, usd: usd == null ? null : +usd.toFixed(6), unpriced, calls: tot.calls || 0,
      in: tot.in || 0, cacheRead: tot.cacheRead || 0, cacheWrite, out: tot.out || 0,
      total: (tot.in || 0) + (tot.cacheRead || 0) + cacheWrite + (tot.out || 0),
      model: rows[0]?.model ?? null, models: rows,
    };
  });
}
function scanClaude(state, opts) {
  // the active login now is a known point; the switch log fills in the rest
  let active = null;
  try { active = activeSlot(); } catch { /* no store */ }
  if (active != null && state.anchors[state.anchors.length - 1]?.slot !== String(active)) state.anchors.push({ at: Date.now(), slot: String(active) });
  const pts = slotTimeline(state);
  const slotAt = (ts) => { let s = '?'; for (const p of pts) { if (p.at <= ts) s = p.slot; else break; } return s; };
  let n = 0;
  for (const root of claudeRoots()) {
    for (const file of jsonlFiles(root.dir)) {
      let rec = null, seen = null;
      for (const chunk of newLines(state, file, opts)) {
        if (!rec) { rec = chunk.rec; seen = new Set(rec.seen || []); }
        for (const line of chunk.lines) {
          const m = claudeMessage(line);
          if (!m || (m.key !== ':' && seen.has(m.key))) continue;   // one message is written once per content block
          seen.add(m.key);
          add(state, m.ts, 'claude', root.slot ?? slotAt(m.ts), m.model, m.u);
          n++;
        }
      }
      if (rec) rec.seen = [...seen].slice(-DEDUPE_KEEP);
    }
  }
  return n;
}

// ── Codex ──
function scanCodex(state, opts) {
  let n = 0;
  for (const dir of ['sessions', 'archived_sessions']) {
    for (const file of jsonlFiles(path.join(CODEX_HOME, dir))) {
      for (const { rec, lines } of newLines(state, file, opts)) {
        for (const line of lines) {
          const isCtx = line.includes('"turn_context"'), isTok = line.includes('"token_count"');
          if (!isCtx && !isTok) continue;
          let d; try { d = JSON.parse(line); } catch { continue; }
          const p = d?.payload;
          if (d?.type === 'turn_context' && p?.model) { rec.model = p.model; continue; }
          const t = p?.type === 'token_count' ? p.info?.total_token_usage : null;
          if (!t) continue;
          const cur = { i: t.input_tokens || 0, c: t.cached_input_tokens || 0, o: t.output_tokens || 0, r: t.reasoning_output_tokens || 0 };
          const prev = rec.tot || { i: 0, c: 0, o: 0, r: 0 };
          const restarted = cur.i < prev.i || cur.o < prev.o;
          const base = restarted ? { i: 0, c: 0, o: 0, r: 0 } : prev;
          const di = cur.i - base.i, dc = Math.max(0, cur.c - base.c), dout = cur.o - base.o, dr = Math.max(0, cur.r - base.r);
          rec.tot = cur;
          if (di <= 0 && dout <= 0) continue;   // a repeated snapshot
          add(state, Date.parse(d.timestamp) || Date.now(), 'codex', 'codex', rec.model || '?', {
            in: Math.max(0, di - dc), cacheRead: dc, out: Math.max(0, dout), reasoning: dr, calls: 1,
          });
          n++;
        }
      }
    }
  }
  return n;
}

// ── AGY, Vibe and pi (runner job files) ──
const num = (s) => Number(String(s ?? '').replace(/,/g, '')) || 0;
const poolOf = (model) => (/argon/i.test(model) ? 'argon' : /^(claude|gpt)/i.test(model) ? 'claude' : 'gemini');
function scanJobs(state) {
  const count = { agy: 0, pi: 0, vibe: 0 };
  let entries = [];
  try { entries = readdirSync(JOBS_DIR).filter(f => f.endsWith('.json')); } catch { return count; }
  for (const f of entries) {
    const id = f.slice(0, -5);
    if (state.jobs[id]) continue;
    const m = readJson(path.join(JOBS_DIR, f));
    if (!m || m.status === 'running' || m.status === 'queued') continue;
    const at = m.endedAt || m.updatedAt || m.startedAt || Date.now();
    state.jobs[id] = at;
    if (!Object.hasOwn(count, m.delegate) || !m.proof) continue;
    const model = /\bmodel=([^\s@\]]+)/.exec(m.proof)?.[1] || m.model || '?';
    const t = /\(in ([\d,]+)\/out ([\d,]+)(?:\/think ([\d,]+))?(?:\/cached ([\d,]+))?\)/.exec(m.proof);
    if (!t) continue;
    const u = { in: num(t[1]), out: num(t[2]), reasoning: num(t[3]), cacheRead: num(t[4]), calls: 1 };
    // only what the gateway itself reported: a list-price figure (costKind 'list') is worked out again in report()
    if (m.delegate === 'vibe') u.in = Math.max(0, u.in - u.cacheRead);
    if (m.delegate !== 'agy') add(state, at, m.delegate, m.delegate, model, { ...u, cost: m.costKind === 'list' ? 0 : +m.cost || 0 });
    else add(state, at, 'agy', poolOf(model), model, u);
    count[m.delegate]++;
  }
  // forget job ids well past the runner's 14-day retention
  const cut = Date.now() - 30 * 86400_000;
  for (const [id, at] of Object.entries(state.jobs)) if (at < cut) delete state.jobs[id];
  return count;
}

// One incremental scan under a lock (another scan in progress → skip, read the state).
export function scan(opts = {}) {
  const unlock = dirLock(STATE + '.scan', { staleMs: 10 * 60_000 });
  if (!unlock) return { skipped: 'another scan is running', state: readState() };
  try {
    const state = readState();
    const t0 = Date.now();
    const counted = { claude: scanClaude(state, opts), codex: scanCodex(state, opts), ...scanJobs(state) };
    // drop file records for files that are gone
    for (const f of Object.keys(state.files)) if (!existsSync(f)) delete state.files[f];
    state.scannedAt = Date.now();
    writeAtomic(STATE, JSON.stringify(state));
    return { counted, ms: Date.now() - t0, state };
  } finally { unlock(); }
}
export const readState = () => readJson(STATE) || emptyState();

// ── report ──
// The state holds whole days: `7d` is today and the six days before it, `24h` starts at yesterday's day.
const sum = (into, b) => { for (const f of FIELDS) into[f] = (into[f] || 0) + (b[f] || 0); return into; };
export function report(state, { since = '7d' } = {}) {
  const p = parsePeriod(since) || parsePeriod('7d');
  const from = p.key === 'all' ? '0000-00-00' : dayOf(p.sinceMs + (p.key.endsWith('d') ? 86400_000 : 0));
  const prices = loadPrices();
  const labels = Object.fromEntries(Object.entries(readJson(path.join(acctPaths.store, 'accounts.json'))?.accounts || {})
    .map(([slot, a]) => [slot, a.alias || a.email || `#${slot}`]));
  const byModel = new Map(), byAccount = new Map(), byWallet = new Map(), byDay = new Map();
  const totals = {};
  const vibe = vibeLabels(), pi = piOn();
  for (const [day, buckets] of Object.entries(state.days || {})) {
    if (day < from) continue;
    for (const [key, b] of Object.entries(buckets)) {
      const [wallet, account, model] = key.split('\t');
      if (wallet === 'pi' && !pi) continue;   // the add-on is off: its past runs are kept, not shown
      // A price (list or the overrides file) wins; a pi / Vibe model without one shows what its gateway billed.
      const usd = costOf(prices.lookup(model), b) ?? (b.cost > 0 ? b.cost : null);
      const withUsd = (m, k, init) => {
        const r = m.get(k) || { ...init, usd: 0, unpriced: 0 };
        sum(r, b);
        if (usd == null) r.unpriced += (b.in || 0) + (b.out || 0); else r.usd += usd;
        m.set(k, r);
      };
      withUsd(byModel, `${wallet}\t${model}`, { wallet, model, priced: usd != null });
      withUsd(byAccount, `${wallet}\t${account}`, { wallet, account, label: wallet === 'claude' ? (account === '?' ? 'unattributed' : labels[account] || `#${account}`) : account });
      withUsd(byWallet, wallet, { wallet });
      withUsd(byDay, day, { day });
      sum(totals, b);
      totals.usd = (totals.usd || 0) + (usd || 0);
      if (usd == null) totals.unpriced = (totals.unpriced || 0) + (b.in || 0) + (b.out || 0);
    }
  }
  const shape = (r) => ({ ...r, input: (r.in || 0) + (r.cacheRead || 0) + (r.cacheWrite || 0) + (r.cacheWrite1h || 0), total: (r.in || 0) + (r.cacheRead || 0) + (r.cacheWrite || 0) + (r.cacheWrite1h || 0) + (r.out || 0) });
  const order = (a, b) => (b.usd - a.usd) || (b.total - a.total);
  const days = Object.keys(state.days || {}).sort();
  return {
    since, from: p.key === 'all' ? (days[0] || null) : from, scannedAt: state.scannedAt || null, trackingSince: state.startedAt || null,
    firstDay: days[0] || null, pricesAt: prices.fetchedAt,
    totals: shape({ usd: 0, unpriced: 0, ...totals }),
    wallets: [...byWallet.values()].map(shape).sort(order),
    accounts: [...byAccount.values()].map(shape).sort(order),
    models: [...byModel.values()].map((m) => shape(m.wallet === 'vibe' ? { ...m, ...vibe(m) } : m)).sort(order),
    days: [...byDay.values()].map(shape).sort((a, b) => a.day.localeCompare(b.day)),
  };
}
