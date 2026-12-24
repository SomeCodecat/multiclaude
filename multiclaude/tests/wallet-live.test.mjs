// node --test tests/wallet-live.test.mjs — wallets are read live before a job is started: Codex
// answers `account/rateLimits/read` itself (no model run), old figures are dropped at their reset,
// a failed read keeps the last good figures, and a spent wallet is refused before anything runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { codexFromLive, codexState, agyPoolState, settleFacts } from '../scripts/lib/wallets.mjs';

const unix = process.platform !== 'win32';
const S = (f) => fileURLToPath(new URL('../scripts/' + f, import.meta.url));
const NOW = Date.now(), sec = (ms) => Math.round((NOW + ms) / 1000), H = 3600_000;
const live = (five, week, more = {}, reached = null) => ({
  ordinaryUsageAllowed: true,
  rateLimits: { limitId: 'codex', primary: { usedPercent: five, windowDurationMins: 300, resetsAt: sec(2 * H) }, secondary: { usedPercent: week, windowDurationMins: 10080, resetsAt: sec(50 * H) }, credits: { hasCredits: false, unlimited: false, balance: '0' }, planType: 'plus', rateLimitReachedType: reached },
  rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'x', status: 'available', expiresAt: sec(30 * H) }] }, ...more,
});

test('Codex live answer: windows, plan, and room left', () => {
  const c = codexFromLive(live(18, 65), NOW);
  assert.deepEqual(c.windows.map((w) => [w.label, w.pct]), [['5h', 18], ['wk', 65]]);
  assert.equal(c.plan, 'plus');
  assert.equal(c.source, 'live');
  assert.equal(codexState(c).out, false);
  assert.equal(c.resets.count, 1);
});

test('Codex is out when the backend says so, whatever the percentages read, until the full window resets', () => {
  const st = codexState(codexFromLive(live(100, 65, { ordinaryUsageAllowed: false }, 'rate_limit_reached'), NOW));
  assert.equal(st.out, true);
  assert.ok(Math.abs(st.until - (NOW + 2 * H)) < 2000);
  // both windows spent: only the later reset helps
  assert.ok(Math.abs(codexState(codexFromLive(live(100, 100, { ordinaryUsageAllowed: false }), NOW)).until - (NOW + 50 * H)) < 2000);
  assert.equal(codexState(codexFromLive(live(40, 40, { ordinaryUsageAllowed: false }), NOW)).out, true);
  // bought credits carry on past a full window
  assert.equal(codexState(codexFromLive({ ...live(100, 65), ordinaryUsageAllowed: false, rateLimits: { ...live(100, 65).rateLimits, credits: { hasCredits: true, unlimited: false, balance: '20' } } }, NOW)).out, false);
});

test('99 % used is no room for a job (2026-12-19: started at 99 %, refused by the provider)', () => {
  assert.equal(codexState(codexFromLive(live(99, 29), NOW)).out, true);
  assert.equal(codexState(codexFromLive(live(97, 29), NOW)).out, false);
});

test('AGY pool: the reset that frees it is the latest of its full windows; a passed reset is no longer full', () => {
  assert.equal(agyPoolState({ fiveHour: { pct: 100, resetSec: 600 }, weekly: { pct: 100, resetSec: 90000 } }).resetSec, 90000);
  assert.equal(agyPoolState({ fiveHour: { pct: 99.6, resetSec: 600 }, weekly: { pct: 20, resetSec: 90000 } }).resetSec, 600);
  assert.equal(agyPoolState({ fiveHour: { pct: 100, resetSec: -5 }, weekly: { pct: 20, resetSec: 90000 } }).exhausted, false);
});

test('settleFacts: figures older than their own reset read as 0 % and block nothing', () => {
  const f = settleFacts({
    codex: { windows: [{ label: '5h', pct: 99, reset: NOW - 1000 }, { label: 'wk', pct: 29, reset: NOW + H }], exhausted: true, until: NOW - 1000 },
    agy: { claude: { fiveHour: 10, weekly: 100, fiveHourReset: NOW + H, weeklyReset: NOW - 1, exhausted: true, until: NOW - 1 }, gemini: { fiveHour: 100, weekly: 30, fiveHourReset: NOW + H, weeklyReset: NOW + 9 * H, exhausted: true, until: NOW + H } },
    vibe: { pct: 100, exhausted: true, reset: NOW - 1 },
    claude: { pool: 1, fiveHour: 80, fiveHourReset: NOW - 1, sevenDay: 20, sevenDayReset: NOW + H },
  }, NOW);
  assert.deepEqual([f.codex.windows[0].pct, f.codex.windows[1].pct, f.codex.exhausted], [0, 29, false]);
  assert.deepEqual([f.agy.claude.weekly, f.agy.claude.exhausted, f.agy.gemini.exhausted], [0, false, true]);
  assert.deepEqual([f.vibe.pct, f.vibe.exhausted, f.claude.fiveHour, f.claude.sevenDay], [0, false, 0, 20]);
});

// ── end to end with fake CLIs ──
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require('fs'), log = process.env.FAKE_LOG;
fs.appendFileSync(log, process.argv.slice(2, 3).join(' ') + '\\n');
if (process.argv[2] !== 'app-server') process.exit(1);
if (process.env.FAKE_CODEX === 'dead') process.exit(1);
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined || process.env.FAKE_CODEX === 'hang') return;
  const say = (o) => process.stdout.write(JSON.stringify({ id: m.id, ...o }) + '\\n');
  if (m.method === 'initialize') return say({ result: {} });
  say(process.env.FAKE_CODEX === 'error' ? { error: { code: -32600, message: 'not signed in' } } : { result: JSON.parse(fs.readFileSync(process.env.FAKE_LIMITS, 'utf8')) });
});
`;
const FAKE_AGY = `#!/usr/bin/env node
const fs = require('fs');
if (process.env.FAKE_AGY === 'dead') { console.error('offline'); process.exit(1); }
const b = (id, window, used) => ({ id, window, remaining_fraction: 1 - used / 100, reset_time: new Date(Date.now() + 5 * 3600e3).toISOString() });
console.log(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [b('gemini-5h', '5h', 20), b('gemini-weekly', 'weekly', 50)] }, { name: 'Claude and GPT models', buckets: [b('3p-5h', '5h', 0), b('3p-weekly', 'weekly', 100)] }] } } }));
`;
function box(t, limits) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-live-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin'), cache = path.join(home, 'multiclaude'), log = path.join(home, 'calls.log'), lim = path.join(home, 'limits.json');
  for (const d of [bin, cache]) mkdirSync(d);
  writeFileSync(log, '');
  const set = (l) => writeFileSync(lim, JSON.stringify(l));
  set(limits);
  writeFileSync(path.join(bin, 'codex'), FAKE_CODEX, { mode: 0o755 });
  writeFileSync(path.join(bin, 'agy'), FAKE_AGY, { mode: 0o755 });
  for (const c of ['pi', 'vibe', 'bunx', 'npx']) writeFileSync(path.join(bin, c), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, MULTICLAUDE_ACCOUNTS_DIR: path.join(home, 'acc'),
    PATH: bin + path.delimiter + path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin', MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_PRICES: 'off', MULTICLAUDE_VIBE_BUDGET: 'off', FAKE_LOG: log, FAKE_LIMITS: lim };
  delete env.CLAUDE_CONFIG_DIR;
  const go = (script, args, more = {}, input = '') => spawnSync(process.execPath, [S(script), ...args], { env: { ...env, ...more }, input, encoding: 'utf8', timeout: 40_000 });
  const facts = (...a) => JSON.parse(go('usage-snapshot.mjs', ['--json', ...a]).stdout);
  return { go, set, facts, cache, calls: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
}

test('the runner refuses Codex on the live figure, before a model call', { skip: !unix }, (t) => {
  const b = box(t, live(100, 40, { ordinaryUsageAllowed: false }, 'rate_limit_reached'));
  const r = b.go('dispatch.mjs', ['codex', '--model', 'gpt-test'], {}, 'do it');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /status=QUOTA .*preflight pool=codex until=/);
  assert.deepEqual(b.calls(), ['app-server'], 'no exec call');
});

test('--fresh re-reads one wallet and keeps the others', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40));
  writeFileSync(path.join(b.cache, 'usage.txt'), 'line\n');
  writeFileSync(path.join(b.cache, 'usage.json'), JSON.stringify({ at: Date.now() - 100_000, codex: { windows: [{ label: '5h', pct: 5, reset: NOW + H }], exhausted: false }, vibe: { pct: 7 } }));
  assert.equal(b.facts().codex.windows[0].pct, 5, 'a plain read stays on the cache');
  b.set(live(100, 40, { ordinaryUsageAllowed: false }));
  const f = b.facts('--fresh', 'codex');
  assert.equal(f.codex.exhausted, true);
  assert.equal(f.vibe.pct, 7);
  assert.equal(b.facts().codex.exhausted, true, 'saved for the next reader');
  const g = b.facts('--fresh', 'claude');   // an AGY pool name
  assert.deepEqual([g.agy.claude.exhausted, g.agy.gemini.exhausted], [true, false]);
});

test('Codex live read fails (dead, refused, silent): the logs answer instead, in bounded time', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40));
  for (const mode of ['dead', 'error', 'hang']) {
    const t0 = Date.now();
    const r = b.go('usage-snapshot.mjs', ['--json', '--fresh', 'codex'], { FAKE_CODEX: mode });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(Date.now() - t0 < 7500, mode);
  }
});

test('a failed AGY read keeps the last figures for a while, marked stale', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40));
  assert.equal(b.facts('--force').agy.claude.exhausted, true);
  const r = JSON.parse(b.go('usage-snapshot.mjs', ['--json', '--force'], { FAKE_AGY: 'dead' }).stdout);
  assert.equal(r.agy.claude.exhausted, true, 'a spent pool does not turn free because one read failed');
  assert.ok(r.agyStale);
  assert.ok(existsSync(path.join(b.cache, 'usage.json')));
});
