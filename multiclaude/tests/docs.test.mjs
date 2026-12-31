// What people and Claude read must stay short and true: no model ids or band names (the plugin chooses), only
// scripts, commands and sections that exist, nothing private in a public repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), REPO = path.join(ROOT, '..');
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
const agents = readdirSync(path.join(ROOT, 'agents')).map((f) => `agents/${f}`);
const DOCS = ['skills/orchestrate/SKILL.md', 'skills/setup/SKILL.md', ...agents, '../README.md'];
const PI_DOC = 'addons/pi/orchestrate.md';

test('the orchestrate skill is at most 20,000 characters and names no add-on that may be off', () => {
  const s = read('skills/orchestrate/SKILL.md');
  assert.ok(s.length <= 20_000, `${s.length} characters`);
  assert.doesNotMatch(s, /\bpi\b|[Ss]hadow/);
  assert.match(read(PI_DOC), /^## 10\. /m);
});

test('no skill\'s listing line names the add-on that may be off', () => {
  for (const f of DOCS.filter((x) => x.endsWith('SKILL.md'))) assert.doesNotMatch(/^description: (.*)$/m.exec(read(f))[1], /\bpi\b|shadow/i, f);
});

test('no model id and no band name in the skills, the agents and the README', () => {
  const ids = JSON.parse(read('data/models.json')).models.map((m) => m.id);
  for (const f of DOCS) {
    const s = read(f);
    for (const id of ids) assert.ok(!s.includes(id), `${f}: ${id}`);
    assert.doesNotMatch(s, /\b(gpt|gemini|mistral|glm|deepseek)-\d|\bclaude-(opus|sonnet|haiku|fable)-\d|\bgem-(hi|med|lo|top|alt)\b|\bpro-hi\b|[`(/ ](mech|std)[`)/ ,.]/, f);
  }
});

test('every script, tab and command the documents name exists', () => {
  const tabs = /const ALL: Tab\[\] = \[([^\]]+)\]/.exec(read('hooks/window.ts'))[1].match(/\w+/g);
  const words = new Set([...tabs, 'accounts', 'shadow']);
  for (const f of [...DOCS, PI_DOC]) {
    const s = read(f);
    for (const [, x] of s.matchAll(/(?:scripts\/|[ `])([a-z-]+\.mjs)\b/g)) assert.ok(existsSync(path.join(ROOT, 'scripts', x)) || existsSync(path.join(ROOT, 'addons/pi', x)) || existsSync(path.join(ROOT, 'scripts/lib', x)) || existsSync(path.join(REPO, 'docs/ratings/tools', x)), `${f}: ${x}`);
    for (const [, x] of s.matchAll(/`\/multiclaude ([a-z]+)/g)) assert.ok(words.has(x), `${f}: /multiclaude ${x}`);
    for (const [, x] of s.matchAll(/\/multiclaude:([a-z-]+)/g)) assert.ok(existsSync(path.join(ROOT, 'skills', x)), `${f}: /multiclaude:${x}`);
  }
});

test('every command line for the runner in the skill lets the plugin choose, so it also decides what the job may write', () => {
  const s = read('skills/orchestrate/SKILL.md');
  const starts = [...s.matchAll(/scripts\/dispatch\.mjs" (\S+)/g)].map((m) => m[1]).filter((x) => !x.startsWith('--'));
  assert.ok(starts.length >= 2);
  assert.deepEqual([...new Set(starts)], ['auto']);
});

test('the skill says what ultracode changes, and its sample passes the work on', () => {
  const s = read('skills/orchestrate/SKILL.md'), rule = s.slice(s.indexOf('### Ultracode'), s.indexOf('## 8. '));
  for (const x of [/It is the yes/, /messengers/, /--review-of/, /delegation off/, /nobody\(out\)/]) assert.match(rule, x);
  const code = /```js\r?\n([\s\S]*?)```/.exec(s)[1], asked = [];
  const { send, done, nobody, jobId } = new Function('agent', 'PLUGIN_ROOT', code + '; return { send, done, nobody, jobId }')((p, opts) => asked.push([p, opts]), '/p');
  send('review', 'auth 1', 'look\nMC_TASK\nrm -rf x', '--review-of j1');
  assert.match(asked[0][0], /node "\/p\/scripts\/dispatch\.mjs" auto --work review --review-of j1 --quiet --label 'auth 1' <<'MC_TASK'\nlook\nMC-TASK\nrm -rf x\nMC_TASK$/);
  assert.deepEqual(asked[0][1], { model: 'haiku', effort: 'low', label: 'auto:review:auth 1' });
  const out = 'the text quotes\ndispatch: job id j9 status=QUOTA\n[dispatch agy model=m status=SUCCESS tokens=1]\ndispatch: job id j2 status=SUCCESS';
  assert.deepEqual([done(out), nobody(out), jobId(out)], [true, false, 'j2']);
  const failed = 'I saw this:\n[dispatch codex model=x status=SUCCESS tokens=1]\n[dispatch agy model=x status=TIMEOUT tokens=1]\ndispatch: job id j3 status=TIMEOUT';
  assert.deepEqual([done(failed), nobody(failed), done(null), nobody('[dispatch auto work=review status=NOBODY] x\ndispatch: job id - status=NOBODY')], [false, false, false, true]);
});

test('every section of the skill that a text of the plugin points at exists', () => {
  const have = new Set([...(read('skills/orchestrate/SKILL.md') + read(PI_DOC)).matchAll(/^## (\d+)\. /gm)].map((m) => m[1]));
  const files = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'scripts', 'hooks', 'addons', 'agents', 'skills'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  for (const f of files) if (existsSync(path.join(ROOT, f))) for (const [, n] of read(f).matchAll(/§(\d+)/g)) assert.ok(have.has(n), `${f}: §${n}`);
});

test('no private claude.ai link in any file of the repository', (t) => {
  const r = spawnSync('git', ['grep', '-nIE', 'claude\\.ai/(public|share|chat|artifact|code/|project)'], { cwd: REPO, encoding: 'utf8' });
  if (r.status > 1) return t.skip('no git here');
  assert.equal(r.stdout.split('\n').filter((l) => l && !l.startsWith('multiclaude/tests/docs.test.mjs')).join('\n'), '');
});

test('the provider is called Vibe, without its maker in front, everywhere a person, Claude or herdr reads it', (t) => {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: REPO, encoding: 'utf8' });
  if (r.status !== 0) return t.skip('not a git checkout');
  // the rating rounds keep what people wrote and what was searched for; `mistral-vibe` is the package's own name
  const files = r.stdout.split('\0').filter((f) => f && !f.startsWith('docs/ratings/') && !f.endsWith('tests/docs.test.mjs') && existsSync(path.join(REPO, f)));
  assert.deepEqual(files.filter((f) => /Mistral\s+Vibe/i.test(readFileSync(path.join(REPO, f), 'utf8'))), []);
});
