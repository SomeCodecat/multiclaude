// `dispatch.mjs auto`: the choice and the hand-over for callers without the dispatch tool. The choice script and the
// runner beside it are played by the test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { movable, proofOf } from '../scripts/lib/auto.mjs';

const LIB = new URL('../scripts/lib/auto.mjs', import.meta.url).href;
const PICK = `import { appendFileSync } from 'node:fs';
const a = process.argv.slice(2), off = (k) => a.flatMap((x, i) => (x === k ? [a[i + 1].split(':')[0]] : []));
appendFileSync(process.env.SEEN, JSON.stringify({ pick: a }) + '\\n');
const all = [['codex', 'codex', 'high'], ['agy', 'gemini', null], ['vibe', 'vibe', 'low']].map(([provider, pool, effort]) => ({ provider, pool, model: 'm-' + provider, effort }));
const out = (c) => off('--not').includes(c.provider) || off('--full').includes(c.pool);
console.log(JSON.stringify({ order: all.filter((c) => !out(c)), left: all.filter(out).map((c) => ({ provider: c.provider, why: 'left out' })), delegation: { on: process.env.OFF !== '1' } }));`;
const RUN = `import { appendFileSync, readFileSync } from 'node:fs';
const a = process.argv.slice(2), p = a[0], id = a[a.indexOf('--job') + 1];
const [status = 'SUCCESS', more = ''] = (JSON.parse(process.env.RUNS)[p] ?? '').split('|');
appendFileSync(process.env.SEEN, JSON.stringify({ run: a, text: p === '--drop' ? null : readFileSync(0, 'utf8') }) + '\\n');
if (p === '--drop') process.exit(0);
console.log((status || 'SUCCESS') === 'SUCCESS' ? 'the answer of ' + p + ', which quotes [dispatch agy model=x status=QUOTA]' : 'half an answer');
console.error('[+1s] a step\\n[dispatch ' + p + ' model=m status=' + (status || 'SUCCESS') + ' tokens=1 ' + more + ' out=' + id + '.md]');
process.exit((status || 'SUCCESS') === 'SUCCESS' ? 0 : 1);`;

function world(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-auto-')), seenFile = path.join(dir, 'seen'), runner = path.join(dir, 'dispatch.mjs');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  writeFileSync(path.join(dir, 'routing.mjs'), PICK); writeFileSync(runner, RUN); writeFileSync(seenFile, '');
  const js = `const { runAuto } = await import(${JSON.stringify(LIB)}); const { readFileSync } = await import('node:fs');
    process.exitCode = await runAuto(process.argv.slice(1), { runner: ${JSON.stringify(runner)}, prompt: () => readFileSync(0, 'utf8') });`;
  const env = (runs, more) => ({ ...process.env, HOME: dir, USERPROFILE: dir, XDG_CACHE_HOME: path.join(dir, 'cache'), SEEN: seenFile, RUNS: JSON.stringify(runs), ...more });
  const argv = (args) => ['--input-type=module', '-e', js, '--', ...args];
  const go = (args, runs = {}, more = {}, input = 'the task') => spawnSync(process.execPath, argv(args), { input, encoding: 'utf8', env: env(runs, more), timeout: 60_000 });
  const seen = () => readFileSync(seenFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const later = (args) => { const p = spawn(process.execPath, argv(args), { env: env({}), stdio: ['pipe', 'ignore', 'ignore'] }); p.stdin.end('x'); return new Promise((r) => p.on('close', r)); };
  const open = (args, runs) => { const p = spawn(process.execPath, argv(args), { env: env(runs), stdio: ['pipe', 'ignore', 'pipe'] }); p.stdin.end('x'); return p; };
  return { dir, go, seen, later, open, runs: () => seen().filter((x) => x.run).map((x) => x.run) };
}
const has = (a, k) => (a.includes(k) ? a[a.indexOf(k) + 1] : undefined);

test('the first choice does the job, reads only, and everything it printed comes back with its id', (t) => {
  const w = world(t), r = w.go(['--work', 'review', '--label', 'look', '--job', 'a1', '--quiet']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^the answer of codex/);
  assert.match(r.stderr, /\n\[dispatch codex .*status=SUCCESS.*\]\ndispatch: job id a1 status=SUCCESS\n$/);
  const [run] = w.runs();
  assert.deepEqual([run[0], has(run, '--model'), has(run, '--effort'), has(run, '--sandbox'), has(run, '--work'), has(run, '--label')], ['codex', 'm-codex', 'high', 'read-only', 'review', 'look']);
  for (const x of ['--auto', '--no-auto-extend', '--quiet']) assert.ok(run.includes(x), x);
  assert.ok(+has(run, '--timeout') > 500 && +has(run, '--timeout') <= 570);
});

test('a refused job goes on with the same prompt: a full pool by its pool, an overloaded provider as a whole', (t) => {
  const w = world(t), r = w.go(['--work', 'small', '--job', 'a1'], { codex: 'QUOTA|preflight pool=codex room=no', agy: 'CAPACITY|' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^the answer of vibe/);
  assert.doesNotMatch(r.stdout, /half an answer/);
  assert.match(r.stderr, /Codex no room beside its running jobs, so the job goes to the next provider[\s\S]*AGY overloaded[\s\S]*job id a1-3 status=SUCCESS$/m);
  assert.deepEqual(w.runs().map((x) => [x[0], has(x, '--job')]), [['codex', 'a1'], ['agy', 'a1-2'], ['vibe', 'a1-3']]);
  assert.deepEqual([...new Set(w.seen().filter((x) => x.run).map((x) => x.text))], ['the task']);
  assert.ok(!w.runs()[1].includes('--effort'), 'a model without a level gets none');
  const picks = w.seen().filter((x) => x.pick).map((x) => x.pick);
  assert.match(has(picks[1], '--full'), /^codex:\d+$/);
  assert.equal(has(picks[2], '--not'), 'agy:overloaded');
});

test('all of them refuse, or delegation is off: one line says so, and nobody is asked a fourth time', (t) => {
  const w = world(t), r = w.go(['--work', 'review'], { codex: 'QUOTA|pool=codex', agy: 'AUTH|', vibe: 'QUOTA|pool=vibe' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^\[dispatch auto work=review status=NOBODY\] nobody took the job: Codex: out of quota · AGY: signed out · Vibe: out of quota\ndispatch: job id - status=NOBODY\n$/m);
  assert.equal(r.stdout, '');
  const off = world(t), o = off.go(['--work', 'review'], {}, { OFF: '1' });
  assert.match(o.stderr, /^\[dispatch auto work=review status=OFF\]/m);
  assert.equal(off.runs().length, 0);
});

test('a failed or stopped job stays where it is', (t) => {
  for (const status of ['TIMEOUT', 'DENIED', 'EMPTY', 'CANCELLED']) {
    const w = world(t), r = w.go(['--work', 'review'], { codex: status });
    assert.deepEqual([r.status, w.runs().length, r.stdout.trim()], [1, 1, 'half an answer'], status);
  }
});

test('an edit job works in a worktree of its own; a refused one is dropped there, and never moves on over changes in the folder', (t) => {
  const w = world(t), r = w.go(['--work', 'feature', '--edit', '--sensitive', '--review-of', 'j9', '--job', 'a1'], { codex: 'QUOTA|pool=codex changed=2 worktree=/x base=1' });
  assert.equal(r.status, 0, r.stderr);
  const [codex, drop, agy] = w.runs();
  assert.ok(codex.includes('--worktree') && codex.includes('--from-tree') && !codex.includes('--edit') && !codex.includes('--sandbox'));
  assert.deepEqual(drop, ['--drop', 'a1']);
  assert.ok(agy.includes('--edit') && agy.includes('--worktree') && agy.includes('--from-tree'));
  const pick = w.seen()[0].pick;
  assert.ok(pick.includes('--edit') && pick.includes('--sensitive') && has(pick, '--review-of') === 'j9');
  const here = world(t);
  here.go(['--work', 'feature', '--edit'], { codex: 'QUOTA|pool=codex changed=2' });
  assert.equal(here.runs().length, 1);
});

test('a prompt too long for AGY passes it over; a wrong call starts nothing', (t) => {
  const w = world(t);
  w.go(['--work', 'review'], {}, {}, 'x'.repeat(130_000));
  assert.equal(has(w.seen()[0].pick, '--not'), 'agy:the prompt is too long for its command line');
  const bad = world(t);
  assert.deepEqual([bad.go([]).status, bad.go(['--work', 'nonsense']).status, bad.go(['--work', 'review', '--model', 'x']).status, bad.go(['--work', 'review'], {}, {}, ' ').status], [2, 2, 2, 2]);
  assert.equal(bad.seen().length, 0);
});

test('jobs that start together choose one after the other', async (t) => {
  const w = world(t);
  await Promise.all([1, 2, 3].map((n) => w.later(['--work', 'review', '--job', `a${n}`])));
  // a choice is only made once the job chosen before it has started
  assert.equal(w.runs().length, 3);
  const order = w.seen().map((x) => (x.pick ? 'pick' : 'run')).join(' ');
  assert.equal(order, 'pick run pick run pick run');
});

test('proof lines: the last one counts, words in quotes do not', () => {
  const p = proofOf('[dispatch agy model=x status=QUOTA]\nmore\n[dispatch codex model=y status=QUOTA tokens=0 error="preflight worktree=/x" changed=0]\n');
  assert.deepEqual([p.status, p.before, p.apart, p.changed], ['QUOTA', false, false, '0']);
  assert.equal(movable(p, true), 'out of quota');
  assert.equal(movable({ ...p, changed: '?' }, true), '');
  assert.equal(movable({ ...p, changed: undefined }, false), 'out of quota');
  assert.equal(movable(null, false), '');
});

test('the shortest time limit still starts a job, and one that ran out after a refusal is no "nobody"', (t) => {
  const w = world(t);
  assert.equal(w.go(['--work', 'small', '--timeout', '60']).status, 0);
  assert.equal(w.runs().length, 1);
  const r = w.go(['--work', 'small', '--timeout', '60'], { codex: 'CAPACITY|' });
  assert.equal(r.status, 124);
  assert.match(r.stderr, /status=TIMEOUT\] no time left to ask another provider: Codex: overloaded\ndispatch: job id \S+ status=TIMEOUT\n$/);
});

test('a prompt file that is not there is one line, not a crash', (t) => {
  const r = world(t).go(['--work', 'small', '--prompt-file', '/nope/x.txt']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^dispatch: could not read the prompt: ENOENT.*\n$/);
});

test('the wallet the choice points at is read first, once, and one found full gets nothing', (t) => {
  const w = world(t);
  // the figures of a reading: from then on the choice leaves Codex out
  writeFileSync(path.join(w.dir, 'usage-snapshot.mjs'), `import { appendFileSync, writeFileSync } from 'node:fs';
appendFileSync(process.env.SEEN, JSON.stringify({ read: process.argv[4] }) + '\\n');
if (process.argv[4] === 'codex') writeFileSync(${JSON.stringify(path.join(w.dir, 'full'))}, '');`);
  writeFileSync(path.join(w.dir, 'routing.mjs'), `import { existsSync } from 'node:fs'; if (existsSync(${JSON.stringify(path.join(w.dir, 'full'))})) process.argv.push('--not', 'codex:full');\n` + PICK.replace("import { appendFileSync } from 'node:fs';", "const { appendFileSync } = await import('node:fs');"));
  assert.equal(w.go(['--work', 'small']).status, 0);
  assert.deepEqual([w.seen().filter((x) => x.read).map((x) => x.read), w.runs().map((x) => x[0])], [['codex', 'gemini'], ['agy']]);
});

test('the refused job says where it went on', (t) => {
  const w = world(t), jobs = path.join(w.dir, 'cache', 'multiclaude', 'jobs');
  mkdirSync(jobs, { recursive: true });
  writeFileSync(path.join(jobs, 'a1.json'), JSON.stringify({ id: 'a1', status: 'failed' }));
  w.go(['--work', 'small', '--job', 'a1'], { codex: 'CAPACITY|' });
  const j = JSON.parse(readFileSync(path.join(jobs, 'a1.json'), 'utf8'));
  assert.deepEqual([j.movedTo, j.step], ['a1-2', 'Codex: overloaded: moved to AGY (a1-2)']);
});

test('stopped while the next provider is chosen: nothing more starts, and the line names the job that ran', { skip: process.platform === 'win32' }, async (t) => {
  const w = world(t), file = path.join(w.dir, 'routing.mjs');
  writeFileSync(file, "if (process.argv.includes('--not')) await new Promise((r) => setTimeout(r, 1500));\n" + readFileSync(file, 'utf8').replace(/^(import .*)$/m, '$1'));
  const p = w.open(['--work', 'small', '--job', 'a1'], { codex: 'CAPACITY|' });
  let err = ''; p.stderr.on('data', (d) => { err += d; if (/so the job goes to the next provider/.test(d)) setTimeout(() => p.kill('SIGTERM'), 500); });
  assert.equal(await new Promise((r) => p.on('close', r)), 130);
  assert.match(err, /status=CANCELLED\] stopped before AGY started\ndispatch: job id a1 status=CANCELLED\n$/);
  assert.equal(w.runs().length, 1);
});

test('the last line names the outcome also when the choice itself fails, and an id cannot leave the jobs folder', (t) => {
  const w = world(t), jobs = path.join(w.dir, 'cache', 'multiclaude', 'jobs');
  mkdirSync(jobs, { recursive: true });
  assert.match(w.go(['--work', 'small', '--job', '../../x y']).stderr, /\ndispatch: job id \.\._\.\._x_y status=SUCCESS\n$/);
  // refused by all: the file of the last one says that nobody goes on
  writeFileSync(path.join(jobs, 'n1-3.json'), JSON.stringify({ id: 'n1-3', status: 'failed' }));
  w.go(['--work', 'small', '--job', 'n1'], { codex: 'CAPACITY|', agy: 'CAPACITY|', vibe: 'CAPACITY|' });
  assert.equal(JSON.parse(readFileSync(path.join(jobs, 'n1-3.json'), 'utf8')).moving, 0);
  writeFileSync(path.join(w.dir, 'routing.mjs'), 'process.exit(1)');
  const r = w.go(['--work', 'small']);
  assert.deepEqual([r.status, /\ndispatch: job id - status=FAILED\n$/.test(r.stderr)], [1, true], r.stderr);
});
