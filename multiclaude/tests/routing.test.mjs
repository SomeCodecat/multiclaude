// The automatic choice of provider and model: data/models.json + lib/routing.mjs. No CLI, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORK, choose, kindOfJob, modelTable, ratingOf, room, saving } from '../scripts/lib/routing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DAY = 86_400_000, NOW = Date.parse('2026-12-24T12:00:00Z');
const table = modelTable();
const m = (provider, id, efforts, extra = {}) => ({ provider, id, efforts, pool: provider, ...extra });
const agy = (base, efforts, pool, stem) => ({ provider: 'agy', id: base, ids: Object.fromEntries(efforts.map((e) => [e, `${base}-${e}`])), efforts, pool, stem });
const X = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
// the catalogs of 2026-12-24
const LIVE = [
  m('codex', 'gpt-6.3-astra', X, { stem: 'gpt-astra' }), m('codex', 'gpt-6.2-sol', X, { stem: 'gpt-sol' }), m('codex', 'gpt-6.1-terra', X, { stem: 'gpt-terra' }), m('codex', 'gpt-6-luna', X.slice(0, 5), { stem: 'gpt-luna' }),
  agy('gemini-4-neon', X.slice(0, 4), 'gemini', 'gemini-neon'), agy('gemini-4-carbon', X.slice(0, 3), 'gemini', 'gemini-carbon'), agy('gemini-4-hydrogen', X.slice(0, 4), 'gemini', 'gemini-hydrogen'),
  agy('claude-opus-5-5', X.slice(0, 3), 'claude', 'claude-opus'), agy('claude-sonnet-5-5', X.slice(0, 3), 'claude', 'claude-sonnet'),
  m('vibe', 'mistral-5-0-flash', ['low', 'high', 'max'], { stem: 'mistral-flash' }), m('vibe', 'mistral-5-0-nano', ['low', 'high', 'max'], { stem: 'mistral-nano' }),
  m('vibe', 'zai-glm-5-3', ['low', 'high', 'max'], { stem: 'glm' }), m('vibe', 'zai-glm-5-3-flash', ['low', 'high', 'max'], { stem: 'glm-flash' }),
  m('vibe', 'deepseek-v4-1-flash-1017', ['off', 'low', 'high', 'max'], { stem: 'deepseek-flash' }),
];
// used %, how much of the window is gone (0–1)
const win = (used, gone, len = 7 * DAY) => ({ used, reset: NOW + (1 - gone) * len, len });
const EVEN = { codex: [win(20, 0.2)], gemini: [win(20, 0.2)], claude: [win(20, 0.2)], vibe: [win(20, 0.2, 30 * DAY)] };
const pick = (kind, o = {}) => choose({ kind, models: LIVE, wallets: EVEN, runs: [], grades: [], now: NOW, ...o });
const names = (r) => r.order.map((x) => table.models.find((t) => new RegExp(t.match).test(x.model))?.name);
const grade = (model, kind, g, daysAgo = 1, extra = {}) => ({ job: `j${Math.random()}`, delegate: /^gpt/.test(model) ? 'codex' : /^(gemini|claude)/.test(model) ? 'agy' : 'vibe', model, work: kind, grade: g, ts: new Date(NOW - daysAgo * DAY).toISOString(), ...extra });

test('the table: every rating is the matrix\'s, every current model has one entry, every entry says what it is good at', () => {
  const matrix = JSON.parse(readFileSync(path.join(HERE, `../../docs/ratings/${table.asOf}/matrix.json`), 'utf8'));
  const kind = { features: 'feature', frontend: 'ui' };
  for (const c of matrix.cells) if (c.mean !== null) assert.equal(table.models.find((x) => x.id === c.model).ratings[kind[c.kind] || c.kind], c.mean, `${c.model} ${c.kind}`);
  for (const l of LIVE) assert.equal(table.models.filter((x) => new RegExp(x.match).test(l.ids?.high || l.id)).length, 1, l.id);
  for (const x of table.models) assert.ok(x.match && x.provider && x.good && x.watch, x.id);
  assert.deepEqual(Object.keys(table.kinds), WORK);
});

test('equal room and no history: the design\'s starting table, all 18 places', () => {
  const want = {
    feature: ['Mistral Flash 5', 'Gemini 4 Neon', 'GPT-6 Luna'], hard: ['Gemini 4 Neon', 'GPT-6.3 Astra', 'GLM 5.3'],
    review: ['GPT-6.3 Astra', 'Gemini 4 Neon', 'Mistral Flash 5'], research: ['Gemini 4 Neon', 'Mistral Flash 5', 'GPT-6.3 Astra'],
    small: ['Gemini 4 Hydrogen', 'GPT-6 Luna', 'DeepSeek V4.1 Flash'], ui: ['GPT-6.3 Astra', 'Claude Opus 5.5', 'DeepSeek V4.1 Flash'],
  };
  for (const k of WORK) assert.deepEqual(names(pick(k)), want[k], k);
  assert.match(pick('review').order[0].why, /88/);
});

test('an empty pool takes only its own models out', () => {
  const r = pick('ui', { wallets: { ...EVEN, claude: [win(100, 0.5)] } });
  assert.equal(r.order.find((x) => x.provider === 'agy').model, 'gemini-4-hydrogen-high');
});

test('effort: small is medium at most, hard the highest regular level, the rest high', () => {
  assert.equal(pick('small').order.find((x) => x.provider === 'codex').effort, 'medium');
  assert.equal(pick('small').order[0].model, 'gemini-4-hydrogen-medium');
  assert.equal(pick('small').order.find((x) => x.provider === 'vibe').effort, 'low');
  assert.equal(pick('hard').order[0].model, 'gemini-4-neon-xhigh');
  assert.equal(pick('hard').order.find((x) => x.provider === 'codex').effort, 'xhigh');
  assert.equal(pick('hard').order.find((x) => x.provider === 'vibe').effort, 'high');
  assert.equal(pick('feature').order.find((x) => x.provider === 'codex').effort, 'high');
});

test('own grades move the rating: five study votes against each grade of this version and kind, 90 days', () => {
  const luna = LIVE[3], of = (grades) => ratingOf(luna, 'feature', grades, NOW).rating;
  assert.equal(of([]), 72);
  assert.equal(of([grade('gpt-6-luna', 'feature', 'fail')]), 60);
  assert.equal(Math.round(of(Array.from({ length: 5 }, () => grade('gpt-6-luna', 'feature', 'pass')))), 86);
  assert.equal(of([grade('gpt-6-luna', 'feature', 'rework')]), (5 * 72 + 50) / 6);
  for (const other of [grade('gpt-6-luna', 'review', 'fail'), grade('gpt-6.2-sol', 'feature', 'fail'), grade('gpt-6-luna', 'feature', 'fail', 91), grade('gpt-6-luna', 'feature', 'fail', 1, { cause: 'infra' }), grade('gpt-6-luna', 'feature', 'fail', 1, { cause: 'env' })]) assert.equal(of([other]), 72);
  const twice = [grade('gpt-6-luna', 'feature', 'fail', 2, { job: 'a' }), grade('gpt-6-luna', 'feature', 'pass', 1, { job: 'a' })];
  assert.equal(of(twice), (5 * 72 + 100) / 6, 'the last grade of a job counts');
  const neon = ratingOf(LIVE[4], 'hard', [grade('gemini-4-neon-xhigh', 'hard', 'pass')], NOW);
  assert.equal(neon.own, 1, 'an effort level is the same model');
});

test('a model the study does not know starts with its family\'s previous version, else 60, and says so', () => {
  const next = ratingOf(m('codex', 'gpt-6.4-astra', X, { stem: 'gpt-astra' }), 'review', [], NOW);
  assert.deepEqual([next.rating, next.unrated], [88, true]);
  const fresh = ratingOf(m('codex', 'gpt-7-nova', X, { stem: 'gpt-nova' }), 'review', [], NOW);
  assert.deepEqual([fresh.rating, fresh.unrated], [60, true]);
  assert.equal(names(pick('hard'))[2], 'GLM 5.3', 'Mistral Nano (60 by default) does not pass a model people have rated 58');
});

test('the kind of a job: what it was started as, else its grade kind; ops and other count nowhere', () => {
  assert.equal(kindOfJob({ work: 'hard', kind: 'review' }), 'hard');
  for (const k of ['feature', 'bugfix', 'refactor', 'tests']) assert.equal(kindOfJob({ kind: k }), 'feature');
  assert.equal(kindOfJob({ kind: 'docs' }), 'small');
  assert.equal(kindOfJob({ kind: 'review' }), 'review');
  for (const k of ['ops', 'other', null]) assert.equal(kindOfJob({ kind: k }), null);
});

test('room compares what is left with the time until the reset, in the tightest window', () => {
  assert.equal(room([win(50, 6 / 7)], NOW).room, 1);
  assert.ok(room([win(50, 1 / 7)], NOW).room < 0.3);
  assert.equal(room([win(32, 0.4)], NOW).room.toFixed(3), '0.500', 'on pace for 80 % at the reset');
  assert.ok(room([win(10, 0.5), win(80, 0.3)], NOW).room < 0.15);
  assert.deepEqual(room(undefined, NOW), { room: 0.5, known: false });
  assert.equal(room([{ used: 30, reset: null, len: 7 * DAY }], NOW).room.toFixed(3), '0.195', 'a window with no reset time counts as just begun');
});

test('a wallet ahead of its pace keeps only the work its model is best at; it stays the last way out for the rest', () => {
  assert.equal(saving([win(70, 0.7)], NOW), false);
  assert.equal(saving([win(70, 0.55)], NOW), true);
  assert.equal(saving([win(60, 0.1, 5 * 3_600_000), win(20, 0.5)], NOW), false, 'a burst in the 5 h window is not the week');
  const w = { ...EVEN, codex: [win(45, 0.3)] };
  const others = (k) => ['agy', 'vibe'].flatMap((delegate) => Array.from({ length: 2 }, () => ({ delegate, work: k, auto: true, ts: new Date(NOW - DAY).toISOString() })));
  for (const k of ['review', 'ui']) assert.equal(pick(k, { wallets: w, runs: others(k) }).order[0].provider, 'codex', k);
  assert.notEqual(pick('feature', { wallets: w, runs: others('feature') }).order[0].provider, 'codex');
  for (const k of ['feature', 'hard', 'research', 'small']) assert.equal(pick(k, { wallets: w }).order.at(-1).provider, 'codex', k);
  assert.match(pick('feature', { wallets: w }).order.at(-1).why, /saving/);
});

test('90 % used: nothing unless named, with the time it is back', () => {
  const r = pick('review', { wallets: { ...EVEN, codex: [win(91, 0.95)] } });
  assert.deepEqual(r.order.map((x) => x.provider), ['agy', 'vibe']);
  assert.match(r.left.find((x) => x.provider === 'codex').why, /91% used until 2026-12-24 20:24 UTC/);
});

test('who cannot run is left out and named: missing, signed out, excluded, sensitive edits, the writer of the code', () => {
  const r = pick('feature', { down: { codex: 'signed out' } });
  assert.deepEqual(r.left, [{ provider: 'codex', why: 'signed out' }]);
  assert.ok(!pick('feature', { sensitive: true, edit: true }).order.some((x) => x.provider === 'vibe'));
  assert.ok(pick('feature', { sensitive: true }).order.some((x) => x.provider === 'vibe'), 'reading only: allowed');
  assert.ok(!pick('review', { exclude: { codex: 'it wrote the code' } }).order.some((x) => x.provider === 'codex'));
  assert.deepEqual(pick('hard', { down: { codex: 'x', agy: 'x', vibe: 'x' } }).order, []);
});

test('three fails in the last five of a kind: out for that kind, one try after 14 days or with a new model', () => {
  const bad = (ago) => [grade('gpt-6-luna', 'feature', 'fail', ago), grade('gpt-6-luna', 'feature', 'fail', ago + 1), grade('gpt-6-luna', 'feature', 'pass', ago + 2), grade('gpt-6.3-astra', 'feature', 'fail', ago + 3), grade('gpt-6.2-sol', 'feature', 'fail', ago + 4), grade('gpt-6.1-terra', 'feature', 'fail', ago + 5)];
  const has = (grades, kind = 'feature', models = LIVE) => choose({ kind, models, wallets: EVEN, runs: [], grades, now: NOW }).order.some((x) => x.provider === 'codex');
  assert.equal(has(bad(1)), false);
  assert.equal(has(bad(1), 'small'), true);
  assert.equal(has(bad(1).map((g) => ({ ...g, cause: 'infra' }))), true);
  assert.equal(has(bad(15)), true);
  assert.equal(has([grade('gpt-6-luna', 'feature', 'fail', 1), ...bad(15)]), false, 'the one try failed');
  assert.equal(has(bad(1), 'feature', LIVE.map((x) => (x.id === 'gpt-6-luna' ? { ...x, id: 'gpt-6.5-luna' } : x.provider === 'codex' ? null : x)).filter(Boolean)), true);
});

test('no figures yet: a signed-in provider is still chosen and the reason says the figures are unknown', () => {
  const r = pick('feature', { wallets: {} });
  assert.equal(r.order.length, 3);
  assert.match(r.order[0].why, /quota unknown/);
});

test('shares follow the weight: named jobs and old ones do not count, other kinds neither', () => {
  const ran = (provider, extra = {}) => ({ delegate: provider, work: 'review', auto: true, ts: new Date(NOW - DAY).toISOString(), ...extra });
  assert.equal(pick('review', { runs: [ran('codex')] }).order[0].provider, 'agy');
  for (const r of [ran('codex', { auto: false }), ran('codex', { work: 'ui' }), ran('codex', { ts: new Date(NOW - 8 * DAY).toISOString() })]) assert.equal(pick('review', { runs: [r] }).order[0].provider, 'codex');
});

// What one job takes, in % of its wallet's longest window. Assumed sizes: Codex the small plan, Vibe a monthly budget.
const COST = { codex: 2.2, gemini: 1.1, claude: 2, vibe: 0.6 };
// Runs jobs one after the other and counts, per provider and kind, how often it could have had one.
const simulate = (jobs, start, perDay) => {
  const used = structuredClone(start), runs = [], could = {}, dry = [];
  for (let i = 0; i < jobs; i++) {
    const now = NOW + (i / perDay) * DAY, kind = WORK[i % WORK.length];
    for (const w of Object.values(used)) if (w.reset <= now) Object.assign(w, { used: 0, reset: w.reset + w.len });
    const wallets = Object.fromEntries(Object.entries(used).map(([k, w]) => [k, [w]]));
    const { order } = choose({ kind, models: LIVE, wallets, runs, grades: [], now });
    if (!order.length) continue;
    for (const o of order) if (!/saving/.test(o.why)) could[`${o.provider} ${kind}`] = (could[`${o.provider} ${kind}`] || 0) + 1;
    used[order[0].pool].used += COST[order[0].pool];
    if (used[order[0].pool].used >= 90 && !dry.includes(order[0].pool)) dry.push(order[0].pool);
    runs.push({ delegate: order[0].provider, work: kind, auto: true, ts: new Date(now).toISOString() });
  }
  return { used, runs, could, dry };
};
const everybodyWorked = ({ runs, could }) => {
  for (const [who, n] of Object.entries(could)) if (n >= 8) assert.ok(runs.some((r) => `${r.delegate} ${r.work}` === who), `${who}: never, though it could have had ${n} jobs`);
};

test('100 jobs over all six kinds with the figures of 2026-12-24: whoever is not out or saving gets some of each', () => {
  const r = simulate(100, { codex: win(70, 0.7), gemini: win(61, 0.56), claude: win(100, 0.81), vibe: win(63, 0.16, 30 * DAY) }, 40);
  assert.equal(r.runs.length, 100);
  everybodyWorked(r);
  assert.ok(r.runs.slice(0, 30).filter((x) => x.delegate === 'vibe').every((x) => x.work === 'feature'), 'far ahead of its month: only what it is best at');
});

test('a fresh week, 12 jobs a day: some of each kind for everybody, and Codex is not the first to run dry', () => {
  const r = simulate(84, { codex: win(0, 0), gemini: win(0, 0), claude: win(0, 0), vibe: win(0, 0, 30 * DAY) }, 12);
  everybodyWorked(r);
  assert.equal(r.runs.length, 84);
  assert.deepEqual(r.dry, [], JSON.stringify(r.used));
  const busy = simulate(182, { codex: win(0, 0), gemini: win(0, 0), claude: win(0, 0), vibe: win(0, 0, 30 * DAY) }, 26);
  everybodyWorked(busy);
  assert.deepEqual(busy.dry, [], `twice the load: ${JSON.stringify(busy.used)}`);
});

test('three fails take out the models that failed, not one that did its work or was never tried', () => {
  const luna = [1, 2, 3].map((d) => grade('gpt-6-luna', 'small', 'fail', d));
  const codex = (grades) => choose({ kind: 'small', models: LIVE, wallets: EVEN, runs: [], grades, now: NOW }).order.find((x) => x.provider === 'codex');
  assert.notEqual(codex(luna)?.model, 'gpt-6-luna');
  assert.ok(codex(luna), 'another Codex model gets its try');
  assert.ok(codex([...luna, grade('gpt-6.3-astra', 'small', 'pass', 9), grade('gpt-6.2-sol', 'small', 'fail', 10), grade('gpt-6.1-terra', 'small', 'fail', 11)])?.model === 'gpt-6.3-astra');
});

test('a newer version listed beside the old one starts with the old one\'s rating', () => {
  const r = ratingOf(m('vibe', 'mistral-6-0-flash', ['high'], { stem: 'mistral-6-0-flash' }), 'feature', [], NOW);
  assert.equal(r.study, table.models.find((x) => x.id === 'mistral-flash-5').ratings.feature);
});
