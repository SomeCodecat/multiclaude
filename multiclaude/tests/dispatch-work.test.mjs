// The runner's part of dispatching by kind of work: what it records, when a job may move on, and automatic
// edit jobs in a worktree of the current state that is taken over or dropped with one command. Fake codex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, appendFileSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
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
if (process.env.FAKE_JS) (0, eval)(process.env.FAKE_JS)(fs);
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

test('a run without --job is a job too: in the Jobs tab, the live view and the run line, and pi does not copy it', { skip }, (t) => {
  const w = world(t), jobs = w.dir + '/cache/multiclaude/jobs/';
  mkdirSync(w.dir + '/config/multiclaude', { recursive: true }); writeFileSync(w.dir + '/config/multiclaude/pi.on', '');
  const r = w.node(['codex', '--model', 'gpt-6-luna', '--no-preflight', '--label', 'package 1'], { CLAUDE_CODE_SESSION_ID: 'chat-1' });
  assert.equal(r.status, 0, r.stderr);
  const id = /^\[dispatch .* job=(\w+)/m.exec(r.stderr)?.[1];
  assert.ok(id, r.stderr);
  const job = JSON.parse(readFileSync(jobs + id + '.json', 'utf8'));
  assert.deepEqual([job.id, job.status, job.label, job.session, job.model], [id, 'done', 'package 1', 'chat-1', 'gpt-6-luna']);
  assert.equal(readFileSync(jobs + id + '.md', 'utf8'), 'done\n');
  assert.ok(existsSync(w.dir + '/cache/multiclaude/transcripts/' + id + '.jsonl'));
  assert.equal(w.line().job, id);
  assert.equal(r.stdout, 'done\n', 'the answer alone, as before');
  assert.ok(!existsSync(jobs + id + '.shadow-request'), 'a script may start dozens of these');
  mkdirSync(w.work + '/out/empty', { recursive: true });
  w.run(['--cd', w.work + '/out/empty']);
  assert.deepEqual([w.job().project, w.job().cwd], [w.work, w.work + '/out/empty'], 'a subfolder belongs to its repository');
  w.node(['codex', '--job', 'j1', '--model', 'gpt-6-luna', '--no-preflight']);
  assert.ok(existsSync(jobs + 'j1.shadow-request'), 'a named job is still copied');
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

const NINE = Array.from({ length: 9 }, (_, i) => `line ${i}`).join('\n') + '\n';
test('--take: a file changed here since the job started is never patched, not even where the patch would still fit', { skip }, (t) => {
  const w = world(t);
  writeFileSync(w.work + '/twice.txt', NINE + '--\n' + NINE);
  const js = "(fs) => fs.writeFileSync('twice.txt', fs.readFileSync('twice.txt', 'utf8').replace('line 4', 'by codex'))";
  w.run(['--worktree', '--from-tree'], { FAKE_JS: js });
  const mine = (NINE + '--\n' + NINE).replace('line 4', 'by me');
  writeFileSync(w.work + '/twice.txt', mine);
  const take = w.node(['--take', 'j1']);
  assert.equal(take.status, 1, take.stdout);
  assert.match(take.stderr, /nothing was changed.*\n.*twice\.txt/);
  assert.equal(readFileSync(w.work + '/twice.txt', 'utf8'), mine);
});

test('--take: a renamed file that was changed here, and a folder where the job made a file, leave everything as it was', { skip }, (t) => {
  for (const [js, here] of [
    ["(fs) => fs.renameSync('a.txt', 'moved.txt')", (w) => appendFileSync(w.work + '/a.txt', 'mine\n')],
    ["(fs) => { fs.rmSync('a.txt'); fs.writeFileSync('new', 'x') }", (w) => { mkdirSync(w.work + '/new'); writeFileSync(w.work + '/new/x', 'mine\n'); }],
    ["(fs) => { fs.rmSync('a.txt'); fs.writeFileSync('new', 'x') }", (w) => { writeFileSync(w.work + '/.git/info/exclude', 'ignored\n'); mkdirSync(w.work + '/new'); writeFileSync(w.work + '/new/ignored', 'mine\n'); }],
  ]) {
    const w = world(t);
    w.run(['--worktree', '--from-tree'], { FAKE_JS: js });
    here(w);
    const before = w.git('status', '--short', '--ignored'), a = readFileSync(w.work + '/a.txt', 'utf8');
    const take = w.node(['--take', 'j1']);
    assert.equal(take.status, 1, take.stdout);
    assert.equal(w.git('status', '--short', '--ignored'), before);
    assert.equal(readFileSync(w.work + '/a.txt', 'utf8'), a);
    assert.equal(existsSync(w.seen().cwd), true);
  }
});

test('--take: other files changed here meanwhile are no obstacle; a snapshot that is gone keeps the result', { skip }, (t) => {
  const w = world(t);
  w.run(['--worktree', '--from-tree'], { FAKE_WRITE: '1' });
  writeFileSync(w.work + '/b.txt', 'mine\n');
  assert.equal(w.node(['--take', 'j1']).status, 0);
  assert.equal(readFileSync(w.work + '/b.txt', 'utf8'), 'mine\n');
  const v = world(t), file = v.dir + '/cache/multiclaude/jobs/j1.json';
  v.run(['--worktree', '--from-tree'], { FAKE_WRITE: '1' });
  writeFileSync(file, JSON.stringify({ ...v.job(), base: '0123456789abcdef0123456789abcdef01234567' }));
  assert.equal(v.node(['--take', 'j1']).status, 1);
  assert.equal(existsSync(v.seen().cwd + '/made.txt'), true);
});

test('--drop: somebody else\'s worktree at that path, and one git will not remove, stay and are named', { skip }, (t) => {
  const w = world(t);
  w.run(['--worktree', '--from-tree'], { FAKE_WRITE: '1' });
  const tree = w.seen().cwd;
  w.git('worktree', 'remove', '--force', tree);
  w.git('worktree', 'add', '-q', '-b', 'mine', tree);
  writeFileSync(tree + '/notes.txt', 'mine\n');
  for (const verb of ['--drop', '--take']) {
    const r = w.node([verb, 'j1']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /not this job's/);
    assert.equal(existsSync(tree + '/notes.txt'), true);
  }
  const v = world(t);
  v.run(['--worktree', '--from-tree'], { FAKE_WRITE: '1' });
  v.git('worktree', 'lock', v.seen().cwd);
  const locked = v.node(['--drop', 'j1']);
  assert.equal(locked.status, 1);
  assert.match(locked.stderr, /could not be removed/);
  assert.equal(v.job().closed, undefined);
  v.git('worktree', 'unlock', v.seen().cwd);
  assert.equal(v.node(['--drop', 'j1']).status, 0);
});

test('a refused run that changed local config git does not show, or could not read the tree, is not "changed=0" alone', { skip }, (t) => {
  const w = world(t);
  writeFileSync(w.work + '/.git/info/exclude', '.env.local\n'); writeFileSync(w.work + '/.env.local', 'A=1\n');
  assert.match(w.run([], { FAKE_ERROR: "You've hit your usage limit", FAKE_JS: "(fs) => fs.appendFileSync('.env.local', 'B=2')" }).proof, /changed=0 .*envChanged=\.env\.local/);
});

test('--from-tree outside a repository works in the folder itself and says so', { skip }, (t) => {
  const w = world(t, { repo: false }), r = w.run(['--worktree', '--from-tree']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.seen().cwd, w.work);
  assert.match(r.stderr, /no git repository/);
});

test('refused before the provider was started: the job is closed, its worktree and branch are gone', { skip }, (t) => {
  const w = world(t);
  for (const [args, status] of [[['--model', 'no-such-model'], 2], [[], 127]]) {
    if (status === 127) rmSync(w.dir + '/bin/codex');
    const r = w.run(['--worktree', '--from-tree', ...args]);
    assert.equal(r.status, status, r.stderr);
    assert.notEqual(w.job().status, 'running');
    assert.ok(w.job().endedAt);
    assert.equal(existsSync(w.work + '/.claude/worktrees/mc-j1'), false);
    assert.doesNotMatch(w.git('branch', '--list', 'mc/*'), /mc\/j1/);
  }
});
