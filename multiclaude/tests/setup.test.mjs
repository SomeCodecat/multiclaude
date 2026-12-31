// node --test tests/setup.test.mjs — setup.mjs check's Codex login-shell probe: with a fake
// `bash` first on PATH, `bash -lc 'command -v node; command -v git'` reports what the fake
// says, and check passes (both found) or notes (something missing) without changing the fail
// count. Every other CLI is stubbed so the whole check runs hermetically and fast.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const unix = process.platform !== 'win32';
const SETUP = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));

// FAKE_LOGIN_SHELL: both = node+git found · node = only node (git missing) · git = only git · none = neither.
const FAKE_BASH = `#!/usr/bin/env node
const mode = process.env.FAKE_LOGIN_SHELL || 'both';
if (process.argv[2] === '-lc') {
  const out = [];
  if (mode === 'both' || mode === 'node') out.push('/fake/bin/node');
  if (mode === 'both' || mode === 'git') out.push('/usr/bin/git');
  if (out.length) process.stdout.write(out.join('\\n') + '\\n');
  process.exit(mode === 'both' ? 0 : 1);
}
process.exit(0);
`;
const FAKE_CODEX = `#!/usr/bin/env node
if (process.argv[2] === '--version') { console.log('codex-cli 0.0.0-test'); process.exit(0); }
process.exit(0);   // login status: ok
`;
const STUB = '#!/usr/bin/env node\nprocess.exit(1);\n';

function check(t, mode) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-setup-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'bash'), FAKE_BASH, { mode: 0o755 });
  writeFileSync(path.join(bin, 'codex'), FAKE_CODEX, { mode: 0o755 });
  for (const cmd of ['agy', 'vibe', 'pi', 'claude', 'bunx', 'npx']) writeFileSync(path.join(bin, cmd), STUB, { mode: 0o755 });
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: bin + path.delimiter + process.env.PATH, FAKE_LOGIN_SHELL: mode, MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_PRICES: 'off',
  };
  const r = spawnSync(process.execPath, [SETUP, 'check'], { env, encoding: 'utf8', timeout: 120_000 });
  assert.ifError(r.error);
  return (r.stdout || '') + (r.stderr || '');
}

test('setup check: node+git in a login shell passes; a missing tool is a note naming it and the fix, never a fail', { skip: !unix }, (t) => {
  const both = check(t, 'both');
  assert.match(both, /✓ node and git reachable from a login shell \(what Codex runs commands in\)/);

  const none = check(t, 'none');
  assert.doesNotMatch(none, /✓ node and git reachable/);
  assert.match(none, /· node and git not found in a login shell \(bash -lc\)/);
  assert.ok(none.includes('~/.profile') && none.includes('~/.bashrc'), none);
  assert.ok(none.includes(path.dirname(process.execPath)), none);   // the node running setup
  assert.doesNotMatch(none, /✗ [^\n]*login shell/);                  // a note, not a fail

  const nodeOnly = check(t, 'node');
  assert.match(nodeOnly, /· git not found in a login shell \(bash -lc\)/);
  assert.doesNotMatch(nodeOnly, /node and git not found/);

  const gitOnly = check(t, 'git');   // the nvm case: git is a system package, node is not on a login shell's PATH
  assert.match(gitOnly, /· node not found in a login shell \(bash -lc\)/);

  // the note must not change the summary count: same number of ✗ lines in every mode
  const fails = (s) => (s.match(/✗/g) || []).length;
  assert.equal(fails(none), fails(both));
  assert.equal(fails(nodeOnly), fails(both));
});

test('the providers\' own Claude Code plugins are neither offered nor enabled: multiclaude runs their CLIs itself', (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-setup-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'config') };
  const go = (...a) => spawnSync(process.execPath, [SETUP, ...a], { env, encoding: 'utf8', timeout: 30_000 });
  const rows = JSON.parse(go('status', '--json').stdout).rows.filter((r) => r.group === 'addons').map((r) => r.id);
  assert.ok(rows.includes('superpowers'), rows.join());
  for (const name of ['codex', 'agy', 'codex-plugin', 'agy-plugin']) {
    assert.ok(!rows.includes(name), name);
    assert.notEqual(go('addons', 'add', name).status, 0, name);
  }

  const template = JSON.parse(readFileSync(new URL('../setup/settings.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(template.enabledPlugins), ['superpowers@superpowers-marketplace', 'claude-mem@thedotmack', 'multiclaude@multiclaude']);
  assert.deepEqual(Object.keys(template.extraKnownMarketplaces), ['superpowers-marketplace', 'thedotmack', 'multiclaude']);
});
