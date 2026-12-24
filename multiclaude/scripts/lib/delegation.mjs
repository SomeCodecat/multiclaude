// Is delegation on in this project? Order: this chat (switched on by hand) → `orchestrate: off` in CLAUDE.md →
// the project's flag → on. The flag is kept in <config>/projects.json by the project's real path and holds for
// every folder below it.
import { mkdirSync, realpathSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { cacheDir, configDir } from './dirs.mjs';
import { mtimeMs, publish, readJson, readText, writeAtomic } from './files.mjs';

const flags = (env) => path.join(configDir(env), 'projects.json');
const chats = (env) => path.join(cacheDir(env), 'delegate-on');
const chatFile = (id, env) => path.join(chats(env), String(id).replace(/[^A-Za-z0-9_-]+/g, '_'));
const real = (d) => { try { return realpathSync(d); } catch { return path.resolve(d); } };
const project = (env) => env.MC_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || '';
const chat = (env) => env.MC_SESSION_ID || env.CLAUDE_CODE_SESSION_ID || '';

export function delegation({ cwd, session, env = process.env } = {}) {
  const dirs = [...new Set([cwd || process.cwd(), cwd ? '' : project(env)].filter(Boolean).map(real))];
  const id = session ?? chat(env);
  if (id && mtimeMs(chatFile(id, env)) > 0) return { on: true, by: 'chat' };
  for (const d of dirs) {
    const file = path.join(d, 'CLAUDE.md');
    if (/^\s*orchestrate:\s*off(\s|$)/im.test(readText(file) || '')) return { on: false, by: 'CLAUDE.md', file };
  }
  const set = readJson(flags(env)) || {};
  for (let d of dirs) {
    for (;;) {
      if (set[d]?.delegate === false) return { on: false, by: 'flag', project: d };
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  return { on: true, by: 'default' };
}

// Switch the project (or, with `session`, only that chat) → the state afterwards.
export function setDelegation(on, { cwd, session, env = process.env } = {}) {
  if (session) {
    const all = delegation({ cwd, session: '', env });
    if (on && all.on) return all;   // nothing to override
    const dir = chats(env);
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(dir)) if (Date.now() - mtimeMs(path.join(dir, f)) > 14 * 86_400_000) rmSync(path.join(dir, f), { force: true });
    if (on) publish(chatFile(session, env), ''); else rmSync(chatFile(session, env), { force: true });
    return delegation({ cwd, session, env });
  }
  const set = readJson(flags(env)) || {}, now = delegation({ cwd, session: '', env });
  if (on) { if (now.by === 'flag') delete set[now.project]; } else { set[real(cwd || project(env) || process.cwd())] = { delegate: false }; if (chat(env)) rmSync(chatFile(chat(env), env), { force: true }); }
  mkdirSync(path.dirname(flags(env)), { recursive: true });
  writeAtomic(flags(env), JSON.stringify(set, null, 2) + '\n');
  return delegation({ cwd, session: '', env });
}
export const delegationText = (d) => (d.on ? `Delegation is on${d.by === 'chat' ? ' for this chat (off for the project)' : ''}.`
  : d.by === 'CLAUDE.md' ? `Delegation is off: ${d.file} says "orchestrate: off". Remove that line to switch it on.`
  : `Delegation is off for ${d.project}.`);
