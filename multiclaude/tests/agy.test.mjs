// The AGY side of the runner with a fake `agy` on PATH: a signed-out CLI ends the run as AUTH at
// once (no wait for the timeout), and every job file names the project it was dispatched from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const RUNNER = fileURLToPath(new URL('../scripts/dispatch.mjs', import.meta.url));
const SHADOW_CLI = fileURLToPath(new URL('../scripts/shadow.mjs', import.meta.url));
const unix = process.platform !== 'win32';

// FAKE_AGY: signedout = `agy models` refuses with the CLI's sign-in text;
//           login = the catalog lists, but a run asks for a login and waits.
const FAKE = `#!/usr/bin/env node
const require = (await import('node:module')).createRequire(import.meta.url);
const mode = process.env.FAKE_AGY;
if (process.argv[2] === 'models') {
  if (mode === 'signedout') { console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.'); process.exit(1); }
  if (mode === 'review' || mode === 'quota') for (const e of ['low', 'medium', 'high']) console.log('gemini-3.8-flash-' + e + '\\tGemini Flash ' + e);
  else console.log('fake-gem-flash\\tFake Gem Flash');
  process.exit(0);
}
if (mode === 'review') {   // the automatic shadow review: a verdict for every pair id in the prompt
  const prompt = (process.argv.find((a) => a.startsWith('--print=')) || '').slice(8);
  if (!prompt) process.exit(0);   // the pool preflight (agy -p /usage): no figures
  const ids = [...prompt.matchAll(/pair id (\\S+)/g)].map((m) => m[1]);
  const response = ids.map((id) => \`VERDICT \${id} fail loop ops — re-ran the same check\`).join('\\n');
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response, usage: { total_tokens: 42 } } }));
  process.exit(0);
}
if (mode === 'quota') {   // the pool is spent: the run is refused before any work
  const prompt = (process.argv.find((a) => a.startsWith('--print=')) || '').slice(8);
  if (!prompt) process.exit(0);
  console.log(JSON.stringify({ event: 'result', result: { status: 'FAILED', error: 'RESOURCE_EXHAUSTED: quota exceeded for this model', response: '' } }));
  process.exit(0);
}
if (mode === 'steps') {   // what agy 1.6.7 really sends for a read, a command that fails, and an answer in pieces
  const prompt = (process.argv.find((a) => a.startsWith('--print=')) || '').slice(8);
  if (!prompt) process.exit(0);
  const say = (step_update) => console.log(JSON.stringify({ event: 'step_update', step_update }));
  const tool = (step_index, name, parameters, output) => { say({ step_index, state: 'ACTIVE', step_type: 'tool', tool_name: name, tool_info: { name, parameters } }); say({ step_index, state: 'DONE', step_type: 'tool', tool_name: name, duration_seconds: 0.5, tool_info: { name, parameters, output } }); };
  tool(2, 'read_file', { Path: '/w/note.txt' }, '1 lines, 31 bytes');
  tool(3, 'run_command', { CommandLine: 'ls nope' }, 'Command exited with code 2.\\n\\nCommand output:\\nno such file\\n');
  say({ step_index: 4, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'It is ' });
  say({ step_index: 4, state: 'DONE', step_type: 'agent_response', text_delta: 'teal.\\n', usage: { total_tokens: 9 } });
  console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'It is teal.\\n', usage: { total_tokens: 9 } } }));
  process.exit(0);
}
if (mode === 'claimed') {   // the chat's module takes the shadow request while the run is going (shadow.mjs claim)
  const { execFileSync } = require('node:child_process');
  execFileSync(process.execPath, [process.env.SHADOW_CLI, 'claim', '--jobs-dir', process.env.JOBS, '--session', 'sess-1'], { stdio: 'ignore' });
}
console.error('Authentication required. Open the link below to sign in.');
console.error('Waiting for authentication...');
setTimeout(() => process.exit(0), 60_000);
`;

function sandbox(t, mode) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-agy-'));
  // retried: the runner's background wallet refresh may still be writing into it
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const bin = path.join(home, 'bin'), work = path.join(home, 'work'), project = path.join(home, 'project');
  mkdirSync(bin); mkdirSync(work); mkdirSync(project);
  writeFileSync(path.join(bin, 'agy'), FAKE);
  chmodSync(path.join(bin, 'agy'), 0o755);
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: bin + path.delimiter + process.env.PATH, FAKE_AGY: mode, MULTICLAUDE_PRICES: 'off', MULTICLAUDE_WALLET_REFRESH: 'off', MC_PROJECT_DIR: project, MC_SESSION_ID: 'sess-1',
    MULTICLAUDE_SHADOW_DIR: path.join(home, 'shadow'), SHADOW_CLI, JOBS: path.join(home, 'cache', 'multiclaude', 'jobs'),
  };
  const go = (...args) => spawnSync(process.execPath, [RUNNER, 'agy', ...args, '--job', 'auto', '--cd', work, '--no-preflight', '--timeout', '50'],
    { env, input: 'Review a.txt.', encoding: 'utf8', timeout: 45_000 });
  const job = (r) => {
    const id = /dispatch: job id (\S+)/.exec(r.stderr)?.[1];
    assert.ok(id, r.stderr);
    return JSON.parse(readFileSync(path.join(home, 'cache', 'multiclaude', 'jobs', id + '.json'), 'utf8'));
  };
  return { go, job, work, project, home };
}
const proofOf = (r) => (r.stderr.split('\n').filter((l) => l.startsWith('[dispatch ')).pop() || '');

test('agy signed out, no model given: the error says so, not "--model is required"', { skip: !unix }, (t) => {
  const r = sandbox(t, 'signedout').go();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /AGY is not signed in .*Please sign in/);
  assert.doesNotMatch(r.stderr, /--model <id> is required/);
});

test('agy signed out, model given: AUTH at once; the job file names project and cwd apart', { skip: !unix }, (t) => {
  const s = sandbox(t, 'signedout');
  const r = s.go('--model', 'fake-gem-flash');
  assert.equal(r.status, 1, r.stderr);
  assert.match(proofOf(r), /status=AUTH .*hint=sign-in-with-agy/);
  const j = s.job(r);
  assert.equal(j.session, 'sess-1');
  assert.equal(j.project, s.project);
  assert.equal(j.cwd, s.work);
});

test('agy: the job\'s steps name the file, and its transcript holds what the command printed', { skip: !unix }, (t) => {
  const s = sandbox(t, 'steps'), r = s.go('--model', 'fake-gem-flash', '--quiet'), id = s.job(r).id;
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(s.home, 'cache', 'multiclaude');
  assert.match(readFileSync(path.join(dir, 'jobs', id + '.log'), 'utf8'), /⚙ read_file \/w\/note\.txt\n.*⚙ run_command ls nope\n/);
  const got = readFileSync(path.join(dir, 'transcripts', id + '.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.k !== 'warn' && e.k !== 'note');
  assert.deepEqual(got.slice(1, -1).map(({ t: _, ...e }) => e), [
    { k: 'do', id: 2, verb: 'read', text: '/w/note.txt' }, { k: 'out', id: 2, text: '1 lines, 31 bytes', ok: true, ms: 500 },
    { k: 'do', id: 3, verb: 'run', text: 'ls nope' }, { k: 'out', id: 3, text: 'no such file\n', ok: false, exit: 2, ms: 500 },
    { k: 'say', text: 'It is teal.' }]);
});

test('agy asking for a login mid-run is stopped as AUTH, not left to the timeout', { skip: !unix }, (t) => {
  const t0 = Date.now();
  const r = sandbox(t, 'login').go('--model', 'fake-gem-flash');
  assert.match(proofOf(r), /status=AUTH /, r.stderr);
  assert.match(r.stderr, /agy is waiting for a login/);
  assert.ok(Date.now() - t0 < 30_000, 'stopped long before the 50 s timeout');
});

test('a runner job started outside the tool asks for a shadow; the claimed one writes its reference record', { skip: !unix }, (t) => {
  const piOn = (s) => { mkdirSync(path.join(s.home, 'config', 'multiclaude'), { recursive: true }); writeFileSync(path.join(s.home, 'config', 'multiclaude', 'pi.on'), ''); return s; };
  // pi add-on off: nobody will ask for it, so no copy of the task and no snapshot of the tree is kept
  const off = sandbox(t, 'login');
  const jo = off.job(off.go('--model', 'fake-gem-flash'));
  assert.throws(() => readFileSync(path.join(off.home, 'cache', 'multiclaude', 'jobs', jo.id + '.shadow-request')));
  const records = (home) => { try { return readFileSync(path.join(home, 'shadow', 'records.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  // nobody claims it: the request stays for the module's next scan, no record
  const a = piOn(sandbox(t, 'login'));
  const ra = a.go('--model', 'fake-gem-flash');
  const ja = a.job(ra);
  const req = JSON.parse(readFileSync(path.join(a.home, 'cache', 'multiclaude', 'jobs', ja.id + '.shadow-request'), 'utf8'));
  assert.deepEqual([req.of, req.session, req.delegate, req.cwd, req.prompt], [ja.id, 'sess-1', 'agy', a.work, 'Review a.txt.']);
  assert.equal(records(a.home).length, 0);
  // claimed mid-run: the run is the reference of the pair
  const b = piOn(sandbox(t, 'claimed'));
  const rb = b.go('--model', 'fake-gem-flash');
  const jb = b.job(rb);
  const recs = records(b.home);
  assert.deepEqual(recs.map((r) => [r.pair, r.role, r.delegate]), [[jb.id, 'reference', 'agy']], rb.stderr);
  // the module's own jobs pass --no-shadow-request
  const c = piOn(sandbox(t, 'login'));
  const jc = c.job(c.go('--model', 'fake-gem-flash', '--no-shadow-request'));
  assert.throws(() => readFileSync(path.join(c.home, 'cache', 'multiclaude', 'jobs', jc.id + '.shadow-request')));
});

test('shadow.mjs auto: the unrated pairs go to one AGY job, its verdicts become ratings, the lock is dropped', { skip: !unix }, (t) => {
  const { home } = sandbox(t, 'review');
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: path.join(home, 'bin') + path.delimiter + process.env.PATH, FAKE_AGY: 'review', MULTICLAUDE_PRICES: 'off', MULTICLAUDE_WALLET_REFRESH: 'off',
    MULTICLAUDE_SHADOW_DIR: path.join(home, 'shadow'),
  };
  const dir = env.MULTICLAUDE_SHADOW_DIR;
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString();
  const rec = (o) => JSON.stringify({ v: 1, ts, delegate: 'pi', model: 'pi-m', rules: 'aaaa1111', status: 'SUCCESS', edit: true, prompt: 'Fix the check.', answer: 'Done.', ...o });
  writeFileSync(path.join(dir, 'records.jsonl'), [
    rec({ pair: 'p1', job: 'p1', role: 'shadow' }), rec({ pair: 'p1', role: 'reference', delegate: 'codex', model: 'ref', answer: 'Fixed.' }),
    rec({ pair: 'p2', job: 'p2', role: 'shadow' }),   // no reference: not sent
  ].join('\n') + '\n');
  const cli = (...a) => spawnSync(process.execPath, [SHADOW_CLI, 'auto', ...a], { env, encoding: 'utf8', timeout: 60_000 });
  assert.match(cli().stdout, /not due: 1 unrated pair, waiting for 6/);
  const r = cli('--force');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /1 pair sent · 1 verdict recorded as rating by review:gemini-3\.8-flash-medium · answer /);
  const ratings = readFileSync(path.join(dir, 'ratings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(ratings.map((x) => [x.job, x.grade, x.cause, x.kind, x.by]), [['p1', 'fail', 'loop', 'ops', 'review:gemini-3.8-flash-medium']]);
  assert.ok(!existsSync(path.join(dir, 'auto-review.lock')), 'the lock is dropped on the way out');
  const state = JSON.parse(readFileSync(path.join(dir, 'auto-review.json'), 'utf8'));
  assert.deepEqual([state.ok, state.rated, state.pairs, state.tried], [true, 1, 1, {}]);
  // the job file marks it as background work for a viewer (docs/herdr.md)
  const jobsDir = path.join(home, 'cache', 'multiclaude', 'jobs');
  const job = JSON.parse(readFileSync(path.join(jobsDir, readdirSync(jobsDir).find((f) => /^[^.]+\.json$/.test(f))), 'utf8'));
  assert.equal(job.background, 'shadow-review');
  assert.equal(job.label, 'shadow auto-review');
  assert.match(cli('--force').stdout, /not due: no unrated pair with a reference/);
});

// A fake `claude -p --output-format json`: a verdict per pair id on stdin; argv and the herdr variable it
// saw go to claude-args.json beside it.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
let input = ''; process.stdin.on('data', (d) => input += d).on('end', () => {
  fs.writeFileSync(path.join(__dirname, 'claude-args.json'), JSON.stringify({ argv: process.argv.slice(2), hc: process.env.HC_TERMINAL_ID || null, cwd: process.cwd() }));
  const ids = [...input.matchAll(/pair id (\\S+)/g)].map((m) => m[1]);
  const result = ids.map((id) => 'VERDICT ' + id + ' rework unfinished bugfix — left the second check').join('\\n');
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.0123,
    modelUsage: { 'claude-haiku-5-5': { inputTokens: 900, outputTokens: 40 } } }));
});
`;

function quotaReview(t, claude) {
  const { home } = sandbox(t, 'quota');
  if (claude) { writeFileSync(path.join(home, 'bin', 'claude'), FAKE_CLAUDE); chmodSync(path.join(home, 'bin', 'claude'), 0o755); }
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config'),
    PATH: path.join(home, 'bin') + path.delimiter + process.env.PATH, FAKE_AGY: 'quota', MULTICLAUDE_PRICES: 'off', MULTICLAUDE_WALLET_REFRESH: 'off',
    MULTICLAUDE_SHADOW_DIR: path.join(home, 'shadow'), HC_TERMINAL_ID: 'term-9',
    MULTICLAUDE_REVIEW_CLAUDE: claude ? '' : 'off',
  };
  if (claude) delete env.MULTICLAUDE_REVIEW_CLAUDE;
  const dir = env.MULTICLAUDE_SHADOW_DIR;
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString();
  const rec = (o) => JSON.stringify({ v: 1, ts, delegate: 'pi', model: 'pi-m', rules: 'aaaa1111', status: 'SUCCESS', edit: true, prompt: 'Fix the check.', answer: 'Done.', ...o });
  writeFileSync(path.join(dir, 'records.jsonl'), [
    rec({ pair: 'p1', job: 'p1', role: 'shadow' }), rec({ pair: 'p1', role: 'reference', delegate: 'codex', model: 'ref', answer: 'Fixed.' }),
  ].join('\n') + '\n');
  const cli = (...a) => spawnSync(process.execPath, [SHADOW_CLI, 'auto', ...a], { env, encoding: 'utf8', timeout: 60_000 });
  return { home, dir, cli };
}

test('shadow.mjs auto: with the Claude fallback off, a review the AGY pool refuses leaves the pairs untried', { skip: !unix }, (t) => {
  const { dir, cli } = quotaReview(t, false);
  for (let i = 0; i < 3; i++) {   // more rounds than MAX_TRIES: a refusal is never a try
    const r = cli('--force');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /no AGY quota — the pairs wait for the next round/);
    const state = JSON.parse(readFileSync(path.join(dir, 'auto-review.json'), 'utf8'));
    assert.equal(state.ok, false);
    assert.deepEqual(state.tried || {}, {});
    assert.match(state.error, /status=QUOTA/);
  }
  assert.ok(!existsSync(path.join(dir, 'auto-review.lock')));
  assert.ok(!existsSync(path.join(dir, 'ratings.jsonl')));
});

test('shadow.mjs auto: no AGY quota → one headless Claude call (haiku, sonnet when busy) rates the pairs', { skip: !unix }, (t) => {
  const { home, dir, cli } = quotaReview(t, true);
  const r = cli('--force');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /1 verdict recorded as rating by review:claude-haiku-5-5 · AGY QUOTA, reviewed by claude-haiku-5-5 instead \(≈ \$0\.012 at list price\)/);
  const ratings = readFileSync(path.join(dir, 'ratings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(ratings.map((x) => [x.job, x.grade, x.cause, x.kind, x.by]), [['p1', 'rework', 'unfinished', 'bugfix', 'review:claude-haiku-5-5']]);
  const state = JSON.parse(readFileSync(path.join(dir, 'auto-review.json'), 'utf8'));
  assert.deepEqual([state.ok, state.via, state.rated, state.tried], [true, 'claude', 1, {}]);
  assert.match(readFileSync(state.file, 'utf8'), /^VERDICT p1 rework/);
  // no settings (so no plugin, hook or CLAUDE.md), no tools, run from the shadow dir, herdr's variables gone
  const seen = JSON.parse(readFileSync(path.join(home, 'bin', 'claude-args.json'), 'utf8'));
  assert.deepEqual(seen.argv, ['-p', '--model', 'haiku', '--fallback-model', 'sonnet', '--setting-sources', '', '--tools', '', '--strict-mcp-config', '--output-format', 'json']);
  assert.equal(seen.hc, null);
  assert.equal(seen.cwd, dir);
  assert.ok(!existsSync(path.join(dir, 'auto-review.lock')));
});

test('probe --card: a short card for a person, no dispatch syntax', { skip: !unix }, () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'mc-card-'));
  const env = { ...process.env, PATH: '/nonexistent', HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), XDG_CONFIG_HOME: path.join(home, 'config'), CLAUDE_PROJECT_DIR: home };
  const r = spawnSync(process.execPath, [path.join(path.dirname(RUNNER), 'probe.mjs'), '--card'], { encoding: 'utf8', timeout: 120_000, cwd: home, env });
  rmSync(home, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.match(lines[0], /^multiclaude — /);
  assert.ok(lines.length <= 12, r.stdout);
  assert.match(r.stdout, /Codex +not installed/);
  assert.doesNotMatch(r.stdout, /dispatch\.mjs|CLAUDE_PLUGIN_ROOT|--model/);
});
