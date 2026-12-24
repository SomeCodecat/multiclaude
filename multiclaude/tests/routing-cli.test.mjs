// scripts/routing.mjs from an empty home: which provider it names, what it counts, and the delegation switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, rmSync, existsSync, symlinkSync, utimesSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const at = (f) => fileURLToPath(new URL(`../scripts/${f}`, import.meta.url));
const skip = process.platform === 'win32';
const LEVELS = ['low', 'medium', 'high', 'xhigh'].map((effort) => ({ effort }));
const codexModel = (slug, description) => ({ slug, description, visibility: 'list', supported_reasoning_levels: LEVELS });
function home(t, clis = ['codex', 'agy']) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-route-')), bin = path.join(dir, 'bin'), cache = path.join(dir, 'cache', 'multiclaude'), work = path.join(dir, 'work');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const d of [bin, cache + '/jobs', work, dir + '/.codex']) mkdirSync(d, { recursive: true });
  symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const c of clis) writeFileSync(path.join(bin, c), `#!${process.execPath}\n`, { mode: 0o755 });
  writeFileSync(dir + '/.codex/models_cache.json', JSON.stringify({ models: [codexModel('gpt-6.3-astra', 'Our most capable model.'), codexModel('gpt-6-luna', 'Fast and affordable model.'), codexModel('gpt-6.2-astra', 'Previous generation model.')] }));
  writeFileSync(cache + '/agy-models.json', JSON.stringify(['gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-hydrogen-medium', 'gemini-3.8-flash-high', 'claude-opus-5-5-high', 'gemini-pro-orchestrator'].map((id) => ({ id, name: id }))));
  const env = { HOME: dir, USERPROFILE: dir, PATH: bin, XDG_CACHE_HOME: dir + '/cache', XDG_CONFIG_HOME: dir + '/config', XDG_DATA_HOME: dir + '/data', VIBE_HOME: dir + '/.vibe', MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_PRICES: 'off' };
  const go = (script, args, extra = {}) => spawnSync(process.execPath, [at(script), ...args], { cwd: work, env: { ...env, ...extra }, encoding: 'utf8', timeout: 60_000 });
  const json = (...a) => { const r = go('routing.mjs', a); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  return { dir, work, cache, env, go, json, runs: (r) => appendFileSync(cache + '/runs.jsonl', JSON.stringify({ ts: new Date().toISOString(), ...r }) + '\n') };
}

test('pick: the live model for the work, then who takes over; a missing CLI is named', { skip }, (t) => {
  const h = home(t), r = h.json('pick', 'review');
  assert.deepEqual(r.order.map((x) => [x.provider, x.model, x.effort]), [['codex', 'gpt-6.3-astra', 'high'], ['agy', 'gemini-4-neon-high', 'high']]);
  assert.deepEqual(r.left, [{ provider: 'vibe', why: 'not installed' }]);
  assert.equal(h.json('pick', 'small').order[0].model, 'gemini-4-hydrogen-medium');
});

test('pick counts the automatic jobs of this kind: finished, running and just queued ones', { skip }, (t) => {
  const h = home(t);
  assert.equal(h.json('pick', 'review', '--pending', 'x1:codex:review').order[0].provider, 'agy');
  assert.equal(h.json('pick', 'review', '--pending', 'x1:codex:ui').order[0].provider, 'codex');
  writeFileSync(h.cache + '/jobs/jx.json', JSON.stringify({ id: 'jx', status: 'running', delegate: 'codex', work: 'review', auto: true, startedAt: Date.now(), updatedAt: Date.now() }));
  assert.equal(h.json('pick', 'review').order[0].provider, 'agy');
  h.runs({ job: 'a', delegate: 'agy', work: 'review', auto: true, status: 'SUCCESS' });
  assert.equal(h.json('pick', 'review').order[0].provider, 'codex');
});

test('pick reads the wallets: a full one is left out with the time it is back', { skip }, (t) => {
  const h = home(t), reset = Date.now() + 86_400_000;
  writeFileSync(h.cache + '/usage.json', JSON.stringify({ at: Date.now(), codex: { windows: [{ label: 'wk', pct: 97, reset }] }, agy: { gemini: { fiveHour: 5, weekly: 20, fiveHourReset: null, weeklyReset: reset }, claude: { fiveHour: 0, weekly: 100, weeklyReset: reset, exhausted: true, until: reset } } }));
  const r = h.json('pick', 'ui');
  assert.match(r.left.find((x) => x.provider === 'codex').why, /97% used until 20/);
  assert.equal(r.order[0].model, 'gemini-4-hydrogen-medium', 'Opus has no room');
  assert.doesNotMatch(r.order[0].why, /unknown/);
});

test('a review goes to another provider than the one that wrote the code; a kept-out provider stays out', { skip }, (t) => {
  const h = home(t);
  h.runs({ job: 'jw', delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS' });
  const r = h.json('pick', 'review', '--review-of', 'jw');
  assert.deepEqual(r.order.map((x) => x.provider), ['agy']);
  assert.match(r.left.find((x) => x.provider === 'codex').why, /wrote/);
  assert.match(h.json('pick', 'review', '--not', 'agy:signed out').left.find((x) => x.provider === 'agy').why, /signed out/);
  assert.equal(h.go('routing.mjs', ['pick', 'cooking']).status, 2);
});

test('a signed-out Vibe is left out and named; one whose budget is unknown is not', { skip }, (t) => {
  const h = home(t, ['codex', 'vibe']);
  mkdirSync(h.dir + '/.vibe', { recursive: true });
  writeFileSync(h.dir + '/.vibe/model_catalog_cache.json', JSON.stringify({ s: { payload: { models: [{ id: 'mistral-5-0-flash', publisher: 'mistral', label: 'Mistral Flash', aliases: [], parameters: { reasoning: ['high'] }, capabilities: { function_calling: true }, recommended: true }] } } }));
  const vibe = (more) => { writeFileSync(h.cache + '/usage.json', JSON.stringify({ at: Date.now(), vibe: { installed: true, pct: null, ...more } })); return h.json('pick', 'feature'); };
  assert.ok(vibe({}).order.some((x) => x.provider === 'vibe'));
  const r = vibe({ signedIn: false });
  assert.ok(!r.order.some((x) => x.provider === 'vibe'));
  assert.match(r.left.find((x) => x.provider === 'vibe').why, /signed out/);
});

test('a slow AGY holds nobody up: not asked when it is left out, an old list is good enough, and no list means a short wait', { skip }, (t) => {
  const h = home(t), f = h.cache + '/agy-models.json', old = new Date(Date.now() - 30 * 86_400_000);
  writeFileSync(h.dir + '/bin/agy', `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.HOME + '/asked', 'x'); setTimeout(() => {}, 20_000);\n`, { mode: 0o755 });
  utimesSync(f, old, old);
  assert.ok(h.json('pick', 'review').order.some((x) => x.provider === 'agy'));
  rmSync(f);
  h.json('pick', 'review', '--not', 'agy'); h.json('pick', 'review', '--only', 'codex');
  assert.equal(existsSync(h.dir + '/asked'), false);
  const t0 = Date.now(), r = h.json('pick', 'review');
  assert.ok(Date.now() - t0 < 5_000, `${Date.now() - t0} ms`);
  assert.equal(r.order[0].provider, 'codex');
});

test('pick --only: the best model of one provider, also with its wallet full or its last jobs failed', { skip }, (t) => {
  const h = home(t);
  assert.deepEqual(['hard', 'small'].map((k) => h.json('pick', k, '--only', 'codex').order.map((x) => x.model)), [['gpt-6.3-astra'], ['gpt-6-luna']]);
  writeFileSync(h.cache + '/usage.json', JSON.stringify({ at: Date.now(), codex: { windows: [{ label: 'wk', pct: 100, reset: Date.now() + 86_400_000 }] } }));
  assert.equal(h.json('pick', 'hard', '--only', 'codex').order[0].model, 'gpt-6.3-astra');
  assert.deepEqual(h.json('pick', 'hard', '--only', 'vibe').order, []);
});

test('a grade counts for the kind the job was started as', { skip }, (t) => {
  const h = home(t);
  for (const n of [1, 2, 3]) {
    h.runs({ job: `j${n}`, delegate: 'codex', model: 'gpt-6.3-astra', work: 'review', status: 'SUCCESS' });
    assert.equal(h.go('scorecard.mjs', ['grade', `j${n}`, 'fail', '--kind', 'bugfix']).status, 0);
  }
  assert.equal(h.json('pick', 'review').order.find((x) => x.provider === 'codex').model, 'gpt-6-luna', 'its other model gets a try first');
  h.runs({ job: 'j4', delegate: 'codex', model: 'gpt-6-luna', work: 'review', status: 'SUCCESS' });
  h.go('scorecard.mjs', ['grade', 'j4', 'fail', '--kind', 'review']);
  assert.match(h.json('pick', 'review').left.find((x) => x.provider === 'codex').why, /4 of its last 4 review jobs failed/);
  assert.ok(h.json('pick', 'feature').order.some((x) => x.provider === 'codex'));
});

test('the overview: every kind with names, ratings and own record; as text without ids', { skip }, (t) => {
  const h = home(t), all = h.json('--json');
  assert.deepEqual(Object.keys(all.kinds), ['feature', 'hard', 'review', 'research', 'small', 'ui']);
  assert.equal(all.kinds.review.order[0].name, 'GPT-6.3 Astra');
  assert.equal(all.delegation.on, true);
  assert.deepEqual(all.models.filter((m) => m.current).map((m) => m.name).sort(), ['Claude Opus 5.5', 'GPT-6 Luna', 'GPT-6.3 Astra', 'Gemini 4 Hydrogen', 'Gemini 4 Neon']);
  const text = h.go('routing.mjs', []).stdout;
  assert.match(text, /review +GPT-6\.3 Astra 88/);
  assert.doesNotMatch(text, /gpt-6\.3-astra|undefined|null/);
  assert.equal(h.go('show.mjs', ['models']).stdout, text);
});

test('the delegation switch: per project, from any folder below it, CLAUDE.md wins, one chat can be on by itself', { skip }, (t) => {
  const h = home(t), sub = path.join(h.work, 'a', 'b'), file = h.dir + '/config/multiclaude/projects.json';
  mkdirSync(sub, { recursive: true });
  const state = (extra = {}, ...a) => JSON.parse(h.go('routing.mjs', ['delegation', 'status', '--json', ...a], extra).stdout);
  assert.deepEqual([state().on, state().by], [true, 'default']);
  assert.equal(h.json('delegation', 'on', '--session', 's0', '--json').by, 'default');   // nothing to override
  h.json('delegation', 'off', '--json');
  assert.deepEqual([state().on, state().by], [false, 'flag']);
  assert.equal(state({}, '--cwd', sub).on, false);
  assert.equal(state({}, '--cwd', h.dir).on, true);
  assert.match(h.go('probe.mjs', []).stdout, /orchestrate: OFF/);
  h.json('delegation', 'on', '--session', 's1', '--json');
  assert.deepEqual([state({ MC_SESSION_ID: 's1' }).on, state({ MC_SESSION_ID: 's1' }).by, state().on], [true, 'chat', false]);
  h.go('routing.mjs', ['delegation', 'off'], { MC_SESSION_ID: 's1' });   // switched off from that chat: it counts there too
  assert.equal(state({ MC_SESSION_ID: 's1' }).on, false);
  h.json('delegation', 'on', '--json');
  assert.deepEqual([state().on, state().by], [true, 'default']);
  assert.equal(existsSync(file) && readFileSync(file, 'utf8').includes('false'), false);
  writeFileSync(path.join(h.work, 'CLAUDE.md'), '# x\norchestrate: off\n');
  assert.deepEqual([state().on, state().by], [false, 'CLAUDE.md']);
  assert.match(h.go('routing.mjs', ['delegation', 'on']).stdout, /CLAUDE\.md/);
  assert.equal(state().on, false);
});

test('switched off: the wallet hook says nothing, neither figures nor cost advice', { skip }, (t) => {
  const h = home(t);
  writeFileSync(h.cache + '/usage.json', JSON.stringify({ at: Date.now() }));
  const hook = () => spawnSync(process.execPath, [at('usage-snapshot.mjs'), '--hook', 'PreToolUse'], { cwd: h.work, env: { ...h.env, CLAUDE_PROJECT_DIR: h.work }, input: JSON.stringify({ tool_name: 'Agent', tool_input: { prompt: 'x' }, cwd: h.work, session_id: 's9' }), encoding: 'utf8', timeout: 60_000 });
  assert.match(hook().stdout, /additionalContext/);
  h.json('delegation', 'off', '--json');
  assert.equal(hook().stdout.trim(), '');
  h.json('delegation', 'on', '--session', 's9', '--json');
  assert.match(hook().stdout, /additionalContext/);
});

test('AGY signed out: the kept model list goes, nobody is sent there, and the CLI is not asked before every job', { skip }, (t) => {
  const h = home(t);
  writeFileSync(h.dir + '/bin/agy', `#!${process.execPath}\nrequire('node:fs').appendFileSync(process.env.HOME + '/asked', 'x'); console.error('Error: please sign in first'); process.exit(1);\n`, { mode: 0o755 });
  const probe = h.go('probe.mjs', []).stdout;
  assert.match(probe, /AGY is not signed in/);
  assert.doesNotMatch(probe, /\(agy\)/);
  const asked = readFileSync(h.dir + '/asked', 'utf8');
  assert.deepEqual(h.json('pick', 'review').left.find((l) => l.provider === 'agy'), { provider: 'agy', why: 'signed out' });
  assert.equal(readFileSync(h.dir + '/asked', 'utf8'), asked);
});

test('AGY offline: the kept model list stays', { skip }, (t) => {
  const h = home(t);
  writeFileSync(h.dir + '/bin/agy', `#!${process.execPath}\nconsole.error('network unreachable'); process.exit(1);\n`, { mode: 0o755 });
  h.go('probe.mjs', []);
  assert.ok(h.json('pick', 'review').order.some((x) => x.provider === 'agy'));
});

test('pick --cwd: switched off for the folder the job works in counts, a chat switched on by hand counts more', { skip }, (t) => {
  const h = home(t), other = h.dir + '/other';
  mkdirSync(other);
  h.json('delegation', 'off', '--cwd', other, '--json');
  assert.equal(h.json('pick', 'review').delegation.on, true);
  assert.equal(h.json('pick', 'review', '--cwd', other).delegation.on, false);
});

test('the card names a full provider\'s state, never "ready" with nothing behind it', { skip }, (t) => {
  const h = home(t);
  writeFileSync(h.dir + '/bin/agy', `#!${process.execPath}\nif (process.argv[2] === 'models') console.log('gemini-4-neon-high\\tNeon');\n`, { mode: 0o755 });
  writeFileSync(h.cache + '/usage.json', JSON.stringify({ at: Date.now(), readAt: { agy: Date.now() }, agy: { gemini: { fiveHour: 95, weekly: 95 }, claude: { fiveHour: 95, weekly: 95 } } }));
  const out = h.go('probe.mjs', ['--card']).stdout;
  assert.doesNotMatch(out, /ready · *(\n|$)/);
  assert.match(out, /AGY +no work now: 95/);
});
