// The publisher end of docs/herdr.md against a fake `hc`: which documents a chat keeps, what lands in herdr-core,
// and that newer figures are never replaced by older ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

import { CAN, CONTRACTS, readVersion, checkFiles } from '../scripts/lib/version.mjs';

const at = (f) => fileURLToPath(new URL(`../scripts/${f}`, import.meta.url));
const skip = process.platform === 'win32';
// doc.get / doc.set over JSON-RPC lines; `race` makes the first write lose against somebody else's.
const HC = `#!${process.execPath}
const fs = require('node:fs'), file = process.env.HOME + '/docs.json', log = process.env.HOME + '/hc.log';
if (process.argv[2] !== 'connect') process.exit(1);
if (fs.existsSync(process.env.HOME + '/hc-down')) { fs.closeSync(0); console.error('no core here'); setTimeout(() => process.exit(1), 300); return; }
if (fs.existsSync(process.env.HOME + '/hc-hang')) { fs.writeFileSync(process.env.HOME + '/hc-pid', String(process.pid)); setInterval(() => {}, 1000); return; }
const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const { id, method, params: p } = JSON.parse(l), docs = load(), d = docs[p.name] || { value: null, version: 0 };
  let out;
  if (method === 'doc.get') out = { result: d };
  else {
    const race = process.env.HOME + '/race';
    if (fs.existsSync(race)) { fs.rmSync(race); d.version++; docs[p.name] = d; fs.writeFileSync(file, JSON.stringify(docs)); }
    if (p.version !== d.version) out = { error: { message: 'conflict', data: { kind: 'conflict' } } };
    else { docs[p.name] = { value: p.value, version: d.version + 1 }; fs.writeFileSync(file, JSON.stringify(docs)); fs.appendFileSync(log, p.name + '\\n'); out = { result: { version: d.version + 1 } }; }
  }
  console.log(JSON.stringify({ jsonrpc: '2.0', id, ...out }));
});
`;
function world(t, { hc = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-herdr-')), bin = path.join(dir, 'bin'), cache = path.join(dir, 'cache', 'multiclaude');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const d of [bin, cache, dir + '/config/multiclaude', dir + '/.claude']) mkdirSync(d, { recursive: true });
  symlinkSync(process.execPath, path.join(bin, 'node'));
  if (hc) writeFileSync(path.join(bin, 'hc'), HC, { mode: 0o755 });
  const env = { HOME: dir, USERPROFILE: dir, PATH: bin, XDG_CACHE_HOME: dir + '/cache', XDG_CONFIG_HOME: dir + '/config', XDG_DATA_HOME: dir + '/data', VIBE_HOME: dir + '/.vibe', MULTICLAUDE_USAGE_TTL: '9999999999', MULTICLAUDE_PRICES: 'off',
    HC_TERMINAL_SOCKET: '/run/herdr-core/x.sock', HC_TERMINAL_ID: 't7' };
  const go = (script, args, { input = '', ...extra } = {}) => spawnSync(process.execPath, [at(script), ...args], { env: { ...env, ...extra }, input, encoding: 'utf8', timeout: 60_000 });
  const set = (doc, value, extra = {}) => { const r = go('herdr-activity.mjs', ['set', ...(doc ? ['--doc', doc] : [])], { input: value === undefined ? '' : JSON.stringify(value), ...extra }); assert.equal(r.status, 0, r.stderr); return r; };
  const docs = () => JSON.parse(existsSync(dir + '/docs.json') ? readFileSync(dir + '/docs.json', 'utf8') : '{}');
  writeFileSync(cache + '/usage.txt', 'x');   // with the TTL above: figures count as fresh, so nothing asks a provider
  const usage = (when, pct) => writeFileSync(cache + '/usage.json', JSON.stringify({ at: when, codex: { windows: [{ label: 'wk', pct, reset: 4_000_000_000_000 }] } }));
  const writes = () => (existsSync(dir + '/hc.log') ? readFileSync(dir + '/hc.log', 'utf8').trim().split('\n') : []);
  return { dir, cache, env, go, set, docs, usage, writes };
}

test('which documents a chat keeps: all three inside herdr without switching anything on; the old flag file does not matter', { skip }, (t) => {
  const w = world(t), list = (extra) => w.go('herdr-activity.mjs', ['--documents'], extra).stdout.trim();
  assert.equal(list(), 'activity inbox status');
  writeFileSync(w.dir + '/config/multiclaude/herdr-mascots.on', 'on');
  assert.equal(list(), 'activity inbox status');
  for (const off of ['0', 'off', 'false', 'no']) assert.equal(list({ MULTICLAUDE_INBOX: off }), 'activity status');
  assert.equal(list({ HC_TERMINAL_SOCKET: '' }), '');
  assert.equal(list({ HC_TERMINAL_ID: '' }), '');
  assert.equal(list({ MULTICLAUDE_HERDR: '0' }), '');
});

test('activity and inbox: one document per terminal, credentials out of the inbox, a lost race is tried again, null takes it away', { skip }, (t) => {
  const w = world(t);
  w.set('', { v: 1, terminal: '', at: 5, actors: [{ id: 'main' }] });
  assert.deepEqual(w.docs()['mc-activity-t7'].value, { v: 1, terminal: 't7', at: 5, actors: [{ id: 'main' }] });
  writeFileSync(w.dir + '/race', '');
  w.set('inbox', { v: 1, terminal: '', prompt: 'use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for it' });
  assert.equal(w.docs()['mc-inbox-t7'].value.terminal, 't7');
  assert.doesNotMatch(JSON.stringify(w.docs()), /ghp_abc/);
  w.set('inbox', null);
  assert.equal(w.docs()['mc-inbox-t7'].value, null);
  assert.equal(w.go('herdr-activity.mjs', ['set', '--doc', 'nonsense'], { input: '{}' }).status, 2);
});

test('mc-status: one per machine, the same figures as usage-snapshot.mjs --json, who does what, the add-ons in use', { skip }, (t) => {
  const w = world(t); w.usage(1_000, 40);
  w.set('status');
  const d = w.docs()['mc-status'].value, snap = JSON.parse(w.go('usage-snapshot.mjs', ['--json']).stdout);
  assert.deepEqual([d.v, d.at], [1, 1_000]);
  assert.deepEqual(d.wallets.codex, snap.codex);
  assert.deepEqual(Object.keys(d.routing.kinds).sort(), ['feature', 'hard', 'research', 'review', 'small', 'ui']);
  assert.ok(d.routing.models.length > 5);
  assert.equal(d.routing.delegation, undefined, 'that is a project\'s, not the machine\'s');
  assert.deepEqual(d.addons, []);
  assert.deepEqual(d.plugin, { version: readVersion(), contracts: { ...CONTRACTS }, can: [...CAN], files: checkFiles().state });
  assert.doesNotMatch(JSON.stringify(d), /"pi"|shadow/i);
  assert.equal(d.terminal, undefined);
});

test('mc-status: older figures never replace newer ones, the same ones are not written twice, a changed add-on is', { skip }, (t) => {
  const w = world(t);
  w.usage(5_000, 50); w.set('status');
  w.usage(4_000, 10); w.set('status');
  assert.equal(w.docs()['mc-status'].value.wallets.codex.windows[0].pct, 50);
  w.usage(5_000, 50); w.set('status'); w.set('status');
  assert.equal(w.writes().length, 1);
  writeFileSync(w.dir + '/.claude/settings.json', JSON.stringify({ enabledPlugins: { 'claude-mem@thedotmack': true } }));
  w.set('status');
  assert.deepEqual(w.docs()['mc-status'].value.addons, ['claude-mem']);
  w.usage(6_000, 60); w.set('status');
  assert.equal(w.docs()['mc-status'].value.wallets.codex.windows[0].pct, 60);
});

test('outside herdr nothing is written, not even by hand', { skip }, (t) => {
  const w = world(t); w.usage(1_000, 1);
  for (const doc of ['activity', 'inbox', 'status']) assert.equal(w.go('herdr-activity.mjs', ['set', '--doc', doc], { input: '{}', HC_TERMINAL_SOCKET: '', HC_TERMINAL_ID: '' }).status, 2);
  assert.deepEqual(w.writes(), []);
});

test('hc hangs: the check still answers with the reason, and leaves no hc behind', { skip }, (t) => {
  const w = world(t);
  writeFileSync(w.dir + '/hc-hang', '');
  const r = w.go('herdr-activity.mjs', ['status', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).error, /did not answer/);
  assert.throws(() => process.kill(+readFileSync(w.dir + '/hc-pid', 'utf8'), 0));
});

test('Setup: herdr without a terminal id publishes nothing, and the row says so', { skip }, (t) => {
  const [r] = JSON.parse(world(t).go('setup.mjs', ['status', '--json'], { HC_TERMINAL_ID: '' }).stdout).rows.filter((x) => x.group === 'herdr');
  assert.equal(r.state, 'needs-you'); assert.match(r.why, /HC_TERMINAL_ID/);
});

test('Setup: one herdr row, ready when hc answers, else with what to do; none without herdr', { skip }, (t) => {
  const row = (w, extra) => { const r = w.go('setup.mjs', ['status', '--json'], extra); return JSON.parse(r.stdout).rows.filter((x) => x.group === 'herdr'); };
  const w = world(t), [ok] = row(w);
  assert.deepEqual([ok.id, ok.state, ok.fix], ['herdr', 'ready', null]);
  assert.match(ok.why, /activity, inbox, quotas/);
  writeFileSync(w.dir + '/hc-down', '');
  const [down] = row(w);
  assert.equal(down.state, 'needs-you'); assert.ok(down.fix?.text); assert.match(down.why, /does not answer: .*no core here/);
  const [none] = row(world(t, { hc: false }));
  assert.equal(none.state, 'needs-you'); assert.ok(none.fix?.text); assert.match(none.why, /hc/);
  const out = { HC_TERMINAL_SOCKET: '', HC_TERMINAL_ID: '' };
  assert.deepEqual(row(world(t, { hc: false }), out), []);
  const [idle] = row(world(t), out);
  assert.equal(idle.state, 'ready');
  assert.equal(JSON.parse(w.go('setup.mjs', ['status', '--json']).stdout).rows.some((r) => r.id === 'herdr-mascots'), false);
});

test('mc-status collectStatus includes plugin metadata and falls back to plugin: null when the check fails', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-herdr-st-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const cache = path.join(dir, 'cache', 'multiclaude'), config = path.join(dir, 'config', 'multiclaude'), data = path.join(dir, 'data');
  for (const d of [cache, config, data, path.join(dir, '.claude')]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(cache, 'usage.txt'), 'x');
  writeFileSync(path.join(cache, 'usage.json'), JSON.stringify({ at: 2_000, codex: { windows: [{ label: 'wk', pct: 25, reset: 4_000_000_000_000 }] } }));
  const env = {
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: data,
    PATH: path.dirname(process.execPath),
    XDG_CACHE_HOME: path.join(dir, 'cache'),
    XDG_CONFIG_HOME: path.join(dir, 'config'),
    XDG_DATA_HOME: data,
    VIBE_HOME: path.join(dir, '.vibe'),
    MULTICLAUDE_USAGE_TTL: '9999999999',
    MULTICLAUDE_WALLET_REFRESH: 'off',
    MULTICLAUDE_PRICES: 'off',
  };
  const modUrl = new URL('../scripts/herdr-activity.mjs', import.meta.url).href;
  const run = (code) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  const ok = run(`import { collectStatus } from ${JSON.stringify(modUrl)}; console.log(JSON.stringify(await collectStatus()));`);
  assert.equal(ok.v, 1);
  assert.equal(ok.at, 2_000);
  assert.deepEqual(ok.plugin, { version: readVersion(), contracts: { ...CONTRACTS }, can: [...CAN], files: checkFiles().state });
  assert.doesNotMatch(JSON.stringify(ok), /"pi"|shadow/i);

  const failed = run(`import { collectStatus } from ${JSON.stringify(modUrl)}; console.log(JSON.stringify(await collectStatus({ pluginCheck: () => { throw new Error('broken'); } })));`);
  assert.equal(failed.v, 1);
  assert.equal(failed.at, 2_000);
  assert.equal(failed.plugin, null);
  assert.ok(failed.wallets?.codex);
});
