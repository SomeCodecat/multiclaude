// Which provider and model gets a job. Pure: the caller brings the live models, how full the wallets are,
// the recent runs and the grades (scripts/routing.mjs does). The table is data/models.json.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './files.mjs';
import { percent, untilUtc } from './format.mjs';

export const WORK = ['feature', 'hard', 'review', 'research', 'small', 'ui'];
export const PROVIDERS = ['codex', 'agy', 'vibe'];
export const PROVIDER_NAME = { codex: 'Codex', agy: 'AGY', vibe: 'Vibe' };
const DAY = 86_400_000, HOUR = 3_600_000;
const FULL = 90;             // % used: nothing more unless named
const AIM = 80;              // % used to arrive at by the reset: the rest is for jobs asked for by name
const AHEAD = 10;            // points ahead of its pace: saving
const VALUE_GAP = 4;         // a cheaper model this close is taken instead
const STUDY = 5;             // the study counts as this many own grades
const POINTS = { pass: 100, rework: 50, fail: 0 };
const NOT_THE_MODEL = ['infra', 'env'];
const REGULAR = ['low', 'medium', 'high', 'xhigh'];
const FROM_GRADE = { feature: 'feature', bugfix: 'feature', refactor: 'feature', tests: 'feature', review: 'review', research: 'research', docs: 'small' };

const TABLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../data/models.json');
let table;
export const modelTable = () => (table ??= readJson(TABLE) || { asOf: '', kinds: {}, models: [] });

export const kindOfJob = (job) => (WORK.includes(job?.work) ? job.work : FROM_GRADE[job?.kind] || null);

// "mistral-flash-5", "gemini-4-neon", "gpt-6.3-astra" → the name without its version.
const stemOf = (id) => id.split('-').filter((t) => !/^v?\d+(\.\d+)*$/.test(t)).join('-');
const numbers = (id) => (id.match(/\d+/g) || []).map(Number);
const newer = (a, b) => { const x = numbers(a.id), y = numbers(b.id); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); return 0; };
export const entryOf = (id) => modelTable().models.find((e) => new RegExp(e.match).test(id)) || null;
const base = (id) => String(id || '').replace(/-(low|medium|high|xhigh|max|ultra)$/, '');
const same = (model, id) => { const e = entryOf(model.id); return e ? new RegExp(e.match).test(id) : base(id) === base(model.id); };

// The last grade of each job of a kind that says something about the model, newest first.
function gradesOf(kind, grades, now, days) {
  const last = new Map();
  for (const g of grades) {
    const at = Date.parse(g.ts);
    if (!(g.grade in POINTS) || kindOfJob(g) !== kind || now - at > days * DAY) continue;
    const had = last.get(g.job);
    if (!had || at >= had.at) last.set(g.job, { ...g, at });
  }
  return [...last.values()].filter((g) => !NOT_THE_MODEL.includes(g.cause)).sort((a, b) => b.at - a.at);
}

export function ratingOf(model, kind, grades, now = Date.now()) {
  const entry = entryOf(model.id);
  const before = modelTable().models.filter((e) => stemOf(e.id) === stemOf(model.stem || base(model.id)) && e.ratings?.[kind] != null).sort(newer)[0];
  const study = entry?.ratings?.[kind] ?? before?.ratings[kind] ?? 60;
  const mine = gradesOf(kind, grades, now, 90).filter((g) => same(model, g.model));
  return {
    rating: (STUDY * study + mine.reduce((n, g) => n + POINTS[g.grade], 0)) / (STUDY + mine.length),
    study, own: mine.length, passed: mine.filter((g) => g.grade === 'pass').length, unrated: entry?.ratings?.[kind] == null,
    guess: !mine.length && entry?.ratings?.[kind] == null && !before,
  };
}

// A wallet: its windows [{ used: %, reset: ms | null, len: ms }], from the facts of usage-snapshot.mjs --json.
export function walletsOf(facts, now = Date.now()) {
  const out = {}, win = (used, reset, len) => (used == null ? null : { used, reset: reset ?? null, len });
  const LEN = { '5h': 5 * HOUR, wk: 7 * DAY, mo: 30 * DAY };
  const put = (pool, w, empty, until) => {
    const list = w.filter(Boolean);
    if (empty) list.push({ used: 100, reset: until ?? null, len: DAY });
    if (list.length) out[pool] = list;
  };
  const c = facts?.codex, v = facts?.vibe;
  if (c) put('codex', (c.windows || []).map((w) => win(w.pct, w.reset, LEN[w.label] || 7 * DAY)), c.exhausted, c.until);
  for (const [pool, p] of Object.entries(facts?.agy || {})) put(pool, [win(p.fiveHour, p.fiveHourReset, LEN['5h']), win(p.weekly, p.weeklyReset, LEN.wk)], p.exhausted, p.until);
  if (v) put('vibe', [win(v.pct, v.reset, LEN.mo)], v.exhausted, v.reset);
  for (const list of Object.values(out)) for (const w of list) if (w.reset != null && w.reset <= now) Object.assign(w, { used: 0, reset: null });
  return out;
}
const timeLeft = (w, now) => (w.reset == null ? 1 : Math.min(1, Math.max(0.01, (w.reset - now) / w.len)));
// 0–1: what is left up to AIM against the time until the reset, in the tightest window. 0.5 = exactly on pace
// (an unknown wallet counts as that), 1 = 1.4 times what is needed or more. Squared, so load moves away early.
export function room(wallet, now = Date.now()) {
  if (!wallet?.length) return { room: 0.5, known: false };
  return { room: Math.max(0, Math.min(...wallet.map((w) => Math.min(1, (Math.max(0, AIM - w.used) / AIM / timeLeft(w, now)) ** 2 / 2)))), known: true };
}
// Judged by the longest window: a burst in the 5-hour one is over in hours and already counts in `room`.
export function saving(wallet, now = Date.now()) {
  const long = (wallet || []).filter((w) => w.reset != null).sort((a, b) => b.len - a.len)[0];
  return !!long && long.used - 100 * (1 - timeLeft(long, now)) > AHEAD;
}
const fullest = (wallet) => (wallet || []).filter((w) => w.used >= FULL).sort((a, b) => (b.reset ?? Infinity) - (a.reset ?? Infinity))[0];

function effortFor(kind, efforts = []) {
  const have = REGULAR.filter((e) => efforts.includes(e));
  if (!have.length) return null;
  const upTo = REGULAR.indexOf(kind === 'small' ? 'medium' : kind === 'hard' ? 'xhigh' : 'high');
  return have.filter((e) => REGULAR.indexOf(e) <= upTo).at(-1) ?? have[0];
}

// The provider's model for a kind of work: the best rated; one from the same wallet with better value and at
// most 4 points behind saves that wallet, except for hard work. (Another wallet's model would save nothing.)
// A model nobody has rated yet comes after every rated one: name it to try it.
function modelFor(kind, models, grades, now) {
  const rated = models.map((m) => ({ m, ...ratingOf(m, kind, grades, now), value: entryOf(m.id)?.ratings?.value ?? 0 }))
    .sort((a, b) => a.guess - b.guess || b.rating - a.rating || b.value - a.value);
  const top = rated[0];
  if (kind === 'hard') return top;
  return rated.filter((r) => r.m.pool === top.m.pool && r.guess === top.guess && top.rating - r.rating <= VALUE_GAP).sort((a, b) => b.value - a.value || b.rating - a.rating)[0];
}

// After 3 fails in a provider's last 5 graded jobs of a kind, its models whose own newest grade is a fail are out of
// that kind; one that did its work, or has no grade yet, goes on. 14 days later all get a try again.
function failing(kind, provider, models, grades, now) {
  const last = gradesOf(kind, grades, now, 90).filter((g) => g.delegate === provider);
  const fails = last.slice(0, 5).filter((g) => g.grade === 'fail');
  if (fails.length < 3 || now - last[0].at > 14 * DAY) return { fit: models };
  return { fit: models.filter((m) => last.find((g) => same(m, g.model))?.grade !== 'fail'), why: `${fails.length} of its last ${Math.min(5, last.length)} ${kind} jobs failed` };
}

/**
 * models: [{ provider, id, ids?: { effort: id }, efforts, pool, stem }] · wallets: walletsOf() · runs / grades: log rows
 * down: { provider: why it cannot run } · exclude: { provider: why it must not do this job }
 * → { order: [{ provider, pool, model, name, effort, rating, own, passed, why }], left: [{ provider, why }] }, order[0] = the choice, then who takes over.
 */
export function choose({ kind, models, wallets = {}, runs = [], grades = [], down = {}, exclude = {}, sensitive = false, edit = false, now = Date.now() }) {
  const left = [], play = [];
  for (const provider of PROVIDERS) {
    const out = (why) => left.push({ provider, why });
    const all = models.filter((m) => m.provider === provider);
    if (down[provider]) { out(down[provider]); continue; }
    if (exclude[provider]) { out(exclude[provider]); continue; }
    if (provider === 'vibe' && sensitive && edit) { out('its edit runs have no sandbox, and this work is sensitive'); continue; }
    if (!all.length) { out('lists no model'); continue; }
    const open = all.filter((m) => !fullest(wallets[m.pool]));
    if (!open.length) {
      const w = fullest(wallets[all[0].pool]);
      out(`${percent(w.used)} used${untilUtc(w.reset)}`); continue;
    }
    const { fit, why } = failing(kind, provider, open, grades, now);
    if (!fit.length) { out(why); continue; }
    const pick = modelFor(kind, fit, grades, now);
    const r = room(wallets[pick.m.pool], now);
    const done = runs.filter((x) => x.auto && x.delegate === provider && x.work === kind && now - Date.parse(x.ts) <= 7 * DAY).length;
    play.push({ provider, pick, known: r.known, ahead: saving(wallets[pick.m.pool], now), turn: (done + 0.5) / (Math.max(0.05, r.room) * Math.max(5, pick.rating - 40)) });
  }
  const best = Math.max(...play.map((p) => p.pick.rating));
  for (const p of play) p.saves = p.ahead && p.pick.rating < best;
  const byRating = (a, b) => a.saves - b.saves || b.pick.rating - a.pick.rating;
  const first = [...play].sort((a, b) => a.saves - b.saves || a.turn - b.turn || byRating(a, b))[0];
  const order = [first, ...play.filter((p) => p !== first).sort(byRating)].filter(Boolean).map((p) => {
    const effort = effortFor(kind, p.pick.m.efforts), { rating, own, unrated } = p.pick;
    const why = [`${Math.round(rating)} of 100 for ${kind}${own ? `, ${own} own grade${own > 1 ? 's' : ''}` : ''}${unrated ? ', not rated yet' : ''}`,
      p === first && rating < best ? 'its turn' : '', p.saves ? 'saving its quota, last way out' : '', p.known ? '' : 'quota unknown'].filter(Boolean).join(' · ');
    return { provider: p.provider, pool: p.pick.m.pool, model: p.pick.m.ids?.[effort] || p.pick.m.id, name: entryOf(p.pick.m.id)?.name || p.pick.m.id, effort, rating: Math.round(rating), own, passed: p.pick.passed, why };
  });
  return { order, left };
}
