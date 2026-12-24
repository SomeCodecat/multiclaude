#!/usr/bin/env node
// A tab of the multiclaude window as plain text: for a place with no window (claude -p, the SDK) and for
// Claude, when someone asks in words.
//   show.mjs models | jobs | wallets | usage | results | setup | help | shadows   [more arguments for the script behind it]
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheDir } from './lib/dirs.mjs';
import { piOn } from './lib/addons.mjs';
import { readJson } from './lib/files.mjs';
import { duration, pad } from './lib/format.mjs';
import { helpText } from './lib/help.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = {
  models: [['routing.mjs']],
  wallets: [['quota.mjs']],
  usage: [['tracker.mjs']],
  results: [['scorecard.mjs'], ['failures.mjs']],
  setup: [['setup.mjs', 'check']],
  ...(piOn() ? { shadows: [['shadow.mjs']] } : {}),
};
const [tab, ...rest] = process.argv.slice(2);
if (tab === 'results' && !rest.length) rest.push('30d');
if (tab === 'help') { process.stdout.write(helpText({ pi: piOn() }) + '\n'); process.exit(0); }
if (tab === 'jobs') { process.stdout.write(jobs() + '\n'); process.exit(0); }
if (tab === 'settings') { process.stdout.write('The settings live in the window: /multiclaude settings.\n'); process.exit(0); }
if (!SCRIPTS[tab]) {
  process.stderr.write(`usage: show.mjs ${['models', 'jobs', ...Object.keys(SCRIPTS).slice(1), 'help'].join(' | ')}\n`);
  process.exit(2);
}
let code = 0;
for (const [i, [file, ...args]] of SCRIPTS[tab].entries()) {
  if (i) process.stdout.write('\n');
  const r = spawnSync(process.execPath, [path.join(HERE, file), ...args, ...rest], { stdio: 'inherit', windowsHide: true });
  code ||= r.status ?? 1;
}
process.exitCode = code;

// The jobs of this chat when it is known (the module and Claude Code set the ids), else every chat's.
function jobs() {
  const dir = path.join(cacheDir(), 'jobs'), session = process.env.MC_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || '';
  let files = [];
  try { files = readdirSync(dir).filter((f) => /\.json$/.test(f)); } catch { /* none yet */ }
  const list = files.map((f) => readJson(path.join(dir, f))).filter((j) => j && j.id && (!session || j.session === session) && (piOn() || j.delegate !== 'pi'))
    .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).slice(0, 20);
  if (!list.length) return 'No jobs yet.';
  return list.map((j) => `  ${pad(j.id, 11)}${pad(j.status || '?', 11)}${pad(j.startedAt ? duration(((j.endedAt || Date.now()) - j.startedAt) / 1000) : '', 9)}${j.tier || j.model || ''}  ${j.label || ''}`).join('\n');
}
