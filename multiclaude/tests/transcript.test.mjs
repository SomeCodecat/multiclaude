// A job's transcript: what goes in, how long it stays, what deleting takes along, and watching one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { claudeEntries, openTranscript, shellText, stepOf, transcriptFile } from '../scripts/lib/transcript.mjs';
import { deleteJobs, pruneJobs, transcriptSize } from '../scripts/lib/jobfiles.mjs';
import { draw, fits, plain } from '../scripts/watch.mjs';

const script = (f) => fileURLToPath(new URL(`../scripts/${f}`, import.meta.url));
const unix = process.platform !== 'win32';
function world(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-tr-')), mc = path.join(dir, 'cache', 'multiclaude'), jobs = path.join(mc, 'jobs');
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  mkdirSync(jobs, { recursive: true });
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, XDG_CACHE_HOME: path.join(dir, 'cache'), XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_DATA_HOME: path.join(dir, 'data') };
  const job = (id, j = {}, files = ['log', 'md']) => {
    writeFileSync(path.join(jobs, `${id}.json`), JSON.stringify({ id, delegate: 'codex', model: 'm1', effort: 'high', label: `label ${id}`, status: 'done', startedAt: 1000, endedAt: 66_000, proof: '[dispatch codex model=m1@high status=SUCCESS tokens=1,234 dur=65s cost≈$0.05]', ...j }));
    for (const f of files) writeFileSync(path.join(jobs, `${id}.${f}`), f === 'log' ? '[+3s] $ npm test  (exit 1)\n[+4s] 💬 All good now, the short…\n' : 'All good now, the short and the long of it.\n');
    const T = openTranscript(id, { env, start: Date.now() - 2000 });
    return T;
  };
  const watch = (...a) => spawnSync(process.execPath, [script('watch.mjs'), ...a], { env, encoding: 'utf8', timeout: 30_000 });
  return { dir, mc, jobs, env, job, watch, left: () => readdirSync(jobs).sort(), trans: () => (existsSync(path.join(mc, 'transcripts')) ? readdirSync(path.join(mc, 'transcripts')).sort() : []) };
}

test('a command is shown without the shell a CLI wraps around it', () => {
  for (const [from, to] of [
    ['"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command "Get-Content -LiteralPath .\\\\note.txt -Raw"', 'Get-Content -LiteralPath .\\note.txt -Raw'],
    ['"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -NoProfile -Command \'echo hello\'', 'echo hello'],
    ["/bin/bash -lc 'grep -n x y | head'", 'grep -n x y | head'],
    ['/bin/zsh -lc ls', 'ls'],
    ['bash scripts/run.sh -c x', 'bash scripts/run.sh -c x'],
    ['node -e "bash -c 1"', 'node -e "bash -c 1"'],
    [undefined, ''],
  ]) assert.equal(shellText(from), to);
});

test('a step says the same whatever the provider calls its tool and its file', () => {
  for (const [tool, args] of [['read_file', { Path: 'a.txt' }], ['file_system.read_file', { filePath: 'a.txt' }], ['Read', { file_path: 'a.txt' }], ['read', { path: 'a.txt' }]]) assert.deepEqual(stepOf(tool, args), { verb: 'read', text: 'a.txt' });
  for (const [tool, args] of [['run_command', { CommandLine: 'ls' }], ['file_system.bash', { command: 'ls' }], ['PowerShell', { command: 'ls' }]]) assert.deepEqual(stepOf(tool, args), { verb: 'run', text: 'ls' });
  assert.deepEqual(stepOf('Edit', { file_path: 'f', old_string: 'a', new_string: 'b' }), { verb: 'edit', text: 'f', del: 'a', add: 'b' });
  assert.deepEqual(stepOf('mcp__db__query', { query: 'q' }), { verb: 'tool', text: 'db: query q' });
  assert.deepEqual(stepOf(undefined, undefined), { verb: 'tool', text: 'tool' });
});

test('an entry keeps no credentials and no endless output, and a run does not fail over its transcript', (t) => {
  const w = world(t), T = w.job('j1');
  T.add('out', { id: 1, text: `export GITHUB_TOKEN=ghp_${'a'.repeat(36)}\n${'x'.repeat(50_000)}END`, ok: true });
  const line = readFileSync(transcriptFile('j1', w.env), 'utf8');
  assert.doesNotMatch(line, /ghp_a/);
  assert.ok(line.length < 21_000 && line.includes('characters left out') && line.includes('END'), `${line.length}`);
  openTranscript('j2', { env: { ...w.env, MULTICLAUDE_TRANSCRIPTS: 'off' } }).add('say', { text: 'x' });
  assert.deepEqual(w.trans(), ['j1.jsonl']);
  writeFileSync(path.join(w.dir, 'file'), '');
  openTranscript('j3', { env: { ...w.env, XDG_CACHE_HOME: path.join(w.dir, 'file') } }).add('say', { text: 'x' });
});

test('a transcript goes after 14 days or over the size limit, the job itself after 30', (t) => {
  const w = world(t), day = 86_400_000, now = Date.now();
  for (const [id, age] of [['new', 0], ['old', 3], ['gone14', 15], ['gone30', 31]]) {
    w.job(id).add('say', { text: 'x'.repeat(1000) });
    const at = new Date(now - age * day);
    for (const f of [...['json', 'log', 'md'].map((x) => path.join(w.jobs, `${id}.${x}`)), transcriptFile(id, w.env)]) utimesSync(f, at, at);
  }
  pruneJobs({ env: w.env, now });
  assert.deepEqual(w.trans(), ['new.jsonl', 'old.jsonl']);
  assert.deepEqual(w.left().filter((f) => f.endsWith('.json')), ['gone14.json', 'new.json', 'old.json']);
  pruneJobs({ env: w.env, now, maxBytes: 1500 });
  assert.deepEqual(w.trans(), ['new.jsonl']);
  pruneJobs({ env: w.env, now, maxBytes: 10 });
  assert.deepEqual(w.trans(), ['new.jsonl'], 'one written to a moment ago may belong to a running job');
});

test('what still runs or still waits outlives its days', (t) => {
  const w = world(t), old = (f, days) => utimesSync(f, new Date(), new Date(Date.now() - days * 86_400_000));
  for (const [id, j] of [['wt', { worktree: w.dir }], ['done', {}], ['run', { status: 'running', pid: process.pid }]]) w.job(id, j).add('say', { text: 'x'.repeat(500) });
  for (const f of ['wt.json', 'wt.log', 'wt.md', 'done.json', 'done.log', 'done.md']) old(path.join(w.jobs, f), 31);
  for (const id of ['done', 'run']) old(transcriptFile(id, w.env), 1);
  pruneJobs({ env: w.env, maxBytes: 100 });
  assert.deepEqual([w.left(), w.trans()], [['run.json', 'run.log', 'run.md', 'wt.json', 'wt.log', 'wt.md'], ['run.jsonl', 'wt.jsonl']]);
});

test('deleting a job takes everything of it along; a running one and one with waiting changes stay', (t) => {
  const w = world(t);
  for (const [id, j] of [['a', {}], ['a-2', {}], ['run', { status: 'running', pid: process.pid }], ['dead', { status: 'running', pid: 2 ** 22 + 1 }], ['wt', { worktree: w.dir }], ['closed', { worktree: w.dir, closed: 'taken' }]]) w.job(id, j).add('say', { text: 'x' });
  mkdirSync(path.join(w.mc, 'herdr')); writeFileSync(path.join(w.mc, 'herdr', 'a.prompt'), 'p');
  writeFileSync(path.join(w.mc, 'runs.jsonl'), '{}\n');
  assert.deepEqual({ ...deleteJobs('a', { env: w.env }), bytes: 0 }, { gone: 1, kept: 0, running: 0, bytes: 0 });
  assert.deepEqual(w.left().filter((f) => f.startsWith('a')), ['a-2.json', 'a-2.log', 'a-2.md'], 'not the job whose id only begins the same');
  assert.ok(!existsSync(path.join(w.mc, 'herdr', 'a.prompt')) && !w.trans().includes('a.jsonl'));
  assert.deepEqual({ ...deleteJobs('finished', { env: w.env }), bytes: 0 }, { gone: 3, kept: 1, running: 1, bytes: 0 });
  assert.deepEqual([w.left().filter((f) => f.endsWith('.json')), w.trans()], [['run.json', 'wt.json'], ['run.jsonl', 'wt.jsonl']]);
  assert.ok(existsSync(path.join(w.mc, 'runs.jsonl')), 'statistics are not a job file');
});

test('an id with a dot is another job: deleting "rel" leaves "rel.1" alone, which still runs', (t) => {
  const w = world(t);
  w.job('rel').add('say', { text: 'x' }); w.job('rel.1', { status: 'running', pid: process.pid }).add('say', { text: 'x' });
  writeFileSync(path.join(w.jobs, 'rel.narration.md'), 'n');
  assert.equal(deleteJobs('rel', { env: w.env }).gone, 1);
  assert.deepEqual([w.left(), w.trans()], [['rel.1.json', 'rel.1.log', 'rel.1.md'], ['rel.1.jsonl']]);
});

test('transcripts alone can go too, and the job keeps its steps and its answer', (t) => {
  const w = world(t);
  w.job('a').add('say', { text: 'x' }); w.job('run', { status: 'running', pid: process.pid }).add('say', { text: 'x' });
  openTranscript('orphan', { env: w.env }).add('say', { text: 'x' });
  assert.equal(transcriptSize(w.env).n, 3);
  const r = spawnSync(process.execPath, [script('dispatch.mjs'), '--delete', 'finished', '--transcripts', '--json'], { env: w.env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.ok(got.bytes > 0);
  assert.deepEqual([got.gone, got.running, w.trans(), w.left().includes('a.md')], [2, 1, ['run.jsonl'], true]);
  assert.match(w.watch('a').stdout, /short steps and its answer[\s\S]*0:03 {2}\$ npm test {2}\(exit 1\)\n\n {2}1:05 {2}All good now, the short and the long of it\.\n\nFinished after 1 min 5 s · 1,234 tokens · ≈ \$0\.05\n$/);
});

test('watching a finished job: its task, commands with their output, changes, and how it ended', (t) => {
  const w = world(t), T = w.job('j1');
  T.add('start', { delegate: 'codex', task: 'Fix the parser' });
  T.add('do', { id: 1, verb: 'run', text: 'npm test' });
  T.add('out', { id: 1, text: Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n'), ok: false, exit: 1 });
  T.add('do', { id: 2, verb: 'read', text: 'src/a.ts' }); T.add('out', { id: 2, text: 'one\ntwo', ok: true });
  T.add('do', { verb: 'edit', text: 'src/a.ts', del: 'old', add: 'new' });
  T.add('say', { text: 'Done, see [a.ts](file:///x/a.ts) and `b`.' });
  T.add('warn', { text: 'chatter of the CLI' });
  const out = w.watch('j1').stdout;
  for (const x of [/^label j1\nCodex · m1 · high/, /Task {2}Fix the parser/, /\$ npm test\n +Exit code 1\n +line 1\n/, /… 24 more lines …/, /line 40\n/, /Read src\/a\.ts\n +2 lines\n/, /Edit src\/a\.ts\n +- old\n +\+ new\n/, /Done, see a\.ts and b\./, /Finished after 1 min 5 s/]) assert.match(out, x);
  assert.doesNotMatch(out, /chatter|\x1b|\n\n\n/);
  assert.equal(w.watch('nobody', '--no-follow').status, 1);
  assert.match(w.watch('j1', '--no-title').stdout, /^\n? *Task {2}Fix the parser/);
});

test('a job another provider took over is followed there, live', async (t) => {
  const w = world(t);
  w.job('j1', { status: 'failed', movedTo: 'j1-2', proof: '[dispatch codex status=QUOTA tokens=?]' }).add('note', { text: '✗ out of quota' });
  const T = w.job('j1-2', { status: 'running', delegate: 'vibe', pid: process.pid, proof: '' });
  T.add('say', { text: 'first words' });
  const p = spawn(process.execPath, [script('watch.mjs'), 'j1'], { env: w.env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; const seen = (re) => new Promise((ok, no) => { const end = setTimeout(() => no(new Error(`${re} not in ${out}`)), 15_000); const look = () => { if (re.test(out)) { clearTimeout(end); ok(); } }; p.stdout.on('data', look); look(); });
  p.stdout.on('data', (d) => { out += d; });
  await seen(/The provider had no quota left[\s\S]*Another provider took over:[\s\S]*Vibe · m1[\s\S]*first words/);
  const half = JSON.stringify({ t: 5, k: 'say', text: 'grüße, whole' }) + '\n', cut = Buffer.from(half), at = cut.indexOf(0xc3) + 1;
  appendFileSync(T.file, cut.subarray(0, at)); await new Promise((r) => setTimeout(r, 700)); appendFileSync(T.file, cut.subarray(at));   // a line that arrives in two parts
  await seen(/grüße, whole/);
  w.job('j1-2', { delegate: 'vibe' });
  assert.equal(await new Promise((r) => p.on('close', r)), 0);
  assert.match(out, /Finished after 1 min 5 s/);
});

test('one of Claude\'s own helpers: its task without the frame, its steps, its structured answer', (t) => {
  const w = world(t), d = path.join(w.dir, 'subagents', 'workflows', 'wf_1'), file = path.join(d, 'agent-x1.jsonl'), at = (s) => new Date(1_700_000_000_000 + s * 1000).toISOString();
  mkdirSync(d, { recursive: true });
  writeFileSync(file.replace('.jsonl', '.meta.json'), JSON.stringify({ description: 'review:auth', model: 'haiku' }));
  writeFileSync(file, [
    { type: 'user', timestamp: at(0), cwd: '/p', message: { content: '[Workflow harness — user request] relayed\n  the wish' } },
    { type: 'user', timestamp: at(0), message: { content: '[Workflow harness — computed task] frame. The task text follows:\n  Look at a.ts\n    closely' } },
    { type: 'assistant', timestamp: at(2), message: { model: 'claude-haiku-5-5', content: [{ type: 'thinking', thinking: '' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', timestamp: at(3), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'a.ts' }] }] } },
    { type: 'assistant', timestamp: at(4), message: { model: 'claude-haiku-5-5', content: [{ type: 'tool_use', id: 't2', name: 'StructuredOutput', input: { ok: true } }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(path.join(d, 'journal.jsonl'), JSON.stringify({ type: 'result', agentId: 'x1' }) + '\n');
  const out = w.watch(file).stdout;
  for (const x of [/^review:auth\nClaude · claude-haiku-5-5 {3}\/p\n/, /Task {2}Look at a\.ts\n +closely\n/, /0:02 {2}\$ ls\n +a\.ts\n/, /"ok": true/, /Finished after/]) assert.match(out, x);
  assert.doesNotMatch(out, /harness|the wish/);
  assert.deepEqual(claudeEntries(null), []);
});

test('a job refused while somebody watches: the view waits for the next provider instead of ending', async (t) => {
  const w = world(t);
  w.job('j1', { status: 'running', pid: process.pid, proof: '' }).add('say', { text: 'begun' });
  const p = spawn(process.execPath, [script('watch.mjs'), 'j1'], { env: w.env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; });
  const until = async (re) => { for (let i = 0; i < 150 && !re.test(out); i++) await new Promise((r) => setTimeout(r, 100)); assert.match(out, re); };
  await until(/begun/);
  const refused = { status: 'failed', proof: '[dispatch codex status=QUOTA tokens=?]', startedAt: Date.now() - 2000, endedAt: Date.now() };
  w.job('j1', { ...refused, moving: Date.now() });
  await new Promise((r) => setTimeout(r, 1000));   // the next choice takes its time
  assert.doesNotMatch(out, /no quota left/);
  w.job('j1-2', { delegate: 'vibe' }).add('say', { text: 'second words' });
  w.job('j1', { ...refused, movedTo: 'j1-2' });
  assert.equal(await new Promise((r) => p.on('close', r)), 0);
  assert.equal(w.watch('j1', '--no-follow').status, 0);
  w.job('j2', { ...refused, moving: 0 });   // nobody took it: over at once
  const t0 = Date.now(); assert.match(w.watch('j2').stdout, /no quota left/); assert.ok(Date.now() - t0 < 4000);
  assert.match(out, /The provider had no quota left after 2 s[\s\S]*Another provider took over:[\s\S]*second words[\s\S]*Finished/);
});

test('wide characters take two columns, and no sign is cut in two', () => {
  assert.deepEqual([fits('abcdef', 4), fits('日本語', 5), fits('🚀🚀🚀', 5), fits('e\u0301e\u0301e', 2), fits('👩‍💻x', 2)], [4, 2, 4, 4, 5]);
  const cells = (s) => { let n = 0; for (const c of s) n += c.charCodeAt(0) > 0x2fff ? 2 : 1; return n; };
  for (const text of ['日本語のテキスト'.repeat(12), '🚀'.repeat(60), 'Printed chars.txt, including Japanese text 日本語のテキスト and 한국어. '.repeat(4)]) {
    const lines = draw({ t: 0, k: 'say', text }, { width: 80 });
    assert.ok(lines.every((l) => cells(l) <= 80), text);
    assert.ok(lines.every((l) => l.isWellFormed()), text);
    assert.equal(lines.map((l) => l.slice(8)).join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
  }
});

test('what a tool printed cannot steer the terminal', () => {
  assert.equal(plain('\x1b]0;title\x07a\x1b[31mred\x1b[0m\x1b[2J b\x08\x00\u202ec\r\nold\rnew\tx'), 'ared bc\nnew  x');
  assert.doesNotMatch(draw({ t: 0, k: 'say', text: '\x1b]52;c;aGk=\x07hi' }).join('\n'), /\x1b|52/);
});

test('the runner writes what Codex really sends: whole outputs, the answer alone, and --quiet hides nothing from the job', { skip: !unix }, (t) => {
  const w = world(t), bin = path.join(w.dir, 'bin');
  mkdirSync(bin); mkdirSync(path.join(w.dir, '.codex')); symlinkSync(process.execPath, path.join(bin, 'node'));
  writeFileSync(path.join(w.dir, '.codex', 'models_cache.json'), JSON.stringify({ client_version: '0.177.4', models: [{ slug: 'gpt-6-luna', visibility: 'list', supported_reasoning_levels: [{ effort: 'high' }] }] }));
  writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('codex-cli 0.177.4'); process.exit(0); }
require('node:fs').readFileSync(0);
for (const e of [
  { type: 'item.completed', item: { id: 'e0', type: 'error', message: 'Codex is ignoring 1 setting.' } },
  { type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'I will read it first.', phase: 'commentary' } },
  { type: 'item.started', item: { id: 'i1', type: 'tool_call', tool: 'exec' } },
  { type: 'item.started', item: { id: 'i2', type: 'command_execution', command: "/bin/bash -lc 'cat note.txt'", aggregated_output: '', exit_code: null } },
  { type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: "/bin/bash -lc 'cat note.txt'", aggregated_output: 'teal\\n', exit_code: 0 } },
  { type: 'item.completed', item: { id: 'i1', type: 'tool_call', tool: 'exec' } },
  { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'It is teal.', phase: 'final_answer' } },
  { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }]) console.log(JSON.stringify(e));`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [script('dispatch.mjs'), 'codex', '--job', 'j1', '--model', 'gpt-6-luna', '--no-preflight', '--quiet'], { cwd: w.dir, input: 'which colour?', encoding: 'utf8', timeout: 60_000,
    env: { ...w.env, PATH: `${bin}:/usr/bin:/bin`, MULTICLAUDE_WALLET_REFRESH: 'off', MULTICLAUDE_PRICES: 'off' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'It is teal.\n');
  assert.doesNotMatch(r.stderr, /cat note/);
  const log = readFileSync(path.join(w.jobs, 'j1.log'), 'utf8');
  assert.match(log, /\$ cat note\.txt {2}\(exit 0\)/);
  assert.match(log, /⚠ Codex is ignoring 1 setting\./);
  assert.doesNotMatch(log, /tool_call|· error/);
  assert.equal(JSON.parse(readFileSync(path.join(w.jobs, 'j1.json'), 'utf8')).root, path.dirname(path.dirname(script('dispatch.mjs'))), 'which copy of the plugin ran it');
  const got = readFileSync(transcriptFile('j1', w.env), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(got.map((e) => [e.k, e.task ?? e.text]), [['start', 'which colour?'], ['warn', 'Codex is ignoring 1 setting.'], ['say', 'I will read it first.'], ['do', 'cat note.txt'], ['out', 'teal\n'], ['say', 'It is teal.'], ['end', got.at(-1).text]]);
  assert.match(got.at(-1).text, /^\[dispatch codex model=gpt-6-luna.* status=SUCCESS/);
});
