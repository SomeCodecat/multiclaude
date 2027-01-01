// Vibe's streaming events and export.json, with a fake CLI on PATH. No login or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, openSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { vibeCatalog, findVibeModel, resolveVibeTiers, vibeEffort, vibePython, vibeAccount, vibeBudgetLog } from '../scripts/lib/vibe.mjs';
import { VIBE_HOLD_MS } from '../scripts/lib/wallets.mjs';
import { pairUp } from '../addons/pi/shadow.mjs';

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
const row = (id, reasoning, more = {}) => ({ id, publisher: 'forest', aliases: [], parameters: { reasoning }, capabilities: { function_calling: true }, ...more });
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
  const cat = vibeCatalog(vibe), tiers = resolveVibeTiers(cat);
  assert.deepEqual(tiers.map((m) => [m.tier, m.role, m.effort]), [
    ['pine', 'default', 'medium'], ['fir', 'everyday', 'high'], ['elm', null, 'high'],
  ]);
  assert.equal(findVibeModel(tiers, 'tree').id, 'pine');
  assert.deepEqual(tiers[2].efforts, ['off', 'high']);
  assert.equal(vibeEffort(tiers[2], 'none'), 'off');
  assert.equal(vibeEffort(tiers[2], 'medium'), 'high');
  assert.deepEqual(resolveVibeTiers({ ...cat, defaultModel: 'pine' }).map((m) => m.role), ['default', null, null]);
  cat.models[0].recommended = false;
  assert.equal(resolveVibeTiers(cat)[0].id, 'fir');
  assert.equal(resolveVibeTiers({ models: cat.models })[0].id, 'pine');
});

test('Vibe tiers group families in catalog order, drop hosting prefixes and keep versions on both clashes', (t) => {
  const { vibe, write } = sandbox(t);
  const models = [
    row('host-ash-5-3', ['max', 'low', 'minimal'], { publisher: 'host', label: 'ASH 5.3' }),
    row('forest-v5-sapling-preview', ['high', 'low'], { label: 'Forest Sapling', aliases: ['small'] }),
    row('oak-latest', ['ultra', 'max'], { label: 'Oak' }),
    row('host-ash-5-4', ['none', 'minimal'], { publisher: 'host', label: 'ASH 5.4' }),
    row('forest-5-canopy', ['high', 'medium'], { label: 'Forest Canopy', recommended: true, description: 'For coding.' }),
    row('host-ash-v5-fast-1017', [], { publisher: 'host', label: 'ASH Fast' }),
  ];
  write(path.join(vibe, 'model_catalog_cache.json'), { sample: { payload: { models } } });
  const tiers = resolveVibeTiers(vibeCatalog(vibe));
  assert.deepEqual(tiers.map((m) => [m.tier, m.family, m.familyName, m.effort]), [
    ['forest-canopy', 'forest', 'Forest', 'medium'], ['forest-sapling', 'forest', 'Forest', 'high'],
    ['ash-5-3', 'ash', 'ASH', 'low'], ['ash-5-4', 'ash', 'ASH', 'minimal'], ['ash-fast', 'ash', 'ASH', null],
    ['oak', 'oak', 'Oak', 'ultra'],
  ]);
  assert.equal(tiers[0].description, 'For coding.');
  assert.equal(tiers[1].role, 'everyday');
  assert.equal(findVibeModel(tiers, 'ash-5-3').id, 'host-ash-5-3');
});

test('Vibe: a recommended model of an older generation than its family is legacy, never the default', () => {
  const m = (id, extra = {}) => ({ id, aliases: [], publisher: 'forest', label: 'Forest X', efforts: ['low', 'high'], ...extra });
  const models = [m('forest-big-4-0', { recommended: true }), m('forest-5-0-quick'), m('forest-5-0-tiny'), m('other-v4-1-quick', { publisher: 'other', label: 'Other Quick' })];
  const roles = (cat) => resolveVibeTiers(cat).map((t) => [t.tier, t.role]);
  assert.deepEqual(roles({ models, defaultModel: 'forest-5-0-quick' }),
    [['forest-quick', 'default'], ['forest-big', 'legacy'], ['forest-tiny', null], ['other-quick', null]]);
  assert.deepEqual(roles({ models })[0], ['forest-quick', 'default']);
  assert.equal(findVibeModel(resolveVibeTiers({ models }), 'forest-big').id, 'forest-big-4-0');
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
  assert.deepEqual(cat.models[1].efforts, ['off', 'medium']);
  assert.equal(resolveVibeTiers(cat)[0].id, 'elm');
});

test('Vibe dispatch by tier keeps the canonical id on every surface, with id and alias taking precedence', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const models = [
    row('host-larch-5-rapid', ['low', 'high'], { publisher: 'host', label: 'Larch Rapid', recommended: true, description: 'Fast.' }),
    row('host-birch-5', ['low'], { publisher: 'host', label: 'Birch' }),
    row('birch', ['high'], { aliases: ['larch-rapid-alias'] }),
    row('larch-rapid-alias-v3', ['medium']),
  ];
  s.write(path.join(s.vibe, 'model_catalog_cache.json'), { sample: { payload: { models } } });
  const r = s.go('ok', '--model', 'larch-rapid');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /▸ vibe larch-rapid \(host-larch-5-rapid\) @ high/);
  assert.match(r.stderr, /dispatch vibe model=host-larch-5-rapid effort=high status=SUCCESS.*tier=larch-rapid family=larch publisher=host/);
  for (const file of [s.job(), path.join(s.cache, 'runs.jsonl'), s.records]) {
    const { model, tier, family, publisher } = s.read(file);
    assert.deepEqual([model, tier, family, publisher], ['host-larch-5-rapid', 'larch-rapid', 'larch', 'host']);
  }
  assert.equal(s.read(s.called).model, 'host-larch-5-rapid');
  const usage = JSON.parse(s.invoke('tracker.mjs', ['--json']).stdout);
  assert.deepEqual(usage.wallets.map((w) => w.wallet), ['vibe']);
  assert.deepEqual(usage.models.map((m) => [m.model, m.tier, m.family]), [['host-larch-5-rapid', 'larch-rapid', 'larch']]);
  assert.match(s.invoke('tracker.mjs', ['--no-scan']).stdout, /vibe larch-rapid/);
  assert.match(s.go('ok', '--model', 'birch').stderr, /dispatch vibe model=birch /);
  assert.match(s.go('ok', '--model', 'larch-rapid-alias').stderr, /dispatch vibe model=birch /);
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
  const told = readFileSync(path.join(s.cache, 'transcripts', 'jtest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((e) => [e.k, e.verb ?? e.text]);
  assert.deepEqual([told[0][0], ...told.slice(1, 5).map((x) => x.join(' ')), told.at(-2).join(' '), told.at(-1)[0]], ['start', 'say Opening files.', 'think not the answer', 'do read', 'out ', 'say Final answer.', 'end']);
  const j = s.read(s.job()), run = s.read(path.join(s.cache, 'runs.jsonl')), rec = s.read(s.records);
  assert.deepEqual([j.model, j.effort, j.costKind, run.tokens, run.steps, run.cost], ['pine', 'max', 'list', 1245, 3, 0.0057]);
  assert.deepEqual([rec.role, rec.job, rec.delegate, rec.prompt, rec.answer], ['trial', run.job, 'vibe', 'Review a.txt.', 'Final answer.']);
  assert.deepEqual(pairUp([rec]), []);
  const usage = JSON.parse(s.invoke('tracker.mjs', ['--json']).stdout).wallets[0];
  assert.deepEqual([usage.wallet, usage.input, usage.cacheRead, usage.total], ['vibe', 1200, 800, 1245]);
  assert.match(s.invoke('scorecard.mjs', ['grade', 'jtest', 'pass']).stdout, /information only/);
});

// The dispatcher header for CLIs that run shell commands (codex, vibe): a login shell can lack
// node, so the prompt names the directory of the node running the dispatcher. (No fake codex
// harness captures the prompt; the vibe fake CLI records it in called.json.)
test('Vibe: the prompt header says where node is when a command cannot find it', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const r = s.go('ok', '--model', 'tree');
  assert.equal(r.status, 0, r.stderr);
  const { prompt } = s.read(s.called);
  assert.ok(prompt.includes('put that directory first on PATH'), prompt);
  assert.ok(prompt.includes(path.dirname(process.execPath)), prompt);
  assert.match(prompt, /never a reason to stop/);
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
  assert.match(r.stderr, new RegExp(`out=\\S*${id}\\.md`), 'and it has the files of every other job');
  assert.match(s.invoke('scorecard.mjs', ['grade', id, 'pass']).stdout, /information only/);
});

test('Vibe: defaults to the flagship, edit auto-approves, record opt-out and no price', { skip: !unix }, (t) => {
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

test('Vibe: named with a kind of work, its best model for that work; without one, its own default', { skip: !unix }, (t) => {
  const s = sandbox(t);
  s.write(path.join(s.vibe, 'model_catalog_cache.json'), { sample: { payload: { models: [
    row('mistral-5-0-flash', ['high'], { publisher: 'mistral', label: 'Mistral Flash', recommended: true }), row('zai-glm-5-3', ['high'], { publisher: 'zai', label: 'GLM 5.3' })] } } });
  const used = (...a) => { const r = s.invoke('dispatch.mjs', ['vibe', '--no-preflight', ...a], 'ok'); return /model=(\S+)/.exec(r.stderr.split('\n').find((l) => l.startsWith('[dispatch ')) || r.stderr)?.[1]; };
  assert.equal(used(), 'mistral-5-0-flash');
  assert.equal(used('--work', 'hard'), 'zai-glm-5-3');
});

test('Vibe: unknown locally and a stale model refused by the CLI both re-probe', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const bad = s.go('ok', '--model', 'retired');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown vibe model.*pine \(pine\), fir \(fir\), elm \(elm\).*probe.mjs/);
  assert.ok(!existsSync(s.called));
  const r = s.go('unknown');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Available: pine, fir/);
  assert.ok(!existsSync(s.records));
});

test('Vibe denials: callbacks, failed effects and warnings count once, the run still succeeds', { skip: !unix }, (t) => {
  const s = sandbox(t);
  const r = s.go('denied', '--model', 'fir');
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
  assert.equal(facts.vibe.name, 'Vibe');
  assert.equal(JSON.parse(snap('--json')).vibe.name, 'Vibe');
  assert.deepEqual([facts.vibe.used, facts.vibe.amount], [50, 50]);   // the money behind the %: used of the monthly amount
  assert.match(snap('--hook', 'SessionStart'), /VIBE mo 100% · 50 of 50 \(reset 2099-01-03\) EXHAUSTED/);
  assert.match(s.invoke('probe.mjs', ['--card']).stdout, /Vibe +QUOTA EXHAUSTED.*default pine · everyday fir · \+1 more/);
  assert.match(s.invoke('probe.mjs', []).stdout, /pine = pine @ medium +\/\/ pine · forest · levels low\|medium\|high\|max .*\(default/);
  assert.match(s.invoke('quota.mjs', []).stdout, /VIBE[\s\S]*monthly.*100.0%.*EXHAUSTED/);
  const r = s.go('ok');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /status=QUOTA.*preflight pool=vibe until=2099-01-03.*tier=pine family=pine/);
  assert.ok(!existsSync(s.called));
  assert.equal(s.go('ok', '--no-preflight').status, 0);
  s.budget(101, true);
  assert.equal(s.go('ok').status, 0);
  s.budget('unexpected');
  assert.equal(s.go('ok').status, 0);
  // One failed read keeps the last budget, marked stale with the reason; the log has the failure.
  const usage = path.join(s.cache, 'usage.json'), good = s.read(usage).vibe.budgetAt;
  const held = JSON.parse(snap('--json', '--force')).vibe;
  assert.deepEqual([held.pct, held.stale, held.budgetAt, held.budgetError.kind, held.budgetError.tries], [100, true, good, 'shape', 2]);
  assert.match(snap(), /VIBE mo 100% .* as of \d\d:\d\d UTC, read failed: shape/);
  assert.match(readFileSync(path.join(s.cache, 'budget-vibe.log'), 'utf8'), /"kind":"shape".*"tries":2/);
  // …but not for good: past the hold the wallet is unknown again, and says why.
  const old = s.read(usage);
  old.vibe.budgetAt = Date.now() - VIBE_HOLD_MS - 1000;
  s.write(usage, old);
  const unknown = JSON.parse(snap('--json', '--force')).vibe;
  assert.deepEqual(Object.keys(unknown).sort(), ['budgetError', 'd7', 'installed', 'name', 'pct', 'today']);
  assert.equal(unknown.pct, null);
  assert.deepEqual(unknown.today, { runs: 4, tokens: 3735, usd: 0, approx: false });
  assert.match(snap(), /VIBE budget unknown \(read failed: shape\) · 4 runs \/ 3735 tok today/);
  // Signed out is a state, not a failed read: a budget is never kept over it.
  s.budget(40);
  assert.equal(JSON.parse(snap('--json', '--force')).vibe.pct, 40);
  s.write(s.env.MULTICLAUDE_VIBE_BUDGET_FAKE, { 'billing/budget': { status: 401 } });
  assert.match(s.invoke('probe.mjs', []).stdout, /vibe is not signed in.*vibe --setup/);
  const out = JSON.parse(snap('--json', '--force')).vibe;
  assert.deepEqual([out.pct, out.signedIn, out.stale], [null, false, undefined]);
  s.budget(100);
  assert.equal(JSON.parse(snap('--json', '--force')).vibe.pct, 100);
  s.env.MULTICLAUDE_VIBE_BUDGET = 'off';
  assert.match(s.invoke('probe.mjs', ['--card']).stdout, /Vibe .*budget unknown/);
  assert.equal(s.go('ok').status, 0);
});

test('vibePython: a Windows launcher stub apart from its environment — the path in its tail, else the uv / pipx tool folders', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-vibepy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const py = 'C:\\Users\\u\\AppData\\Roaming\\uv\\tools\\mistral-vibe\\Scripts\\python.exe';
  const stub = path.join(dir, 'vibe.exe'), bare = path.join(dir, 'bare.exe'), sh = path.join(dir, 'vibe');
  writeFileSync(stub, Buffer.concat([Buffer.alloc(40000, 0x90), Buffer.from('PK\x03\x04junk'), Buffer.from(py), Buffer.from([py.length, 0, 0, 0]), Buffer.from('UVUV')]));
  writeFileSync(bare, Buffer.alloc(2000, 0x90));
  writeFileSync(sh, '#!/opt/tools/mistral-vibe/bin/python3\nimport vibe\n');
  const win = (file, extra) => vibePython(file, { win: true, env: {}, home: 'C:\\Users\\u', ...extra });
  assert.equal(win(stub, { exists: (f) => f === py }), py);
  const beside = path.win32.join(path.win32.dirname(stub), 'python.exe');
  assert.equal(win(stub, { exists: (f) => f === beside || f === py }), beside);
  assert.equal(win(bare, { env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, exists: (f) => f === py }), py);
  assert.equal(win(bare, { exists: (f) => /pipx/.test(f) }), 'C:\\Users\\u\\pipx\\venvs\\mistral-vibe\\Scripts\\python.exe');
  assert.equal(win(bare, { exists: () => false }), null);
  assert.equal(vibePython(sh, { win: false }), '/opt/tools/mistral-vibe/bin/python3');
  assert.equal(vibePython(path.join(dir, 'missing'), { win: false }), null);
});

test('vibeAccount: a failed budget read is tried once more when asked, and the failure comes back with its reason', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-vibeacct-'));
  const keep = { ...process.env };
  t.after(() => { rmSync(home, { recursive: true, force: true }); for (const k of ['XDG_CACHE_HOME', 'MULTICLAUDE_VIBE_BUDGET', 'MULTICLAUDE_VIBE_BUDGET_FAKE']) keep[k] === undefined ? delete process.env[k] : process.env[k] = keep[k]; });
  process.env.XDG_CACHE_HOME = home; process.env.MULTICLAUDE_VIBE_BUDGET = 'on'; delete process.env.MULTICLAUDE_VIBE_BUDGET_FAKE;
  const good = { data: { 'billing/budget': { status: 200, body: { vibe_budget: { initial_budget: 50, usage_percentage: 10, payg_enabled: false } } }, 'billing/subscription': { status: 200, body: {} } } };
  const seq = (...steps) => { let n = 0; const fn = async () => steps[Math.min(n++, steps.length - 1)]; fn.calls = () => n; return fn; };
  const timeout = { error: { kind: 'timeout', ms: 15000 } };
  let reader = seq(timeout, good);
  assert.equal((await vibeAccount({ retry: true, reader, wait: 1 })).budget.pct, 10);
  assert.equal(reader.calls(), 2);
  assert.ok(!existsSync(vibeBudgetLog()), 'a read that worked the second time is not a failure');
  reader = seq(timeout, good);
  assert.deepEqual((({ kind, tries }) => [kind, tries])((await vibeAccount({ reader, wait: 1 })).error), ['timeout', 1]);   // the runner's preflight: one try
  reader = seq(timeout, { error: { kind: 'exit', code: 1, detail: 'httpx.ConnectError: nope' } });
  const r = await vibeAccount({ retry: true, reader, wait: 1 });
  assert.deepEqual([r.budget, r.error.kind, r.error.code, r.error.tries, r.error.detail], [undefined, 'exit', 1, 2, 'httpx.ConnectError: nope']);
  reader = seq({ error: { kind: 'no-python' } });
  assert.equal((await vibeAccount({ retry: true, reader, wait: 1 })).error.tries, 1);
  assert.equal(reader.calls(), 1);
  assert.equal((await vibeAccount({ retry: true, wait: 1, reader: seq({ data: { 'billing/budget': { status: 503 } } }) })).error.code, 503);
  assert.equal((await vibeAccount({ retry: true, wait: 1, reader: seq({ data: { unavailable: 'refresh_in_progress' } }) })).error.kind, 'credentials');
  assert.equal((await vibeAccount({ retry: true, wait: 1, reader: seq({ data: { signedIn: false } }) })).signedIn, false);
  const log = readFileSync(vibeBudgetLog(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(log.map((l) => l.kind), ['timeout', 'exit', 'no-python', 'http', 'credentials']);
  assert.ok(log.every((l) => l.ts && l.at === undefined));
});
