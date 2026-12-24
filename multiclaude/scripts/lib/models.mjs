// multiclaude model catalogs — ONE place that knows what the delegate CLIs can
// run right now, resolved from the live catalogs instead of slugs hardcoded in
// prose (slugs drift: gpt-5.6-* → gpt-6-* → gpt-6.1-*, Gemini 3.8 Flash →
// Gemini 4 Argon, Claude 4.6 → Claude 5.5 — every one of those broke a routing
// table that named versions).
//
//   Codex : ~/.codex/models_cache.json  (slug, description, priority, efforts)
//   AGY   : `agy models`                (id<TAB>Display Name), cached ~1h
//
// Which of them does a job is decided by the rating table (lib/routing.mjs), never here.
// (pi's catalog and bands: addons/pi/models.mjs.)
// Pure Node, cross-platform.
import path from 'node:path';
import os from 'node:os';
import { HOME, run, runAsync, which } from './mc.mjs';
import { cacheDir } from './dirs.mjs';
import { mtimeMs, publish, readJson } from './files.mjs';

export const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// ═══════════════════════════════════════════════════════════ Codex ══
export function codexCatalog() {
  const raw = readJson(path.join(HOME, '.codex', 'models_cache.json'));
  if (!raw) return { ok: false, msg: 'no Codex model catalog yet (run codex once)', models: [] };
  const models = (raw.models || []).filter((m) => m && m.slug).map((m) => ({
    slug: m.slug,
    name: m.display_name || m.slug,
    description: m.description || '',
    priority: typeof m.priority === 'number' ? m.priority : 999,
    visible: m.visibility === 'list',
    deprecated: !!m.upgrade,
    defaultEffort: m.default_reasoning_level || null,
    efforts: (m.supported_reasoning_levels || []).map((x) => (typeof x === 'string' ? x : x && x.effort)).filter(Boolean),
  }));
  return { ok: true, models, clientVersion: raw.client_version || null, fetchedAt: raw.fetched_at || null };
}

// The model list on disk is written by whichever Codex ran last. One from an older version hides newer
// models, so when its version is not the installed one's, `codex debug models` has the CLI write it anew:
// once per pair of versions (`again`: also after a failure). 'fine' | 'repaired' | 'failed' | 'signed-out' (it can only
// fail then, so that is no try).
export async function repairCodexCatalog({ timeout = 15_000, again = false } = {}) {
  const semver = (t) => /\d+\.\d+\.\d+/.exec(t || '')?.[0] ?? null;
  const have = semver((await runAsync('codex', ['--version'], { timeout })).stdout);
  const listed = () => semver(codexCatalog().clientVersion);
  const was = listed();
  if (!have || was === have) return 'fine';
  const marker = path.join(cacheDir(), 'codex-catalog.json'), pair = `${was || 'none'}>${have}`;
  if (!again && readJson(marker)?.failed === pair) return 'failed';
  if (!(await runAsync('codex', ['login', 'status'], { timeout })).ok) return 'signed-out';
  await runAsync('codex', ['debug', 'models'], { timeout });
  const ok = listed() === have;
  publish(marker, JSON.stringify(ok ? { repaired: pair } : { failed: pair }));
  return ok ? 'repaired' : 'failed';
}

const STALE = /previous generation|older|legacy|deprecated/i;
// Today's models a person can pick: not hidden, not replaced, not an older generation.
export const codexCurrent = (cat) => (cat?.models || []).filter((m) => m.visible && !m.deprecated && !STALE.test(m.description));

export function isCodexModel(cat, slug) {
  return !!(cat && cat.ok && cat.models.some((m) => m.slug === slug));
}

// ═════════════════════════════════════════════════════════════ AGY ══
// `agy models` prints a "Fetching available models..." line, then `id<TAB>name`
// rows. Only the bare id may go to `agy --model`; a display name or a whole row
// makes agy print its picker and exit 0 without running the prompt.
// Why the last `agyModels()` call came back empty: the CLI's own first line, and whether it says
// "not signed in". null after a call that listed models.
let agyFail = null;
const AGY_SIGNED_OUT = /\bsign(?:ed)?[ -]?in\b|\blog(?:ged)?[ -]?in\b|authenticat|unauthori[sz]ed/i;
export const agyModelsFailure = () => agyFail;
// One line for whoever reads the refusal: what is wrong and who can fix it.
export const agyDownText = (fail = agyFail) => (fail && fail.auth
  ? `AGY is not signed in (\`agy models\`: ${fail.text}) — the person signs in by running \`agy\` in a terminal; until then AGY is unavailable, route the job to another delegate`
  : `\`agy models\` returned nothing${fail ? ` (${fail.text})` : ''} — AGY is offline or not set up; treat it as unavailable`);
// A CLI's model list, asked at most once an hour.
export function cachedList(name, { cache, ttlSec }, read) {
  const f = path.join(cacheDir(), name);
  if (cache && Date.now() - mtimeMs(f) <= ttlSec * 1000) {
    const rows = readJson(f);
    if (Array.isArray(rows) && rows.length) return rows;
  }
  const rows = read();
  if (rows.length) publish(f, JSON.stringify(rows));
  return rows;
}
export function agyModels({ cache = true, ttlSec = 3600, timeout = 30_000 } = {}) {
  agyFail = null;
  const rows = cachedList(AGY_LIST, { cache, ttlSec }, () => askAgy(timeout));
  if (agyFail?.auth) publish(path.join(cacheDir(), AGY_LIST), JSON.stringify({ signedOut: Date.now() }));   // the kept list is no offer any more
  return rows;
}
const AGY_LIST = 'agy-models.json';
// Said so in the last 10 minutes: not asked again before every job.
export const agySignedOut = () => Date.now() - (readJson(path.join(cacheDir(), AGY_LIST))?.signedOut ?? 0) < 600_000;
function askAgy(timeout) {
  const r = run('agy', ['models'], { timeout });
  if (!r.ok || !r.stdout.trim()) {
    agyFail = agyRefusal(r);
    return [];
  }
  return r.stdout.split('\n')
    .map((ln) => ln.split('\t'))
    .filter((parts) => parts.length >= 2 && parts[0].trim() && parts[1].trim())
    .map(([id, name]) => ({ id: id.trim(), name: name.trim() }));
}
// Why `agy models` listed nothing: the CLI's own first line, and whether it is about signing in.
export function agyRefusal(r) {
  const line = (r.stderr || r.stdout || '').split('\n').map((l) => l.trim()).find(Boolean) || (r.code == null ? 'no answer from the CLI' : `exit ${r.code}`);
  return { text: line.slice(0, 200), auth: AGY_SIGNED_OUT.test(line) };
}

// gemini-4-argon-medium → {vendor gemini, kind argon, version [4], effort medium}
// gemini-3.8-flash-high → {gemini, flash, [3,8], high}
// claude-opus-5-5-low   → {claude, opus, [5,5], low}
// claude-sonnet-4-6     → {claude, sonnet, [4,6], null}   (older, effort-less ids)
function parseAgyId(id) {
  let effort = null, family = id;
  const em = /-(low|medium|high|xhigh|max|ultra)$/.exec(id);
  if (em) { effort = em[1]; family = id.slice(0, -em[0].length); }
  let vendor = 'other', kind = family, version = [], m;
  if ((m = /^gemini-(\d+(?:\.\d+)?)-(.+)$/.exec(family))) { vendor = 'gemini'; version = m[1].split('.').map(Number); kind = m[2]; }
  else if ((m = /^claude-(opus|sonnet|haiku)-(.+)$/.exec(family))) { vendor = 'claude'; kind = m[1]; version = (m[2].match(/\d+/g) || []).map(Number); family = family.replace(/-thinking$/, ''); }
  else if (/^gpt/.test(family)) { vendor = 'gpt'; }
  return { id, family, effort, vendor, kind, version };
}
function cmpVerDesc(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (b[i] || 0) - (a[i] || 0); if (d) return d; }
  return 0;
}
function agyFamilies(rows) {
  const fam = new Map();
  for (const r of rows || []) {
    const p = parseAgyId(typeof r === 'string' ? r : r.id);
    p.name = typeof r === 'string' ? r : r.name;
    if (!fam.has(p.family)) fam.set(p.family, { family: p.family, vendor: p.vendor, kind: p.kind, version: p.version, variants: [] });
    fam.get(p.family).variants.push(p);
  }
  return [...fam.values()];
}
// Today's AGY models, one per family: { id, ids: { effort: id }, efforts, pool, stem }. The newest Gemini generation
// and the newest version of each Claude kind; the orchestrator entries are no single model.
export function agyCurrent(rows) {
  const fams = agyFamilies(rows).filter((f) => ['gemini', 'claude'].includes(f.vendor));
  const top = (list) => list.map((f) => f.version).sort(cmpVerDesc)[0];
  return fams.filter((f) => cmpVerDesc(f.version, top(fams.filter((x) => x.vendor === f.vendor && (f.vendor === 'gemini' || x.kind === f.kind)))) === 0)
    .map((f) => ({ id: f.family, ids: Object.fromEntries(f.variants.map((v) => [v.effort, v.id])), efforts: f.variants.map((v) => v.effort).filter(Boolean),
      pool: f.vendor === 'claude' ? 'claude' : /argon/i.test(f.kind) ? 'argon' : 'gemini', stem: `${f.vendor}-${f.kind}` }));
}
// Exact id, or a family prefix (agy accepts `--model gemini-4-argon --effort high`).
export function isAgyModel(rows, id) {
  if (!rows || !rows.length) return null;   // unknown — catalog unavailable
  if (rows.some((r) => r.id === id)) return true;
  return agyFamilies(rows).some((f) => f.family === id);
}
