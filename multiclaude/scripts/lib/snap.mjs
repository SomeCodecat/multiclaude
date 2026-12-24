// The working tree as a git tree or commit, without touching the real index: what an agent started from
// and what it changed.
import { copyFileSync, statSync, unlinkSync, utimesSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const git = (dir, args, opts = {}) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024, ...opts });
// tracked + untracked files as they are on disk (ignored ones left out) → a tree id, or null.
// `info` (optional) gets `error`: why git could not take the tree, or the files it left out. A file git
// cannot read (permissions, one that vanished mid-way) no longer costs the whole snapshot: `add
// --ignore-errors` takes the rest and says which it skipped — before, any error meant no snapshot and the
// shadow started at HEAD without the real agent's uncommitted files, with nothing logged.
const gitSays = (r) => String(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 300);
export function treeSnap(dir, info = null) {
  const gd = git(dir, ['rev-parse', '--absolute-git-dir']);
  if (gd.status !== 0) { if (info) info.error = `no repository: ${gitSays(gd)}`; return null; }
  const tmp = path.join(os.tmpdir(), `mc-index-${process.pid}-${Date.now().toString(36)}`);
  // The copy keeps the index's own time: git looks again at a file changed at that moment or later, and a
  // newer time on the copy would hide an edit made right after the last git command.
  try {
    const index = path.join(gd.stdout.trim(), 'index');
    copyFileSync(index, tmp);
    const at = Math.floor(statSync(index).mtimeMs) / 1000;
    utimesSync(tmp, at, at);
  } catch { /* no index yet: git starts an empty one */ }
  const env = { ...process.env, GIT_INDEX_FILE: tmp };
  try {
    const add = git(dir, ['add', '-A', '--ignore-errors', '.'], { env });
    if (add.status !== 0 && info) info.error = `git add left files out: ${gitSays(add)}`;
    if (add.error || add.signal) { if (info) info.error = `git add failed: ${gitSays(add)}`; return null; }   // a timeout: the index is half-built
    const t = git(dir, ['write-tree'], { env });
    if (t.status !== 0) { if (info) info.error = `git write-tree failed: ${gitSays(t)}`; return null; }
    return t.stdout.trim();
  } finally {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    try { unlinkSync(tmp + '.lock'); } catch { /* ignore */ }
  }
}
// The working tree as a commit a shadow can start from: tracked changes, untracked files (ignored ones left
// out) on top of HEAD, so a shadow sees the files the real agent sees, not the last commit. Written with a
// fixed author (works without user.name), referenced by nothing but the shadow worktree that checks it out
// (git gc drops it later). { commit, head, snapshot } — snapshot false when the tree is HEAD's; null when
// the dir is no repository. `error`: what git said when it could not take the tree (then the commit is HEAD
// and `snapshot` false) or left files out of it (the snapshot holds the rest).
export const SNAP_SUBJECT = 'multiclaude shadow base (working tree snapshot)';
export function snapCommit(dir) {
  const head = git(dir, ['rev-parse', '--verify', '-q', 'HEAD^{commit}']);
  const headId = head.status === 0 ? head.stdout.trim() : null;
  const info = {};
  const tree = treeSnap(dir, info);
  const withErr = (r) => (r && info.error ? { ...r, error: info.error } : r);
  if (!tree) return withErr(headId ? { commit: headId, head: headId, snapshot: false } : null);
  if (headId) {
    const ht = git(dir, ['rev-parse', 'HEAD^{tree}']);
    if (ht.status === 0 && ht.stdout.trim() === tree) return withErr({ commit: headId, head: headId, snapshot: false });
  }
  const who = { GIT_AUTHOR_NAME: 'multiclaude', GIT_AUTHOR_EMAIL: 'multiclaude@localhost', GIT_COMMITTER_NAME: 'multiclaude', GIT_COMMITTER_EMAIL: 'multiclaude@localhost' };
  const c = git(dir, ['commit-tree', tree, ...(headId ? ['-p', headId] : []), '-m', SNAP_SUBJECT], { env: { ...process.env, ...who } });
  if (c.status !== 0) { info.error = `git commit-tree failed: ${gitSays(c)}`; return withErr(headId ? { commit: headId, head: headId, snapshot: false } : null); }
  return withErr({ commit: c.stdout.trim(), head: headId, snapshot: true });
}
// What changed between two trees (or a commit and a tree): { patch, files } — null when git says no.
export function patchBetween(dir, a, b) {
  if (!a || !b) return null;
  const names = git(dir, ['diff', '--name-only', a, b]);
  if (names.status !== 0) return null;
  const files = names.stdout.split('\n').filter(Boolean);
  if (!files.length) return { patch: '', files };
  const d = git(dir, ['diff', '--no-color', a, b]);
  return { patch: d.status === 0 ? d.stdout : '', files };
}
