// node --test tests/wallet-live.test.mjs — wallets are read live before a job is started: Codex
// answers `account/rateLimits/read` itself (no model run), old figures are dropped at their reset,
// a failed read keeps the last good figures, and a spent wallet is refused before anything runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, rmdirSync, utimesSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { codexFromLive, codexState, agyPoolState, settleFacts, vibeUsage } from '../scripts/lib/wallets.mjs';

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
if (process.env.FAKE_CODEX === 'stubborn') { fs.writeFileSync(log + '.pid', String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined || ['hang', 'stubborn'].includes(process.env.FAKE_CODEX)) return;
  const say = (o) => process.stdout.write(JSON.stringify({ id: m.id, ...o }) + '\\n');
  if (m.method === 'initialize') return say({ result: {} });
  setTimeout(() => say(process.env.FAKE_CODEX === 'error' ? { error: { code: -32600, message: 'not signed in' } } : { result: JSON.parse(fs.readFileSync(process.env.FAKE_LIMITS, 'utf8')) }), +process.env.FAKE_WAIT || 0);
});
`;
const FAKE_AGY = `#!/usr/bin/env node
const fs = require('fs');
if (process.env.FAKE_AGY === 'dead') { console.error('offline'); process.exit(1); }
const b = (id, window, used) => ({ id, window, remaining_fraction: 1 - used / 100, reset_time: new Date(Date.now() + 5 * 3600e3).toISOString() });
setTimeout(() => console.log(JSON.stringify({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [b('gemini-5h', '5h', 20), b('gemini-weekly', 'weekly', 50)] }, { name: 'Claude and GPT models', buckets: [b('3p-5h', '5h', 0), b('3p-weekly', 'weekly', 100)] }] } } })), +process.env.FAKE_WAIT || 0);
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
  // the same without waiting, for two at once
  const start = (args, more = {}) => new Promise((done) => {
    const c = spawn(process.execPath, [S('usage-snapshot.mjs'), ...args], { env: { ...env, ...more }, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.on('close', () => done(out));
  });
  const still = () => mkdirSync(path.join(cache, 'refresh.lock'));   // no background refresh in between
  return { go, set, facts, start, still, home, log, cache, calls: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) };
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

test('settleFacts and codexState: a refusal ends at its time, a window that is still full does not', () => {
  assert.equal(codexState({ ...codexFromLive(live(20, 30), NOW), blocked: { until: NOW - 1000, at: NOW - 9000, msg: 'x' } }).out, false);
  const f = settleFacts({
    codex: { windows: [{ label: '5h', pct: 100, reset: NOW - 1 }, { label: 'wk', pct: 100, reset: NOW + 9 * H }], exhausted: true, until: NOW - 1 },
    agy: { claude: { fiveHour: 10, weekly: 100, fiveHourReset: NOW + H, weeklyReset: NOW + 9 * H, exhausted: true, until: NOW - 1 } },
  }, NOW);
  assert.deepEqual([f.codex.exhausted, f.codex.until], [true, NOW + 9 * H]);
  assert.deepEqual([f.agy.claude.exhausted, f.agy.claude.until], [true, NOW + 9 * H]);
});

test('a refusal from the logs and a full window: the later end counts', () => {
  assert.equal(agyPoolState({ exhausted: true, resetSec: 600, fiveHour: { pct: 10, resetSec: 60 }, weekly: { pct: 100, resetSec: 90000 } }).resetSec, 90000);
  assert.equal(agyPoolState({ exhausted: true, resetSec: 600, fiveHour: { pct: 10, resetSec: 60 }, weekly: { pct: 10, resetSec: 90000 } }).resetSec, 600);
  assert.equal(agyPoolState({ exhausted: true, resetSec: -1, fiveHour: { pct: 10, resetSec: 60 }, weekly: null }).exhausted, false);
});

test('the time limit of a live check reaches the Vibe reader', async () => {
  let got;
  await vibeUsage({ timeout: 5000, retry: false, file: '/nonexistent', account: async (o) => { got = o; return {}; } });
  assert.equal(got.timeout, 5000);
});

test('a shared answer keeps the time it was read, and belongs to one Codex login', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40)); b.still();
  const one = b.facts('--fresh', 'codex'), two = b.facts('--fresh', 'codex');
  assert.equal(b.calls().length, 1);
  assert.equal(two.readAt.codex, one.readAt.codex, 'an old answer must not pass for a new one');
  b.go('usage-snapshot.mjs', ['--json', '--fresh', 'codex'], { CODEX_HOME: path.join(b.home, 'other') });
  assert.equal(b.calls().length, 2, 'another profile asks for itself');
});

test('two checks at once: one provider call, and no figure is lost', { skip: !unix }, async (t) => {
  const b = box(t, live(100, 40, { ordinaryUsageAllowed: false })); b.still();
  await Promise.all([b.start(['--json', '--fresh', 'codex'], { FAKE_WAIT: '400' }), b.start(['--json', '--fresh', 'codex'], { FAKE_WAIT: '400' })]);
  assert.equal(b.calls().length, 1);
  rmSync(path.join(b.cache, 'usage.json'));
  await Promise.all([b.start(['--json', '--fresh', 'claude'], { FAKE_WAIT: '900' }), b.start(['--json', '--fresh', 'codex'])]);
  const f = JSON.parse(readFileSync(path.join(b.cache, 'usage.json'), 'utf8'));
  assert.deepEqual([f.codex?.exhausted, f.agy?.claude.exhausted], [true, true]);
});

test('an app-server that ignores the stop request is ended', { skip: !unix }, async (t) => {
  const b = box(t, live(10, 40)); b.still();
  b.go('usage-snapshot.mjs', ['--json', '--fresh', 'codex'], { FAKE_CODEX: 'stubborn' });
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(+readFileSync(b.log + '.pid', 'utf8'), 0), /ESRCH/);
});

test('AGY does not answer: the hook line and the runner go by the last figures too', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40)), dead = { FAKE_AGY: 'dead' };
  b.facts('--force');
  b.go('usage-snapshot.mjs', ['--json', '--force'], dead);
  assert.match(readFileSync(path.join(b.cache, 'usage.txt'), 'utf8'), /AGY gemini 5h 20%\/wk 50% \(~\d+ more jobs fit\) · claude 5h 0%\/wk 100% EXHAUSTED.*as of \d\d:\d\d UTC/);
  const r = b.go('dispatch.mjs', ['agy', '--model', 'claude-test-high'], dead, 'do it');
  assert.match(r.stderr, /status=QUOTA .*preflight pool=claude until=/);
});

test('a 429 on the Argon model blocks Argon, not Gemini', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40)), dir = path.join(b.home, '.gemini', 'antigravity-cli', 'log');
  mkdirSync(dir, { recursive: true });
  const d = new Date(), two = (n) => String(n).padStart(2, '0'), at = `${two(d.getMonth() + 1)}${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  writeFileSync(path.join(dir, 'a.log'), `I${at} Propagating selected model override label="Gemini 4 Argon (High)"\nE${at} RESOURCE_EXHAUSTED: Resets in 1h0m0s\n`);
  const f = JSON.parse(b.go('usage-snapshot.mjs', ['--json', '--force'], { FAKE_AGY: 'dead' }).stdout);
  assert.equal(f.agy.argon.exhausted, true);
  assert.notEqual(f.agy.gemini?.exhausted, true);
});

test('the kept Claude figures run out 30 minutes after they were read, however often a refresh fails', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40)), M = 60_000;
  const after = (min) => {
    writeFileSync(path.join(b.cache, 'usage.json'), JSON.stringify({ at: Date.now(), readAt: { claude: Date.now() - min * M }, claude: { pool: 1, fiveHour: 80, sevenDay: 20 } }));
    return b.facts('--force').claude;
  };
  assert.equal(after(10)?.stale, true);
  assert.equal(after(40), undefined);
});

test('a hook waits for a refresh another process is running', { skip: !unix }, async (t) => {
  const b = box(t, live(10, 40)), txt = path.join(b.cache, 'usage.txt'), lock = path.join(b.cache, 'refresh.lock');
  writeFileSync(txt, 'old line\n'); utimesSync(txt, 1, 1); mkdirSync(lock);
  const said = b.start(['--hook', 'SessionStart']);
  await new Promise((r) => setTimeout(r, 700));
  writeFileSync(txt, 'new line\n'); rmdirSync(lock);
  assert.equal(JSON.parse(await said).hookSpecificOutput.additionalContext, 'new line');
});

test('the probe card shows the Codex figures it just read', { skip: !unix }, (t) => {
  const b = box(t, live(12, 34));
  writeFileSync(path.join(b.cache, 'usage.json'), JSON.stringify({ at: Date.now(), codex: { windows: [], exhausted: true, until: Date.now() + H } }));
  const out = b.go('probe.mjs', ['--card']).stdout;
  assert.match(out, /Used .*Codex 5h 12% · wk 34%/);
});

test('a Codex read that fails keeps a spent wallet spent (the logs still show old room)', { skip: !unix }, (t) => {
  const b = box(t, live(100, 40, { ordinaryUsageAllowed: false })); b.still();
  const day = path.join(b.home, '.codex', 'sessions'); mkdirSync(day, { recursive: true });
  writeFileSync(path.join(day, 'a.jsonl'), JSON.stringify({ rate_limits: { limit_id: 'codex', primary: { used_percent: 16, window_minutes: 300, resets_at: sec(2 * H) }, secondary: { used_percent: 40, window_minutes: 10080, resets_at: sec(50 * H) } } }) + '\n');
  assert.equal(b.facts('--fresh', 'codex').codex.exhausted, true);
  const f = path.join(b.cache, 'codex-usage.json'), c = JSON.parse(readFileSync(f, 'utf8'));
  writeFileSync(f, JSON.stringify({ ...c, at: c.at - 5 * 60_000 }));   // too old to be reused as it is
  rmSync(path.join(b.cache, 'usage.json'));
  const r = JSON.parse(b.go('usage-snapshot.mjs', ['--json', '--fresh', 'codex'], { FAKE_CODEX: 'dead' }).stdout);
  assert.equal(r.codex.exhausted, true);
  assert.equal(r.readAt.codex, c.at - 5 * 60_000, 'and says how old that is');
});

test('a read that failed never replaces figures another process got meanwhile', { skip: !unix }, async (t) => {
  const b = box(t, live(10, 40)), file = path.join(b.cache, 'usage.json'), M = 60_000;
  // Claude cannot be read here; while the full refresh runs, another process saves good figures.
  const slow = b.start(['--json', '--force'], { FAKE_WAIT: '900' });
  await new Promise((r) => setTimeout(r, 500));
  writeFileSync(file, JSON.stringify({ at: Date.now(), readAt: { claude: Date.now(), vibe: Date.now() }, claude: { pool: 1, fiveHour: 80, sevenDay: 20 } }));
  await slow;
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).claude?.fiveHour, 80);
  // --fresh codex touches Codex only
  writeFileSync(file, JSON.stringify({ at: Date.now(), readAt: { agy: 5 }, agy: { claude: { fiveHour: 10, weekly: 10, exhausted: false } } }));
  b.still();
  const cx = b.start(['--json', '--fresh', 'codex'], { FAKE_WAIT: '600' });
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(file, JSON.stringify({ at: Date.now(), readAt: { agy: 5 }, agy: { claude: { fiveHour: null, weekly: null, exhausted: true, until: Date.now() + 9 * M } } }));
  rmSync(path.join(b.cache, 'codex-usage.json'), { force: true });
  await cx;
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).agy.claude.exhausted, true);
});

test('a lock a killed check left behind costs a short wait, not the read', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40)); b.still();
  mkdirSync(path.join(b.cache, 'codex-usage.json.lock')); mkdirSync(path.join(b.cache, 'usage.json.lock'));
  const t0 = Date.now(), f = JSON.parse(b.go('usage-snapshot.mjs', ['--json', '--fresh', 'codex'], { FAKE_WAIT: '1200' }).stdout);
  assert.deepEqual([f.codex.source, f.codex.windows[0].pct], ['live', 10]);
  assert.ok(Date.now() - t0 < 6500, `${Date.now() - t0} ms`);
});

test('a cold --fresh has no age to show', { skip: !unix }, (t) => {
  const b = box(t, live(10, 40)); b.still();
  assert.equal(b.facts('--fresh', 'codex').ageSec, null);
  assert.doesNotMatch(b.go('usage-snapshot.mjs', ['--statusline'], { MULTICLAUDE_WALLET_ROWS: 'on' }).stdout, /old/);
});
