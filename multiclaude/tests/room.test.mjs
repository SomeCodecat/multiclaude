// node --test tests/room.test.mjs — pool-use learning (pointsPerJob), room calculation (roomFor),
// tie-breaking between simultaneous starts, and dispatch.mjs preflight room=no refusal with fake agy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { liveBefore, pointsPerJob, poolOf, roomFor, typicalDurationMs } from '../scripts/lib/wallets.mjs';

const RUNNER = fileURLToPath(new URL('../scripts/dispatch.mjs', import.meta.url));
const SNAPSHOT = fileURLToPath(new URL('../scripts/usage-snapshot.mjs', import.meta.url));
const isWin = process.platform === 'win32';
const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 86400_000;

test('pointsPerJob: learns points per job across jittering resets and ignores other pools, old data and preflight refusals', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const reset = now + 4 * HOUR;
  const readings = [
    // Older than 14 days: ignored
    { at: now - 16 * DAY, pool: 'gemini', pct: 0, reset: now - 16 * DAY + 5 * HOUR },
    { at: now - 16 * DAY + HOUR, pool: 'gemini', pct: 90, reset: now - 16 * DAY + 5 * HOUR },
    // Same 5h window with reset moving by a few seconds between readings: +44 points total
    { at: now - 40 * MIN, pool: 'gemini', pct: 12, reset },
    { at: now - 30 * MIN, pool: 'gemini', pct: 24, reset: reset + 4_000 },
    { at: now - 20 * MIN, pool: 'gemini', pct: 39, reset: reset - 3_000 },
    { at: now - 10 * MIN, pool: 'gemini', pct: 56, reset: reset + 120_000 },
    // Another pool: ignored
    { at: now - 35 * MIN, pool: 'claude', pct: 0, reset },
    { at: now - 15 * MIN, pool: 'claude', pct: 80, reset },
  ];
  const runs = [
    // 9 real gemini runs inside the reading span
    ...Array.from({ length: 9 }, (_, i) => ({
      ts: new Date(now - 38 * MIN + i * 3 * MIN).toISOString(),
      delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'SUCCESS', tokens: 50_000, dur: 180,
    })),
    // Preflight refusal (0 tokens, 0 dur): not counted
    { ts: new Date(now - 25 * MIN).toISOString(), delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'QUOTA', tokens: 0, dur: 0 },
    // Run on another AGY pool: not counted
    { ts: new Date(now - 25 * MIN).toISOString(), delegate: 'agy', model: 'claude-sonnet-4-6', status: 'SUCCESS', tokens: 40_000, dur: 120 },
    // Run outside the window reading span: not counted
    { ts: new Date(now - 5 * MIN).toISOString(), delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'SUCCESS', tokens: 40_000, dur: 120 },
  ];
  const p = pointsPerJob({ readings, runs, pool: 'gemini', now });
  assert.ok(Math.abs(p - 44 / 9) < 1e-9, `expected 44/9, got ${p}`);
});

test('pointsPerJob: window change separates deltas and drops across resets do not count', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const reset1 = now - 2 * HOUR;
  const reset2 = now + 3 * HOUR;
  const readings = [
    // Window 1: +30 points (50 -> 80)
    { at: now - 4 * HOUR, pool: 'codex', pct: 50, reset: reset1 },
    { at: now - 3 * HOUR, pool: 'codex', pct: 80, reset: reset1 + 5_000 },
    // Window 2 (reset moved > 5 min): pct drops 80 -> 10 (ignored), then +18 (10 -> 28)
    { at: now - 90 * MIN, pool: 'codex', pct: 10, reset: reset2 },
    { at: now - 30 * MIN, pool: 'codex', pct: 28, reset: reset2 - 4_000 },
  ];
  const runs = [
    // 3 runs in window 1
    { ts: new Date(now - 3.8 * HOUR).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
    { ts: new Date(now - 3.5 * HOUR).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
    { ts: new Date(now - 3.2 * HOUR).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
    // Run between windows (must not be counted)
    { ts: new Date(now - 2.5 * HOUR).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
    // 3 runs in window 2
    { ts: new Date(now - 80 * MIN).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
    { ts: new Date(now - 60 * MIN).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
    { ts: new Date(now - 40 * MIN).toISOString(), delegate: 'codex', model: 'gpt-6-luna', status: 'SUCCESS', tokens: 10_000, dur: 100 },
  ];
  // Total positive delta = 30 + 18 = 48 across 6 runs = 8 points/job
  assert.equal(pointsPerJob({ readings, runs, pool: 'codex', now }), 8);
});

test('pointsPerJob: fewer than 5 runs returns default 5; result is clamped to 1..25', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const reset = now + 4 * HOUR;
  const makeRuns = (n) => Array.from({ length: n }, (_, i) => ({
    ts: new Date(now - 30 * MIN + i * MIN).toISOString(),
    delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'SUCCESS', tokens: 5000, dur: 60,
  }));
  const base = [
    { at: now - 40 * MIN, pool: 'gemini', pct: 10, reset },
    { at: now - 10 * MIN, pool: 'gemini', pct: 60, reset },
  ];
  assert.equal(pointsPerJob({ readings: base, runs: makeRuns(4), pool: 'gemini', now }), 5);
  assert.equal(pointsPerJob({ readings: [], runs: makeRuns(10), pool: 'gemini', now }), 5);
  // Clamped low: 2 points / 5 runs = 0.4 -> 1
  const tiny = [
    { at: now - 40 * MIN, pool: 'gemini', pct: 10, reset },
    { at: now - 10 * MIN, pool: 'gemini', pct: 12, reset },
  ];
  assert.equal(pointsPerJob({ readings: tiny, runs: makeRuns(5), pool: 'gemini', now }), 1);
  // Clamped high: 150 points / 5 runs = 30 -> 25
  const huge = [
    { at: now - 40 * MIN, pool: 'gemini', pct: 0, reset },
    { at: now - 30 * MIN, pool: 'gemini', pct: 80, reset },
    { at: now - 20 * MIN, pool: 'gemini', pct: 0, reset: reset + 5 * HOUR },
    { at: now - 10 * MIN, pool: 'gemini', pct: 70, reset: reset + 5 * HOUR },
  ];
  const runsHuge = [
    ...Array.from({ length: 3 }, (_, i) => ({ ts: new Date(now - 38 * MIN + i * MIN).toISOString(), delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'SUCCESS' })),
    ...Array.from({ length: 2 }, (_, i) => ({ ts: new Date(now - 18 * MIN + i * MIN).toISOString(), delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'SUCCESS' })),
  ];
  assert.equal(pointsPerJob({ readings: huge, runs: runsHuge, pool: 'gemini', now }), 25);
  // Small background jobs in the same windows do not water the figure down
  const judges = Array.from({ length: 200 }, (_, i) => ({ ...runsHuge[i % runsHuge.length], background: 'shadow-judge' }));
  assert.equal(pointsPerJob({ readings: huge, runs: [...runsHuge, ...judges], pool: 'gemini', now }), 25);
});

test('roomFor: 82% used with 5 running jobs does not fit; without running jobs always fits', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const typicalMs = 5 * MIN;
  // A job is reckoned at 1.2 × perJob = 6. 5 jobs each 1 min in (80% left -> 4.8 each = 24); 82 + 24 + 6 = 112 > 100
  const live = Array.from({ length: 5 }, (_, i) => ({ id: `j${i}`, startedAt: now - MIN }));
  const full = roomFor({ pct: 82, perJob: 5, live, typicalMs, now });
  assert.equal(full.fits, false);
  assert.ok(Math.abs(full.expected - 112) < 1e-9, String(full.expected));
  assert.equal(full.more, 0);
  // Same pool without running jobs -> fits
  const alone = roomFor({ pct: 82, perJob: 5, live: [], typicalMs, now });
  assert.equal(alone.fits, true);
  assert.equal(alone.expected, 88);
  assert.equal(alone.more, 3, 'three more jobs: 82 + 18 = 100');
  // Even a nearly full pool (97%) fits when nothing else is running (caller's decision)
  const nearFull = roomFor({ pct: 97, perJob: 5, live: [], typicalMs, now });
  assert.equal(nearFull.fits, true);
  assert.equal(nearFull.expected, 103);
  assert.equal(nearFull.more, 0);
  // Long-running job floors at 0.25 * perJob
  const old = roomFor({ pct: 93, perJob: 4, live: [{ startedAt: now - 30 * MIN }], typicalMs, now });
  assert.ok(Math.abs(old.expected - 99) < 1e-9, String(old.expected));
  assert.equal(old.fits, true);
  // typicalDurationMs: median of SUCCESS runs, 5 min when unknown
  assert.equal(typicalDurationMs({ runs: [], pool: 'gemini' }), 5 * MIN);
  assert.equal(typicalDurationMs({
    pool: 'gemini',
    runs: [
      { delegate: 'agy', model: 'gemini-3-pro', status: 'SUCCESS', dur: 120, background: null },
      { delegate: 'agy', model: 'gemini-3-pro', status: 'SUCCESS', dur: 240, background: null },
      { delegate: 'agy', model: 'gemini-3-pro', status: 'SUCCESS', dur: 600, background: null },
      { delegate: 'agy', model: 'gemini-3-pro', status: 'QUOTA', dur: 0, background: null },
      // Judges and reviews of shadows, and lines from before the runner said which is which
      ...Array.from({ length: 9 }, () => ({ delegate: 'agy', model: 'gemini-3-pro', status: 'SUCCESS', dur: 20, background: 'shadow-judge' })),
      ...Array.from({ length: 9 }, () => ({ delegate: 'agy', model: 'gemini-3-pro', status: 'SUCCESS', dur: 20 })),
    ],
  }), 240_000);
  assert.equal(poolOf('gemini-3.8-flash-medium'), 'gemini');
  assert.equal(poolOf('claude-sonnet-4-6'), 'claude');
  assert.equal(poolOf('gemini-4-argon-high'), 'argon');
});

test('roomFor / liveBefore: ties between jobs started at the same moment let earlier startedAt then id win', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  // At pct=86, 6 a job: 2 jobs fit (92, 98), the 3rd does not (104).
  const batch = [
    { id: 'j3', startedAt: now },
    { id: 'j1', startedAt: now },
    { id: 'j2', startedAt: now },
    { id: 'j4', startedAt: now + 50 },
    { id: 'bg', startedAt: now - 10_000, background: 'shadow-review' },
  ];
  assert.deepEqual(liveBefore(batch, batch[1]).map((j) => j.id), []);
  assert.deepEqual(liveBefore(batch, batch[2]).map((j) => j.id), ['j1']);
  assert.deepEqual(liveBefore(batch, batch[0]).map((j) => j.id), ['j1', 'j2']);
  assert.deepEqual(liveBefore(batch, batch[3]).map((j) => j.id), ['j3', 'j1', 'j2']);
  assert.equal(roomFor({ pct: 86, perJob: 5, live: batch, now, self: { id: 'j1', startedAt: now } }).fits, true);
  assert.equal(roomFor({ pct: 86, perJob: 5, live: batch, now, self: { id: 'j2', startedAt: now } }).fits, true);
  assert.equal(roomFor({ pct: 86, perJob: 5, live: batch, now, self: { id: 'j3', startedAt: now } }).fits, false);
  assert.equal(roomFor({ pct: 86, perJob: 5, live: batch, now, self: { id: 'j4', startedAt: now + 50 } }).fits, false);
});

const FAKE_AGY_JS = `
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === 'models') {
  console.log('gemini-3.8-flash-medium\\tGemini Flash medium');
  console.log('claude-sonnet-4-6\\tClaude Sonnet');
  process.exit(0);
}
if (args.includes('/usage')) {
  const used = Number(process.env.FAKE_USED ?? 85);
  const reset = new Date(Date.now() + 3 * 3600_000).toISOString();
  const wkReset = new Date(Date.now() + 5 * 86400_000).toISOString();
  console.log(JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'g-5h', window: '5h', remaining_fraction: (100 - used) / 100, reset_time: reset },
              { id: 'g-wk', window: 'weekly', remaining_fraction: (100 - Number(process.env.FAKE_WEEK ?? 30)) / 100, reset_time: wkReset },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-5h', window: '5h', remaining_fraction: 0.80, reset_time: reset },
              { id: '3p-wk', window: 'weekly', remaining_fraction: 0.90, reset_time: wkReset },
            ],
          },
        ],
      },
    },
  }));
  process.exit(0);
}
if (process.env.FAKE_MARKER) writeFileSync(process.env.FAKE_MARKER, 'started\\n');
console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'done', usage: { total_tokens: 12 } } }));
`;

function fakeAgySandbox(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-room-'));
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const bin = path.join(home, 'bin'), work = path.join(home, 'work'), outside = path.join(home, 'outside');
  const cache = path.join(home, 'cache'), config = path.join(home, 'config');
  const jobsDir = path.join(cache, 'multiclaude', 'jobs');
  for (const d of [bin, work, outside, jobsDir, config]) mkdirSync(d, { recursive: true });
  const scriptPath = path.join(bin, 'fake-agy.mjs');
  writeFileSync(scriptPath, FAKE_AGY_JS);
  if (isWin) {
    // Matches spawn.mjs SHIM_TARGET (`"%~dp0\fake-agy.mjs"`) and works under cmd shell too.
    writeFileSync(path.join(bin, 'agy.cmd'), `@"${process.execPath}" "%~dp0\\fake-agy.mjs" %*\r\n`);
  } else {
    writeFileSync(path.join(bin, 'agy'), `#!${process.execPath}\n${FAKE_AGY_JS}`);
    chmodSync(path.join(bin, 'agy'), 0o755);
  }
  const env = { ...process.env };
  delete env.MC_PROJECT_DIR;
  delete env.CLAUDE_PROJECT_DIR;
  Object.assign(env, {
    HOME: home, USERPROFILE: home, XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: config,
    PATH: bin + path.delimiter + (process.env.PATH || ''),
    MULTICLAUDE_PRICES: 'off', MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_SHADOW_REQUEST: 'off',
  });
  const writeLiveJobs = (n, extra = {}) => {
    const t0 = Date.now() - 30_000;
    for (let i = 1; i <= n; i++) {
      writeFileSync(path.join(jobsDir, `live${i}.json`), JSON.stringify({
        id: `live${i}`, delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'running',
        startedAt: t0 + i, updatedAt: Date.now(), pid: process.pid, ...extra,
      }));
    }
  };
  const run = (extraArgs, markerName, extraEnv = {}) => {
    const marker = path.join(home, markerName);
    const r = spawnSync(process.execPath, [RUNNER, 'agy', '--model', 'gemini-3.8-flash-medium', '--job', 'auto', '--cd', work, '--timeout', '30', ...extraArgs], {
      cwd: outside, env: { ...env, FAKE_MARKER: marker, ...extraEnv }, input: 'Check files.', encoding: 'utf8', timeout: 45_000,
    });
    const proof = r.stderr.split('\n').filter((l) => l.startsWith('[dispatch ')).pop() || '';
    const id = /dispatch: job id (\S+)/.exec(r.stderr)?.[1];
    const job = id ? JSON.parse(readFileSync(path.join(jobsDir, `${id}.json`), 'utf8')) : null;
    return { ...r, proof, job, started: existsSync(marker) };
  };
  return { home, work, cache, jobsDir, env, writeLiveJobs, run };
}

test('dispatch.mjs end-to-end: fake agy at 85% with 4 live jobs ends QUOTA preflight room=no; --no-preflight starts', (t) => {
  const s = fakeAgySandbox(t);
  s.writeLiveJobs(4);

  // Preflight on: 85% + 4 live jobs (~22%) + 6% > 100 -> refused without starting model
  const refused = s.run([], 'm1');
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.proof, /status=QUOTA .*preflight pool=gemini room=no used=85 running=4/);
  assert.doesNotMatch(refused.proof, /\buntil=/);
  assert.match(refused.stderr, /85% used and 4 running jobs still need about \d+% — no room for another/);
  assert.equal(refused.started, false, 'model run must not start on room=no');
  // Project falls back to resolved --cd when MC_PROJECT_DIR / CLAUDE_PROJECT_DIR are unset
  assert.equal(refused.job.project, path.resolve(s.work));

  // Live /usage reading was recorded to <XDG_CACHE_HOME>/multiclaude/pool-use.jsonl;
  // a second live reading with unchanged pct and reset within 5 min is skipped, a changed pct is appended.
  const useFile = path.join(s.cache, 'multiclaude', 'pool-use.jsonl');
  const readUse = () => readFileSync(useFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(readUse().filter((r) => r.pool === 'gemini' && r.pct === 85).length, 1);
  rmSync(path.join(s.cache, 'multiclaude', 'agy-usage.json'), { force: true });
  s.run([], 'm1b');
  assert.equal(readUse().filter((r) => r.pool === 'gemini').length, 1, 'unchanged pct + same window skipped');
  rmSync(path.join(s.cache, 'multiclaude', 'agy-usage.json'), { force: true });
  s.run([], 'm1c', { FAKE_USED: '90' });
  assert.deepEqual(readUse().filter((r) => r.pool === 'gemini').map((r) => r.pct), [85, 90]);

  // --fallback to another pool with room (claude at 20%) succeeds
  const fb = s.run(['--fallback', 'claude-sonnet-4-6'], 'm-fb');
  assert.equal(fb.status, 0, fb.stderr);
  assert.match(fb.proof, /model=claude-sonnet-4-6 status=SUCCESS/);
  assert.equal(fb.started, true);

  // --background jobs are neither refused for room nor counted as running
  const bg = s.run(['--background', 'shadow-review'], 'm-bg');
  assert.equal(bg.status, 0, bg.stderr);
  assert.match(bg.proof, /status=SUCCESS/);
  const lines = readFileSync(path.join(s.cache, 'multiclaude', 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.slice(-2).map((l) => l.background), [null, 'shadow-review'], 'the run line says which is which');
  assert.equal(bg.started, true);

  // --no-preflight skips the check and starts the model run
  const forced = s.run(['--no-preflight'], 'm2');
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.proof, /status=SUCCESS/);
  assert.equal(forced.started, true, '--no-preflight must start the model run');

  // Dead pids and background jobs in jobs dir are ignored by liveOnPool
  s.writeLiveJobs(4, { pid: 999_999_999 });
  writeFileSync(path.join(s.jobsDir, 'bg1.json'), JSON.stringify({
    id: 'bg1', delegate: 'agy', model: 'gemini-3.8-flash-medium', status: 'running',
    background: 'shadow-judge', startedAt: Date.now() - 10_000, updatedAt: Date.now(), pid: process.pid,
  }));
  const dead = s.run([], 'm3');
  assert.equal(dead.status, 0, dead.stderr);
  assert.match(dead.proof, /status=SUCCESS/);
  assert.equal(dead.started, true);
});

test('the wallet line says how many more jobs fit, and nothing on a pool whose week is nearly spent', (t) => {
  const s = fakeAgySandbox(t);
  const line = (used, extra = {}) => {
    rmSync(path.join(s.cache, 'multiclaude', 'agy-usage.json'), { force: true });
    const r = spawnSync(process.execPath, [SNAPSHOT, '--refresh'], { env: { ...s.env, FAKE_USED: String(used), ...extra }, encoding: 'utf8', timeout: 45_000 });
    assert.equal(r.status, 0, r.stderr);
    return readFileSync(path.join(s.cache, 'multiclaude', 'usage.txt'), 'utf8');
  };
  assert.match(line(56), /AGY gemini 5h 56%\/wk 30% \(~7 more jobs fit\)/);
  s.writeLiveJobs(4);
  assert.match(line(56), /gemini 5h 56%\/wk 30% \(~3 more jobs fit\)/, 'the running ones are counted');
  assert.match(line(72), /gemini 5h 72%\/wk 30% \((~1 more job fits|no room for another job)\)/);
  assert.match(line(85), /gemini 5h 85%\/wk 30% \(no room for another job\) · claude/);
  assert.match(line(56, { FAKE_WEEK: '95' }), /gemini 5h 56%\/wk 95% · claude/);
});
