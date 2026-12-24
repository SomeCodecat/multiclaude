// What becomes of an automatic edit job's worktree (dispatch.mjs --worktree --from-tree): its changes go into
// the checkout it started from, or away. Neither stages nor commits anything there.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { publish, readJson } from './files.mjs';

const git = (dir, args, opts = {}) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 256 * 1024 * 1024, ...opts });
const said = (r) => String(r.stderr || r.error?.message || '').trim();

// → { ok, text }. take: all or nothing — when a file has moved on since, nothing is changed and the worktree stays.
export function closeWorktree(jobFile, take) {
  const job = readJson(jobFile);
  if (!job) return { ok: false, text: 'dispatch: no such job' };
  if (job.closed) return { ok: false, text: `dispatch: job ${job.id} was ${job.closed} already` };
  if (!job.worktree || !job.base || !existsSync(job.worktree)) return { ok: false, text: `dispatch: job ${job.id} has no worktree to take over` };
  if (job.status === 'running') return { ok: false, text: `dispatch: job ${job.id} is still running` };
  let text = `job ${job.id}: its changes are thrown away`;
  if (take) {
    const add = git(job.worktree, ['add', '-A']);
    if (add.status !== 0) return { ok: false, text: `dispatch: ${said(add)}` };
    const files = git(job.worktree, ['diff', '--cached', '--name-only', job.base]).stdout.split('\n').filter(Boolean);
    if (files.length) {
      const diff = git(job.worktree, ['diff', '--cached', '--binary', '--full-index', job.base], { encoding: 'buffer' });
      const put = git(job.repo, ['apply', '--whitespace=nowarn', '-'], { input: diff.stdout, encoding: 'utf8' });
      if (diff.status !== 0 || put.status !== 0) {
        return { ok: false, text: `dispatch: nothing was changed — files here have moved on since the job started:\n${said(put) || said(diff)}\nThe result is still in ${job.worktree}: merge it by hand (git -C "${job.worktree}" diff --cached ${job.base}), then --drop ${job.id}.` };
      }
    }
    text = `job ${job.id}: ${files.length} file${files.length === 1 ? '' : 's'} taken over (not staged, not committed)${files.map((f) => `\n  ${f}`).join('')}`;
  }
  git(job.repo, ['worktree', 'remove', '--force', job.worktree]);
  git(job.repo, ['branch', '-D', `mc/${job.id}`]);
  publish(jobFile, JSON.stringify({ ...job, closed: take ? 'taken over' : 'dropped' }) + '\n');
  return { ok: true, text };
}
