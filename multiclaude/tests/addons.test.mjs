// node --test tests/addons.test.mjs — the pi add-on's switch: who gets it on the first start of 3.0,
// and that nothing the plugin prints names pi while it is off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { piOn, setPi, migratePi } from '../scripts/lib/addons.mjs';
import { cacheDir, configDir } from '../scripts/lib/dirs.mjs';

const S = (f) => fileURLToPath(new URL('../scripts/' + f, import.meta.url));
const DAY = 86400_000;
function home(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-addons-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_DATA_HOME: path.join(dir, 'data'), APPDATA: path.join(dir, 'config'), LOCALAPPDATA: path.join(dir, 'cache'), PATH: path.join(dir, 'bin') };
  for (const d of [configDir(env), cacheDir(env), env.PATH]) mkdirSync(d, { recursive: true });
  return env;
}
const run = (env, ageDays) => writeFileSync(path.join(cacheDir(env), 'runs.jsonl'),
  JSON.stringify({ ts: new Date(Date.now() - 2 * DAY).toISOString(), delegate: 'agy' }) + '\n'
  + JSON.stringify({ ts: new Date(Date.now() - ageDays * DAY).toISOString(), delegate: 'pi', job: 'j1', model: 'coder', status: 'SUCCESS' }) + '\n');

test('never used pi: stays off', (t) => {
  const env = home(t);
  assert.equal(migratePi(env, { shadowsOn: false }), 'none');
  assert.equal(piOn(env), false);
});

for (const [name, seed, shadowsOn] of [
  ['a pi.json', (env) => writeFileSync(path.join(configDir(env), 'pi.json'), '{}')],
  ['a pi-rules.md', (env) => writeFileSync(path.join(configDir(env), 'pi-rules.md'), '- rule\n')],
  ['a pi run 89 days ago', (env) => run(env, 89)],
  ['shadows switched on', () => {}, true],
]) test(`used before (${name}): switched on by itself, once`, (t) => {
  const env = home(t); seed(env);
  assert.equal(migratePi(env, { shadowsOn: !!shadowsOn }), 'switched-on');
  assert.equal(piOn(env), true);
  assert.equal(migratePi(env, { shadowsOn: !!shadowsOn }), 'kept');
});

test('a pi run 91 days ago is not a use', (t) => {
  const env = home(t); run(env, 91);
  assert.equal(migratePi(env, { shadowsOn: false }), 'none');
  assert.equal(piOn(env), false);
});

test('switched off by the person: no later start switches it on again', (t) => {
  const env = home(t); run(env, 1);
  setPi(false, env);
  assert.equal(migratePi(env, { shadowsOn: true }), 'none');
  assert.equal(piOn(env), false);
});

test('switching off keeps the settings and rules', (t) => {
  const env = home(t);
  const file = path.join(configDir(env), 'pi.json');
  writeFileSync(file, '{"parallel":3}');
  setPi(true, env); setPi(false, env);
  assert.equal(existsSync(file), true);
});

test('off: wallet line, probe, card and quota name neither pi nor shadows; on: they do', { skip: process.platform === 'win32' }, (t) => {
  const env = home(t); run(env, 1);
  const bin = path.join(env.PATH, 'pi');
  writeFileSync(bin, `#!${process.execPath}\nconsole.log('provider  model  context  max-out  thinking  images\\nlocal  coder  32k  8k  yes  no');\n`);
  chmodSync(bin, 0o755);
  const said = () => [['usage-snapshot.mjs', '--force'], ['usage-snapshot.mjs', '--statusline'], ['probe.mjs'], ['probe.mjs', '--card'], ['quota.mjs'], ['setup.mjs'], ['scorecard.mjs'], ['failures.mjs'], ['tracker.mjs', 'all']].map(([f, ...a]) => {
    const r = spawnSync(process.execPath, [S(f), ...a], { env: { ...env, MULTICLAUDE_PRICES: 'off', MULTICLAUDE_WALLET_ROWS: 'on' }, encoding: 'utf8', input: '', timeout: 60_000 });
    return [f + a.join(' '), r.stdout + r.stderr];
  });
  for (const [what, text] of said()) assert.doesNotMatch(text, /\bpi\b|shadow/i, what);
  setPi(true, env);
  const on = Object.fromEntries(said());
  assert.match(on['usage-snapshot.mjs--force'], /PI no quota/);
  assert.match(on['probe.mjs'], /pi: +present — TRIAL/);
  assert.match(on['probe.mjs--card'], /^ {2}pi +trial/m);
  assert.match(on['scorecard.mjs'], /◆ pi/);
  assert.match(on['quota.mjs'], /▌ PI/);
});

test('off: a graded pi run and cached pi spend stay out of the scorecard and the wallets', (t) => {
  const env = home(t);
  writeFileSync(path.join(cacheDir(env), 'grades.jsonl'), JSON.stringify({ ts: new Date().toISOString(), job: 'j1', delegate: 'pi', model: 'coder', status: 'SUCCESS', grade: 'pass' }) + '\n');
  writeFileSync(path.join(cacheDir(env), 'usage.json'), JSON.stringify({ at: Date.now(), pi: { installed: true, unlimited: true, today: { usd: 1, runs: 1 }, d7: { usd: 1, runs: 1 } } }));
  const out = (f, ...a) => spawnSync(process.execPath, [S(f), ...a], { env, encoding: 'utf8', timeout: 20000 }).stdout;
  setPi(false, env);
  assert.deepEqual(JSON.parse(out('scorecard.mjs', 'all', '--json')).rows, []);
  assert.equal(JSON.parse(out('usage-snapshot.mjs', '--json')).pi, undefined);
  setPi(true, env);
  assert.equal(JSON.parse(out('scorecard.mjs', 'all', '--json')).rows.length, 1);
  assert.ok(JSON.parse(out('usage-snapshot.mjs', '--json')).pi);
});

test('the first start of 3.0 without pi: the kept wallet line that still names it goes', (t) => {
  const env = home(t), kept = path.join(cacheDir(env), 'usage.txt');
  writeFileSync(kept, '[multiclaude wallets] CODEX 5h 1% | PI no quota');
  migratePi(env, { shadowsOn: false });
  assert.equal(existsSync(kept), false);
});
