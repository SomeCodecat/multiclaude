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

test('every command line for the runner in the skill says whether it may write: read-only, or in a worktree of its own', () => {
  const blocks = read('skills/orchestrate/SKILL.md').split(/^\s*```.*$/m).filter((b) => /scripts\/dispatch\.mjs" [<$]/.test(b));
  assert.ok(blocks.length >= 2);
  for (const b of blocks) { assert.match(b, /--sandbox read-only/); if (/--edit/.test(b)) assert.match(b, /--edit --worktree --from-tree/); }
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
