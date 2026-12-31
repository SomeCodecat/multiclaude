// node --test tests/version.test.mjs — plugin version, contract versions, UI capabilities (`can`),
// and file integrity states (ok / changed / missing / development / unknown) + repository manifest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { CAN, CONTRACTS, MANIFEST_FILE, PLUGIN_ROOT, RUNTIME_DIRS, RUNTIME_FILES, checkFiles, collectManifestFiles, hashFile, pluginInfo, writeManifest } from '../scripts/lib/version.mjs';

const VERSION_CLI = fileURLToPath(new URL('../scripts/version.mjs', import.meta.url));
const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');

function makeTempPlugin(t, version = '2.22.5') {
  const base = mkdtempSync(path.join(os.tmpdir(), 'mc-ver-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const root = path.join(base, 'plugin');
  mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(path.join(root, 'scripts', 'lib'), { recursive: true });
  mkdirSync(path.join(root, 'hooks'), { recursive: true });
  writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'multiclaude', version }, null, 2) + '\n');
  writeFileSync(path.join(root, 'scripts', 'dispatch.mjs'), 'console.log("dispatch");\n');
  writeFileSync(path.join(root, 'scripts', 'lib', 'files.mjs'), 'export const ok = true;\n');
  writeFileSync(path.join(root, 'hooks', 'hooks.json'), '{}\n');
  return { base, root };
}

test('states: ok (extra files ignored), changed, missing, development (.git dir and file), unknown (missing/version mismatch/bad json)', (t) => {
  const { base, root } = makeTempPlugin(t);

  // No manifest yet -> unknown
  assert.deepEqual(pluginInfo(root).files, { state: 'unknown', changed: [], missing: [] });

  // Write manifest -> ok
  const wrote = writeManifest(root);
  assert.equal(wrote.version, '2.22.5');
  assert.equal(wrote.count, 4);
  const ok = pluginInfo(root);
  assert.equal(ok.v, 1);
  assert.equal(ok.version, '2.22.5');
  assert.deepEqual(ok.contracts, { ...CONTRACTS });
  assert.deepEqual(ok.can, [...CAN]);
  assert.deepEqual(ok.files, { state: 'ok', changed: [], missing: [] });

  // Extra marker files in the install dir are ignored
  writeFileSync(path.join(root, '.install-marker'), 'cached\n');
  writeFileSync(path.join(root, 'scripts', 'extra.txt'), 'ignored\n');
  assert.deepEqual(checkFiles(root), { state: 'ok', changed: [], missing: [] });

  // Changed file -> state 'changed'
  const orig = readFileSync(path.join(root, 'scripts', 'dispatch.mjs'), 'utf8');
  writeFileSync(path.join(root, 'scripts', 'dispatch.mjs'), orig + '// modified\n');
  assert.deepEqual(checkFiles(root), { state: 'changed', changed: ['scripts/dispatch.mjs'], missing: [] });

  // Missing file -> state 'missing' (changed still reported too)
  unlinkSync(path.join(root, 'hooks', 'hooks.json'));
  assert.deepEqual(checkFiles(root), { state: 'missing', changed: ['scripts/dispatch.mjs'], missing: ['hooks/hooks.json'] });

  // Restore changed file, keep missing -> missing only
  writeFileSync(path.join(root, 'scripts', 'dispatch.mjs'), orig);
  assert.deepEqual(checkFiles(root), { state: 'missing', changed: [], missing: ['hooks/hooks.json'] });

  // Development: .git dir in parent folder suppresses all file alarms
  mkdirSync(path.join(base, '.git'));
  assert.deepEqual(checkFiles(root), { state: 'development', changed: [], missing: [] });
  rmSync(path.join(base, '.git'), { recursive: true, force: true });

  // Development: .git worktree file in parent folder works too
  writeFileSync(path.join(base, '.git'), 'gitdir: /somewhere/worktrees/x\n');
  assert.deepEqual(checkFiles(root), { state: 'development', changed: [], missing: [] });
  unlinkSync(path.join(base, '.git'));

  // Unknown: manifest version differs from plugin.json
  writeFileSync(path.join(root, 'hooks', 'hooks.json'), '{}\n');
  writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'multiclaude', version: '2.99.0' }) + '\n');
  assert.deepEqual(checkFiles(root), { state: 'unknown', changed: [], missing: [] });

  // Unknown: corrupt manifest
  writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'multiclaude', version: '2.22.5' }) + '\n');
  writeFileSync(path.join(root, MANIFEST_FILE), '{not json');
  assert.deepEqual(checkFiles(root), { state: 'unknown', changed: [], missing: [] });
});

test('CRLF vs LF line endings produce identical hashes and stay ok', (t) => {
  const { root } = makeTempPlugin(t);
  writeManifest(root);
  const f = path.join(root, 'scripts', 'dispatch.mjs');
  const lf = readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  const hLf = hashFile(f);
  writeFileSync(f, lf.replace(/\n/g, '\r\n'));
  const hCrlf = hashFile(f);
  assert.equal(hCrlf, hLf);
  assert.deepEqual(checkFiles(root), { state: 'ok', changed: [], missing: [] });
});

test('every word in `can` is accepted by its real script', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-can-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const cache = path.join(dir, 'cache'), config = path.join(dir, 'config'), data = path.join(dir, 'data');
  for (const d of [cache, config, data, path.join(dir, '.claude')]) mkdirSync(d, { recursive: true });
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: data,
    PATH: path.dirname(process.execPath),
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: config,
    XDG_DATA_HOME: data,
    CLAUDE_CONFIG_DIR: path.join(dir, '.claude'),
    CODEX_HOME: path.join(dir, '.codex'),
    VIBE_HOME: path.join(dir, '.vibe'),
    MULTICLAUDE_ACCOUNTS_DIR: path.join(data, 'multiclaude', 'accounts'),
    MULTICLAUDE_CREDMAN_FAKE: path.join(dir, 'credman.json'),
    MULTICLAUDE_PRICES: 'off',
    MULTICLAUDE_WALLET_REFRESH: 'off',
    MULTICLAUDE_USAGE_TTL: '9999999999',
    HC_TERMINAL_SOCKET: '',
    HC_TERMINAL_ID: '',
  };

  // Exact script + argument probe for every word in CAN.
  const PROBES = {
    accounts: ['accounts.mjs', ['list', '--json']],
    addons: ['setup.mjs', ['addons']],
    cancel: ['dispatch.mjs', ['--cancel', 'no-such-job']],
    delegation: ['routing.mjs', ['delegation', 'status', '--json']],
    delete: ['dispatch.mjs', ['--delete', 'no-such-job', '--transcripts', '--json']],
    extend: ['dispatch.mjs', ['--extend', 'no-such-job', '60']],
    failures: ['failures.mjs', ['--json']],
    grade: ['scorecard.mjs', ['grade', 'no-such-job', 'pass']],
    herdr: ['herdr-activity.mjs', ['status', '--json']],
    price: ['price.mjs', ['--usage', '{}']],
    routing: ['routing.mjs', ['--json']],
    scorecard: ['scorecard.mjs', ['--json']],
    'setup-fix': ['setup.mjs', ['fix', 'files']],
    'setup-status': ['setup.mjs', ['status', '--json']],
    'take-drop': [
      ['dispatch.mjs', ['--take', 'no-such-job']],
      ['dispatch.mjs', ['--drop', 'no-such-job']],
    ],
    usage: ['tracker.mjs', ['today', '--json', '--no-scan']],
    version: ['version.mjs', ['--json']],
    wallets: ['usage-snapshot.mjs', ['--json']],
    watch: ['watch.mjs', ['no-such-job', '--no-follow']],
    work: ['dispatch.mjs', ['codex', '--model', 'gpt-5-codex', '--work', 'feature', '--no-preflight']],
  };

  assert.deepEqual(Object.keys(PROBES).sort(), [...CAN].sort(), 'every CAN word must have a probe');
  // Never leak pi or shadow into `can` (pi add-on may be off).
  for (const w of CAN) assert.doesNotMatch(w, /^(pi|shadow)/i);

  const runProbe = (word, script, args) => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { env, input: '', encoding: 'utf8', timeout: 30_000 });
    const out = (r.stdout || '') + '\n' + (r.stderr || '');
    assert.doesNotMatch(out, /unknown (flag|argument|command|document)/i, `${word}: ${script} ${args.join(' ')}\n${out}`);
    if (word !== 'work') assert.notEqual(r.status, 2, `${word}: ${script} ${args.join(' ')} exited 2:\n${out}`);
    else assert.match(out, /empty prompt|prompt/i, `work: --work should parse and reach prompt check:\n${out}`);
  };

  for (const word of CAN) {
    const spec = PROBES[word];
    if (Array.isArray(spec[0])) for (const [s, a] of spec) runProbe(word, s, a);
    else runProbe(word, spec[0], spec[1]);
  }
});

test('contracts match the v: N written by hooks/herdr.ts and scripts/herdr-activity.mjs', () => {
  const herdrTs = readFileSync(path.join(PLUGIN_ROOT, 'hooks', 'herdr.ts'), 'utf8');
  const activityV = /publishActivity[\s\S]*?const doc = \{\s*v:\s*(\d+)/.exec(herdrTs);
  const inboxV = /publishInbox[\s\S]*?const doc = \{\s*v:\s*(\d+)/.exec(herdrTs);
  assert.ok(activityV, 'found activity v in hooks/herdr.ts');
  assert.ok(inboxV, 'found inbox v in hooks/herdr.ts');
  assert.equal(Number(activityV[1]), CONTRACTS.activity);
  assert.equal(Number(inboxV[1]), CONTRACTS.inbox);

  const herdrMjs = readFileSync(path.join(SCRIPTS, 'herdr-activity.mjs'), 'utf8');
  assert.match(herdrMjs, /v:\s*CONTRACTS\.status/);
});

test('repository checksums.json is valid JSON, sorted, matches plugin.json, contains only existing runtime files, and verifies fast', (t) => {
  const manifestPath = path.join(PLUGIN_ROOT, MANIFEST_FILE);
  assert.ok(existsSync(manifestPath), 'multiclaude/checksums.json exists');
  const raw = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(raw);
  const pkg = JSON.parse(readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);

  const keys = Object.keys(manifest.files);
  assert.ok(keys.length > 20);
  assert.deepEqual(keys, [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), 'keys sorted');
  for (const k of keys) {
    assert.ok(!k.includes('\\'), `slash path only: ${k}`);
    assert.ok(!k.startsWith('tests/'), `must not include tests/: ${k}`);
    assert.notEqual(k, MANIFEST_FILE, 'must not include itself');
    assert.match(manifest.files[k], /^[0-9a-f]{64}$/, `sha256 hex: ${k}`);
    const full = path.join(PLUGIN_ROOT, ...k.split('/'));
    assert.ok(existsSync(full), `manifest file exists: ${k}`);
    assert.equal(hashFile(full), manifest.files[k], `manifest hash matches current file: ${k}`);
  }
  assert.deepEqual(manifest.files, collectManifestFiles(PLUGIN_ROOT), 'manifest covers all current runtime files');

  // Verify speed (< 300ms) on a full installed copy outside git.
  const copy = mkdtempSync(path.join(os.tmpdir(), 'mc-full-'));
  t.after(() => rmSync(copy, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const d of RUNTIME_DIRS) cpSync(path.join(PLUGIN_ROOT, d), path.join(copy, d), { recursive: true });
  for (const f of RUNTIME_FILES) {
    mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
    cpSync(path.join(PLUGIN_ROOT, f), path.join(copy, f));
  }
  cpSync(manifestPath, path.join(copy, MANIFEST_FILE));

  const t0 = performance.now();
  const info = pluginInfo(copy);
  const ms = performance.now() - t0;
  assert.equal(info.files.state, 'ok');
  assert.ok(ms < 300, `check took ${ms.toFixed(1)} ms (limit 300 ms)`);
});

test('version.mjs CLI prints plain text and --json', () => {
  const plain = spawnSync(process.execPath, [VERSION_CLI], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /^multiclaude \d+\.\d+\.\d+/);

  const json = spawnSync(process.execPath, [VERSION_CLI, '--json'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(json.status, 0, json.stderr);
  const data = JSON.parse(json.stdout);
  assert.equal(data.v, 1);
  assert.equal(typeof data.version, 'string');
  assert.deepEqual(data.contracts, { ...CONTRACTS });
  assert.deepEqual(data.can, [...CAN]);
  assert.equal(data.files.state, checkFiles().state);   // 'development' in a checkout, 'ok' in an unpacked copy

  const bad = spawnSync(process.execPath, [VERSION_CLI, '--nope'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(bad.status, 2);
});
