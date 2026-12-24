// multiclaude model catalogs — ONE place that knows what the delegate CLIs can
// run right now, resolved from the live catalogs instead of slugs hardcoded in
// prose (slugs drift: gpt-5.6-* → gpt-6-* → gpt-6.1-*, Gemini 3.8 Flash →
// Gemini 4 Argon, Claude 4.6 → Claude 5.5 — every one of those broke a routing
// table that named versions).
//
//   Codex : ~/.codex/models_cache.json  (slug, description, priority, efforts)
//   AGY   : `agy models`                (id<TAB>Display Name), cached ~1h
//
// Bands (what the orchestrate skill routes by) are resolved from ROLE, not name:
//   codex:mech  "fast / affordable / easier"   @ medium   boilerplate, renames
//   codex:std   "workhorse"                    @ high     everyday implementation
//   codex:hard  "frontier / most demanding"    @ xhigh    hard refactors, tricky bugs
//   codex:max   = hard model at its top effort            escalation only
//   agy:gemmed/gemhi/gemlo   the everyday Gemini family @ medium/high/low: the newest *Flash*
//                            family, else the newest generation's first family (Gemini 4: no Flash)
//   agy:gemtop               another family of the newest generation that goes higher, @ high
//                            (none when the everyday family is already it); the rest: gem-alt.
//                            Argon has its OWN quota bucket on paid plans.
//   agy:prohi                newest Gemini Pro family @ high (none today)
//   agy:sonnet / agy:opus    newest Claude Sonnet / Opus @ high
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
// once per pair of versions (`again`: also after a failure). 'fine' | 'repaired' | 'failed'.
export async function repairCodexCatalog({ timeout = 15_000, again = false } = {}) {
  const semver = (t) => /\d+\.\d+\.\d+/.exec(t || '')?.[0] ?? null;
  const have = semver((await runAsync('codex', ['--version'], { timeout })).stdout);
  const listed = () => semver(codexCatalog().clientVersion);
  const was = listed();
  if (!have || was === have) return 'fine';
  const marker = path.join(cacheDir(), 'codex-catalog.json'), pair = `${was || 'none'}>${have}`;
  if (!again && readJson(marker)?.failed === pair) return 'failed';
  await runAsync('codex', ['debug', 'models'], { timeout });
  const ok = listed() === have;
  publish(marker, JSON.stringify(ok ? { repaired: pair } : { failed: pair }));
  return ok ? 'repaired' : 'failed';
}

function codexGen(slug) { const m = /^gpt-(\d+(?:\.\d+)?)/.exec(slug); return m ? parseFloat(m[1]) : 0; }
const ROLES = [
  ['hard', /frontier|most demanding|most capable|smartest|deepest/i],
  ['std', /workhorse/i],
  ['mech', /\bfast\b|affordable|easier|efficient|cheap|light/i],
];
const STALE = /previous generation|older|legacy|deprecated/i;
// Role is read off the server's own description — "Latest workhorse model",
// "Frontier intelligence for the most demanding work", "Fast and affordable
// model for easier tasks" — so a renamed generation lands in the right band
// without a doc edit. `priority` is the picker's LIST ORDER (default first),
// NOT a capability rank: today's catalog lists the workhorse (priority 1) above
// the frontier model (priority 2), which is why the band logic reads roles.
function codexRole(m) {
  if (STALE.test(m.description)) return 'stale';
  for (const [r, re] of ROLES) if (re.test(m.description)) return r;
  return null;
}
function clampEffort(m, want) {
  const have = (m.efforts || []).filter((e) => EFFORT_ORDER.includes(e)).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  if (!have.length) return want;
  if (have.includes(want)) return want;
  const wi = EFFORT_ORDER.indexOf(want);
  const below = have.filter((e) => EFFORT_ORDER.indexOf(e) < wi);
  return below.length ? below[below.length - 1] : have[0];
}
function topEffort(m) {
  const have = (m.efforts || []).filter((e) => EFFORT_ORDER.includes(e)).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  return have.length ? have[have.length - 1] : (m.defaultEffort || 'high');
}

// Today's models a person can pick: not hidden, not replaced, not an older generation.
export const codexCurrent = (cat) => (cat?.models || []).filter((m) => m.visible && !m.deprecated && codexRole(m) !== 'stale');

export function resolveCodexBands(cat) {
  if (!cat || !cat.ok || !cat.models.length) return { ok: false, msg: (cat && cat.msg) || 'empty Codex catalog' };
  const cands = cat.models.filter((m) => m.visible && !m.deprecated);
  let live = cands.filter((m) => codexRole(m) !== 'stale');
  if (!live.length) live = cands;                 // only "older generation" models left: better than nothing
  if (!live.length) return { ok: false, msg: 'Codex catalog lists no usable (visible, non-deprecated) model' };
  const byPri = (a, b) => a.priority - b.priority;
  const newest = (list) => list.slice().sort((a, b) => (codexGen(b.slug) - codexGen(a.slug)) || byPri(a, b))[0] || null;
  const ofRole = (r) => newest(live.filter((m) => codexRole(m) === r));
  let hard = ofRole('hard'), std = ofRole('std'), mech = ofRole('mech');
  const sorted = live.slice().sort(byPri);
  if (!hard) hard = sorted[0] || null;
  if (!std) std = sorted.find((m) => m !== hard) || hard;
  if (!mech) mech = sorted.slice().reverse().find((m) => m !== hard && m !== std) || std;
  const hardFallback = sorted.find((m) => m !== hard && codexRole(m) !== 'mech') || std;
  const band = (m, eff) => (m ? { model: m.slug, effort: clampEffort(m, eff), name: m.name, why: m.description } : null);
  return {
    ok: true,
    mech: band(mech, 'medium'),
    std: band(std, 'high'),
    hard: band(hard, 'xhigh'),
    max: hard ? { model: hard.slug, effort: topEffort(hard), name: hard.name, why: hard.description } : null,
    hardFallback: band(hardFallback, 'xhigh'),
    unbanded: live.filter((m) => m !== hard && m !== std && m !== mech).map((m) => ({ slug: m.slug, priority: m.priority, why: m.description })),
    stale: cands.filter((m) => codexRole(m) === 'stale').map((m) => m.slug),
    clientVersion: cat.clientVersion,
  };
}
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
export function agyModels({ cache = true, ttlSec = 3600 } = {}) {
  agyFail = null;
  return cachedList('agy-models.json', { cache, ttlSec }, askAgy);
}
function askAgy() {
  const r = run('agy', ['models'], { timeout: 30000 });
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
export function resolveAgyTiers(rows) {
  const fams = agyFamilies(rows);
  const newest = (pred) => fams.filter(pred).sort((a, b) => cmpVerDesc(a.version, b.version))[0] || null;
  const pick = (f, eff) => {
    if (!f) return null;
    const v = f.variants.find((x) => x.effort === eff) || f.variants.find((x) => !x.effort)
      || f.variants.find((x) => x.effort === 'medium') || f.variants[0];
    return v ? { id: v.id, name: v.name || v.id } : null;
  };
  const gemAny = newest((f) => f.vendor === 'gemini');
  const realFlash = newest((f) => f.vendor === 'gemini' && /flash/i.test(f.kind));
  // The everyday family (gem-hi / gem-med / gem-lo): Flash while the catalog has one, else the newest
  // generation's first family in catalog order (Gemini 4 came without a Flash).
  const flash = realFlash || gemAny;
  // A Gemini generation can bring several families at once (Gemini 4: Argon, Hydrogen, Neon …), and the
  // catalog says nothing about which is the stronger one. gem-top is the one that goes highest (an
  // `xhigh` variant beats a family that stops at `high`), ties in catalog order; the others of that
  // generation are gem-alt, each with its own ids — one may draw on a quota bucket of its own.
  // gem-top is always another family than the everyday one, at `high`: when the everyday family is of
  // the newest generation itself, only a family that goes higher than it is gem-top, else there is none
  // and its own top effort id is `gemhiTop`.
  const ceiling = (f) => Math.max(...f.variants.map((v) => EFFORT_ORDER.indexOf(v.effort || 'medium')));
  const others = gemAny
    ? fams.filter((f) => f.vendor === 'gemini' && f !== flash && !/flash/i.test(f.kind) && cmpVerDesc(f.version, gemAny.version) === 0)
      .map((f, i) => ({ f, i })).sort((x, y) => ceiling(y.f) - ceiling(x.f) || x.i - y.i).map((x) => x.f)
    : [];
  const top = realFlash ? (gemAny !== realFlash ? others[0] || null : null)
    : (others[0] && ceiling(others[0]) > ceiling(flash) ? others[0] : null);
  const alts = realFlash ? (gemAny !== realFlash ? others.slice(1) : []) : others.filter((f) => f !== top);
  const pro = newest((f) => f.vendor === 'gemini' && /pro/i.test(f.kind));
  const opus = newest((f) => f.vendor === 'claude' && f.kind === 'opus');
  const sonnet = newest((f) => f.vendor === 'claude' && f.kind === 'sonnet');
  const t = {
    opus: pick(opus, 'high'), sonnet: pick(sonnet, 'high'),
    gemhi: pick(flash, 'high'), gemmed: pick(flash, 'medium'), gemlo: pick(flash, 'low'),
    gemtop: top ? pick(top, 'high') : null,
    prohi: pick(pro, 'high'),
  };
  const out = { ok: fams.length > 0, names: {}, families: fams.map((f) => ({ family: f.family, vendor: f.vendor, ids: f.variants.map((v) => v.id) })) };
  for (const [k, v] of Object.entries(t)) { out[k] = v ? v.id : null; if (v) out.names[k] = v.name; }
  const efforts = (f) => f.variants.map((x) => x.effort).filter(Boolean)
    .sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
  out.gemalt = alts.map((f) => {
    const v = pick(f, 'high');
    return { id: v.id, name: v.name, family: f.family, efforts: efforts(f) };
  });
  out.gemtopEfforts = top ? efforts(top) : [];
  // The everyday family's own id above `high` (Neon's xhigh), when no other family is gem-top.
  const hiTop = !top && flash ? flash.variants.find((v) => EFFORT_ORDER.indexOf(v.effort || 'medium') === ceiling(flash)) : null;
  out.gemhiTop = hiTop && EFFORT_ORDER.indexOf(hiTop.effort || 'medium') > EFFORT_ORDER.indexOf('high') && hiTop.id !== out.gemhi ? hiTop.id : null;
  out.flash = !!realFlash;
  return out;
}
// Exact id, or a family prefix (agy accepts `--model gemini-4-argon --effort high`).
export function isAgyModel(rows, id) {
  if (!rows || !rows.length) return null;   // unknown — catalog unavailable
  if (rows.some((r) => r.id === id)) return true;
  return agyFamilies(rows).some((f) => f.family === id);
}
