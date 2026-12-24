// The runner's part of dispatching by kind of work: what it records, when a job may move on, and automatic
// edit jobs in a worktree of the current state that is taken over or dropped with one command. Fake codex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const RUNNER = fileURLToPath(new URL('../scripts/dispatch.mjs', import.meta.url));
const skip = process.platform === 'win32';
const CODEX = `#!${process.execPath}
const fs = require('node:fs'), say = (o) => console.log(JSON.stringify(o));
if (process.argv.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0); }
if (process.argv[2] !== 'exec') process.exit(1);
fs.readFileSync(0);
fs.writeFileSync(process.env.HOME + '/seen', JSON.stringify({ cwd: process.cwd(), files: fs.readdirSync('.').sort(), a: fs.existsSync('a.txt') ? fs.readFileSync('a.txt', 'utf8') : null }));
if (process.env.FAKE_WRITE) { fs.writeFileSync('made.txt', 'new\\n'); if (fs.existsSync('a.txt')) fs.appendFileSync('a.txt', 'by codex\\n'); }
if (process.env.FAKE_ERROR) { say({ type: 'turn.failed', error: { message: process.env.FAKE_ERROR } }); process.exit(1); }
say({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } });
say({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
`;
function world(t, { repo = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-work-')), bin = path.join(dir, 'bin'), work = path.join(dir, 'work');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const d of [bin, work, dir + '/.codex']) mkdirSync(d, { recursive: true });
  symlinkSync(process.execPath, path.join(bin, 'node'));
  writeFileSync(path.join(bin, 'codex'), CODEX, { mode: 0o755 });
  writeFileSync(dir + '/.codex/models_cache.json', JSON.stringify({ client_version: '0.177.4', models: [{ slug: 'gpt-6-luna', visibility: 'list', description: 'Fast', supported_reasoning_levels: [{ effort: 'high' }] }] }));
  const env = { HOME: dir, USERPROFILE: dir, PATH: `${bin}:/usr/bin:/bin`, XDG_CACHE_HOME: dir + '/cache', XDG_CONFIG_HOME: dir + '/config', XDG_DATA_HOME: dir + '/data', MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_PRICES: 'off',
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...a) => { const r = spawnSync('git', a, { cwd: work, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  if (repo) { git('init', '-q'); writeFileSync(work + '/a.txt', 'one\n'); git('add', '.'); git('commit', '-qm', 'x'); writeFileSync(work + '/a.txt', 'one\ntwo, not committed\n'); writeFileSync(work + '/b.txt', 'untracked\n'); }
  const node = (args, extra = {}) => spawnSync(process.execPath, [RUNNER, ...args], { cwd: work, env: { ...env, ...extra }, input: 'do it', encoding: 'utf8', timeout: 60_000 });
  const run = (args, extra) => { const r = node(['codex', '--job', 'j1', '--model', 'gpt-6-luna', '--no-preflight', '--no-shadow-request', ...args], extra); return { ...r, proof: r.stderr.split('\n').find((l) => l.startsWith('[dispatch ')) || r.stderr }; };
  const job = () => JSON.parse(readFileSync(dir + '/cache/multiclaude/jobs/j1.json', 'utf8'));
  const line = () => JSON.parse(readFileSync(dir + '/cache/multiclaude/runs.jsonl', 'utf8').trim().split('\n').at(-1));
  const seen = () => JSON.parse(readFileSync(dir + '/seen', 'utf8'));
  return { dir, work, git, node, run, job, line, seen };
}

test('the kind of work and "chosen automatically" are in the job file and in the run line', { skip }, (t) => {
  const w = world(t);
  assert.equal(w.run(['--work', 'review', '--auto']).status, 0);
  assert.deepEqual([w.job().work, w.job().auto, w.line().work, w.line().auto], ['review', true, 'review', true]);
  w.run([]);
  assert.deepEqual([w.job().work, w.line().auto], [undefined, undefined]);
});

test('no --model: the provider\'s best model for the kind of work, from the same table as everything else', { skip }, (t) => {
  const w = world(t), efforts = ['low', 'medium', 'high', 'xhigh'].map((effort) => ({ effort }));
  writeFileSync(w.dir + '/.codex/models_cache.json', JSON.stringify({ client_version: '0.177.4', models: ['gpt-6.3-astra', 'gpt-6-luna'].map((slug) => ({ slug, visibility: 'list', description: slug, supported_reasoning_levels: efforts })) }));
  const go = (...a) => { const r = w.node(['codex', '--job', 'j1', '--no-preflight', '--no-shadow-request', ...a]); assert.equal(r.status, 0, r.stderr); return [w.job().model, w.job().effort]; };
  assert.equal(go('--work', 'hard')[0], 'gpt-6.3-astra');
  assert.equal(go('--work', 'small')[0], 'gpt-6-luna');
  assert.deepEqual(go('--work', 'small', '--effort', 'low'), ['gpt-6-luna', 'low']);
});

test('a signed-out Codex ends as AUTH with the line to type', { skip }, (t) => {
  const w = world(t);
  for (const said of ['unexpected status 401 Unauthorized: Missing bearer or basic authentication in header', 'Not logged in. Please run codex login', 'Your access token could not be refreshed. Please log out and sign in again.']) {
    assert.match(w.run([], { FAKE_ERROR: said }).proof, /status=AUTH .*hint=codex-login/, said);
  }
});

test('a refused edit job says whether it had changed something: 0, a number, or that nobody can tell', { skip }, (t) => {
  const quota = { FAKE_ERROR: "You've hit your usage limit" };
  assert.match(world(t).run([], quota).proof, /status=QUOTA.* changed=0\b/);
  assert.match(world(t).run([], { ...quota, FAKE_WRITE: '1' }).proof, /status=QUOTA.* changed=2\b/, 'a file with changes of the person\'s own counts when the run edits it again');
  assert.match(world(t, { repo: false }).run([], quota).proof, /status=QUOTA.* changed=\?/);
});

test('--worktree --from-tree starts from the files as they are, uncommitted and untracked ones too; --take brings only the job\'s changes back', { skip }, (t) => {
  const w = world(t), r = w.run(['--worktree', '--from-tree'], { FAKE_WRITE: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(w.seen().cwd, /\.claude\/worktrees\/mc-j1$/);
  assert.equal(w.seen().a, 'one\ntwo, not committed\n');
  assert.ok(w.seen().files.includes('b.txt'));
  assert.match(r.proof, /changed=2 .*base=[0-9a-f]{40}/);
  assert.equal(existsSync(w.work + '/made.txt'), false);
  const take = w.node(['--take', 'j1']);
  assert.equal(take.status, 0, take.stderr);
  assert.match(take.stdout, /2 files.*\n.*a\.txt\n.*made\.txt/);
  assert.equal(readFileSync(w.work + '/a.txt', 'utf8'), 'one\ntwo, not committed\nby codex\n');
  assert.equal(readFileSync(w.work + '/made.txt', 'utf8'), 'new\n');
  assert.equal(existsSync(w.seen().cwd), false);
  assert.equal(w.git('branch', '--list', 'mc/*').trim(), '');
  assert.match(w.git('status', '--short'), /^ M a\.txt/m, 'nothing is staged or committed for the person');
  assert.match(w.node(['--take', 'j1']).stderr, /taken over already|no worktree/);
});

test('--take leaves everything alone when the files moved on, and says so; --drop throws the result away', { skip }, (t) => {
  const w = world(t);
  w.run(['--worktree', '--from-tree'], { FAKE_WRITE: '1' });
  writeFileSync(w.work + '/a.txt', 'something else\n');
  const take = w.node(['--take', 'j1']);
  assert.equal(take.status, 1);
  assert.match(take.stderr, /a\.txt/);
  assert.equal(readFileSync(w.work + '/a.txt', 'utf8'), 'something else\n');
  assert.equal(existsSync(w.work + '/made.txt'), false, 'all or nothing');
  assert.equal(existsSync(w.seen().cwd), true);
  assert.equal(w.node(['--drop', 'j1']).status, 0);
  assert.equal(existsSync(w.seen().cwd), false);
  assert.equal(w.git('branch', '--list', 'mc/*').trim(), '');
});

test('--from-tree outside a repository works in the folder itself and says so', { skip }, (t) => {
  const w = world(t, { repo: false }), r = w.run(['--worktree', '--from-tree']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.seen().cwd, w.work);
  assert.match(r.stderr, /no git repository/);
});
