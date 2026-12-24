// What becomes of an automatic edit job's worktree (dispatch.mjs --worktree --from-tree): its changes go into
// the checkout it started from, or away. Neither stages nor commits anything there.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { publish, readJson } from './files.mjs';
import { treeSnap } from './snap.mjs';

const git = (dir, args, opts = {}) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 256 * 1024 * 1024, ...opts });
const said = (r) => String(r.stderr || r.error?.message || `exit ${r.status}`).trim();
const lines = (r) => r.stdout.split('\0').filter(Boolean);

// The job's id, kept in git's own folder for that worktree: gone when the worktree is, so another one made at the
// same path later (or a plain folder, where git would answer for the checkout around it) is never taken for it.
const markOf = (tree) => { const r = git(tree, ['rev-parse', '--absolute-git-dir']); return r.status === 0 ? path.join(r.stdout.trim(), 'mc-job') : null; };
export function markWorktree(tree, id) { const f = markOf(tree); if (f) writeFileSync(f, String(id)); }
const isOurs = (tree, id) => { try { return readFileSync(markOf(tree), 'utf8') === String(id); } catch { return false; } };

// Files of the job that are in the way of, or differ from, what is in the checkout now.
function movedOn(repo, base, now, files) {
  const r = git(repo, ['diff', '--name-only', '--no-renames', '-z', base, now]);
  if (r.status !== 0) return null;
  const here = lines(r), stat = (f) => { try { return lstatSync(path.join(repo, f)); } catch { return null; } };
  const known = git(repo, ['ls-tree', '-r', '--name-only', '-z', base]);
  if (known.status !== 0) return null;
  const inBase = new Set(lines(known)), mine = new Set(files);
  return files.filter((f) => {
    if (here.some((h) => h === f || h.startsWith(f + '/') || f.startsWith(h + '/'))) return true;
    if (inBase.has(f)) return false;
    // A new file: nothing git ignores may sit at its path or above it either.
    const s = stat(f);
    if (s && !(s.isDirectory() && !readdirSync(path.join(repo, f)).length)) return true;
    for (let up = path.posix.dirname(f); up !== '.'; up = path.posix.dirname(up)) if (stat(up) && !stat(up).isDirectory() && !mine.has(up)) return true;
    return false;
  });
}

// → { ok, text }. take: all or nothing — when one of the job's files has changed here since, nothing is touched and the worktree stays.
export function closeWorktree(jobFile, take) {
  const job = readJson(jobFile), no = (text) => ({ ok: false, text: `dispatch: ${text}` });
  if (!job) return no('no such job');
  const there = !!job.worktree && existsSync(job.worktree);
  if (job.closed && (take || !there)) return no(`job ${job.id} was ${job.closed} already`);
  if (!there || !job.base) return no(`job ${job.id} has no worktree to take over`);
  if (job.status === 'running') return no(`job ${job.id} is still running`);
  if (!isOurs(job.worktree, job.id)) return no(`the worktree at ${job.worktree} is not this job's any more — nothing was changed`);
  let text = `job ${job.id}: its changes are thrown away`;
  if (take) {
    const keep = (why) => no(`nothing was changed — ${why}\nThe result is still in ${job.worktree}: merge it by hand (git -C "${job.worktree}" diff --cached ${job.base}), then --drop ${job.id}.`);
    const add = git(job.worktree, ['add', '-A']);
    if (add.status !== 0) return keep(said(add));
    const names = git(job.worktree, ['diff', '--cached', '--no-renames', '--name-only', '-z', job.base]);
    if (names.status !== 0) return keep(`git cannot compare it with its start: ${said(names)}`);
    const files = lines(names);
    if (files.length) {
      const now = treeSnap(job.repo), moved = now && movedOn(job.repo, job.base, now, files);
      if (!moved) return keep('git cannot read the files here');
      if (moved.length) return keep(`these files have changed here since the job started:\n${moved.map((f) => `  ${f}`).join('\n')}`);
      const diff = git(job.worktree, ['diff', '--cached', '--no-renames', '--binary', '--full-index', job.base], { encoding: 'buffer' });
      if (diff.status !== 0) return keep(said(diff));
      const apply = (...a) => git(job.repo, ['apply', '--whitespace=nowarn', ...a, '-'], { input: diff.stdout, encoding: 'utf8' });
      const fits = apply('--check');
      if (fits.status !== 0) return keep(said(fits));
      const put = apply();
      if (put.status !== 0) {   // half-way (a full disk, a folder without write access): back to what was here
        const old = new Set(lines(git(job.repo, ['ls-tree', '-r', '--name-only', '-z', now])));
        for (const f of files) if (!old.has(f)) rmSync(path.join(job.repo, f), { force: true });
        const back = files.filter((f) => old.has(f)), undo = back.length ? git(job.repo, ['restore', `--source=${now}`, '--worktree', '--', ...back]) : null;
        if (undo && undo.status !== 0) return no(`taking over stopped half-way (${said(put)}) and could not be undone (${said(undo)}). What was here before: git -C "${job.repo}" restore --source=${now} -- <file>. The result is still in ${job.worktree}.`);
        return keep(said(put));
      }
    }
    text = `job ${job.id}: ${files.length} file${files.length === 1 ? '' : 's'} taken over (not staged, not committed)${files.map((f) => `\n  ${f}`).join('')}`;
  }
  const close = (closed) => publish(jobFile, JSON.stringify({ ...job, closed }) + '\n');
  const gone = git(job.repo, ['worktree', 'remove', '--force', job.worktree]);
  if (gone.status !== 0) {
    const left = `its worktree ${job.worktree} could not be removed: ${said(gone)}`;
    if (!take) return no(`job ${job.id}: ${left}`);
    close('taken over');
    return { ok: true, text: `${text}\n${left}. --drop ${job.id} tries again.` };
  }
  git(job.repo, ['branch', '-D', `mc/${job.id}`]);
  close(take ? 'taken over' : 'dropped');
  return { ok: true, text };
}
