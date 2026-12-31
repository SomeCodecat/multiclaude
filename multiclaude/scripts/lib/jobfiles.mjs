// How long a job's files stay, and deleting them. Three things with three lives:
//   the job         jobs/<id>.json .log .md …     facts, short steps, answer: small, 30 days
//   its transcript  transcripts/<id>.jsonl        everything it did: 14 days, all together 300 MB at most
//   statistics      runs.jsonl, grades.jsonl, tracker.json: never touched here
// A job that is deleted takes its transcript with it; transcripts can also go alone.
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { cacheDir } from './dirs.mjs';
import { readJson } from './files.mjs';
import { transcriptsDir } from './transcript.mjs';

const DAY = 86_400_000;
export const JOB_DAYS = 30, TRANSCRIPT_DAYS = 14, TRANSCRIPT_BYTES = 300 * 1024 * 1024;
const names = (d) => { try { return readdirSync(d); } catch { return []; } };
const files = (d, keep = () => true) => names(d).filter(keep).flatMap((f) => { try { const s = statSync(path.join(d, f)); return s.isFile() ? [{ f, p: path.join(d, f), at: s.mtimeMs, size: s.size }] : []; } catch { return []; } });
const drop = (p) => { try { unlinkSync(p); return true; } catch { return false; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const isLive = (j, now) => (j.status === 'running' || j.status === 'queued') && (j.pid ? alive(j.pid) : now - (j.updatedAt ?? j.startedAt ?? 0) < 15 * 60_000);

/** At the start of every job: what is past its time goes, then the oldest transcripts over the size limit. */
export function pruneJobs({ env = process.env, now = Date.now(), maxBytes = TRANSCRIPT_BYTES } = {}) {
  for (const x of files(path.join(cacheDir(env), 'jobs'))) if (now - x.at > JOB_DAYS * DAY) drop(x.p);
  let sum = 0;
  for (const x of files(transcriptsDir(env)).sort((a, b) => b.at - a.at)) {
    sum += x.size;
    // one written to in the last hour may belong to a job that runs
    if (now - x.at > TRANSCRIPT_DAYS * DAY || (sum > maxBytes && now - x.at > 3_600_000)) { if (drop(x.p)) sum -= x.size; }
  }
}

/** What transcripts take: { n, bytes }. */
export const transcriptSize = (env = process.env) => files(transcriptsDir(env)).reduce((s, x) => ({ n: s.n + 1, bytes: s.bytes + x.size }), { n: 0, bytes: 0 });

/** Delete finished jobs with everything that belongs to them, or only their transcripts.
 *  `which`: 'finished' or one id. A running job stays, and one whose changes still wait in a worktree of its own.
 *  → { gone, kept, running, bytes } */
export function deleteJobs(which, { only = null, env = process.env, now = Date.now() } = {}) {
  const JOBS = path.join(cacheDir(env), 'jobs'), T = transcriptsDir(env);
  const r = { gone: 0, kept: 0, running: 0, bytes: 0 };
  const all = names(JOBS), jobs = new Map(all.filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), readJson(path.join(JOBS, f))]));
  const wipe = (dir, id) => { for (const x of files(dir, (f) => f.startsWith(`${id}.`))) if (drop(x.p)) r.bytes += x.size; };
  if (only === 'transcripts') {
    for (const x of files(T, (f) => f.endsWith('.jsonl'))) {
      const id = x.f.slice(0, -6), j = jobs.get(id);
      if (which !== 'finished' && which !== id) continue;
      if (j && isLive(j, now)) r.running++;
      else if (drop(x.p)) { r.gone++; r.bytes += x.size; }
    }
    return r;
  }
  for (const [id, j] of jobs) {
    if (which !== 'finished' && which !== id) continue;
    if (!j) continue;   // half written, or not ours
    if (isLive(j, now)) { r.running++; continue; }
    if (j.worktree && !j.closed && existsSync(j.worktree)) { r.kept++; continue; }
    for (const d of [JOBS, T, path.join(cacheDir(env), 'herdr')]) wipe(d, id);
    r.gone++;
  }
  return r;
}
