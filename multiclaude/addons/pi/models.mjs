// What pi can run: its catalog, its bands (lo / med / hi off the default model) and the extensions a
// runner run leaves out.
import { readFileSync, statSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { HOME, run, which } from '../../scripts/lib/mc.mjs';
import { readJson } from '../../scripts/lib/files.mjs';
import { cachedList } from '../../scripts/lib/models.mjs';

// `pi --list-models` prints a header row then `provider  model  context  max-out
// thinking  images` (space-aligned). Only the models pi can reach are listed
// (its provider extensions must be loaded — `--no-extensions` empties the list).
// The model goes to `pi --model provider/id`.
export function piModels({ cache = true, ttlSec = 3600 } = {}) {
  return cachedList('pi-models.json', { cache, ttlSec }, () => {
    const r = run('pi', ['--list-models'], { timeout: 30000 });
    return r.ok ? parsePiModels(r.stdout) : [];
  });
}
function parsePiModels(text) {
  return String(text).split('\n').map((l) => l.trim().split(/\s+/))
    .filter((c) => c.length >= 2 && c[0] !== 'provider' && /^[\w.-]+$/.test(c[0]) && /^[\w.:-]+$/.test(c[1]))
    .map(([provider, id, context, maxOut, thinking]) => ({ provider, id, context: context || null, maxOut: maxOut || null, thinking: thinking === 'yes' }));
}
// pi's own default (~/.pi/agent/settings.json defaultProvider / defaultModel).
function piDefault() {
  const s = readJson(path.join(process.env.PI_CODING_AGENT_DIR || path.join(HOME, '.pi', 'agent'), 'settings.json'));
  return s?.defaultModel ? { provider: s.defaultProvider || null, id: s.defaultModel } : null;
}
// ── Extensions a runner pi run leaves out ──
// Nothing by default: the user lists pi packages in pi.json `exclude` (piconfig.mjs) or
// MULTICLAUDE_PI_EXCLUDE — e.g. a context-compression extension a short single-shot run is better
// off without. pi has no per-package switch, so a drop is `-ne` (no extension discovery) and every
// other extension named again with `-e`: the settings' packages from their installed folders, the
// settings' `extensions` entries, the agent dir's `extensions/` and pi's built-ins (minus
// `-builtin:` ones). Never `-e npm:<pkg>`: pi installs the package again on every run. Anything it
// cannot name again exactly — a package that is not installed where pi puts it, an object entry
// with filters, a git package — and the run keeps every extension and says why.
const piAgentDir = (env) => env.PI_CODING_AGENT_DIR || path.join(HOME, '.pi', 'agent');
// `npm:@scope/name@1.2` → `@scope/name`; git / url / local → the last path part without .git or ref.
function piPackageName(source) {
  const s = String(source || '');
  if (s.startsWith('npm:')) { const m = s.slice(4).match(/^(@[^/]+\/[^@]+|[^@]+)/); return m ? m[1] : s.slice(4); }
  const last = s.replace(/[#@][^/]*$/, '').replace(/\/+$/, '').split(/[/:]/).pop() || s;
  return last.replace(/\.git$/, '');
}
// pi's built-in extension names, from the installed pi's own list; a fixed list when it is not found.
const PI_BUILTINS = ['llama.cpp', 'codemode', 'tool-search', 'mcp'];
function piBuiltins(env = process.env) {
  const cands = [];
  try {
    const dir = path.join(piAgentDir(env), 'install');
    const v = readFileSync(path.join(dir, 'current-version'), 'utf8').trim();
    if (v) cands.push(path.join(dir, 'releases', v, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'extensions', 'index.js'));
  } catch {}
  try {
    let d = path.dirname(realpathSync(which('pi') || ''));
    for (let i = 0; i < 4 && d !== path.dirname(d); i++, d = path.dirname(d)) {
      cands.push(path.join(d, 'dist', 'extensions', 'index.js'), path.join(d, 'extensions', 'index.js'));
    }
  } catch {}
  for (const c of cands) {
    try {
      const names = [...readFileSync(c, 'utf8').matchAll(/name:\s*"([^"]+)"[^}]*builtin:\s*true/g)].map((m) => m[1]);
      if (names.length) return names;
    } catch {}
  }
  return PI_BUILTINS;
}
// → { args, dropped, reason }: `args` to add to the pi command (empty: nothing to drop, or it cannot
// be done exactly — `reason` says why).
export function piExtensionArgs(exclude = [], env = process.env) {
  const ex = exclude;
  if (!ex.length) return { args: [], dropped: [], reason: null };
  const agent = piAgentDir(env);
  let st;
  try { st = JSON.parse(readFileSync(path.join(agent, 'settings.json'), 'utf8')); } catch { return { args: [], dropped: [], reason: null }; }
  const pkgs = Array.isArray(st.packages) ? st.packages : [];
  const dropped = pkgs.filter((p) => ex.includes(piPackageName(typeof p === 'string' ? p : p && p.source)));
  if (!dropped.length) return { args: [], dropped: [], reason: null };
  const names = dropped.map((p) => piPackageName(typeof p === 'string' ? p : p.source));
  const args = ['-ne'];
  for (const p of pkgs) {
    if (dropped.includes(p)) continue;
    if (typeof p !== 'string') return { args: [], dropped: [], reason: `package entry with filters (${piPackageName(p && p.source)})` };
    let dir = null;
    if (p.startsWith('npm:')) dir = path.join(agent, 'npm', 'node_modules', piPackageName(p));
    else if (!/^(git:|https?:|ssh:)/.test(p)) dir = path.resolve(agent, p.replace(/^~(?=\/|$)/, HOME));
    if (!dir || !existsSync(dir)) return { args: [], dropped: [], reason: `package ${piPackageName(p)} not found where pi installs it` };
    args.push('-e', dir);
  }
  const off = new Set();
  for (const e of Array.isArray(st.extensions) ? st.extensions : []) {
    const m = String(e).match(/^([+-]?)builtin:(.+)$/);
    if (m) { if (m[1] === '-') off.add(m[2]); continue; }
    const p = path.resolve(agent, String(e).replace(/^~(?=\/|$)/, HOME));
    if (existsSync(p)) args.push('-e', p);
  }
  // The agent dir's own extensions: a .ts / .js file, or a folder with an index.ts / index.js.
  const extDir = path.join(agent, 'extensions');
  try {
    for (const n of readdirSync(extDir).sort()) {
      const p = path.join(extDir, n);
      let isDir = false; try { isDir = statSync(p).isDirectory(); } catch {}
      if (isDir ? ['index.ts', 'index.js'].some((i) => existsSync(path.join(p, i))) : /\.(ts|js|mjs)$/.test(n)) args.push('-e', p);
    }
  } catch {}
  for (const b of piBuiltins(env)) if (!off.has(b)) args.push('-e', `builtin:${b}`);
  return { args, dropped: names, reason: null };
}
// `id` or `provider/id` → the catalog row, or false (unknown) / null (no catalog).
export function findPiModel(rows, id) {
  if (!rows || !rows.length) return null;
  const [p, m] = id.includes('/') ? id.split(/\/(.*)/s) : [null, id];
  return rows.find((r) => r.id === m && (!p || r.provider === p)) || false;
}
const PI_EFFORT = /-(none|minimal|low|medium|high|xhigh|max)$/;
// The effort of a pi run is either part of the model id (`…-low`, `…-xhigh`: one id per effort) or set
// per run with `pi --thinking <level>`. A model takes it per run when pi lists it as a thinking model
// and its id names no effort; the bands of such a model are that one id at three levels. pi clamps a
// level the model does not have to the nearest one it has.
export const PI_THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const PI_BAND_EFFORT = { lo: 'low', med: 'medium', hi: 'xhigh' };
export const piTakesEffort = (row) => !!row && !!row.thinking && !PI_EFFORT.test(row.id);
// A runner effort name (also Codex's `ultra`, a gateway's `none`) → the pi level, or null.
export function piThinking(effort) {
  const e = String(effort || '').toLowerCase();
  return e === 'none' ? 'off' : e === 'ultra' ? 'max' : PI_THINKING.includes(e) ? e : null;
}
export function resolvePiBands(rows, def = piDefault()) {
  const out = { ok: false, lo: null, med: null, hi: null, def: null, family: null, efforts: null };
  if (!rows || !rows.length) return out;
  const anchor = (def && rows.find((r) => r.id === def.id && (!def.provider || r.provider === def.provider))) || rows[0];
  const family = anchor.id.replace(PI_EFFORT, '');
  const vs = rows.filter((r) => r.provider === anchor.provider && r.id.replace(PI_EFFORT, '') === family);
  const by = (...effs) => { for (const e of effs) { const v = vs.find((r) => (PI_EFFORT.exec(r.id) || [])[1] === e); if (v) return v.id; } return null; };
  const flat = vs.length === 1 || !vs.some((r) => PI_EFFORT.test(r.id));
  out.ok = true; out.family = `${anchor.provider}/${family}`; out.def = anchor.id;
  out.lo = flat ? anchor.id : by('low', 'none', 'minimal', 'medium') || anchor.id;
  out.med = flat ? anchor.id : by('medium', 'low', 'high') || anchor.id;
  out.hi = flat ? anchor.id : by('xhigh', 'high', 'max', 'medium') || anchor.id;
  out.efforts = flat && piTakesEffort(anchor) ? { ...PI_BAND_EFFORT } : null;   // one id: the band is the level
  out.others = rows.filter((r) => !vs.includes(r)).map((r) => `${r.provider}/${r.id}`);
  return out;
}
