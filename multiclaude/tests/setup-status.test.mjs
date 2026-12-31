// node --test tests/setup-status.test.mjs — setup.mjs status / fix / addons from an empty home with fake
// CLIs: what a person has to do, one thing per row, and that doing it is offered in words that exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { pluginFilesCheck } from '../scripts/lib/setup-rows.mjs';
import { writeManifest } from '../scripts/lib/version.mjs';

const SETUP = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));
const skip = process.platform === 'win32';
const node = '#!' + process.execPath + '\n';
const CLIS = {
  codex: `const fs = require('node:fs'), a = process.argv.slice(2).join(' '), c = process.env.HOME + '/.codex/models_cache.json';
if (a === '--version') console.log('codex-cli 0.177.4');
else if (a === 'login status') process.exit(process.env.FAKE_CODEX === 'out' ? 1 : 0);
else if (a === 'debug models') { if (process.env.FAKE_CODEX === 'oldlist') process.exit(1); fs.mkdirSync(process.env.HOME + '/.codex', { recursive: true }); fs.writeFileSync(c, JSON.stringify({ client_version: '0.177.4', models: [] })); }`,
  agy: `const a = process.argv.slice(2).join(' ');
if (a === '--version') console.log('1.4.12');
else if (process.env.FAKE_AGY === 'out') { console.error('Authentication required. Please sign in.'); process.exit(1); }
else if (a === 'models') console.log('gemini-4-neon-high\\tNeon');
else console.log('{"remaining_fraction": 0.5}');`,
  claude: `require('node:fs').appendFileSync(process.env.HOME + '/claude-calls', process.argv.slice(2).join(' ') + '\\n');`,
  npx: 'console.log("1.0.0")',
};
function home(t, clis = [], fake = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-set-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const bin = path.join(dir, 'bin'); mkdirSync(bin); mkdirSync(path.join(dir, '.claude'));
  symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const c of clis) writeFileSync(path.join(bin, c), node + CLIS[c], { mode: 0o755 });
  const env = { HOME: dir, USERPROFILE: dir, PATH: bin, XDG_CACHE_HOME: dir + '/cache', XDG_CONFIG_HOME: dir + '/config', XDG_DATA_HOME: dir + '/data', VIBE_HOME: dir + '/.vibe', MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_PRICES: 'off', ...fake };
  const go = (...a) => spawnSync(process.execPath, [SETUP, ...a], { env, encoding: 'utf8', timeout: 60_000 });
  const settings = (v) => writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify(v));
  const read = () => JSON.parse(readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
  const status = () => { const r = go('status', '--json'); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
  return { dir, env, go, settings, read, status, row: (id) => status().rows.find((r) => r.id === id) };
}

test('an empty home: nothing is ready, every row that is not ready has one fix, a missing CLI is off and no failure', { skip }, (t) => {
  const s = home(t).status();
  assert.equal(s.ready, false);
  for (const id of ['codex', 'agy', 'vibe']) assert.equal(s.rows.find((r) => r.id === id).state, 'off');
  for (const r of s.rows) {
    assert.ok(['providers', 'claude', 'addons', 'herdr'].includes(r.group), r.id);
    if (r.state === 'ready') assert.equal(r.fix, null, r.id);
    else assert.ok(r.fix && ['run', 'paste'].includes(r.fix.kind) && r.fix.text && r.why, JSON.stringify(r));
  }
  assert.equal(new Set(s.rows.map((r) => r.id)).size, s.rows.length);
});

test('one ready provider is enough', { skip }, (t) => {
  const s = home(t, ['codex']).status();
  assert.equal(s.ready, true);
  assert.equal(s.rows.find((r) => r.id === 'codex').state, 'ready');
});

test('a signed-out AGY is one row with the sign-in line, not two with different advice', { skip }, (t) => {
  const h = home(t, ['codex', 'agy'], { FAKE_AGY: 'out' });
  const rows = h.status().rows.filter((r) => /agy/i.test(r.id + r.name) && r.group === 'providers');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].state, rows[0].fix.kind, rows[0].fix.text], ['needs-you', 'paste', 'agy']);
  assert.doesNotMatch(h.go('check').stdout, /agy update/);
});

test('a signed-out Codex: the sign-in line', { skip }, (t) => {
  const r = home(t, ['codex'], { FAKE_CODEX: 'out' }).row('codex');
  assert.deepEqual([r.state, r.fix.kind, r.fix.text], ['needs-you', 'paste', 'codex login']);
});

test('a Codex model list that could not be renewed is a row; a renewed one is not', { skip }, (t) => {
  const old = home(t, ['codex'], { FAKE_CODEX: 'oldlist' });
  mkdirSync(old.dir + '/.codex'); writeFileSync(old.dir + '/.codex/models_cache.json', '{"client_version":"0.164.0","models":[]}');
  assert.match(old.row('codex-list').why, /0\.164\.0.*0\.177\.4/);
  assert.equal(home(t, ['codex']).row('codex-list'), undefined);
});

test('signed out, the model list is not asked for: after the sign-in it is renewed by itself', { skip }, (t) => {
  const h = home(t, ['codex'], { FAKE_CODEX: 'out' });
  h.row('codex');
  assert.equal(existsSync(h.dir + '/.codex/models_cache.json'), false);
  assert.equal(existsSync(h.dir + '/cache/multiclaude/codex-catalog.json'), false);
  delete h.env.FAKE_CODEX;
  assert.equal(h.row('codex-list'), undefined);
});

test('a fix that fails says so with its exit code', { skip }, (t) => {
  const h = home(t, ['codex', 'npx']);
  mkdirSync(h.dir + '/.config/ccstatusline', { recursive: true });
  writeFileSync(h.dir + '/.config/ccstatusline/settings.json', '{"not":"one of its files"}');
  const r = h.go('addons', 'add', 'ccstatusline');
  assert.match(r.stdout, /not a ccstatusline config/);
  assert.equal(r.status, 1);
});

test('a plugin entry the person switched off is theirs to switch on: the line to type, not a fix that changes nothing', { skip }, (t) => {
  const h = home(t, ['codex']);
  h.settings({ enabledPlugins: { 'multiclaude@multiclaude': false } });
  const r = h.row('settings');
  assert.deepEqual([r.fix.kind, r.fix.text], ['paste', 'claude plugin enable multiclaude@multiclaude']);
  assert.match(r.why, /switched off/);
});

test('Node on Homebrew is one package; an installed pi without a model is set up, not installed again', { skip }, (t) => {
  const h = home(t, ['codex']);
  writeFileSync(h.dir + '/bin/brew', node, { mode: 0o755 });
  assert.equal(h.row('node-tools').fix.text, 'brew install node');
  writeFileSync(h.dir + '/bin/pi', node, { mode: 0o755 });
  const pi = h.row('pi');
  assert.match(pi.why, /lists no model/);
  assert.equal(pi.fix.text, 'pi');
});

test('an add-on that settings name but switch off is off; under another marketplace it is on', { skip }, (t) => {
  const h = home(t, ['codex']);
  h.settings({ enabledPlugins: { 'superpowers@superpowers-marketplace': false, 'claude-mem@some-fork': true } });
  assert.equal(h.row('superpowers').state, 'off');
  assert.equal(h.row('claude-mem').state, 'ready');
  assert.doesNotMatch(h.go('check').stdout, /✓ superpowers/);
});

test('fix statusline adds the status line, keeps everything else, and the row turns ready', { skip }, (t) => {
  const h = home(t, ['codex', 'npx']);
  h.settings({ theme: 'light' });
  assert.equal(h.row('statusline').state, 'needs-you');
  const r = h.go('fix', 'statusline');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(h.read().theme, 'light');
  assert.match(h.read().statusLine.command, /statusline\.mjs/);
  assert.equal(h.row('statusline').state, 'ready');
});

test('fix all does what a press can do and leaves sign-ins to the person', { skip }, (t) => {
  const h = home(t, ['codex', 'agy', 'npx'], { FAKE_AGY: 'out' });
  assert.equal(h.go('fix', 'all').status, 0);
  const left = h.status().rows.filter((r) => r.state === 'needs-you');
  assert.deepEqual(left.map((r) => r.id), ['agy']);
  const said = h.go('fix', 'agy');
  assert.equal(said.status, 1);
  assert.match(said.stdout + said.stderr, /yourself.*agy/);
});

test('addons add / remove, companions as the old word for it; the providers\' own plugins are not among them', { skip }, (t) => {
  const h = home(t, ['codex', 'claude']);
  h.settings({ enabledPlugins: { 'claude-mem@some-fork': true } });
  for (const a of [['addons', 'add', 'superpowers'], ['companions', 'add', 'claude-mem'], ['addons', 'remove', 'claude-mem']]) {
    const r = h.go(...a); assert.equal(r.status, 0, r.stdout + r.stderr);
  }
  const calls = readFileSync(h.dir + '/claude-calls', 'utf8');
  assert.match(calls, /plugin install superpowers@superpowers-marketplace/);
  assert.match(calls, /plugin uninstall claude-mem@some-fork/);
  for (const name of ['nope', 'codex', 'agy', 'codex-plugin', 'agy-plugin']) assert.notEqual(h.go('addons', 'add', name).status, 0, name);
  const template = JSON.parse(readFileSync(new URL('../setup/settings.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(template.enabledPlugins), ['superpowers@superpowers-marketplace', 'claude-mem@thedotmack', 'multiclaude@multiclaude']);
});

test('pi is offered, says what it lacks, and is not switched on without a model', { skip }, (t) => {
  const h = home(t, ['codex']);
  assert.equal(h.row('pi').state, 'off');
  const no = h.go('addons', 'add', 'pi');
  assert.equal(no.status, 1);
  assert.match(no.stdout, /pi.*not found/i);
  assert.equal(existsSync(h.dir + '/config/multiclaude/pi.on'), false);
  writeFileSync(h.dir + '/bin/pi', node + "console.log('provider  model  context  max-out  thinking  images\\nlocal  coder  32k  8k  yes  no');", { mode: 0o755 });
  assert.equal(h.go('addons', 'add', 'pi').status, 0);
  assert.equal(h.row('pi').state, 'ready');
  assert.equal(h.go('addons', 'remove', 'pi').status, 0);
  assert.equal(h.row('pi').state, 'off');
});

test('every command the check prints exists', { skip }, (t) => {
  for (const [clis, fake] of [[[], {}], [['codex', 'agy'], { FAKE_AGY: 'out', FAKE_CODEX: 'out' }]]) {
    const h = home(t, clis, fake), text = h.go('check').stdout;
    assert.doesNotMatch(text, /(?<![:\w/])setup (apply|companions|fix|addons)/, 'no bare `setup …`');
    for (const m of text.matchAll(/\/multiclaude:setup ([^\n(]+)/g)) {
      const r = h.go(...m[1].replace('<name>', 'superpowers').trim().split(/\s+/), ...(/^apply/.test(m[1]) && !/dry-run/.test(m[1]) ? ['--dry-run'] : []));
      assert.notEqual(r.status, 2, m[0] + '\n' + r.stderr);
    }
  }
});

test('a launcher written by another copy of the plugin is fine (each update moves the folder)', { skip }, (t) => {
  const h = home(t, ['codex', 'npx']);
  h.go('fix', 'statusline');
  const f = h.dir + '/data/multiclaude/statusline.mjs';
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^const FALLBACK = .*$/m, `const FALLBACK = "${path.dirname(path.dirname(SETUP))}/";`));
  assert.equal(h.row('statusline').state, 'ready');
});

test('a provider that is ready is not asked again on every look, one that is not is; --fresh asks all', { skip }, (t) => {
  const h = home(t, ['codex', 'agy']);
  const agy = h.dir + '/bin/agy';
  writeFileSync(agy, node + `require('node:fs').appendFileSync(process.env.HOME + '/agy-calls', 'x');` + CLIS.agy, { mode: 0o755 });
  const asked = () => readFileSync(h.dir + '/agy-calls', 'utf8').length;
  h.status(); const first = asked();
  h.status(); assert.equal(asked(), first);
  h.go('status', '--json', '--fresh'); assert.ok(asked() > first);
  h.env.FAKE_CODEX = 'out'; h.go('status', '--json', '--fresh');
  assert.equal(h.row('codex').state, 'needs-you');
  delete h.env.FAKE_CODEX;
  assert.equal(h.row('codex').state, 'ready');
});

test('apply: a multiclaude plugin from another marketplace gets no second entry', { skip }, (t) => {
  const h = home(t, ['codex', 'npx']);
  h.settings({ enabledPlugins: { 'multiclaude@local': true }, extraKnownMarketplaces: { local: { source: { source: 'directory', path: '/x/multiclaude' } } } });
  h.go('apply');
  assert.deepEqual(Object.keys(h.read().enabledPlugins), ['multiclaude@local']);
});

test('the probe renews an outdated Codex model list, and calls a switched-off plugin off', { skip }, (t) => {
  const h = home(t, ['codex']);
  h.settings({ enabledPlugins: { 'superpowers@superpowers-marketplace': false, 'claude-mem@some-fork': true } });
  mkdirSync(h.dir + '/.codex'); writeFileSync(h.dir + '/.codex/models_cache.json', '{"client_version":"0.164.0","models":[]}');
  const out = spawnSync(process.execPath, [path.join(path.dirname(SETUP), 'probe.mjs')], { env: h.env, encoding: 'utf8', timeout: 60_000 }).stdout;
  assert.match(out, /superpowers=off · claude-mem=enabled/);
  assert.equal(JSON.parse(readFileSync(h.dir + '/.codex/models_cache.json', 'utf8')).client_version, '0.177.4');
});

test('switched off by the person, but still installed: the row says so, with the line for the marketplace it is from', { skip }, (t) => {
  const h = home(t, ['codex']);
  h.settings({ enabledPlugins: { 'multiclaude@mine': false } });
  mkdirSync(h.dir + '/.claude/plugins', { recursive: true });
  writeFileSync(h.dir + '/.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: { 'multiclaude@mine': [{}] } }));
  const r = h.row('settings');
  assert.match(r?.why ?? '', /switched off/);
  assert.equal(r.fix.text, 'claude plugin enable multiclaude@mine');
});

test('plugin files integrity row: ok vs changed vs missing vs development vs unknown', (t) => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'mc-set-files-'));
  t.after(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const root = path.join(base, 'plugin');
  mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
  mkdirSync(path.join(root, 'hooks'), { recursive: true });
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  writeFileSync(path.join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'multiclaude', version: '2.22.5' }) + '\n');
  for (const f of ['hooks/hooks.json', 'hooks/register.tsx', ...['probe', 'dispatch', 'usage-snapshot', 'quota', 'show', 'accounts', 'tracker', 'scorecard', 'failures'].map((n) => `scripts/${n}.mjs`)]) {
    writeFileSync(path.join(root, ...f.split('/')), '// ok\n');
  }

  // unknown (no manifest) -> keep today's fine wording, no row
  assert.deepEqual(pluginFilesCheck(root), { row: null, fine: 'all plugin files are there' });

  // ok -> fine says complete and unchanged, no row
  writeManifest(root);
  assert.deepEqual(pluginFilesCheck(root), { row: null, fine: 'all plugin files are complete and unchanged' });

  // changed -> needs-you row with reinstall paste fix
  writeFileSync(path.join(root, 'scripts', 'dispatch.mjs'), '// tampered\n');
  const ch = pluginFilesCheck(root);
  assert.equal(ch.fine, null);
  assert.equal(ch.row.id, 'files');
  assert.equal(ch.row.group, 'claude');
  assert.equal(ch.row.state, 'needs-you');
  assert.match(ch.row.why, /changed:.*scripts\/dispatch\.mjs/);
  assert.deepEqual(ch.row.fix, { kind: 'paste', label: 'install it again', text: '/plugin install multiclaude@multiclaude' });

  // missing -> needs-you row naming missing file with reinstall paste fix
  writeFileSync(path.join(root, 'scripts', 'dispatch.mjs'), '// ok\n');
  unlinkSync(path.join(root, 'scripts', 'quota.mjs'));
  const miss = pluginFilesCheck(root);
  assert.equal(miss.fine, null);
  assert.equal(miss.row.id, 'files');
  assert.equal(miss.row.state, 'needs-you');
  assert.match(miss.row.why, /missing:.*scripts\/quota\.mjs/);
  assert.equal(miss.row.fix.text, '/plugin install multiclaude@multiclaude');

  // development (.git in parent) -> keeps today's behaviour and wording (no integrity alarm)
  writeFileSync(path.join(root, 'scripts', 'quota.mjs'), '// ok\n');
  writeFileSync(path.join(root, 'scripts', 'dispatch.mjs'), '// local edit\n');
  mkdirSync(path.join(base, '.git'));
  assert.deepEqual(pluginFilesCheck(root), { row: null, fine: 'all plugin files are there' });
  rmSync(path.join(base, '.git'), { recursive: true, force: true });

  // End-to-end setupStatus({ pluginRoot }) in an isolated temp home surfaces the row for changed files.
  const homeDir = path.join(base, 'home');
  mkdirSync(path.join(homeDir, '.claude'), { recursive: true });
  const env = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    APPDATA: path.join(homeDir, 'data'),
    PATH: path.dirname(process.execPath),
    XDG_CACHE_HOME: path.join(homeDir, 'cache'),
    XDG_CONFIG_HOME: path.join(homeDir, 'config'),
    XDG_DATA_HOME: path.join(homeDir, 'data'),
    VIBE_HOME: path.join(homeDir, '.vibe'),
    MULTICLAUDE_WALLET_REFRESH: 'off',
    MULTICLAUDE_PRICES: 'off',
  };
  const modUrl = new URL('../scripts/lib/setup-rows.mjs', import.meta.url).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { setupStatus } from ${JSON.stringify(modUrl)}; console.log(JSON.stringify(await setupStatus({ pluginRoot: ${JSON.stringify(root)} })));`], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  const st = JSON.parse(r.stdout);
  const fRow = st.rows.find((x) => x.id === 'files');
  assert.ok(fRow, 'files row present in setupStatus');
  assert.equal(fRow.state, 'needs-you');
  assert.match(fRow.why, /changed:.*scripts\/dispatch\.mjs/);
  assert.equal(fRow.fix.text, '/plugin install multiclaude@multiclaude');
});
