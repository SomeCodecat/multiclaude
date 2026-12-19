// Vibe's streaming events and export.json, with a fake CLI on PATH. No login or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, openSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { vibeCatalog, findVibeModel, resolveVibeBands, vibeEffort } from '../scripts/lib/vibe.mjs';
import { pairUp } from '../scripts/lib/shadow.mjs';

const unix = process.platform !== 'win32';
const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const mode = process.env.FAKE_VIBE, args = process.argv.slice(2);
const dir = args[args.indexOf('--output-dir') + 1];
const prompt = fs.readFileSync(0, 'utf8');
fs.writeFileSync('called.json', JSON.stringify({ args, prompt, model: process.env.MC_MODEL_ID, dir }));
fs.mkdirSync(path.join(dir, 'session'));
const emit = (ev) => fs.writeSync(1, JSON.stringify(ev) + '\\n');
const say = (text, type = 'committed') => emit({ type: 'message', role: 'assistant', content: [{ type: 'text', text }], outcome: { type } });
const usage = { input_tokens: 1200, output_tokens: 45, cached_input_tokens: 800, total_tokens: 1245 };
const warnings = [];
const finish = (outcome, exit_code, error = null) => {
  fs.writeFileSync(path.join(dir, 'export.json'), JSON.stringify({ outcome, exit_code, usage, steps: 3, cost_usd: 0, warnings, error }));
  process.exit(exit_code);
};
fs.writeSync(2, 'Reading API keys from the system keyring (test)\\n');
if (mode === 'unknown') finish('usage_error', 1, { message: 'Unknown model: retired. Available: pine, fir', code: null });
if (mode === 'signed-out') finish('config_error', 1, { message: 'Missing MISTRAL_API_KEY environment variable for mistral provider', code: null });
if (mode === 'busy') finish('infrastructure_failure', 2, { message: 'provider overloaded', code: 'backend_error' });
if (/billing_denied|usage_limit|invalid_api_key|sign_in_expired/.test(mode)) finish('infrastructure_failure', 2, { message: 'request refused', code: mode });
emit({ type: 'message', role: 'user', content: [{ type: 'text', text: prompt }] });
say('Opening files.');
emit({ type: 'reasoning', text: 'not the answer' });
const effect = (toolName, summary, error) => emit({ type: 'effect', detail: { toolName, display: { summary } }, state: error ? { status: 'failed', error } : { status: 'completed' } });
effect('file_system.read_file', 'Reading a.txt');
if (mode === 'denied') for (const tool of ['file_system.write_file', 'file_system.bash']) {
  emit({ type: 'callback', detail: { kind: 'approval' } });
  effect(tool, 'Attempt', { code: 'tool_denied', message: 'approval required' });
  warnings.push({ message: 'Tool call denied: ' + tool, source: tool });
}
if (mode === 'cancel') {
  fs.writeFileSync(path.join(process.env.XDG_CACHE_HOME, 'multiclaude', 'jobs', process.env.MC_JOB_ID + '.cancel'), 'yes');
}
if (mode === 'extend') {
  setTimeout(() => { say('Extended.'); finish('finished', 0); }, 2600);
} else if (mode === 'cancel' || mode === 'wait') {
  process.on('SIGTERM', () => finish('terminated', 3));
  setTimeout(() => process.exit(1), 12000);
} else {
  if (mode === 'deadline' || mode === 'token_limit') finish(mode, 3);
  say('Final answer.');
  say('Discard me', 'discarded');
  if (mode !== 'missing') finish('finished', 0);
}
`;
const row = (id, reasoning, more = {}) => ({ id, publisher: 'mistral', aliases: [], parameters: { reasoning }, capabilities: { function_calling: true }, ...more });
function sandbox(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-vibe-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin'), cache = path.join(home, 'multiclaude'), vibe = path.join(home, 'catalog');
  for (const dir of [bin, cache, vibe]) mkdirSync(dir);
  const write = (file, obj) => writeFileSync(file, JSON.stringify(obj));
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  const models = [row('pine', ['low', 'medium', 'high', 'max'], { recommended: true, aliases: ['tree'] }),
    row('fir', ['low', 'high', 'max'], { aliases: ['small'] }), row('elm', ['none', 'high'], { publisher: 'forest' }), row('retired', [])];
  write(path.join(vibe, 'model_catalog_cache.json'), { sample: { stored_at_timestamp: 42, payload: { models } } });
  write(path.join(vibe, 'experiment_eval_cache.json'), { sample: { payload: { features: { vibe_cli_model_catalog_filter: { defaultValue: { default: 'small', hide: ['retired'] }, rules: [] } } } } });
  writeFileSync(path.join(bin, 'vibe'), FAKE, { mode: 0o755 });
  // Keep the full snapshot / probe local, even on a machine with the other CLIs installed.
  for (const cmd of ['agy', 'pi', 'codex', 'bunx', 'npx']) writeFileSync(path.join(bin, cmd), '#!/usr/bin/env node\nprocess.exit(1);\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, USERPROFILE: home, VIBE_HOME: vibe, XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home, CODEX_HOME: home,
    PATH: bin + path.delimiter + process.env.PATH, MULTICLAUDE_SHADOW_DIR: path.join(home, 'records'), MULTICLAUDE_VIBE_RECORD: 'on',
    MULTICLAUDE_VIBE_BUDGET: 'on', MULTICLAUDE_VIBE_BUDGET_FAKE: path.join(home, 'budget.json'), MULTICLAUDE_PRICES: 'off', MULTICLAUDE_WALLET_REFRESH: 'off' };
  const budget = (pct, payg = false) => write(env.MULTICLAUDE_VIBE_BUDGET_FAKE, {
    'billing/budget': { status: 200, body: { vibe_budget: { initial_budget: 50, usage_percentage: pct, reset_at: '2099-01-03T00:00:00Z', payg_enabled: payg } } },
    'billing/subscription': { status: 200, body: { plan_name: 'example', vibe_payg_enabled: payg } },
  });
  const invoke = (file, args, mode) => {
    // File descriptors work even where the sandbox denies child-process stdio sockets.
    const io = ['stdin', 'stdout', 'stderr'].map((f) => path.join(home, f));
    writeFileSync(io[0], 'Review a.txt.');
    const stdio = io.map((f, i) => openSync(f, i ? 'w' : 'r'));
    let r;
    try { r = spawnSync(process.execPath, [path.join(scripts, file), ...args], { env: { ...env, FAKE_VIBE: mode }, cwd: home, stdio, timeout: 15000 }); }
    finally { stdio.forEach((fd) => closeSync(fd)); }
    assert.ifError(r.error);
    return { status: r.status, stdout: readFileSync(io[1], 'utf8'), stderr: readFileSync(io[2], 'utf8') };
  };
  const go = (mode, ...args) => invoke('dispatch.mjs', ['vibe', '--job', 'jtest', ...args], mode);
  const job = (suffix = 'json') => path.join(cache, 'jobs', 'jtest.' + suffix);
  return { go, env, cache, vibe, invoke, read, write, budget, job, called: path.join(home, 'called.json'), records: path.join(env.MULTICLAUDE_SHADOW_DIR, 'records.jsonl') };
}

test('Vibe catalog: aliases, hidden ids, default distinct / same, recommendation absent, off and nearest effort', (t) => {
  const { vibe } = sandbox(t);
  const cat = vibeCatalog(vibe), b = resolveVibeBands(cat);
  assert.deepEqual(cat.models.map((m) => m.id), ['pine', 'fir', 'elm']);
  assert.equal(findVibeModel(cat.models, 'tree').id, 'pine');
  assert.deepEqual([b.hi.effort, b.med.effort, b.lo.model, b.lo.effort], ['high', 'medium', 'fir', 'high']);
  assert.deepEqual(b.alt.map((m) => m.publisher), ['forest']);
  assert.equal(vibeEffort(b.alt[0], 'none'), 'off');
  assert.equal(vibeEffort(b.alt[0], 'medium'), 'high');
  assert.equal(resolveVibeBands({ ...cat, defaultModel: 'pine' }).lo.effort, 'low');
  cat.models[0].recommended = false;
  assert.equal(resolveVibeBands(cat).med.model, 'fir');
  assert.equal(resolveVibeBands({ models: cat.models }).med.model, 'pine');
});

test('Vibe applies catalog visibility, ordering and per-model thinking settings by alias', (t) => {
  const { vibe, read, write } = sandbox(t);
  const catalog = path.join(vibe, 'model_catalog_cache.json'), feature = path.join(vibe, 'experiment_eval_cache.json');
  const data = read(catalog), filters = read(feature);
  data.sample.payload.models.push(row('locked', ['low'], { requires: { kind: 'higher_plan' } }), row('no-tools', [], { capabilities: { function_calling: false } }));
  write(catalog, data);
  filters.sample.payload.features.vibe_cli_model_catalog_filter.defaultValue = {
    hide: ['tree', 'retired'], order: ['elm'], default: 'tree', settings: { small: { thinking_levels: ['off', 'medium'] } },
  };
  write(feature, filters);
  const cat = vibeCatalog(vibe);
  assert.deepEqual(cat.models.map((m) => m.id), ['elm', 'fir']);
  assert.deepEqual(cat.models[1].levels, ['off', 'medium']);
  assert.equal(resolveVibeBands(cat).med.model, 'elm');
});

test('Vibe: committed answer, progress, export totals, one standalone record, cached tokens priced and tracked once', { skip: !unix }, (t) => {
  const s = sandbox(t);
  s.write(path.join(s.cache, 'prices.json'), { table: { pine: { in: 0.00001, out: 0.00002, cacheRead: 0.000001 } } });
  const r = s.go('ok', '--model', 'tree', '--effort', 'ultra');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'Final answer.\n');
  assert.match(r.stderr, /--effort ultra → max/);
  assert.match(r.stderr, /⚙ file_system.read_file Reading a.txt/);
  assert.doesNotMatch(r.stderr, /keyring|checkpoint|pi slot/);
  assert.match(r.stderr, /dispatch vibe model=pine effort=max status=SUCCESS tokens=1,245 \(in 1,200\/out 45\/cached 800\).*steps=3 denied=0.*cost≈\$0.0057/);
  const { args, prompt, model, dir } = s.read(s.called);
  assert.equal(model, 'pine');
  for (const text of ['`pine`', '$MC_MODEL_ID', '.env', 'LAST message', 'Do not retry', 'Review a.txt.']) assert.ok(prompt.includes(text));
  assert.deepEqual(args.slice(0, 3), ['-p', '--output', 'streaming']);
  assert.deepEqual(args.slice(-2), ['--approval-policy', 'ask']);
  assert.ok(args.includes('--trust') && args.includes('--workdir') && args.includes('max'));
  assert.ok(!args.includes('--enabled-tools') && !args.includes('--time-limit') && !args.includes(prompt));
  assert.equal(path.dirname(dir), s.cache);
  assert.ok(!existsSync(dir) && !existsSync(s.job('shadow-request')));
  assert.match(readFileSync(s.job('narration.md'), 'utf8'), /Opening files/);
  const j = s.read(s.job()), run = s.read(path.join(s.cache, 'runs.jsonl')), rec = s.read(s.records);
  assert.deepEqual([j.model, j.effort, j.costKind, run.tokens, run.steps, run.cost], ['pine', 'max', 'list', 1245, 3, 0.0057]);
  assert.deepEqual([rec.role, rec.job, rec.delegate, rec.prompt, rec.answer], ['trial', run.job, 'vibe', 'Review a.txt.', 'Final answer.']);
  assert.deepEqual(pairUp([rec]), []);
  const usage = JSON.parse(s.invoke('tracker.mjs', ['--json']).stdout).wallets[0];
  assert.deepEqual([usage.wallet, usage.input, usage.cacheRead, usage.total], ['vibe', 1200, 800, 1245]);
  assert.match(s.invoke('scorecard.mjs', ['grade', 'jtest', 'pass']).stdout, /information only/);
});

test('Vibe: a busy standalone run auto-extends and its proof identifies the job for grading', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const r = s.invoke('dispatch.mjs', ['vibe', '--timeout', '1', '--model', 'elm', '--effort', 'none'], 'extend');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /timeout extended .*automatic/);
  assert.match(r.stderr, /model=elm effort=off status=SUCCESS.*publisher=forest/);
  assert.equal(r.stdout, 'Extended.\n');
  const id = /job=(\w+)/.exec(r.stderr)[1];
  assert.equal(s.read(s.records).job, id);
  assert.match(s.invoke('scorecard.mjs', ['grade', id, 'pass']).stdout, /information only/);
});

test('Vibe: defaults to med, edit auto-approves, record opt-out and no price', { skip: !unix }, (t) => {
  const s = sandbox(t);
  s.env.MULTICLAUDE_VIBE_RECORD = 'off';
  const r = s.go('ok', '--edit', '--max-tokens', '123');
  assert.match(r.stderr, /model=pine effort=medium status=SUCCESS/);
  assert.doesNotMatch(r.stderr, /cost[=≈]/);
  const { args, prompt } = s.read(s.called);
  assert.ok(args.includes('--auto-approve') && !args.includes('--approval-policy'));
  assert.deepEqual(args.slice(-3), ['--max-tokens', '123', '--auto-approve']);
  assert.doesNotMatch(prompt, /Writes are refused/);
  assert.ok(!existsSync(s.records));
});

test('Vibe: unknown locally and a stale model refused by the CLI both re-probe', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const bad = s.go('ok', '--model', 'retired');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown vibe model.*probe.mjs/);
  assert.ok(!existsSync(s.called));
  const r = s.go('unknown');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Available: pine, fir/);
  assert.ok(!existsSync(s.records));
});

test('Vibe denials: callbacks, failed effects and warnings count once, the run still succeeds', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const r = s.go('denied', '--band', 'lo');
  assert.equal(r.status, 0);
  assert.match(r.stderr, /✗ file_system.bash Attempt/);
  assert.match(r.stderr, /model=fir effort=high status=SUCCESS.*denied=2/);
  assert.match(r.stdout, /Vibe refused 2 tool call/);
  assert.doesNotMatch(s.go('denied', '--edit').stdout, /Vibe refused/);
});

for (const [mode, status, code] of [
  ['deadline', 'TIMEOUT', 124], ['token_limit', 'BUDGET', 1], ['busy', 'CAPACITY', 1],
  ['usage_limit', 'QUOTA', 1], ['completion_billing_denied', 'QUOTA', 1], ['model_billing_denied', 'QUOTA', 1],
  ['signed-out', 'AUTH', 1], ['invalid_api_key', 'AUTH', 1], ['sign_in_expired', 'AUTH', 1], ['missing', 'FAILED', 1],
  ['wait', 'TIMEOUT', 124], ['cancel', 'CANCELLED', 130],
]) test(`Vibe: ${mode} → ${status}`, { skip: !unix }, (t) => {
  const s = sandbox(t);
  const r = s.go(mode, '--no-auto-extend', '--timeout', '1');
  assert.equal(r.status, code, r.stderr);
  assert.ok(r.stderr.includes('status=' + status));
  assert.equal(s.read(path.join(s.cache, 'runs.jsonl')).status, status);
  if (mode !== 'cancel') assert.equal(s.read(path.join(s.cache, 'failures.jsonl')).status, status);
  if (mode === 'wait' || mode === 'cancel') assert.match(r.stderr, /tokens=1,245/);
  if (status === 'AUTH') {
    assert.match(r.stderr, /vibe --setup/);
    assert.equal(s.invoke('scorecard.mjs', ['grade', 'jtest', 'fail']).status, 1);
  }
  assert.ok(!readdirSync(s.cache).some((n) => n.startsWith('vibe-')));
});

test('Vibe monthly budget: hook, JSON, card, quota preflight, PAYG, bypass and malformed response', { skip: !unix }, (t) => {
  const s = sandbox(t);
  s.budget(100);
  const snap = (...args) => s.invoke('usage-snapshot.mjs', args).stdout;
  const facts = JSON.parse(snap('--json', '--force'));
  assert.equal(facts.vibe.pct, 100);
  assert.match(snap('--hook', 'SessionStart'), /VIBE mo 100% \(reset 2099-01-03\) EXHAUSTED/);
  assert.match(s.invoke('probe.mjs', ['--card']).stdout, /Vibe +QUOTA EXHAUSTED/);
  assert.match(s.invoke('../skills/quota/quota.mjs', []).stdout, /VIBE[\s\S]*monthly.*100.0%.*EXHAUSTED/);
  const r = s.go('ok');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /status=QUOTA.*preflight pool=vibe until=2099-01-03/);
  assert.ok(!existsSync(s.called));
  assert.equal(s.go('ok', '--no-preflight').status, 0);
  s.budget(101, true);
  assert.equal(s.go('ok').status, 0);
  s.budget('unexpected');
  assert.equal(s.go('ok').status, 0);
  assert.equal(JSON.parse(snap('--json', '--force')).vibe.pct, null);
  assert.match(snap(), /VIBE budget unknown · 4 runs \/ 3735 tok today/);
  s.write(s.env.MULTICLAUDE_VIBE_BUDGET_FAKE, { 'billing/budget': { status: 401 } });
  assert.match(s.invoke('probe.mjs', []).stdout, /vibe is not signed in.*vibe --setup/);
  assert.equal(JSON.parse(snap('--json', '--force')).vibe.pct, null);
  s.budget(100);
  assert.equal(JSON.parse(snap('--json', '--force')).vibe.pct, 100);
  s.env.MULTICLAUDE_VIBE_BUDGET = 'off';
  assert.match(s.invoke('probe.mjs', ['--card']).stdout, /Vibe .*budget unknown/);
  assert.equal(s.go('ok').status, 0);
});
