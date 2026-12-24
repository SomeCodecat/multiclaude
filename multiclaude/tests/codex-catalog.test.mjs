// node --test tests/codex-catalog.test.mjs — lib/models.mjs repairCodexCatalog(): a model list written by
// another Codex version hides models; `codex debug models` of the installed one rewrites it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const LIB = new URL('../scripts/lib/models.mjs', import.meta.url).href;
const FAKE = `#!/usr/bin/env node
const fs = require('node:fs'), a = process.argv.slice(2).join(' ');
fs.appendFileSync(process.env.HOME + '/calls', a + '\\n');
if (a === '--version') console.log('codex-cli 0.177.4');
else if (a === 'login status') process.exit(process.env.FAKE === 'signed-out' ? 1 : 0);
else if (a === 'debug models' && process.env.FAKE !== 'broken') fs.writeFileSync(process.env.HOME + '/.codex/models_cache.json', JSON.stringify({ client_version: '0.177.4', models: [{ slug: 'new' }] }));
else process.exit(1);
`;
function setup(t, version, fake = '') {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-cat-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(path.join(home, 'bin')); mkdirSync(path.join(home, '.codex'));
  writeFileSync(path.join(home, 'bin', 'codex'), FAKE, { mode: 0o755 });
  if (version) writeFileSync(path.join(home, '.codex', 'models_cache.json'), JSON.stringify({ client_version: version, models: [{ slug: 'old' }] }));
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), PATH: path.join(home, 'bin') + path.delimiter + process.env.PATH, FAKE: fake };
  const repair = (o = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { repairCodexCatalog } from ${JSON.stringify(LIB)}; console.log(await repairCodexCatalog(${JSON.stringify(o)}))`], { env, encoding: 'utf8' }).stdout.trim();
  const asked = () => (existsSync(path.join(home, 'calls')) ? readFileSync(path.join(home, 'calls'), 'utf8').split('\n').filter((l) => l === 'debug models').length : 0);
  return { home, repair, asked };
}
const skip = process.platform === 'win32';

test('a list from an older version is rewritten, once', { skip }, (t) => {
  const s = setup(t, '0.164.0');
  assert.equal(s.repair(), 'repaired');
  assert.equal(s.repair(), 'fine');
  assert.equal(s.asked(), 1);
});

test('the same version: the list is not asked for', { skip }, (t) => {
  const s = setup(t, '0.177.4');
  assert.equal(s.repair(), 'fine');
  assert.equal(s.asked(), 0);
});

test('no list yet (Codex never ran): written', { skip }, (t) => {
  assert.equal(setup(t, null).repair(), 'repaired');
});

test('a failed repair is tried once per version pair, and again when the person asks', { skip }, (t) => {
  const s = setup(t, '0.164.0', 'broken');
  assert.equal(s.repair(), 'failed');
  assert.equal(s.repair(), 'failed');
  assert.equal(s.asked(), 1);
  assert.equal(s.repair({ again: true }), 'failed');
  assert.equal(s.asked(), 2);
});

test('signed out it can only fail: not tried, and not counted as tried', { skip }, (t) => {
  const s = setup(t, '0.164.0', 'signed-out');
  assert.equal(s.repair(), 'signed-out');
  assert.equal(s.asked(), 0);
  assert.equal(existsSync(path.join(s.home, 'cache', 'multiclaude', 'codex-catalog.json')), false);
});
