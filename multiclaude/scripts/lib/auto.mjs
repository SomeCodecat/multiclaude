// `dispatch.mjs auto`: one job, and the plugin chooses who does it — for a caller without the `dispatch` tool, such as
// a Workflow node. The same rules as the tool: the choice of routing.mjs, a refused job goes to the next provider with
// the same prompt, at most twice, and an edit job works in a worktree of its own.
//   dispatch.mjs auto --work <kind> [--edit] [--sensitive] [--review-of <job>] [--label l] [--cd d] [--timeout s] [--out f]
// Everything ends within --timeout (570 s: a node's Bash call ends at 600 s), hand-overs included. The last line on
// stderr is always `dispatch: job id <id> status=<S>`: an answer may quote a proof line, nothing comes after this one.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { cacheDir } from './dirs.mjs';
import { dirLock, publish, readJson, safeId, sleep } from './files.mjs';
import { run } from './mc.mjs';
import { PROVIDER_NAME, WORK } from './routing.mjs';

const MAX_MOVES = 2, LEAST_SEC = 60;
const REFUSED = { QUOTA: 'out of quota', CAPACITY: 'overloaded', AUTH: 'signed out' };
// AGY takes its prompt as one argument: about 128 KB, on Windows 32,767 characters for the whole command line.
const AGY_PROMPT = process.platform === 'win32' ? 24_000 : 118_000;
const say = (s) => process.stderr.write(s + '\n');

/** The proof line of a run that ended, as fields: the last one, so a report that quotes one does not count. */
export function proofOf(stderr) {
  const line = stderr.split('\n').findLast((l) => /^\[dispatch \S+ /.test(l));
  if (!line) return null;
  const bare = line.replace(/"[^"]*"/g, '""'), field = (k) => new RegExp(`\\b${k}=([^\\s\\]]+)`).exec(bare)?.[1];
  return { line, status: field('status'), pool: field('pool'), room: field('room'), until: field('until'), changed: field('changed'),
    env: field('envChanged'), apart: /\bworktree=/.test(bare), before: /\bpreflight\b/.test(bare) };
}

/** Why the job may go to the next provider, or '' when it stays: only a refusal moves, and never half-done edits. */
export function movable(proof, edit) {
  const why = REFUSED[proof?.status];
  if (!why || (edit && !proof.apart && !proof.before && (proof.changed !== '0' || proof.env))) return '';
  return proof.room === 'no' ? 'no room beside its running jobs' : why;
}

function parse(argv) {
  const o = { timeout: 570, pass: [] }, value = { '--work': 'work', '--review-of': 'reviewOf', '--label': 'label', '--cd': 'cd', '--timeout': 'timeout', '--job': 'job' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a in value) o[value[a]] = argv[++i];
    else if (a === '--edit') o.edit = true;
    else if (a === '--sensitive') o.sensitive = true;
    else if (a === '--out' || a === '--prompt-file') o.pass.push(a, argv[++i]);
    else if (a === '--quiet' || a === '-q') o.quiet = true;
    else throw new Error(`auto takes no ${a}`);
  }
  if (!WORK.includes(o.work)) throw new Error(`auto needs --work <${WORK.join('|')}>`);
  if (!(+o.timeout >= LEAST_SEC)) throw new Error(`auto: --timeout is at least ${LEAST_SEC}`);
  return o;
}

export async function runAuto(argv, { runner, prompt }) {
  let o;
  try { o = parse(argv); } catch (e) { say(`dispatch: ${e.message}`); return 2; }
  const file = o.pass.indexOf('--prompt-file');
  let text;
  try { text = file < 0 ? prompt() : readFileSync(o.pass.splice(file, 2)[1], 'utf8'); } catch (e) { say(`dispatch: could not read the prompt: ${e.message}`); return 2; }
  if (!text.trim()) { say('dispatch: empty prompt (pipe it on stdin, or --prompt-file)'); return 2; }
  const ends = Date.now() + o.timeout * 1000, cache = cacheDir(), jobs = path.join(cache, 'jobs');
  const base = o.job && o.job !== 'auto' ? safeId(o.job) : `j${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;
  const end = (id, status, code) => { say(`dispatch: job id ${id} status=${status}`); return code; };
  const read = new Set();   // wallets asked for this job
  const not = new Map(Buffer.byteLength(text) > AGY_PROMPT ? [['agy', 'the prompt is too long for its command line']] : []), full = new Map(), told = [];
  let last = null;   // the job that was refused
  // In its file: `moving` = since when the next provider is looked for, 0 = nobody took it.
  const mark = (id, more) => { const f = path.join(jobs, `${id}.json`), old = id && readJson(f); if (old) publish(f, JSON.stringify({ ...old, ...more }) + '\n'); };
  // Stopped from outside: the runner stops its delegate and records it. Between two runners nothing more starts.
  let stopped = false, now = null;
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { stopped = true; now?.stop(s); });

  for (let n = 1; ; n++) {
    // One choice at a time, and the next one sees this job: nodes that start together do not all take the same provider.
    const free = dirLock(path.join(cache, 'auto-pick.lock'), { staleMs: 100_000, waitMs: 45_000 });   // longer than a choice can take; without the lock it only spreads less well
    let picked, child;
    try {
      const args = [path.join(path.dirname(runner), 'routing.mjs'), 'pick', o.work, ...(o.edit ? ['--edit'] : []), ...(o.sensitive ? ['--sensitive'] : []),
        ...(o.reviewOf ? ['--review-of', o.reviewOf] : []), ...(o.cd ? ['--cwd', path.resolve(o.cd)] : []),
        ...[...not].flatMap(([p, why]) => ['--not', `${p}:${why}`]), ...[...full].flatMap(([p, until]) => ['--full', `${p}:${until}`])];
      try {
        const choose = () => JSON.parse(run(process.execPath, args, { timeout: 30_000 }).stdout);
        picked = choose();
        // The choice knows the figures of the last reading. Ask the wallet it points at (an answer up to 45 s old
        // is shared), and choose again with what it says: one that is 90 % full gets nothing.
        for (let c; (c = picked.delegation.on && picked.order[0]) && !read.has(c.pool);) {
          read.add(c.pool);
          if (run(process.execPath, [path.join(path.dirname(runner), 'usage-snapshot.mjs'), '--json', '--fresh', c.pool], { timeout: 7_000 }).ok) picked = choose();
        }
      } catch { say('dispatch: the choice failed (routing.mjs pick)'); mark(last, { moving: 0 }); return end('-', 'FAILED', 1); }
      if (!picked.delegation.on) {
        say(`[dispatch auto work=${o.work} status=OFF] delegation is off for this project: do the work yourself`);
        return end('-', 'OFF', 1);
      }
      const c = picked.order[0], left = Math.floor((ends - Date.now()) / 1000);
      if (c && n > 1 && n <= MAX_MOVES + 1 && left < LEAST_SEC) {
        say(`[dispatch auto work=${o.work} status=TIMEOUT] no time left to ask another provider: ${told.join(' · ')}`);
        mark(last, { moving: 0 });
        return end(last, 'TIMEOUT', 124);
      }
      if (!c || n > MAX_MOVES + 1) {
        const why = [...told, ...picked.left.filter((l) => !told.some((t) => t.startsWith(PROVIDER_NAME[l.provider]))).map((l) => `${PROVIDER_NAME[l.provider]}: ${l.why}`)];
        say(`[dispatch auto work=${o.work} status=NOBODY] nobody took the job: ${why.join(' · ') || 'no provider is ready'}`);
        mark(last, { moving: 0 });
        return end('-', 'NOBODY', 1);
      }
      await sleep(20);   // a signal that came while the choice was made is heard only now
      if (stopped) {
        say(`[dispatch auto work=${o.work} status=CANCELLED] stopped before ${PROVIDER_NAME[c.provider]} started`);
        mark(last, { moving: 0 });
        return end(last ?? '-', 'CANCELLED', 130);
      }
      const id = n === 1 ? base : `${base}-${n}`;
      // Who looks for the refused job finds the one that goes on (its row, watch.mjs, --cancel).
      mark(last, { movedTo: id, step: `${told.at(-1)}: moved to ${PROVIDER_NAME[c.provider]} (${id})` });
      last = id;
      const mode = o.edit ? [...(c.provider === 'codex' ? [] : ['--edit']), '--worktree', '--from-tree'] : c.provider === 'codex' ? ['--sandbox', 'read-only'] : [];
      child = start(runner, [c.provider, '--model', c.model, ...(c.effort ? ['--effort', c.effort] : []), ...mode, '--timeout', String(Math.max(left, 10)), '--no-auto-extend',
        '--work', o.work, '--auto', '--job', id, ...(o.label ? ['--label', o.label] : []), ...(o.cd ? ['--cd', o.cd] : []), ...o.pass, ...(o.quiet ? ['--quiet'] : [])], text);
      child.id = id; child.choice = c; now = child;
      for (let i = 0; i < 100 && !child.over && !existsSync(path.join(jobs, `${id}.json`)); i++) await sleep(100);
    } finally { free?.(); }

    const { code, stdout, stderr } = await child.done, proof = proofOf(stderr), why = movable(proof, o.edit), c = child.choice;
    if (!why) {
      process.stdout.write(stdout);
      return end(child.id, proof?.status ?? (stopped ? 'CANCELLED' : 'FAILED'), code);   // the id: for --review-of, --take and the grade
    }
    told.push(`${PROVIDER_NAME[c.provider]}: ${why}`);
    mark(child.id, { moving: Date.now() });
    // Quota is one pool's; overload and a missing sign-in are the whole provider's.
    if (proof.status === 'QUOTA') full.set(proof.pool || c.pool, Date.parse(proof.until ?? '') || Date.now() + 600_000);
    else not.set(c.provider, why);
    if (proof.apart) run(process.execPath, [runner, '--drop', child.id], { timeout: 30_000 });
    say(`dispatch: ${PROVIDER_NAME[c.provider]} ${why}, so the job goes to the next provider`);
  }
}

function start(runner, args, text) {
  const p = spawn(process.execPath, [runner, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const child = { over: false }, out = [], err = [];
  p.stdout.on('data', (d) => out.push(d));
  p.stderr.on('data', (d) => { err.push(d); process.stderr.write(d); });
  p.stdin.on('error', () => {});   // it refused before it read the prompt
  p.stdin.end(text);
  child.stop = (s) => p.kill(s);
  child.done = new Promise((resolve) => {
    p.on('error', (e) => { child.over = true; resolve({ code: 1, stdout: '', stderr: String(e.message) }); });
    p.on('close', (code) => { child.over = true; resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }); });
  });
  return child;
}
