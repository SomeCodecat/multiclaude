#!/usr/bin/env node
// multiclaude:dispatch — the ONE way to run a delegate CLI. Shell-free (argv
// arrays, prompt on OUR stdin), model-validated against the live catalog, with a
// deterministic success check and a proof line, so a dispatch can never again
// "succeed" by printing a model picker (agy exits 0 on that) or bill the wrong
// wallet silently.
//
//   node dispatch.mjs agy   --model <id> [--effort e] [--edit] [--timeout S] [--out F] [--cd D] [--quiet]
//   node dispatch.mjs codex --model <id> [--effort e] [--sandbox M] [--timeout S] [--out F] [--cd D] [--quiet]
//   node dispatch.mjs vibe [--model <tier|id>] [--effort e] [--edit] [--max-tokens N] [--timeout S] …
//   node dispatch.mjs pi    --model <id> [--edit] [--max-steps N] [--checkpoint N] [--max-tokens N] [--timeout S] …
//
//   pi (TRIAL delegate — a self-hosted model through the pi harness, e.g. a local
//   LiteLLM endpoint): runs `pi -p --mode json --no-session --model provider/id
//   --tools <allowlist>`. No --edit → read, grep, find, ls only; --edit adds edit,
//   write, bash (never pi's subagent / web extensions). Supervised harder than
//   Codex / AGY, because a small model loops:
//     loop guard  : the same tool call (name + args) 3×, 4 tool errors in a row,
//                   or the same reply twice → stopped, status=LOOP (exit 1). A repeated call whose result
//                   changed (a file someone else edited, tests after a fix) starts its count again.
//     --max-steps : tool steps before status=LOOP (no default: a run is bounded by --timeout, which the
//                   orchestrator extends at the 80% warning while the run makes progress).
//     --checkpoint: every N tool steps (default 8; 0 disables) prints a
//                   `⏸ checkpoint` line — the plugin wakes the orchestrator with
//                   it to judge progress (let it run, or dispatch_cancel).
//
//   prompt  : stdin (heredoc / file redirect) — or `--prompt-file F`, or `-- text…`
//   --edit  : vibe — unsandboxed --auto-approve, else --approval-policy ask (denials do not end a run).
//             agy — allow file edits + commands (--dangerously-skip-permissions).
//             Without it agy runs read-only-ish: headless mode auto-DENIES every
//             command except a read-only allowlist (AGY_READ_CMDS: git status/
//             log/diff…, ls, grep, sed -n …, passed via --settings), and a
//             denial ends the run: exit 3 + the denied actions so you can
//             re-dispatch.
//   --max-tokens N : agy / vibe / pi — stop the run cleanly (agy and vibe status=BUDGET, pi status=LOOP;
//             pi counts cached input at a tenth, what it costs) once the
//             model calls have used N tokens. Default 350k on the small AGY
//             claude pool (Claude / GPT models), none on Gemini; 0 disables.
//   --fallback ID : agy only — if the preflight finds the model's pool
//             exhausted, run on this model instead (nothing spent yet).
//   --no-preflight : skip the quota check (AGY pool via `agy /usage`, cached 60 s;
//                    Vibe: monthly budget unless pay-as-you-go is on. Codex: a usage-limit refusal / full window in its session logs).
//   --no-preamble  : don't prepend the dispatcher header (model id, disclosure
//             rule, final-report rule; + read discipline on agy).
//   --extend ID SECONDS : add time to a running --job (also dispatch_extend);
//             the runner warns at 80% of its timeout. Before that warning it extends a run
//             still working (a step in the last 2 min) by itself: twice at most, by half the
//             first limit (≥ 300 s).
//   --no-auto-extend : no automatic extension (a caller with a hard limit of its own,
//             e.g. the mc-* forwarders' 600 s Bash call).
//   --cancel ID : stop a running --job from anywhere (also dispatch_cancel): the
//             runner picks the request up within 2 s, stops the delegate and
//             records CANCELLED (exit 130), whichever way it was launched.
//   --worktree : run in a fresh git worktree (<repo>/.claude/worktrees/mc-<job>,
//             branch mc/<job>) so parallel edit jobs never share a tree.
//   --shadow-of ID : pi only — a SHADOW of the agent / job ID: the same task run
//             for the record, its result never used. Its shell is always
//             held in: bwrap (lib/sandbox.mjs), the user's own sandbox command
//             (pi.json `sandboxed`), or — the weaker fallback with no OS sandbox —
//             the guard extension (pi-guard.ts, lib/guard.mjs; a read-only shadow
//             then works in a throwaway worktree too); pi.json `shadowShell` picks; with
//             --edit --worktree it edits in a throwaway worktree outside the
//             repository (the patch is kept in the record, the worktree and its
//             branch are removed; no git repository → read-only). One line goes
//             to the shadow records (lib/shadow.mjs; secrets scrubbed) with the
//             prompt, answer, patch and every step. No grade is asked for.
//   --base REV : with --shadow-of + --worktree: the commit the shadow's worktree
//             starts at (the caller's HEAD when the real agent started).
//   --no-shadow-request : do not ask the chat's module for a pi shadow. A --job run that is not
//             pi or vibe, not a shadow and not --reference leaves <id>.shadow-request (0600) in the jobs dir;
//             the module of its chat claims it (shadow.mjs claim) when setting 8 is on, and the run
//             then writes its reference record. The module passes this flag for its own jobs.
//   --background TAG : housekeeping no one in the chat asked for (shadow.mjs auto passes
//             `shadow-review`): the job file carries `background: "<TAG>"`, so a viewer (the herdr
//             mod) can show it as background work rather than as the chat's own job.
//   --reference : this run is the real agent of a shadow pair: its prompt,
//             answer and the patch it made go to the shadow records too.
//   --no-shell : pi with --edit, but without the bash tool.
//   --band lo|med|hi : pi without --model — that band of today's catalog.
//   --effort e : pi — the thinking level (`pi --thinking`) for a model whose id
//             names no effort and that pi lists as a thinking model: low | medium |
//             high | xhigh | max (ultra = max), off (= none), minimal. Not given →
//             the band's level, else medium. Ignored for an id that carries its effort.
//   --out F : write the final answer ONLY to F; stdout gets a short preview.
//             (Token-thrift for backgrounded jobs: read the small file, never the
//             event stream.)
//   stdout  : the delegate's final report, verbatim (or the preview when --out).
//             Progress narration before the last tool step is dropped on success
//             (kept in <job>.narration.md); failed runs keep everything.
//   env     : the delegate runs with MC_MODEL_ID / MC_DELEGATE / MC_JOB_ID set.
//   config  : .env* / *.local* files in the cwd + repo root are hashed before and
//             after; any change shows as envChanged=… (they are not in git diff).
//   stderr  : live progress, one line per step (agy stream-json / codex --json),
//             then ONE proof line:  [dispatch agy model=… status=SUCCESS tokens=N … dur=Ns steps=N calls=N]
//   tokens  : the CLI's own total over the whole run. Every model call re-sends
//             the conversation so far, so it grows with the square of the calls:
//             50 tool steps on a large context costs far more than 5. The
//             breakdown (in/out/cached) follows in parentheses when known.
//             steps = tool steps the delegate ran; calls = model calls (agy).
//   exit    : 0 ok · 1 delegate failed / no answer / QUOTA / BUDGET · 2 bad usage
//             (unknown model, prompt too big) · 3 agy denied actions (needs --edit)
//             · 124 timeout · 130 cancelled (the runner was killed: dispatch_cancel, Ctrl-C). On any failure in a git tree, `git status --short`
//             of what the run left behind is appended to the answer (changed=N).
//
// Pure Node, cross-platform.
import { spawn, spawnSync } from 'node:child_process';
import readline from 'node:readline';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, readdirSync, statSync, unlinkSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { which, nfmt } from './lib/mc.mjs';
import { spawnable } from './lib/spawn.mjs';
import { codexCatalog, isCodexModel, resolveCodexBands, agyModels, agyModelsFailure, agyDownText, isAgyModel, resolveAgyTiers, piModels, findPiModel, resolvePiBands, piExtensionArgs, piTakesEffort, piThinking, PI_THINKING, EFFORT_ORDER } from './lib/models.mjs';
import { agyWallet, agyPoolState, codexState, codexWallet, hasCredits, liveBefore, liveOnPool, pointsPerJob, poolOf, readJsonl, roomFor, typicalDurationMs } from './lib/wallets.mjs';
import { findVibeModel, resolveVibeTiers, vibeEffort, vibeAccount, vibeDownText } from './lib/vibe.mjs';
import { loadPrices, runCost } from './lib/prices.mjs';
import { writeRecord, writeRating, treeSnap, snapCommit, patchBetween, piRules, rulesHash, SNAP_SUBJECT, judgeOn, judgeCeiling } from './lib/shadow.mjs';
import { acquireSlot } from './lib/pislots.mjs';
import { sandboxReady, sandboxArgs, sandboxEnv, shellTier, scratchPaths, freezeScratch } from './lib/sandbox.mjs';
import { writableAt } from './lib/guard.mjs';
import { piConfig } from './lib/piconfig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const JOB_RETENTION_DAYS = 14;
const CLAUDE_POOL_DEFAULT_BUDGET = 350_000;
// Prepended to agy prompts (not codex: its harness already reads in ranges).
// Observed: two Sonnet edit jobs `cat` whole files 5 at a time, ~50 steps each,
// and drained the AGY claude pool's whole 5h window in 150 s.
const READ_RULES = [
  '- Every model call re-sends the whole conversation, so each file you read is paid for again on every later step. Read only what the task needs.',
  '- Locate first (grep -n, ls, wc -l), then read line ranges (sed -n \'a,bp\' or a ranged read_file). Never cat several files at once, or any file over ~200 lines whole.',
  '- Batch independent edits; do not re-read a file you just wrote.',
];
// agy without --edit runs headless and auto-denies every command, and the
// FIRST denial ends the run with no answer (observed: 10 of 16 failed jobs —
// `git status`, `ls -la ..`, `wc -l` — often because READ_RULES suggests
// them). These read-only commands are allowed via agy's session-only
// `--settings` permissions.allow (`command(<prefix>)`, word-matched). agy still
// denies redirects (`>`) and `&&` / `;` chains; pipes between allowed commands
// pass. Measured on agy 1.5.0.
const AGY_READ_CMDS = ['git status', 'git log', 'git show', 'git diff', 'git blame', 'git ls-files', 'git grep', 'git rev-parse',
  'ls', 'pwd', 'wc', 'head', 'tail', 'cat', 'grep', 'sed -n', 'diff', 'stat', 'file', 'sort', 'uniq', 'cut', 'jq'];
const AGY_READ_SETTINGS = JSON.stringify({ permissions: { allow: AGY_READ_CMDS.map((c) => `command(${c})`) } });
// The allow rules are command PREFIXES, so `git -C <path> grep` matches none of
// them (and a `git -C` prefix would allow `git -C x push`). Observed: a review
// prompt named another checkout with `git -C`, the run ended DENIED after 146 s,
// and its earlier plain `git grep` calls had read the wrong branch. So the
// preamble names the directory the commands run in.
const noEditRules = (dir) => [
  `- This run is read-only. The only shell commands allowed are: ${AGY_READ_CMDS.join(', ')} (pipes between them are fine). Anything else — another command, \`&&\` or \`;\`, a redirect (\`>\`), curl, an install, a test run, reading files outside the working directory — is denied, and a denial ENDS the run with no answer. Prefer your own file tools (read_file with line ranges, search) to commands. If the task truly needs more, say so in your final report instead of trying it.`,
  `- Every command runs in \`${dir}\`, and git reads that checkout. Type the allowed commands exactly as listed: \`git -C <path> …\`, \`git --git-dir …\` and \`cd\` are denied like any other command. If the task points at another checkout or worktree, do not try to reach it: say in your final report that the run was started in the wrong directory.`,
];
// (pi's working rules live in lib/shadow.mjs: piRules().)
// Prepended to every delegate prompt (every CLI). Observed: models misreport
// their own id in trailers ("gemini-3.1-pro" for Argon, "antigravity"), and a
// delegate silently flipped a flag in .env.local to make its tests pass.
// What Vibe edit runs got wrong on real feature work (five runs on a game project): one overwrote and
// deleted a settings file in the user's profile while testing, one spent 45 of 75 minutes re-running a
// 3.5-minute full suite after every small edit, and failed edits were retried blind, then forced with `sed -i`.
const VIBE_EDIT_RULES = (dir) => [
  `- Write, move and delete only inside \`${dir}\` (and the temp directory for scratch files). Nothing in the user's profile or home — settings, saves, app data — is yours to change, also not "for a test": use a temporary copy, and say in the final report if a check could not be done without it.`,
  '- While you iterate, run the narrowest test that covers your change (one file, one case). Run the full suites the task names once at the end, and again only after a fix. A debug script is a scratch file: remove it before you finish.',
  '- An edit that fails because the old text was not found: read those lines again and edit what is really there. Do not retry the same edit, and do not force it with `sed -i` or a rewrite of the whole file.',
  '- A task with several numbered parts: finish, test and (when the task allows commits) commit one part before starting the next, so finished parts survive if the run is stopped.',
];
const preambleFor = (cli, model, edit, dir, pi = []) => [
  'Working rules for this run (from the dispatcher):',
  `- You are running as model \`${model}\` via the ${cli} CLI. Wherever the task asks for your model id (e.g. an \`Implemented-by:\` trailer), write exactly \`${model}\` — not a display name or product name — inside the wording the task gives: this rule fixes the id only, the task's own format stands. (Also in $MC_MODEL_ID.)`,
  '- Never edit .env* files or local config to make something pass. If config blocks you, stop and report it. Name every change outside the task\'s stated scope in your final report.',
  '- Only your LAST message is returned to the caller: end with a self-contained final report (what changed, file paths, test results, open issues). Progress chatter before it is discarded.',
  ...(cli === 'codex' || cli === 'vibe' ? [`- If a command cannot find \`node\` (your shell may be a login shell without it), it is in \`${path.dirname(process.execPath)}\`: put that directory first on PATH and run the command again. A tool missing from PATH is something to work around, never a reason to stop.`] : []),
  ...(cli === 'agy' ? READ_RULES : []),
  ...(cli === 'agy' && !edit ? noEditRules(dir) : []),
  ...(cli === 'vibe' && !edit ? ['- Reading files and read-only shell commands work. Writes are refused. Do not retry a refused call.'] : []),
  ...(cli === 'vibe' && edit ? VIBE_EDIT_RULES(dir) : []),
  ...(cli === 'pi' ? pi : []),
  '',
  '---',
  '',
].join('\n');

const start = Date.now();
const el = () => `[+${Math.round((Date.now() - start) / 1000)}s]`;
const AUTO_EXTENSIONS = 2;      // automatic extensions of a run still working at 80% of its timeout
const WORKING_MS = 120_000;     // "still working" = a step or any CLI output within the last 2 minutes
const MODEL_ERR_MAX = 4;        // pi: failed model calls in a row that stop the run (CAPACITY) …
const MODEL_ERR_MS = 300_000;   // … or 2 in a row with no model answer for this long
const SALVAGE_SEC = 240;        // a stopped shadow's final report (salvage) gets this long
const JOBS_DIR = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'multiclaude', 'jobs');
// ── tracked-job files (--job): the Delegates pane and dispatch_status read these,
// whichever way the runner was launched (tool, Bash, workflow node, forwarder).
let jobFiles = null;   // { id, json, log, md }
let jobMeta = null;
// A kill of the runner (dispatch_cancel, Ctrl-C) stops the delegate too and is recorded as CANCELLED.
let cancelled = false, cancelWhy = null, liveChild = null;
// A shadow stopped by its time limit or by the judge is asked once more, with no tools, for the final
// report it never wrote (the pi branch, salvage()). While that runs, `salvaging.abort()` ends it.
let salvaging = null, salvagedAs = null, piSessionDir = null, scratchCopy = null;
function jobWrite(patch = {}) {
  if (!jobFiles) return;
  jobMeta = { ...jobMeta, ...patch, updatedAt: Date.now() };
  try { writeFileSync(jobFiles.json, JSON.stringify(jobMeta) + '\n'); } catch { /* ignore */ }
}
function jobLog(line) {
  if (!jobFiles) return;
  try { appendFileSync(jobFiles.log, line + '\n'); } catch { /* ignore */ }
}
// ── failure log: one JSON line per run that did not succeed (failures.mjs reads
// it; /multiclaude:failures summarizes it and proposes prompt fixes).
const FAILURES_LOG = path.join(path.dirname(JOBS_DIR), 'failures.jsonl');
const FAILURES_MAX_BYTES = 2 * 1024 * 1024;
function appendCapped(file, rec) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    try {   // keep the newest half once it outgrows the cap
      if (statSync(file).size > FAILURES_MAX_BYTES) {
        const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
        writeFileSync(file, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n');
      }
    } catch { /* no log yet */ }
    appendFileSync(file, JSON.stringify(rec) + '\n');
  } catch { /* never fail a run over its log */ }
}
const logFailure = (rec) => appendCapped(FAILURES_LOG, rec);
// ── run log: one JSON line per finished run, whatever its status (scorecard.mjs
// reads it: outcome rates, duration and tokens per delegate × model; job files
// are gone after 14 days, this stays).
const RUNS_LOG = path.join(path.dirname(JOBS_DIR), 'runs.jsonl');
const POOL_USE_LOG = path.join(path.dirname(JOBS_DIR), 'pool-use.jsonl');
const err = (s) => { process.stderr.write(s + '\n'); jobLog(s); if (jobFiles && !s.startsWith('[dispatch ')) jobWrite({ step: s.replace(/^\[\+\d+s\]\s*/, '') }); };
const AGY_ARGV_CAP = 120 * 1024;   // MAX_ARG_STRLEN is 128 KiB on Linux; keep margin
// A quota / rate-limit failure is NOT a quality failure — orchestrate §5 re-routes
// on it without spending a rework hop. Tag it so the proof line says QUOTA.
// Transient provider overload — not a quota window: retry later or another model.
// 502 / 504: the gateway in front of a self-hosted model is restarting or lost its backend — the same advice as overloaded.
const CAPACITY_RE = /at capacity|overloaded|server is busy|temporarily unavailable|\b50[234]\b|bad gateway|gateway time-?out|UNAVAILABLE/i;
const QUOTA_RE = /usage limit|rate.?limit|quota|RESOURCE_EXHAUSTED|\b429\b|too many requests|purchase more credits/i;
// pi talks to a model server of the user's own: a request that timed out or a connection that broke is the
// server's trouble, not the task's (seen: "Request timed out." after 300 s, every few calls).
const PI_BUSY_RE = /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|fetch failed|connection (?:error|reset|refused)/i;

// ── args ──
const argv = process.argv.slice(2);
if (argv[0] === '--jobs-dir') { process.stdout.write(JOBS_DIR + '\n'); process.exit(0); }
if (argv[0] === '--extend') {   // --extend <job id> <seconds>: the running runner picks it up within 2 s
  const id = String(argv[1] || '').replace(/[^A-Za-z0-9_.-]+/g, '_'), sec = Math.round(+argv[2]);
  if (!id || !(sec > 0)) { process.stderr.write('usage: dispatch.mjs --extend <job id> <seconds>\n'); process.exit(2); }
  try { mkdirSync(JOBS_DIR, { recursive: true }); writeFileSync(path.join(JOBS_DIR, `${id}.extend`), String(sec)); }
  catch (e) { process.stderr.write(`dispatch: ${e.message}\n`); process.exit(1); }
  process.stdout.write(`job ${id}: +${sec}s requested\n`); process.exit(0);
}
if (argv[0] === '--cancel') {   // --cancel <job id>: the running runner picks it up within 2 s and ends as CANCELLED
  const id = String(argv[1] || '').replace(/[^A-Za-z0-9_.-]+/g, '_');
  if (!id) { process.stderr.write('usage: dispatch.mjs --cancel <job id>\n'); process.exit(2); }
  let job = null;
  try { job = JSON.parse(readFileSync(path.join(JOBS_DIR, `${id}.json`), 'utf8')); } catch { /* no such job */ }
  if (!job) { process.stderr.write(`dispatch: no job ${id} under ${JOBS_DIR}\n`); process.exit(1); }
  if (job.status !== 'running') { process.stdout.write(`job ${id} is ${job.status} — nothing to cancel\n`); process.exit(0); }
  // Its runner is gone without a final status (killed where a kill is not a signal — Windows —, a crash,
  // a reboot): nobody is left to answer a request, so close the job file here, at its last sign of life.
  let alive = !job.pid;
  if (job.pid) { try { process.kill(job.pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } }
  if (!alive) {
    const endedAt = job.updatedAt || job.startedAt || Date.now();
    try { writeFileSync(path.join(JOBS_DIR, `${id}.json`), JSON.stringify({ ...job, status: 'cancelled', endedAt, updatedAt: Date.now(), exitCode: 130, step: 'cancelled — its runner was gone without a final status' })); }
    catch (e) { process.stderr.write(`dispatch: ${e.message}\n`); process.exit(1); }
    process.stdout.write(`job ${id}: its runner (pid ${job.pid}) is gone — job file closed as cancelled\n`); process.exit(0);
  }
  try { writeFileSync(path.join(JOBS_DIR, `${id}.cancel`), String(Date.now())); }
  catch (e) { process.stderr.write(`dispatch: ${e.message}\n`); process.exit(1); }
  process.stdout.write(`job ${id}: cancel requested — the runner stops the delegate within 2 s\n`); process.exit(0);
}
const which_ = argv.shift();
if (!['agy', 'codex', 'pi', 'vibe'].includes(which_)) {
  err('usage: dispatch.mjs <agy|codex|pi|vibe> --model <id> [--effort e] [--edit] [--sandbox M] [--timeout S] [--out F] [--cd D] [--quiet] [--prompt-file F | -- prompt…]');
  process.exit(2);
}
const o = { model: null, effort: null, edit: false, sandbox: null, timeout: null, out: null, cd: null, quiet: false, promptFile: null, job: null, label: null, maxTokens: null, fallback: null, preflight: true, preamble: true, worktree: false, maxSteps: null, checkpoint: null, autoExtend: true, shadowRequest: true, shadowOf: null, reference: false, noShell: false, tier: null, band: null, rest: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--job') o.job = argv[++i];   // tracked job: <id>.json progress + <id>.log transcript + <id>.md answer under the jobs dir ('auto' = generate an id)
  else if (a === '--label') o.label = argv[++i];   // short task label for the Delegates pane
  else if (a === '--jobs-dir') { process.stdout.write(JOBS_DIR + '\n'); process.exit(0); }
  else if (a === '--model') o.model = argv[++i];
  else if (a === '--effort') o.effort = argv[++i];
  else if (a === '--edit') o.edit = true;
  else if (a === '--max-tokens') o.maxTokens = +argv[++i];
  else if (a === '--max-steps') o.maxSteps = +argv[++i];
  else if (a === '--checkpoint') o.checkpoint = +argv[++i];
  else if (a === '--fallback') o.fallback = argv[++i];
  else if (a === '--no-preflight') o.preflight = false;
  else if (a === '--no-preamble') o.preamble = false;
  else if (a === '--no-auto-extend') o.autoExtend = false;
  else if (a === '--no-shadow-request') o.shadowRequest = false;
  else if (a === '--background') o.background = String(argv[++i] || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || 'background';
  else if (a === '--worktree') o.worktree = true;
  else if (a === '--shadow-of') o.shadowOf = String(argv[++i] || '').replace(/[^A-Za-z0-9_.:-]+/g, '_');
  else if (a === '--reference') o.reference = true;
  else if (a === '--no-shell') o.noShell = true;
  else if (a === '--base') o.base = argv[++i];   // a shadow's worktree starts at this commit (the tree as it was when the real agent started)
  else if (a === '--as-of') o.asOf = Math.round(+argv[++i]) || null;   // ms: when the real agent started (its scratchpad files as of then)
  else if (a === '--band') o.band = argv[++i];
  else if (a === '--sandbox') o.sandbox = argv[++i];
  else if (a === '--timeout') o.timeout = +argv[++i];
  else if (a === '--out') o.out = argv[++i];
  else if (a === '--cd') o.cd = argv[++i];
  else if (a === '--quiet' || a === '-q') o.quiet = true;
  else if (a === '--prompt-file') o.promptFile = argv[++i];
  else if (a === '--') { o.rest.push(...argv.slice(i + 1)); break; }
  else if (a.startsWith('--')) { err(`dispatch: unknown flag ${a}`); process.exit(2); }
  else o.rest.push(a);
}
if (o.shadowOf != null) {
  if (which_ !== 'pi' || !o.shadowOf) { err('dispatch: --shadow-of <agent or job id> is for pi runs'); process.exit(2); }
  // A shadow's shell is always held in (lib/sandbox.mjs shellTier): bwrap, the user's own sandbox
  // command, or the guard — the weaker fallback with no OS sandbox. Its task text is another agent's,
  // and nobody watches it run.
  o.tier = o.noShell ? null : shellTier(piConfig());
  o.noShell = !o.tier; o.reference = false;
}
if (o.band && which_ === 'vibe') { err('dispatch: use --model <tier or id> for Vibe (run probe.mjs)'); process.exit(2); }
if (o.band && !['lo', 'med', 'hi'].includes(o.band)) { err('dispatch: --band must be one of lo|med|hi'); process.exit(2); }
{
  const efforts = which_ === 'pi' ? [...new Set([...EFFORT_ORDER, ...PI_THINKING, 'none'])] : EFFORT_ORDER;
  if (which_ !== 'vibe' && o.effort && !efforts.includes(o.effort)) { err(`dispatch: --effort must be one of ${efforts.join('|')}`); process.exit(2); }
}
// No --model → the skill's default from the live catalog (codex:std /
// agy:gem-med / pi:med / Vibe's default tier).
let vibeFields, vibeDir = null;
if (which_ === 'vibe') {
  o.reference = o.shadowRequest = false;   // recorded on its own, never paired with pi
  const tiers = resolveVibeTiers();
  const m = o.model ? findVibeModel(tiers, o.model) : tiers[0];
  if (!m) {
    if (!tiers.length) err('dispatch: no Vibe catalog — run vibe --setup, start vibe once and re-run probe.mjs');
    else err(`dispatch: unknown vibe model '${o.model}'. Available: ${tiers.map((t) => `${t.tier} (${t.id})`).join(', ')} — re-run probe.mjs`);
    process.exit(2);
  }
  const effort = o.effort ? vibeEffort(m, o.effort) : m.effort;
  if (effort === undefined) { err(`dispatch: unknown vibe effort '${o.effort}' — re-run probe.mjs`); process.exit(2); }
  if (o.effort && effort !== o.effort) err(`dispatch: ${m.id} — --effort ${o.effort} → ${effort || 'no thinking level'} (catalog)`);
  if (!o.model) err(`dispatch: no --model given — using the default tier: ${m.tier} (${m.id})`);
  o.model = m.id;
  o.effort = effort;
  vibeFields = { tier: m.tier, family: m.family, publisher: m.publisher };
}
if (!o.model) {
  if (which_ === 'codex') {
    const b = resolveCodexBands(codexCatalog());
    if (b.ok && b.std) { o.model = b.std.model; o.effort = o.effort || b.std.effort; }
  } else if (which_ === 'pi') {
    const b = resolvePiBands(piModels());
    if (b.ok) {
      const band = o.band || 'med';
      o.model = b[band] || b.med;
      if (b.efforts) o.effort = o.effort || b.efforts[band];   // one id for every band: the band is the level
    }
  } else {
    const rows = agyModels();
    const t = resolveAgyTiers(rows);
    if (t.ok && t.gemmed) o.model = t.gemmed;
    // No catalog at all is not a missing --model: say what is wrong with AGY.
    else if (!rows.length) { err(`dispatch: ${agyDownText()}`); process.exit(2); }
  }
  if (!o.model) { err('dispatch: --model <id> is required and no default band could be resolved (run probe.mjs)'); process.exit(2); }
  err(`dispatch: no --model given — using the default band: ${o.model}${o.effort ? ' @ ' + o.effort : ''}`);
}
if (/[\s()\\"']/.test(o.model) || (which_ !== 'pi' && o.model.includes('/'))) { err(`dispatch: '${o.model}' is a display name or a whole catalog row, not a model id`); process.exit(2); }

// ── prompt ──
let prompt = '';
if (o.promptFile) prompt = readFileSync(o.promptFile, 'utf8');
else if (o.rest.length) prompt = o.rest.join(' ');
else if (!process.stdin.isTTY) prompt = readFileSync(0, 'utf8');
prompt = prompt.replace(/\r\n/g, '\n').trim();
const taskPrompt = prompt;   // as the caller wrote it, before any preamble (the failure log keeps its head)
if (!prompt) { err('dispatch: empty prompt (pipe it on stdin, or --prompt-file, or -- text)'); process.exit(2); }

let cwd = o.cd ? path.resolve(o.cd) : process.cwd();
const taskCwd = cwd;   // where the task was given, before a worktree moves the run
// Whose job this is: the project directory of the session that started it — handed over by the
// module, else the directory the runner was started in. `cwd` is only where the delegate works
// (--cd, a worktree) and may be anywhere; a reader groups jobs by `session` / `project`, never by `cwd`.
const project = process.env.MC_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const timeoutSec = o.timeout || (which_ === 'codex' ? 900 : 600);
const git = (args, dir = cwd) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
const runId = (o.job && o.job !== 'auto' ? String(o.job) : `j${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`).replace(/[^A-Za-z0-9_.-]+/g, '_');
let worktreePath = null, worktreeRoot = null;
// A shadow under bwrap sees its worktree AT the real checkout's path (`viewRoot` / `viewCwd`; the live
// checkout hidden behind it); in the other tiers it works at the worktree's own path.
let viewRoot = null, viewCwd = null, masked = false, shadowBase = null, gitFile = null, snapError = null;
// A shadow edits only in a worktree of its own. No repository (or no worktree asked) → it reads only.
if (o.shadowOf && o.edit && (!o.worktree || git(['rev-parse', '--show-toplevel']).status !== 0)) { o.edit = false; o.worktree = false; }
// A read-only shadow gets a throwaway worktree too: it reads the files as they were when the real agent
// started (its snapshot), not the live checkout the agent is changing under it — and under the guard its
// commands never run in the real checkout. No repository → no worktree, and no shell under the guard.
if (o.shadowOf && !o.edit) o.worktree = git(['rev-parse', '--show-toplevel']).status === 0;
const dropGuard = () => { if (o.tier === 'guard') { o.tier = null; o.noShell = true; } };
if (o.shadowOf && !o.worktree) dropGuard();
if (o.worktree && o.shadowOf) {
  const root = git(['rev-parse', '--show-toplevel']).stdout.trim();
  worktreeRoot = root;
  worktreePath = path.join(path.dirname(JOBS_DIR), 'shadow-wt', runId);
  try { mkdirSync(path.dirname(worktreePath), { recursive: true }); } catch { /* ignore */ }
  // Worktrees a killed shadow left behind (older than 2 h) go first.
  try {
    for (const d of readdirSync(path.dirname(worktreePath))) {
      const p = path.join(path.dirname(worktreePath), d);
      if (Date.now() - statSync(p).mtimeMs > 2 * 3600_000) rmSync(p, { recursive: true, force: true });
    }
    git(['worktree', 'prune'], root);
  } catch { /* nothing to clear */ }
  // Detached: no branch appears in the repository. The base is the real agent's working tree when the
  // shadow was queued (`--base`: a snapshot commit — tracked changes and untracked files on top of HEAD,
  // shadow.mjs snap), so a shadow that starts late does not find the task already done and finds the
  // uncommitted files the agent relies on. No --base → the tree as it is now.
  let base = o.base && /^[0-9a-f]{7,40}$/i.test(o.base) && git(['rev-parse', '--verify', '--quiet', `${o.base}^{commit}`], root).status === 0 ? o.base : null;
  if (!base) {
    const sc = snapCommit(cwd);
    base = sc ? sc.commit : 'HEAD';
    // git could not take (all of) the working tree: say so — a shadow that misses the real agent's
    // uncommitted files fails for want of them, not on its own (seen twice, with nothing logged).
    if (sc && sc.error) { snapError = sc.error; err(`dispatch: shadow base — ${sc.error}`); }
  }
  shadowBase = base !== 'HEAD' && git(['log', '-1', '--format=%s', base], root).stdout.trim() === SNAP_SUBJECT ? 'snapshot' : 'head';
  const add = git(['worktree', 'add', '--detach', worktreePath, base], root);
  if (add.status !== 0) { err(`dispatch: shadow worktree failed (${(add.stderr || '').trim().split('\n').pop()}) — running read-only`); worktreePath = null; o.edit = false; dropGuard(); }
  else {
    const rel = path.relative(root, cwd);
    cwd = path.join(worktreePath, rel);
    if (o.tier === 'bwrap' && root.length > 3) {
      // bwrap: the worktree is mounted over the real checkout's path inside the sandbox, so the task's
      // paths stay as written and the live checkout (the real agent's files as they change) is out of reach.
      masked = true; viewRoot = root; viewCwd = path.join(root, rel);
    } else {
      viewRoot = worktreePath; viewCwd = cwd;
      // A task text that names files by their full path would send the shadow's edits into the real
      // tree: point those paths at the worktree. (The record keeps the task as it was written.)
      if (root.length > 3) prompt = prompt.split(root).join(worktreePath);
    }
  }
} else if (o.worktree) {
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.status !== 0) { err(`dispatch: --worktree needs a git repository at ${cwd}`); process.exit(2); }
  const root = top.stdout.trim();
  worktreePath = path.join(root, '.claude', 'worktrees', `mc-${runId}`);
  // Keep the main tree clean (§4 needs it): ignore the worktrees dir locally,
  // via .git/info/exclude, unless the project already ignores it.
  if (git(['check-ignore', '-q', '.claude/worktrees/x'], root).status !== 0) {
    const gd = git(['rev-parse', '--git-common-dir'], root);
    if (gd.status === 0) { try { appendFileSync(path.resolve(root, gd.stdout.trim(), 'info', 'exclude'), '\n/.claude/worktrees/\n'); } catch { /* ignore */ } }
  }
  const add = git(['worktree', 'add', '-b', `mc/${runId}`, worktreePath, 'HEAD'], root);
  if (add.status !== 0) { err(`dispatch: git worktree add failed: ${(add.stderr || '').trim()}`); process.exit(2); }
  cwd = path.join(worktreePath, path.relative(root, cwd));
}
// Prune job files past retention (keeps a long session auditable, bounds the dir).
function pruneJobs() {
  try {
    const cutoff = Date.now() - JOB_RETENTION_DAYS * 86400_000;
    for (const f of readdirSync(JOBS_DIR)) {
      const p = path.join(JOBS_DIR, f);
      try { if (statSync(p).mtimeMs < cutoff) unlinkSync(p); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}
if (o.job) {
  const id = runId;
  try { mkdirSync(JOBS_DIR, { recursive: true }); } catch { /* ignore */ }
  pruneJobs();
  jobFiles = { id, json: path.join(JOBS_DIR, `${id}.json`), log: path.join(JOBS_DIR, `${id}.log`), md: path.join(JOBS_DIR, `${id}.md`) };
  try { writeFileSync(jobFiles.log, ''); } catch { /* ignore */ }
  jobMeta = { id, delegate: which_, model: o.model, ...vibeFields, effort: o.effort, label: (o.label || prompt.replace(/\s+/g, ' ').slice(0, 60)).slice(0, 60), status: 'running', startedAt: start, pid: process.pid, session: process.env.MC_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || null, project, cwd, timeout: timeoutSec, step: 'starting…', proof: '', ...(o.shadowOf ? { shadowOf: o.shadowOf } : {}), ...(o.reference ? { reference: true } : {}), ...(o.background ? { background: o.background } : {}), ...(snapError ? { snapError } : {}), ...(o.asOf ? { asOf: o.asOf } : {}) };
  jobWrite();
  if (o.job === 'auto') process.stderr.write(`dispatch: job id ${id} (files under ${JOBS_DIR})\n`);
}
if (worktreePath) err(`dispatch: running in worktree ${worktreePath}${o.shadowOf ? ' (detached, removed after the run)' : ` (branch mc/${runId})`}`);
// ── shadow pairs (lib/shadow.mjs): a shadow run and the real agent it shadows each write one record.
// Standalone graded runs share the 'trial' record format. Only pi is on trial.
const trialRecord = (which_ === 'pi' && !o.shadowOf && !o.reference && process.env.MULTICLAUDE_PI_RECORD !== 'off')
  || (which_ === 'vibe' && process.env.MULTICLAUDE_VIBE_RECORD !== 'off');
// A run started outside the dispatch tool asks its chat's module for a shadow (shadow.mjs claim).
const shadowReq = jobFiles && o.shadowRequest && which_ !== 'pi' && !o.shadowOf && !o.reference && process.env.MULTICLAUDE_SHADOW_REQUEST !== 'off'
  ? { file: path.join(JOBS_DIR, `${runId}.shadow-request`), claim: path.join(JOBS_DIR, `${runId}.shadowed`) } : null;
if (shadowReq) {
  try {
    // The tree the real agent starts from — uncommitted and untracked files included — as a commit the
    // shadow's worktree checks out (lib/shadow.mjs snapCommit).
    const snap = snapCommit(taskCwd);
    writeFileSync(shadowReq.file, JSON.stringify({
      v: 1, of: runId, ts: new Date().toISOString(), session: jobMeta.session, project, cwd: taskCwd,
      // a snap that fell back to HEAD with an error gives no base: the module snaps when it claims the request
      base: snap && (snap.snapshot || !snap.error) ? snap.commit : null, delegate: which_, model: o.model, effort: o.effort || null,
      edit: which_ === 'codex' ? o.sandbox !== 'read-only' : !!o.edit, label: jobMeta.label, prompt: taskPrompt,
    }), { mode: 0o600 });
  } catch { /* no shadow, the run is unaffected */ }
}
const claimed = () => { try { return !!shadowReq && existsSync(shadowReq.claim); } catch { return false; } };
const pairId = o.shadowOf || (o.reference || trialRecord || shadowReq ? runId : null);
let piTrace = null, piRulesId = null;   // set by the pi branch
const judgeLog = [];   // a shadow's judge verdicts (runChild)
// The real agent's patch = the tree at the end against the tree at the start (uncommitted work of others left out).
const treeBefore = o.reference || shadowReq || (trialRecord && o.edit) ? treeSnap(cwd) : null;
function shadowRecord({ answer, status, code, tokens, dur, steps, calls, usage, cost, costKind }) {
  if (!pairId || code === 2) return;
  if (shadowReq) {   // a request nobody claimed has no shadow to pair with: no record (a later claim gets a one-sided pair)
    const took = claimed();
    try { if (took) unlinkSync(shadowReq.claim); } catch { /* ignore */ }
    if (!took) return;
  }
  let diff = null;
  try {
    if (o.shadowOf && worktreePath) diff = patchBetween(cwd, 'HEAD', treeSnap(cwd));
    else if (treeBefore) diff = patchBetween(cwd, treeBefore, treeSnap(cwd));
  } catch { /* a record without a patch is still a record */ }
  const u = usage || {};
  writeRecord({
    pair: pairId, role: o.shadowOf ? 'shadow' : trialRecord ? 'trial' : 'reference', job: jobFiles ? jobFiles.id : runId, delegate: which_, model: o.model, ...vibeFields, effort: o.effort || null,
    label: o.label || null, cwd: worktreeRoot || cwd, edit: which_ === 'codex' ? o.sandbox !== 'read-only' : !!o.edit, shell: which_ === 'pi' ? !!o.tier || (!!o.edit && !o.noShell) : true, sandbox: o.tier,
    rules: piRulesId, status, exitCode: code, dur: dur != null && dur !== '' ? +dur : null, tokens: tokens ?? null,
    in: u.input_tokens ?? null, out: u.output_tokens ?? null, think: u.thinking_tokens ?? null, cached: u.cache_read_tokens ?? u.cached_input_tokens ?? null,
    steps: steps ?? null, calls: calls ?? null, cost: costKind ? +cost.toFixed(6) : null, costKind,
    prompt: taskPrompt, answer: answer || '', files: diff ? diff.files : null, patch: diff ? diff.patch : null, trace: piTrace,
    ...(o.shadowOf ? { base: shadowBase, masked, judge: judgeLog, salvaged: salvagedAs, snapError, asOf: o.asOf || null } : {}),
  });
  // A shadow's worktree is thrown away: the patch is in the record.
  if (o.shadowOf && worktreePath && worktreeRoot) {
    git(['worktree', 'remove', '--force', worktreePath], worktreeRoot);
    if (gitFile) { try { unlinkSync(gitFile); } catch { /* gone */ } }
  }
}
// What a run left in the tree, for the answer of a failed / partial run.
// Only what the run changed: lines already in `git status` at start (e.g. an
// untracked .claude/ dir) are not the delegate's doing.
const statusLines = () => { const r = git(['status', '--short']); return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null; };
const statusBefore = new Set(statusLines() || []);
function leftBehind() {
  const all = statusLines();
  if (!all) return null;
  const lines = all.filter((l) => !statusBefore.has(l));
  return { n: lines.length, text: lines.slice(0, 40).join('\n') + (lines.length > 40 ? `\n… ${lines.length - 40} more` : '') };
}
// Untracked local config a delegate could change without it showing in git
// (observed: IMAGE_UPLOADS_ENABLED flipped in .env.local to make tests pass).
const CONFIG_RE = /^\.env(\..+)?$|^\.dev\.vars$|\.local(\.[A-Za-z0-9]+)?$/;
function configSnapshot() {
  const dirs = new Set([cwd]);
  const top = git(['rev-parse', '--show-toplevel']);
  if (top.status === 0) { dirs.add(top.stdout.trim()); dirs.add(path.join(top.stdout.trim(), '.claude')); }
  const snap = new Map();
  for (const d of dirs) {
    let names = [];
    try { names = readdirSync(d); } catch { continue; }
    for (const n of names) {
      if (!CONFIG_RE.test(n)) continue;
      const p = path.join(d, n);
      try { if (statSync(p).isFile()) snap.set(p, createHash('sha256').update(readFileSync(p)).digest('hex')); } catch { /* ignore */ }
    }
  }
  return snap;
}
const configBefore = configSnapshot();
function configChanges() {
  const after = configSnapshot(), out = [], rel = (p) => path.relative(cwd, p) || p;
  for (const [p, h] of configBefore) { if (!after.has(p)) out.push('-' + rel(p)); else if (after.get(p) !== h) out.push(rel(p)); }
  for (const p of after.keys()) if (!configBefore.has(p)) out.push('+' + rel(p));
  return out;
}
const proofNotes = [];   // extra key=value notes collected before finish()
// Refresh the wallet-headroom cache after a run, so the hook line reflects what
// this job spent instead of a snapshot from hours ago. MULTICLAUDE_WALLET_REFRESH=off skips it (the tests:
// the detached refresh outlives a test's sandbox HOME and fills it again with agy / bun caches, ~9 MB a run).
function refreshWallets() {
  if (process.env.MULTICLAUDE_WALLET_REFRESH === 'off') return;
  try {
    spawn(process.execPath, [path.join(HERE, 'usage-snapshot.mjs'), '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch { /* ignore */ }
}
const tokFmt = (u) => {
  if (!u) return null;
  const parts = [];
  if (u.input_tokens != null) parts.push(`in ${nfmt(u.input_tokens)}`);
  if (u.output_tokens != null) parts.push(`out ${nfmt(u.output_tokens)}`);
  if (u.thinking_tokens) parts.push(`think ${nfmt(u.thinking_tokens)}`);
  const cached = u.cache_read_tokens ?? u.cached_input_tokens;
  if (cached != null) parts.push(`cached ${nfmt(cached)}`);
  return parts.length ? `(${parts.join('/')})` : null;
};
// A step of the run (a tool call, a command, a reply) — not the runner's own ▸ / ⏱ / ! / ↪ notes —
// keeps the run "still working" for the automatic extension at 80% of the timeout.
let lastStepAt = 0;
// A failed model call is no work done: a run whose calls keep timing out is not "still working".
const progress = (s) => { if (!/^[▸⏱⏳!↪]|^✗ model/u.test(s)) lastStepAt = Date.now(); if (!o.quiet) err(`${el()} ${s}`); };
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const preview = (s, n = 160) => { const t = oneLine(s); return t.length > n ? t.slice(0, n) + '…' : t; };

// Keep the dropped progress narration next to the job for auditing.
function saveNarration(full) {
  if (!jobFiles || !full) return;
  try { writeFileSync(jobFiles.md.replace(/\.md$/, '.narration.md'), full + '\n'); } catch { /* ignore */ }
}
function finish({ answer, status, tokens, dur, turns, steps, calls, usage, cost, extra = '', code, infra = false }) {
  if (cancelled && code !== 2) { status = 'CANCELLED'; code = 130; }
  if (code !== 0 && code !== 2 && !o.shadowOf) {
    const left = leftBehind();
    if (left && left.n) {
      answer = `${answer ? answer + '\n\n' : ''}— the run stopped (${status}) and left these changes in ${cwd} —\n${left.text}`;
      extra = `${extra ? extra + ' ' : ''}changed=${left.n}`;
    }
  }
  if (code !== 2) {
    const cfg = configChanges();
    if (cfg.length) {
      answer = `${answer ? answer + '\n\n' : ''}— the run changed untracked local config (NOT visible in git diff): ${cfg.join(', ')} —`;
      proofNotes.push(`envChanged=${cfg.join(',')}`);
    }
  }
  if (infra) proofNotes.push('infra=start');
  if (proofNotes.length) extra = `${extra ? extra + ' ' : ''}${proofNotes.join(' ')}`;
  if (worktreePath && !o.shadowOf) extra = `${extra ? extra + ' ' : ''}worktree=${worktreePath}`;
  if (o.shadowOf) extra = `${extra ? extra + ' ' : ''}shadow-of=${o.shadowOf}`;
  const stopped = judgeLog.find((j) => j.verdict === 'STOP');
  if (stopped && cancelled) extra = `${extra} stopped-by=judge${stopped.cause ? ` cause=${stopped.cause}` : ''}`;
  // A dollar figure for every run. 'reported' = what the provider itself billed, when the CLI
  // says so (pi / Vibe): cost=$… . Otherwise 'list' = the run's tokens at API list price (the usage
  // tracker's price table): cost≈$… — a comparison figure, never a bill. No price known → no figure.
  let costKind = cost > 0 ? 'reported' : null;
  if (!costKind && code !== 2) {
    let est = null;
    try { est = runCost(loadPrices(), which_, o.model, usage); } catch { /* never fail a run over its price */ }
    if (est > 0) { cost = est; costKind = 'list'; }
  }
  if (costKind) extra = `${extra ? extra + ' ' : ''}cost${costKind === 'list' ? '≈' : '='}$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`;
  if (jobFiles) {
    try { writeFileSync(jobFiles.md, (answer || '') + '\n'); extra = `${extra ? extra + ' ' : ''}out=${jobFiles.md}`; }
    catch (e) { err(`dispatch: could not write job file: ${e.message}`); }
  }
  if (o.out && answer) {
    try { mkdirSync(path.dirname(path.resolve(o.out)), { recursive: true }); writeFileSync(o.out, answer + '\n'); }
    catch (e) { err(`dispatch: could not write --out: ${e.message}`); }
    process.stdout.write(preview(answer, 400) + `\n[full answer → ${o.out}]\n`);
  } else if (answer) {
    process.stdout.write(answer.endsWith('\n') ? answer : answer + '\n');
  }
  const tb = tokFmt(usage);
  const level = o.effort ? (which_ === 'vibe' ? ' effort=' : '@') + o.effort : '';
  const proof = `[dispatch ${which_} model=${o.model}${level} status=${status} tokens=${tokens != null ? nfmt(tokens) : '?'}${tb ? ' ' + tb : ''} dur=${dur}s${steps != null ? ' steps=' + steps : ''}${calls != null ? ' calls=' + calls : ''}${turns != null && steps == null ? ' turns=' + turns : ''}${extra ? ' ' + extra : ''}]`;
  err(proof);
  if (code !== 0 && code !== 130 && !o.shadowOf) {
    const kv = (k) => { const m = new RegExp(`\\b${k}=(?:"([^"]*)"|(\\S+))`).exec(extra || ''); return m ? (m[1] ?? m[2]) : undefined; };
    logFailure({
      ts: new Date().toISOString(), session: process.env.MC_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || null,
      job: jobFiles ? jobFiles.id : which_ === 'vibe' ? runId : null, delegate: which_, model: o.model, ...vibeFields, effort: o.effort || null, edit: !!o.edit,
      label: o.label || null, cwd, status, exitCode: code, hint: kv('hint') || kv('reroute') || null, denied: kv('denied') || null,
      error: kv('error') || null, tokens: tokens ?? null, dur: dur != null && dur !== "" ? +dur : null, promptChars: (typeof taskPrompt === 'string' ? taskPrompt.length : null),
      prompt: typeof taskPrompt === 'string' ? taskPrompt.slice(0, 2000) : null, answerTail: answer ? String(answer).slice(-800) : null,
    });
  }
  if (code !== 2) {
    const u = usage || {};
    appendCapped(RUNS_LOG, {
      ts: new Date().toISOString(), session: process.env.MC_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || null,
      job: jobFiles ? jobFiles.id : which_ === 'vibe' ? runId : null, delegate: which_, model: o.model, ...vibeFields, effort: o.effort || null, edit: !!o.edit,
      label: o.label || null, cwd, status, exitCode: code, tokens: tokens ?? null,
      background: o.background || null,   // a judge or a review of shadows: small, so it says nothing about an ordinary job's size
      // the same task text on two models pairs them as a bake-off in the scorecard
      task: typeof taskPrompt === 'string' && taskPrompt ? createHash('sha1').update(taskPrompt).digest('hex').slice(0, 10) : null,
      in: u.input_tokens ?? null, out: u.output_tokens ?? null, think: u.thinking_tokens ?? null, cached: u.cache_read_tokens ?? u.cached_input_tokens ?? null,
      dur: dur != null && dur !== '' ? +dur : null, steps: steps ?? null, calls: calls ?? null, cost: costKind ? +cost.toFixed(6) : null, costKind,
      ...(o.shadowOf ? { shadowOf: o.shadowOf } : {}),
      ...(infra ? { infra: true } : {}),
      ...(piRulesId ? { rules: piRulesId } : {}),   // the working-rules version a pi run got
    });
  }
  shadowRecord({ answer, status, code, tokens, dur, steps, calls, usage, cost, costKind });
  jobWrite({ status: code === 0 ? 'done' : code === 3 ? 'denied' : code === 124 ? 'timeout' : code === 2 ? 'usage' : code === 130 ? 'cancelled' : 'failed', endedAt: Date.now(), proof, step: proof.replace(/^\[dispatch /, '').replace(/\]$/, ''), exitCode: code, tokens, ...(costKind ? { cost: +cost.toFixed(6), costKind } : {}), ...(piRulesId ? { rules: piRulesId } : {}) });
  if (code !== 2) refreshWallets();
  for (const d of [piSessionDir, scratchCopy, vibeDir]) if (d) { try { rmSync(d, { recursive: true, force: true }); } catch { /* pruned later */ } }
  process.exit(code);
}

// `why` = the signal, or "request" for a <id>.cancel file (dispatch_cancel / --cancel on a
// runner this process did not start).
function cancelRun(why) {
  // A cancel while the salvage report is being written (a request, a signal — not the judge's own stop)
  // ends that too: the run closes with what it has.
  if (cancelled) { if (salvaging && why !== 'judge') salvaging.abort(why); return; }
  cancelled = true; cancelWhy = why;
  progress(`✗ cancelled (${why}) — stopping ${which_}`);
  const target = liveChild;
  if (target) {
    const kill = (s) => { try { target.kill(s); } catch { /* gone */ } };
    const timer = setTimeout(() => kill('SIGKILL'), 3000);
    timer.unref();
    target.once('close', () => clearTimeout(timer));
    kill('SIGTERM');
  }
  // The delegate's close handler reports what the run had done; this is the net under it — unless that
  // handler is writing the salvage report, which ends on its own clock.
  setTimeout(() => { if (!salvaging) finish({ answer: '', status: 'CANCELLED', tokens: null, dur: ((Date.now() - start) / 1000).toFixed(1), code: 130 }); }, target ? 6000 : 0);
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => cancelRun(sig));

// The judge (a shadow's, lib/shadow.mjs): asked at 80% once the automatic extensions are used up, while
// the limit is below the ceiling. EXTEND adds ≤ 600 s (never past the ceiling); STOP ends the run as
// cancelled. The run is not killed at its limit while the judge is still thinking (≤ JUDGE_HOLD_MS).
const JUDGE_HOLD_MS = 330_000;
// Ask the judge about this shadow (shadow.mjs judge --stdin: AGY, a headless Claude when AGY gives no
// answer). Resolves to { verdict, cause, why, model, via, onStop } or { error }; never rejects. A STOP is
// written as a rating of this run (by `judge:<model>`), so the review does not rate it again.
function askJudge({ used, limit, ceiling }, { task, state }) {
  const s = state();
  let reference = null;
  try {
    const j = JSON.parse(readFileSync(path.join(JOBS_DIR, `${o.shadowOf}.json`), 'utf8'));
    reference = { status: j.status || null, dur: j.startedAt != null ? ((j.endedAt ?? Date.now()) - j.startedAt) / 1000 : null };
  } catch { /* a Claude subagent has no job file */ }
  const repeats = [...s.seen].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([call, n]) => ({ n, call }));
  const now = Date.now(), tr = s.trace || [];
  const ctx = {
    used, limit, ceiling, task, edit: !!o.edit, steps: s.steps, calls: s.calls, tokens: s.spent,
    touched: [...s.touched], repeats, reference, trace: tr.slice(-50), lastText: s.texts.filter(Boolean).slice(-1)[0] || '',
    job: jobFiles ? jobFiles.id : runId,
    // Is it moving at all: failed model calls (a model server that times out looks busy from outside),
    // seconds since the last step, tool steps in the last 5 minutes, how long the last model calls took.
    modelErrors: { n: s.modelErrs || 0, streak: s.modelStreak || 0, last: s.lastModelErr || null },
    idle: lastStepAt ? Math.round((now - lastStepAt) / 1000) : null,
    recentSteps: tr.filter((t) => t.k === 'tool' && t.at && now - t.at <= 300_000).length,
    callSecs: tr.filter((t) => t.k === 'call').slice(-3).map((t) => (t.ms != null ? Math.round(t.ms / 1000) : null)),
  };
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shadow.mjs');
  return new Promise((resolve) => {
    let out = '', done = false;
    const end = (v) => { if (!done) { done = true; resolve(v); } };
    let child;
    try { child = spawn(process.execPath, [cli, 'judge', '--stdin'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); }
    catch (e) { end({ error: e.message }); return; }
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } end({ error: 'the judge took too long' }); }, JUDGE_HOLD_MS - 10_000);
    kill.unref?.();
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', (e) => { clearTimeout(kill); end({ error: e.message }); });
    child.on('close', () => {
      clearTimeout(kill);
      let v = null;
      try { v = JSON.parse(out.trim().split('\n').pop()); } catch { /* no JSON */ }
      if (!v || !v.verdict) { end({ error: (v && v.error) || 'no verdict' }); return; }
      v.onStop = () => {
        const now = state();
        writeRating({
          job: jobFiles ? jobFiles.id : runId, pair: pairId, delegate: which_, model: o.model, rules: piRulesId, grade: 'fail',
          by: `judge:${v.model || 'unknown'}`, note: v.why || null, cause: v.cause || null, label: o.label || null, task: taskPrompt ? createHash('sha1').update(taskPrompt).digest('hex').slice(0, 10) : null,
          status: 'CANCELLED', tokens: now.spent || null, dur: Math.round((Date.now() - start) / 1000), steps: now.steps,
        });
      };
      end(v);
    });
    child.stdin.on('error', () => { /* it ended early */ });
    child.stdin.end(JSON.stringify(ctx));
  });
}
function childLaunch(bin, args, { box, scrub, extraEnv }) {
  let env = { ...process.env, MC_MODEL_ID: o.model, MC_DELEGATE: which_, ...(jobFiles ? { MC_JOB_ID: jobFiles.id } : {}), ...(extraEnv || {}) };
  // A shadow with a shell, in any tier: the run's environment is an allowlist (lib/sandbox.mjs sandboxEnv).
  if (scrub) env = sandboxEnv(env);
  // A Windows npm .cmd shim (codex.cmd) can't be spawned without a shell (EINVAL): run its script with node.
  let [cmd, argv] = spawnable(bin, args);
  // A sandboxed run (a shadow with a shell): the CLI and everything it starts run inside bwrap.
  // The CLI's own folder is bound read-only too, wherever it is installed.
  if (box) {
    const own = path.isAbsolute(cmd) ? [path.dirname(cmd), path.dirname(realpathSync(cmd))] : [];
    argv = [...sandboxArgs({ cwd, ...box, readable: [...(box.readable || []), ...own] }), '--', cmd, ...argv];   // box.cwd: the path inside
    cmd = box.bin;
  }
  return { cmd, argv, env };
}
function runChild(bin, args, { stdin = null, box = null, scrub = false, extraEnv = null, judge = null, outputIsWork = true } = {}) {
  const { cmd, argv, env } = childLaunch(bin, args, { box, scrub, extraEnv });
  let child;
  try {
    child = spawn(cmd, argv, { cwd, env, stdio: [stdin == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
  } catch (e) {
    finish({ answer: '', status: 'FAILED', tokens: null, dur: 0, infra: which_ === 'vibe', extra: `error="could not start ${path.basename(bin)}: ${String(e.code || e.message).replace(/"/g, "'")}"`, code: 1 });
  }
  liveChild = child;
  // Any output of the CLI counts as working, not only a step line: a long thinking stretch streams
  // deltas (pi message_update, agy text) with no step for minutes. pi says itself what is work
  // (`outputIsWork: false`): its stream also carries failed model calls and their retries.
  if (outputIsWork) child.stdout?.on('data', () => { lastStepAt = Date.now(); });
  if (stdin != null) { child.stdin.on('error', () => {}); child.stdin.end(stdin); }
  // Deadline, not a one-shot timer: extend a run still working at 80% (twice at most, by half the
  // first limit, ≥ 300 s; not with --no-auto-extend), then warn at 80% and accept extensions
  // (`dispatch.mjs --extend <id> <s>` / dispatch_extend write <id>.extend).
  const t0 = Date.now();
  let limit = timeoutSec, warned = false, timedOut = false, autoExt = 0, judging = 0, closed = false;
  const ceiling = judge ? Math.max(timeoutSec, judgeCeiling()) : 0;
  const extFile = jobFiles ? path.join(JOBS_DIR, `${jobFiles.id}.extend`) : null;
  const cancelFile = jobFiles ? path.join(JOBS_DIR, `${jobFiles.id}.cancel`) : null;
  const t = setInterval(() => {
    if (cancelFile && existsSync(cancelFile)) {
      try { unlinkSync(cancelFile); } catch { /* ignore */ }
      cancelRun('request');
    }
    if (extFile) {
      try {
        const add = Math.round(+readFileSync(extFile, 'utf8'));
        unlinkSync(extFile);
        if (add > 0) { limit += add; warned = false; jobWrite({ timeout: limit }); progress(`⏱ timeout extended by ${add}s — now ${limit}s`); }
      } catch { /* no request */ }
    }
    const used = (Date.now() - t0) / 1000;
    if (!warned && used >= limit * 0.8 && o.autoExtend && autoExt < AUTO_EXTENSIONS && Date.now() - lastStepAt <= WORKING_MS) {
      // Still working: extend it here, so a run making progress never dies while its orchestrator is busy,
      // absent, or a shadow's (which nobody oversees). The 80% warning comes once these are used up.
      const add = Math.max(300, Math.round(timeoutSec / 2));
      autoExt++; limit += add; jobWrite({ timeout: limit });
      progress(`⏱ timeout extended by ${add}s — now ${limit}s (automatic ${autoExt}/${AUTO_EXTENSIONS}: still working at 80%)`);
    }
    if (!warned && used >= limit * 0.8 && judge && !judging && limit < ceiling && !cancelled) {
      warned = true; judging = Date.now();
      const at = Math.round(used), was = limit;
      progress(`⏱ 80% of the ${limit}s timeout used — asking the judge whether more time helps (ceiling ${ceiling}s)`);
      Promise.resolve().then(() => judge({ used: at, limit, ceiling })).catch(() => null).then((v) => {
        judging = 0;
        if (cancelled || timedOut || closed) return;   // the run ended meanwhile: its own outcome stands
        if (!v || !v.verdict) { progress(`⚖ the judge gave no verdict${v && v.error ? ` (${preview(v.error, 120)})` : ''} — the run ends at ${limit}s`); return; }
        const by = `${v.model || 'judge'}${v.via === 'claude' ? ' via Claude' : ''}`;
        judgeLog.push({ at, verdict: v.verdict, cause: v.cause || null, why: v.why || null, model: v.model || null, via: v.via || null });
        if (v.verdict === 'EXTEND') {
          const add = Math.min(600, ceiling - was);
          limit += add; warned = false;
          jobWrite({ timeout: limit, judge: judgeLog });
          progress(`⚖ judge (${by}): extend +${add}s — now ${limit}s${v.why ? ' — ' + preview(v.why, 200) : ''}`);
        } else {
          jobWrite({ judge: judgeLog });
          progress(`⚖ judge (${by}): stop${v.cause ? ` (${v.cause})` : ''}${v.why ? ' — ' + preview(v.why, 200) : ''}`);
          try { v.onStop?.(); } catch { /* the stop goes on */ }
          cancelRun('judge');
        }
      });
    }
    if (!warned && used >= limit * 0.8) {
      warned = true;
      progress(`⏱ 80% of the ${limit}s timeout used — extend with dispatch_extend({ id: "${jobFiles ? jobFiles.id : '?'}", seconds: N }) or dispatch.mjs --extend <id> <s>`);
    }
    if (used >= limit && judging && Date.now() - judging < JUDGE_HOLD_MS) return;   // the judge decides first
    if (used >= limit) {
      timedOut = true;
      clearInterval(t);
      progress(`✗ timeout after ${limit}s — killing ${which_}`);
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 5000).unref();
    }
  }, 2000);
  child.on('close', () => { closed = true; clearInterval(t); });
  return { child, isTimedOut: () => timedOut };
}
// Several jobs on one pool drain it fast. The one that asks counts what the running ones still take:
// null = there is room (or nobody else is running), else the window that would not last.
function checkRoom(pool, windows) {
  if (o.background || which_ === 'pi') return null;
  const active = (windows || []).filter((w) => w && typeof w.pct === 'number' && Number.isFinite(w.pct) && !(w.resetSec != null && w.resetSec <= 0));
  if (!active.length) return null;
  const counted = liveBefore(liveOnPool(pool, runId), { id: runId, startedAt: start });
  if (!counted.length) return null;
  const now = Date.now(), readings = readJsonl(POOL_USE_LOG), runs = readJsonl(RUNS_LOG);
  const perJob = pointsPerJob({ readings, runs, pool, now }), typicalMs = typicalDurationMs({ runs, pool });
  let tight = null;
  for (const w of active) {
    const r = roomFor({ pct: w.pct, perJob, live: counted, typicalMs, now });
    if (!tight || r.expected > tight.expected) tight = { ...r, pct: w.pct, running: counted.length, need: r.need };
  }
  return tight && !tight.fits ? tight : null;
}

// The delegate's final report: agy's `response` (and codex's message list) is
// every narration message joined — 10–50 "Waiting for X…" lines before the
// report on long runs. Keep what came after the last tool step; if that is a
// stub, keep everything minus progress-only lines.
const PROGRESS_LINE = /^(?:waiting\b|running\b|launching\b|now\b|next\b|let me\b|i (?:have|am|will|'ll|'m)\b.*\b(?:launch|start|wait|run|check|inspect|continue|proceed|read|look)\w*\b)/i;
function trimNarration(full) {
  return full.split('\n').filter((l) => !(l.trim().length < 300 && PROGRESS_LINE.test(l.trim()))).join('\n').replace(/\n{3,}/g, '\n\n').trim() || full;
}
function finalReport(full, segs, lastToolIdx) {
  if (lastToolIdx < 0 || !segs.length) return full;
  const tail = segs.filter(([i]) => i > lastToolIdx).map(([, t]) => t).join('').trim();
  if (tail.length >= 200) return tail;
  return trimNarration(full);
}

// ═══════════════════════════════════════════════════════════ AGY ══
if (which_ === 'agy') {
  const bin = which('agy');
  if (!bin) { err('dispatch: `agy` CLI not found on PATH (run /multiclaude:setup)'); process.exit(127); }
  const rows = agyModels();
  // Signed out: a headless run would only wait for a login until its timeout. End it now, and say so.
  if (!rows.length && agyModelsFailure() && agyModelsFailure().auth) {
    err(`dispatch: ${agyDownText()} — not starting.`);
    finish({ answer: '', status: 'AUTH', tokens: 0, dur: '0.0', extra: 'preflight hint=sign-in-with-agy', code: 1 });
  }
  const known = isAgyModel(rows, o.model);
  if (known === false) {
    err(`dispatch: unknown agy model '${o.model}'. Known ids:\n  ${rows.map((r) => r.id).join('\n  ')}`);
    process.exit(2);
  }
  if (known === null) progress('! could not read `agy models` — skipping model validation');
  if (o.fallback && isAgyModel(rows, o.fallback) === false) { err(`dispatch: unknown --fallback model '${o.fallback}'`); process.exit(2); }

  // ── preflight: is the model's pool already spent, or out of room for another job?
  if (o.preflight) {
    const u = await agyWallet({ maxAgeMs: 45_000, timeout: 20000 });
    const poolCheck = (id) => {
      const pool = poolOf(id), p = u.pools?.[pool];
      if (!p) return null;
      const st = agyPoolState(p);
      return { pool, ...st, noRoom: st.exhausted ? null : checkRoom(pool, [p.fiveHour]) };
    };
    let pc = poolCheck(o.model);
    if (pc && (pc.exhausted || pc.noRoom) && o.fallback) {
      if (pc.exhausted) progress(`↪ ${pc.pool} pool exhausted (${Math.round(pc.pct)}% used) — falling back to ${o.fallback}`);
      else progress(`↪ ${pc.pool} pool has no room (${Math.round(pc.noRoom.pct)}% used, ${pc.noRoom.running} running) — falling back to ${o.fallback}`);
      proofNotes.push(`fallback-from=${o.model}`);
      o.model = o.fallback;
      jobWrite({ model: o.model });
      pc = poolCheck(o.model);
    }
    if (pc && pc.exhausted) {
      const rs = pc.resetSec != null ? ` resets in ${Math.round(pc.resetSec / 60)}m` : '';
      err(`dispatch: AGY ${pc.pool} pool is exhausted (${Math.round(pc.pct)}% used${rs}) — not starting. Re-route per orchestrate §5, or pass --fallback <id>.`);
      finish({ answer: '', status: 'QUOTA', tokens: 0, dur: '0.0', extra: `preflight pool=${pc.pool}${pc.resetSec > 0 ? ` until=${new Date(Date.now() + pc.resetSec * 1000).toISOString()}` : ''} reroute=§5`, code: 1 });
    }
    if (pc && pc.noRoom) {
      const { pct, running, need } = pc.noRoom;
      const jobs = running === 1 ? '1 running job still needs' : `${running} running jobs still need`;
      err(`dispatch: AGY ${pc.pool} pool is ${Math.round(pct)}% used and ${jobs} about ${Math.round(need)}% — no room for another. Not starting. Re-route per orchestrate §5, or pass --fallback <id>.`);
      finish({ answer: '', status: 'QUOTA', tokens: 0, dur: '0.0', extra: `preflight pool=${pc.pool} room=no used=${Math.round(pct)} running=${running} reroute=§5`, code: 1 });
    }
    if (pc && pc.pct != null && pc.pct >= 90) progress(`! ${pc.pool} pool is ${Math.round(pc.pct)}% used — a long run may hit QUOTA`);
  }
  {
    const pool = poolOf(o.model), others = liveOnPool(pool, runId);
    if (others.length) { progress(`! ${others.length} other live job(s) on the AGY ${pool} pool (${others.map((j) => j.id).join(', ')}) — they share one quota window`); proofNotes.push(`shared-pool=${pool}:${others.length}`); }
  }
  const budget = o.maxTokens != null ? o.maxTokens : (poolOf(o.model) === 'claude' ? CLAUDE_POOL_DEFAULT_BUDGET : 0);
  const task = prompt;
  if (o.preamble) prompt = preambleFor('agy', o.model, o.edit, cwd) + prompt;
  const bytes = Buffer.byteLength(prompt, 'utf8');
  if (bytes > AGY_ARGV_CAP) {
    err(`dispatch: prompt is ${Math.round(bytes / 1024)} KB — agy takes the prompt as ONE argv value (cap ~128 KB). Chunk it into several agy calls, or route this synthesis to codex (stdin, no cap).`);
    process.exit(2);
  }
  // agy ≥1.1 has no stdin prompt: the prompt must be --print's VALUE (one argv
  // element — no shell parses it here). --output-format stream-json gives live
  // step events plus the final `result` envelope with status/usage.
  const args = [`--print=${prompt}`, '--model', o.model, '--output-format', 'stream-json'];
  if (o.effort) args.push('--effort', o.effort);
  if (o.edit) args.push('--dangerously-skip-permissions');
  else args.push('--settings', AGY_READ_SETTINGS);
  progress(`▸ agy ${o.model}${o.effort ? ' @ ' + o.effort : ''}${o.edit ? ' · edit' : ' · no-edit'} · ${Math.round(bytes / 1024)} KB prompt${budget ? ` · budget ${nfmt(budget)} tok` : ''} · "${preview(task, 70)}"`);

  const { child, isTimedOut } = runChild(bin, args);
  let result = null, text = '', narr = '', lastStep = -1, lastToolIdx = -1;
  const segs = [];   // [step_index, text] of every agent_response delta
  let steps = 0, calls = 0, spent = 0, overBudget = false, quotaSeen = false, authSeen = false;
  const stopChild = () => {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 5000).unref();
  };
  const stderrLines = [];
  readline.createInterface({ input: child.stderr }).on('line', (l) => {
    if (!l.trim()) return;
    stderrLines.push(l);
    if (!o.quiet) err(`${el()} ⚠ ${preview(l, 200)}`);
    // The CLI asks for a login (the model list was still cached, or the login ran out): nobody
    // can answer a headless run, so stop instead of sitting out the timeout.
    if (!authSeen && /^\s*(Authentication required|Waiting for authentication)/i.test(l)) {
      authSeen = true;
      progress('✗ agy is waiting for a login — stopping the run (the person signs in with `agy` in a terminal)');
      stopChild();
    }
    // A 429 mid-run: stop at once instead of letting the CLI wind down.
    if (!quotaSeen && /RESOURCE_EXHAUSTED|Individual quota reached/i.test(l)) { quotaSeen = true; setTimeout(stopChild, 3000).unref(); }
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    line = line.trim(); if (!line.startsWith('{')) { if (line) stderrLines.push(line); return; }
    let ev; try { ev = JSON.parse(line); } catch { return; }
    if (ev.event === 'result') { result = ev.result; return; }
    if (ev.event !== 'step_update' || !ev.step_update) return;
    const s = ev.step_update;
    if (s.state === 'DONE' && s.usage && typeof s.usage.total_tokens === 'number') {
      calls++;
      spent += s.usage.total_tokens;
      if (budget && !overBudget && spent > budget) {
        overBudget = true;
        progress(`✗ budget: ${nfmt(spent)} tokens > ${nfmt(budget)} after ${calls} calls — stopping the run`);
        stopChild();
      }
    }
    if (s.step_type === 'agent_response') {
      // Narration: agy explains what it is doing between tool steps. Surface each
      // finished response step (the final answer is one too) as a 💬 line.
      if (s.text_delta) { text += s.text_delta; narr += s.text_delta; segs.push([s.step_index, s.text_delta]); }
      if (s.state === 'DONE' && narr.trim()) { progress(`💬 ${preview(narr, 200)}`); narr = ''; }
      return;
    }
    if (s.step_type === 'user_input') return;
    if (s.step_type === 'tool') {
      if (typeof s.step_index === 'number' && s.step_index > lastToolIdx) lastToolIdx = s.step_index;
      const name = s.tool_name || (s.tool_info && s.tool_info.name) || 'tool';
      const params = (s.tool_info && s.tool_info.parameters) || {};
      const arg = params.CommandLine || params.AbsolutePath || params.TargetFile || params.Query || params.SearchPath || params.Url || '';
      if (s.state === 'ACTIVE' && s.step_index !== lastStep) { lastStep = s.step_index; steps++; progress(`⚙ ${name}${arg ? ' ' + preview(arg, 100) : ''}`); }
      else if (s.state === 'ERROR') progress(`✗ ${name}: ${preview((s.tool_info && s.tool_info.error && s.tool_info.error.message) || 'error', 160)}`);
      return;
    }
    if (s.state === 'ACTIVE' && s.step_index !== lastStep) { lastStep = s.step_index; progress(`· ${s.step_type}`); }
  });
  child.on('error', (e) => { err(`dispatch: failed to launch agy: ${e.message}`); process.exit(127); });
  child.on('close', (code) => {
    const dur = ((Date.now() - start) / 1000).toFixed(1);
    const sc = { steps, calls };
    if (authSeen) finish({ answer: '', status: 'AUTH', tokens: spent || null, dur, ...sc, extra: 'hint=sign-in-with-agy', code: 1 });
    if (isTimedOut()) finish({ answer: text.trim(), status: 'TIMEOUT', tokens: spent || null, dur, ...sc, code: 124 });
    if (overBudget) finish({ answer: text.trim(), status: 'BUDGET', tokens: (result && result.usage && result.usage.total_tokens) || spent, usage: result && result.usage, dur, ...sc, extra: `budget=${nfmt(budget)} hint=narrow-the-task-or-raise-max-tokens`, code: 1 });
    if (!result) {
      const tail = stderrLines.slice(-5).join('\n');
      const quota = quotaSeen || QUOTA_RE.test(tail);
      err(`dispatch: agy produced no result envelope (exit ${code})${tail ? ':\n' + tail : ''}`);
      finish({ answer: text.trim(), status: quota ? 'QUOTA' : 'NO_RESULT', tokens: spent || null, dur, ...sc, extra: quota ? 'reroute=§5' : '', code: 1 });
    }
    const full = (result.response && result.response.trim()) || text.trim();
    const answer = finalReport(full, segs, lastToolIdx);
    if (answer !== full) saveNarration(full);
    const tokens = result.usage ? result.usage.total_tokens : null;
    const usage = result.usage;
    const denied = Array.isArray(result.denied_actions) ? result.denied_actions : [];
    const fr = result.finished_reason || '';
    if (result.status !== 'SUCCESS' || fr === 'error') {
      const blob = [answer, result.error, ...stderrLines].filter(Boolean).map(String).join('\n');
      const quota = QUOTA_RE.test(blob), busy = !quota && CAPACITY_RE.test(blob);
      finish({ answer, status: quota ? 'QUOTA' : busy ? 'CAPACITY' : result.status + (fr ? '/' + fr : ''), tokens, dur, ...sc, usage, extra: quota ? 'reroute=§5' : busy ? 'hint=other-model-or-retry' : '', code: 1 });
    }
    if (fr) {   // print_timeout / interrupted — partial output
      finish({ answer, status: `PARTIAL/${fr}`, tokens, dur, ...sc, usage, code: 1 });
    }
    if (denied.length) {
      const what = denied.map((d) => d.display_name || d.action).join(',');
      err(`dispatch: agy was DENIED ${denied.length} action(s) [${what}] — headless mode cannot prompt. Re-dispatch with --edit if the task needs commands/edits.`);
      finish({ answer, status: 'DENIED', tokens, dur, ...sc, usage, extra: `denied=${what}`, code: 3 });
    }
    if (!answer) finish({ answer: '', status: 'EMPTY', tokens, dur, ...sc, usage, code: 1 });
    finish({ answer, status: 'SUCCESS', tokens, dur, ...sc, usage, code: 0 });
  });
}

// ══════════════════════════════════════════════════════════ VIBE ══
if (which_ === 'vibe') {
  const bin = which('vibe');
  if (!bin) { err('dispatch: `vibe` CLI not found on PATH (run /multiclaude:setup)'); process.exit(127); }
  if (!jobFiles) proofNotes.push(`job=${runId}`);   // a standalone run can be graded too
  const { tier, family, publisher } = vibeFields;
  proofNotes.push(`tier=${tier}`, `family=${family}`);
  if (publisher) proofNotes.push(`publisher=${publisher}`);
  progress(`▸ vibe ${tier} (${o.model})${o.effort ? ' @ ' + o.effort : ''}${publisher ? ' · publisher=' + publisher : ''} · ${o.edit ? 'edit (unsandboxed)' : 'no-edit'} · "${preview(prompt, 70)}"`);
  if (o.preflight) {
    const { budget } = await vibeAccount();
    if (budget?.exhausted) {
      err('dispatch: Vibe monthly budget exhausted — every model shares it. Re-route per orchestrate §5.');
      finish({ answer: '', status: 'QUOTA', tokens: 0, dur: '0.0', extra: `preflight pool=vibe${budget.reset ? ' until=' + new Date(budget.reset).toISOString() : ''} reroute=§5`, code: 1 });
    }
  }
  const others = liveOnPool('vibe', runId);
  if (others.length) { progress(`! ${others.length} other live Vibe job(s) (${others.map((j) => j.id).join(', ')}) — they share one monthly budget`); proofNotes.push(`shared-pool=vibe:${others.length}`); }
  try {
    mkdirSync(path.dirname(JOBS_DIR), { recursive: true });
    vibeDir = mkdtempSync(path.join(path.dirname(JOBS_DIR), 'vibe-'));
  } catch (e) {
    finish({ answer: '', status: 'FAILED', tokens: null, dur: 0, infra: true, extra: `error="could not create Vibe export directory: ${e.code}"`, code: 1 });
  }
  // No fixed --time-limit: runChild extends a busy job. SIGTERM at the
  // actual deadline (or on cancel) still gives Vibe time to write export.json.
  const args = ['-p', '--output', 'streaming', '--output-dir', vibeDir, '--workdir', cwd, '--trust', '--model', o.model];
  if (o.effort) args.push('--thinking', o.effort);
  if (o.maxTokens > 0) args.push('--max-tokens', String(o.maxTokens));
  if (o.edit) args.push('--auto-approve');
  else args.push('--approval-policy', 'ask');
  if (o.preamble) prompt = preambleFor('vibe', o.model, o.edit, cwd) + prompt;
  const { child, isTimedOut } = runChild(bin, args, { stdin: prompt });
  const messages = [], errors = [];
  let effects = 0, refused = 0, startFailed = false;
  readline.createInterface({ input: child.stderr }).on('line', (l) => {
    if (!l.trim() || /^Reading API keys from the system keyring/.test(l)) return;
    if (!/Tool call denied:/.test(l)) { errors.push(l); if (errors.length > 5) errors.shift(); }
    if (!o.quiet) err(`${el()} ⚠ ${preview(l, 200)}`);
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let ev; try { ev = JSON.parse(line); } catch { return; }
    if (ev?.type === 'message' && ev.role === 'assistant' && ev.outcome?.type === 'committed' && Array.isArray(ev.content)) {
      const t = ev.content.filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
      messages.push(t);
      if (t) progress(`💬 ${preview(t, 200)}`);
    } else if (ev?.type === 'effect') {
      effects++;
      const d = ev.detail || {}, failed = ev.state?.status === 'failed';
      if (ev.state?.error?.code === 'tool_denied') refused++;
      const summary = d.display?.summary || d.input?.command || d.input?.filePath || '';
      progress(`${failed ? '✗' : '⚙'} ${d.toolName || 'tool'} ${preview(summary, 120)}${failed && ev.state.error?.message ? ' — ' + preview(ev.state.error.message, 120) : ''}`);
    }
  });
  child.on('error', (e) => { startFailed = true; errors.push(`could not start vibe: ${e.message}`); });
  child.on('close', (code) => {
    let result;
    try { result = JSON.parse(readFileSync(path.join(vibeDir, 'export.json'), 'utf8')); } catch { /* no export: never success */ }
    const { outcome, error, usage } = result || {};
    const warnings = Array.isArray(result?.warnings) ? result.warnings : [];
    const denied = Math.max(refused, warnings.filter((w) => /^Tool call denied:/.test(w.message)).length);
    const last = messages.at(-1) || '';
    if (messages.length > 1) saveNarration(messages.join('\n\n'));
    const answer = !o.edit && denied ? `${last}\n\n— Vibe refused ${denied} tool call(s) in read-only mode. Check what actually ran. —`.trim() : last;
    const common = { answer, usage, tokens: usage?.total_tokens ?? null, steps: result?.steps ?? effects, cost: +result?.cost_usd || 0, dur: ((Date.now() - start) / 1000).toFixed(1) };
    const end = (status, exit, note = '') => finish({ ...common, status, code: exit, infra: startFailed || outcome === 'config_error', extra: `denied=${denied}${note ? ' ' + note : ''}` });
    if (cancelled) end('CANCELLED', 130);
    if (isTimedOut() || outcome === 'deadline' || outcome === 'terminated') end('TIMEOUT', 124);
    if (outcome === 'token_limit') end('BUDGET', 1, 'hint=narrow-the-task-or-raise-max-tokens');
    if (outcome === 'finished' && code === 0 && !error && last) end('SUCCESS', 0);
    // app_server projects a billing refusal to usage_limit or passes the
    // harness code through. Never classify the task's text or a tool denial.
    const msg = [error?.code, error?.message, ...errors].filter(Boolean).join(' ') || (outcome === 'finished' ? 'missing final answer' : outcome || `no Vibe export (exit ${code})`);
    const detail = `error="${preview(msg, 300).replace(/"/g, "'")}"`;
    if (/usage_limit|(?:model|completion)_billing_denied/i.test(error?.code || msg)) end('QUOTA', 1, `reroute=§5 ${detail}`);
    if (/invalid_api_key|sign_in_expired|unauthori[sz]ed|auth_required|authentication required|not (?:logged|signed) in|sign in (?:to|with|again)|sign-in has expired|missing (?:api key|MISTRAL_API_KEY)|\b401\b/i.test(msg)) {
      err(`dispatch: ${vibeDownText}`);
      end('AUTH', 1, `hint=vibe--setup ${detail}`);
    }
    if (outcome === 'usage_error') {
      err(`dispatch: ${error?.message || msg} — re-run probe.mjs`);
      end('FAILED', 2, `hint=re-probe ${detail}`);
    }
    if (QUOTA_RE.test(msg)) end('QUOTA', 1, `reroute=§5 ${detail}`);
    if (CAPACITY_RE.test(msg)) end('CAPACITY', 1, `hint=other-model-or-retry ${detail}`);
    end('FAILED', 1, detail);
  });
}

// ═════════════════════════════════════════════════════════ CODEX ══
if (which_ === 'codex') {
  const bin = which('codex');
  if (!bin) { err('dispatch: `codex` CLI not found on PATH (run /multiclaude:setup)'); process.exit(127); }
  const cat = codexCatalog();
  if (cat.ok && !isCodexModel(cat, o.model)) {
    err(`dispatch: unknown codex model '${o.model}'. Catalog: ${cat.models.filter((m) => m.visible).map((m) => m.slug).join(', ')}`);
    process.exit(2);
  }
  if (!cat.ok) progress('! no Codex catalog yet — skipping model validation');
  const sandbox = o.sandbox || 'workspace-write';
  // ── preflight: is the Codex plan already shut? A refused run fails in ~2 s with
  // "You've hit your usage limit … try again at …", and the CLI logs it to its
  // session files (lib/wallets.mjs codexUsage → blocked). Refuse here instead.
  if (o.preflight) {
    let cw = null, cs = null;
    try { cw = await codexWallet({ maxAgeMs: 45_000 }); cs = codexState(cw); } catch { /* no data: let the run decide */ }
    if (cs && cs.out) {
      const when = cs.until ? ` until ${new Date(cs.until).toISOString().replace('T', ' ').slice(0, 16)} UTC` : '';
      err(`dispatch: Codex is out of quota (${cs.why}${when}) — not starting. Re-route per orchestrate §5 (AGY), or retry after the reset.`);
      finish({ answer: '', status: 'QUOTA', tokens: 0, dur: '0.0', extra: `preflight pool=codex${cs.until ? ` until=${new Date(cs.until).toISOString()}` : ''} reroute=§5`, code: 1 });
    }
    if (cw && cw.ok && !hasCredits(cw.credits)) {
      const noRoom = checkRoom('codex', (cw.windows || []).filter((w) => w.label !== 'wk' && !(w.minutes >= 10000)));
      if (noRoom) {
        const { pct, running, need } = noRoom;
        const jobs = running === 1 ? '1 running job still needs' : `${running} running jobs still need`;
        err(`dispatch: Codex is ${Math.round(pct)}% used and ${jobs} about ${Math.round(need)}% — no room for another. Not starting. Re-route per orchestrate §5 (AGY), or wait for a running job to finish.`);
        finish({ answer: '', status: 'QUOTA', tokens: 0, dur: '0.0', extra: `preflight pool=codex room=no used=${Math.round(pct)} running=${running} reroute=§5`, code: 1 });
      }
    }
  }
  {
    const others = liveOnPool('codex', runId);
    if (others.length) { progress(`! ${others.length} other live Codex job(s) (${others.map((j) => j.id).join(', ')}) — they share one quota window`); proofNotes.push(`shared-pool=codex:${others.length}`); }
  }
  const task = prompt;
  if (o.preamble) prompt = preambleFor('codex', o.model, true) + prompt;
  // Prompt rides stdin (`-`), so there is no argv cap and no shell quoting.
  const args = ['exec', '--json', '-m', o.model, '--sandbox', sandbox, '--skip-git-repo-check', '-C', cwd];
  if (o.effort) args.push('-c', `model_reasoning_effort="${o.effort}"`);
  args.push('-');
  progress(`▸ codex ${o.model}${o.effort ? ' @ ' + o.effort : ''} · ${sandbox} · "${preview(task, 70)}"`);

  const { child, isTimedOut } = runChild(bin, args, { stdin: prompt });
  const answers = [];
  let usage = null, failed = null, steps = 0;
  const stderrLines = [];
  readline.createInterface({ input: child.stderr }).on('line', (l) => {
    if (/Reading additional input from stdin/.test(l)) return;
    if (l.trim()) { stderrLines.push(l); if (!o.quiet) err(`${el()} ⚠ ${preview(l, 200)}`); }
  });
  const describe = (it) => {
    if (!it || typeof it !== 'object') return null;
    switch (it.type) {
      case 'agent_message': return null;
      case 'reasoning': return `▸ ${preview(it.text || it.summary || 'thinking…', 120)}`;
      case 'command_execution': return `$ ${preview(it.command || it.cmd || '', 120)}${it.exit_code != null ? `  (exit ${it.exit_code})` : ''}`;
      case 'file_change': case 'patch': { const l = (it.changes || it.files || []).map((c) => c.path || c.file || c).filter(Boolean); return `± ${l.length ? l.join(', ') : 'files changed'}`; }
      case 'mcp_tool_call': return `⚙ ${[it.server, it.tool || it.name].filter(Boolean).join('.') || 'tool call'}`;
      case 'web_search': return `⌕ web: ${preview(it.query || '', 80)}`;
      case 'todo_list': return null;
      default: return `· ${it.type}`;
    }
  };
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    line = line.trim(); if (!line.startsWith('{')) return;
    let ev; try { ev = JSON.parse(line); } catch { return; }
    switch (ev.type) {
      case 'turn.completed': if (ev.usage) usage = ev.usage; return;
      case 'turn.failed': failed = ev.error || ev; progress(`✗ turn failed: ${preview(JSON.stringify(ev.error || ev), 200)}`); return;
      case 'error': failed = ev; progress(`✗ error: ${preview(ev.message || JSON.stringify(ev), 200)}`); return;
      case 'item.completed': {
        const it = ev.item;
        if (it && it.type === 'agent_message' && typeof it.text === 'string') answers.push(it.text);
        else { const d = describe(it); if (d) { progress(d); if (it && /^(command_execution|file_change|patch|mcp_tool_call|web_search)$/.test(it.type)) steps++; } }
        return;
      }
      default: return;
    }
  });
  child.on('error', (e) => { err(`dispatch: failed to launch codex: ${e.message}`); process.exit(127); });
  child.on('close', (code) => {
    const dur = ((Date.now() - start) / 1000).toFixed(1);
    const answer = answers.join('\n\n').trim();
    const u = usage || {};
    const tokens = u.total_tokens != null ? u.total_tokens : (u.input_tokens != null || u.output_tokens != null ? (u.input_tokens || 0) + (u.output_tokens || 0) : null);
    const common = { tokens, dur, steps, usage };
    // Known failure classes get their own status so the orchestrator can act:
    // QUOTA → re-route (§5); TOO_COMPLEX → split the task; others carry the
    // CLI's own last error line instead of a bare exit code.
    const classify = (msg) => QUOTA_RE.test(msg) ? { status: 'QUOTA', hint: 'reroute=§5' }
      : CAPACITY_RE.test(msg) ? { status: 'CAPACITY', hint: 'hint=other-model-or-retry' }
      : /complexity limit/i.test(msg) ? { status: 'TOO_COMPLEX', hint: 'hint=split-the-task' }
      : /failed to find expected lines|apply_patch|patch (?:failed|rejected)/i.test(msg) ? { status: 'PATCH_FAILED', hint: 'hint=re-read-then-retry' }
      : null;
    if (isTimedOut()) finish({ answer, status: 'TIMEOUT', ...common, code: 124 });
    if (failed) {
      const msg = preview((failed && (failed.message || failed.error && failed.error.message)) || JSON.stringify(failed), 300);
      const c = classify(msg);
      finish({ answer, status: c ? c.status : 'FAILED', ...common, extra: `${c ? c.hint + ' ' : ''}error="${msg.replace(/"/g, "'")}"`, code: 1 });
    }
    const lastErr = preview(stderrLines.filter((l) => /error|fail|limit|denied|EPERM/i.test(l)).slice(-1)[0] || stderrLines.slice(-1)[0] || '', 240);
    if (!answer) {
      const tail = stderrLines.slice(-5).join('\n');
      err(`dispatch: codex produced no agent message (exit ${code})${tail ? ':\n' + tail : ''}`);
      const c = classify(tail);
      finish({ answer: '', status: c ? c.status : 'EMPTY', ...common, extra: `${c ? c.hint + ' ' : ''}${lastErr ? `error="${lastErr.replace(/"/g, "'")}"` : ''}`.trim(), code: 1 });
    }
    if (code === 0 || code == null) {
      const last = answers.length > 1 ? answers[answers.length - 1].trim() : '';
      const report = last.length >= 200 ? last : answers.length > 1 ? trimNarration(answer) : answer;
      if (report !== answer) saveNarration(answer);
      finish({ answer: report, status: 'SUCCESS', ...common, code: 0 });
    }
    const c = classify(stderrLines.slice(-20).join('\n') + '\n' + answer.slice(-2000));
    finish({ answer, status: c ? c.status : `EXIT_${code}`, ...common, extra: `${c ? c.hint + ' ' : ''}${lastErr ? `error="${lastErr.replace(/"/g, "'")}"` : ''}`.trim(), code: 1 });
  });
}

// ═══════════════════════════════════════════════════════════ PI ══
const TIER_LABEL = { bwrap: 'sandboxed shell (bwrap)', custom: 'shell in your sandbox command', guard: 'guarded shell — weaker: no OS sandbox' };
// A TRIAL delegate: a self-hosted model through the pi harness. pi exits 0 on a
// failed model call (stopReason "error" + errorMessage in the JSON stream), so
// the stream decides, never $?.
if (which_ === 'pi') {
  // How pi is started is the user's (lib/piconfig.mjs, <config>/multiclaude/pi.json): a wrapper or a
  // sandbox command in front of it, extra arguments, extensions left out. Plain `pi` by default.
  const piCfg = piConfig();
  const head = piCfg.command[0];
  const bin = /[\\/]/.test(head) ? (existsSync(head) ? head : null) : which(head);
  if (!bin) { err(`dispatch: \`${head}\` not found on PATH${head === 'pi' ? '' : ` (the pi command in ${piCfg.file})`}`); process.exit(127); }
  const rows = piModels();
  const row = findPiModel(rows, o.model);
  if (row === false) {
    err(`dispatch: unknown pi model '${o.model}'. Known ids (pi --list-models):\n  ${rows.map((r) => `${r.provider}/${r.id}`).join('\n  ')}`);
    process.exit(2);
  }
  if (row === null) progress('! could not read `pi --list-models` — skipping model validation');
  const full = row ? `${row.provider}/${row.id}` : o.model;
  if (row) o.model = row.id;
  // A model that takes its effort per run gets `--thinking`: the level asked for, else medium — never
  // pi's own default, which is the user's interactive setting. An id that carries its effort gets none.
  let thinking = null;
  if (row ? piTakesEffort(row) : !!o.effort) thinking = piThinking(o.effort || 'medium');
  else if (o.effort) progress(`! --effort is ignored for ${o.model} — its effort is part of the model id (pick the band's variant)`);
  o.effort = thinking;
  jobWrite({ model: o.model, effort: o.effort });
  // No step cap by default: like Codex and AGY a pi run is bounded by its time limit, and the orchestrator,
  // woken at 80% of it, extends a run that is getting somewhere. The loop checks below stay — they catch a
  // run going in circles, which more time would not help.
  const maxSteps = o.maxSteps || 0;
  const every = o.checkpoint != null ? o.checkpoint : 8;
  const budget = o.maxTokens || 0;
  const shell = !!o.tier || (o.edit && !o.noShell);
  // On Windows pi has a PowerShell tool beside bash (Git Bash); a shell run gets both.
  // pi.json `tools`: extension tools the user lets every runner run use (a web search, say).
  const tools = `read,grep,find,ls${o.edit ? ',edit,write' : ''}${shell ? (process.platform === 'win32' ? ',bash,powershell' : ',bash') : ''}${piCfg.tools.length ? ',' + piCfg.tools.join(',') : ''}`;
  const task = prompt;
  const rules = piRules({ edit: o.edit, shell, shadow: !!o.shadowOf, sandbox: o.tier || false, extraTools: piCfg.tools });
  piRulesId = rulesHash(rules);
  if (o.preamble) prompt = preambleFor('pi', o.model, o.edit, viewCwd || cwd, rules) + prompt;
  // A shadow keeps its pi session (<cache>/multiclaude/pi-sessions/<run>, removed when the run ends): when its
  // time limit or the judge stops it before its final report, salvage() below resumes that session with no
  // tools and asks for the report. Not under the user's own sandbox command, which may not let pi write there.
  let sessionDir = null;
  if (o.shadowOf && o.tier !== 'custom') {
    const root = path.join(path.dirname(JOBS_DIR), 'pi-sessions');
    try {
      mkdirSync(root, { recursive: true, mode: 0o700 });
      for (const d of readdirSync(root)) {   // what a killed runner left behind
        const p = path.join(root, d);
        try { if (Date.now() - statSync(p).mtimeMs > 3 * 3600_000) rmSync(p, { recursive: true, force: true }); } catch { /* gone */ }
      }
      sessionDir = path.join(root, runId);
      mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
      piSessionDir = sessionDir;
    } catch { sessionDir = null; }
  }
  // Extensions stay loaded (the provider is one) except the excluded ones below; --tools keeps the delegate to
  // the core tools plus the user's pi.json `tools` — no subagents — and --no-session leaves no history.
  const args = ['-p', '--mode', 'json', ...(sessionDir ? ['--session-dir', sessionDir] : ['--no-session']), '--model', full, '--tools', tools];
  if (thinking) args.push('--thinking', thinking);
  // The user's extra arguments, then the extensions they leave out of a runner run (pi.json `exclude`,
  // MULTICLAUDE_PI_EXCLUDE; none by default — lib/models.mjs piExtensionArgs).
  args.push(...piCfg.args);
  const ext = piExtensionArgs(piCfg.exclude);
  args.push(...ext.args);
  // A shadow's shell, in every tier, runs behind the guard extension (scripts/pi-guard.ts): each command
  // gets the environment allowlist, edit / write stay in the worktree, and under the guard tier — no OS
  // sandbox — commands that log in, deploy, push or write outside are refused.
  const guardExt = path.join(HERE, 'pi-guard.ts');
  let guardEnvVar = null;
  if (o.tier) {
    args.push('-e', guardExt);
    const envNames = String(process.env.MULTICLAUDE_SANDBOX_ENV || '').split(',').map((x) => x.trim()).filter(Boolean);
    guardEnvVar = JSON.stringify({ writable: viewRoot ? [viewRoot] : [], commands: o.tier === 'guard', env: envNames });
    jobWrite({ sandbox: o.tier });
  }
  if (ext.reason) progress(`! keeps every pi extension — ${ext.reason}`);
  jobWrite({ piExcluded: ext.dropped.length ? ext.dropped : undefined });
  progress(`▸ pi ${full}${thinking ? ' @ ' + thinking : ''}${o.shadowOf ? ` · shadow of ${o.shadowOf}` : ''}${o.edit ? ' · edit' : ' · no-edit'}${o.tier ? ` · ${TIER_LABEL[o.tier]}` : ''}${ext.dropped.length ? ` · without ${ext.dropped.join(', ')}` : ''} · rules ${piRulesId} · tools ${tools} · ${maxSteps ? `max ${maxSteps} steps` : 'no step cap'} · checkpoint every ${every || '—'} · "${preview(task, 70)}"`);

  // One model server for every chat: take a machine-wide pi slot first (lib/pislots.mjs; a job of its
  // own goes before a shadow). The wait is not part of the time limit or of the run's duration.
  const cancelFile = jobFiles ? path.join(JOBS_DIR, `${jobFiles.id}.cancel`) : null;
  const slot = await acquireSlot({
    job: jobFiles ? jobFiles.id : `p${process.pid}`, shadow: !!o.shadowOf,
    onWait: ({ running, ahead, limit }) => progress(`⏳ waiting for a pi slot — ${running}/${limit} running${ahead ? `, ${ahead} ahead` : ''} (limit: /multiclaude:shadow slots N)`),
    cancelled: () => cancelled || (cancelFile && existsSync(cancelFile) && (cancelRun('request'), true)),
  });
  if (!slot) {
    if (cancelled) await new Promise(() => {});   // cancelRun is finishing the run
    finish({ answer: '', status: 'CAPACITY', tokens: 0, dur: '0.0', extra: 'hint=other-model-or-retry error="no free pi slot after 30 min"', code: 1 });
  }
  if (slot.waited > 5000) { progress(`⏳ got a pi slot after ${Math.round(slot.waited / 1000)}s`); jobWrite({ waited: Math.round(slot.waited / 1000) }); }
  const runStart = Date.now();
  // Writable in the sandbox: the shadow's worktree and its git dir (index, HEAD of the worktree). The
  // repository's own .git stays read-only, so nothing there — refs, objects, config — can change.
  let box = null;
  if (o.tier === 'bwrap') {
    const writable = [], mounts = [];
    if (sessionDir) writable.push(sessionDir);
    if (worktreePath && masked) {
      // The worktree over the real checkout's path; its `.git` file pointed at a copy of the repository's
      // git dir under the private /tmp (the real one sits inside the hidden checkout): read-only, except
      // the worktree's own admin dir (its index and HEAD). git status / diff / log work; nothing in the
      // repository — refs, objects, config — can change.
      mounts.push({ src: worktreePath, dst: viewRoot, rw: o.edit });
      const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir'], worktreePath).stdout.trim();
      const admin = git(['rev-parse', '--absolute-git-dir'], worktreePath).stdout.trim();
      if (common && admin) {
        const name = path.basename(admin), inner = '/tmp/.mc-git';
        gitFile = path.join(path.dirname(worktreePath), `${runId}.gitfile`);
        try { writeFileSync(gitFile, `gitdir: ${inner}/worktrees/${name}\n`); } catch { gitFile = null; }
        if (gitFile) mounts.push({ src: gitFile, dst: path.join(viewRoot, '.git') }, { src: common, dst: inner }, { src: admin, dst: `${inner}/worktrees/${name}`, rw: true });
      }
      // The real checkout's dependency dirs (ignored, so not in the worktree) — read-only: a test run
      // finds its .venv / node_modules as the real agent does, and cannot change them.
      const deps = [];
      for (const dir of new Set([viewRoot, viewCwd])) {
        for (const d of ['.venv', 'venv', 'node_modules']) {
          const real = path.join(dir, d), mine = path.join(worktreePath, path.relative(viewRoot, real));
          try {
            if (!statSync(real).isDirectory() || existsSync(mine)) continue;
            mkdirSync(mine, { recursive: true });   // the mount point (an empty, ignored dir: in no patch)
            mounts.push({ src: real, dst: real }); deps.push(path.relative(viewRoot, real) || d);
          } catch { /* not there */ }
        }
      }
      box = { cwd: viewCwd, mounts };
      progress(`▸ sandbox: the shadow worktree (${shadowBase === 'snapshot' ? "the real agent's working tree" : 'the last commit'}) at ${viewRoot}${o.edit ? '' : ', read-only'}${deps.length ? ` · ${deps.join(', ')} read-only` : ''}`);
      jobWrite({ masked: true, base: shadowBase });
    } else if (worktreePath) {
      writable.push(worktreePath);
      const gd = git(['rev-parse', '--absolute-git-dir'], worktreePath);
      if (gd.status === 0 && gd.stdout.trim()) writable.push(gd.stdout.trim());
    }
    // The scratchpad files the task names (lib/sandbox.mjs scratchPaths), read-only and as they were when
    // the real agent got the task (`--as-of`, else this run's start): copies (freezeScratch) bound at the
    // real paths, so what the real agent wrote there since — its results — stays out of the shadow.
    const scratch = scratchPaths(task);
    let frozen = [];
    if (scratch.length) {
      const asOf = o.asOf || start;
      const root = path.join(path.dirname(JOBS_DIR), 'shadow-scratch');
      try {
        mkdirSync(root, { recursive: true, mode: 0o700 });
        for (const d of readdirSync(root)) {   // what a killed runner left behind
          const p = path.join(root, d);
          try { if (Date.now() - statSync(p).mtimeMs > 3 * 3600_000) rmSync(p, { recursive: true, force: true }); } catch { /* gone */ }
        }
        scratchCopy = path.join(root, runId);
        const fz = freezeScratch(scratch, { asOf, dest: scratchCopy });
        frozen = fz.mounts;
        progress(`▸ scratchpad bound read-only as of ${new Date(asOf).toISOString().slice(11, 19)} UTC: ${fz.copied} file${fz.copied === 1 ? '' : 's'}${fz.skipped ? `, ${fz.skipped} newer or unreadable left out` : ''}`);
        jobWrite({ scratch, scratchAsOf: asOf, scratchCopied: fz.copied, scratchSkipped: fz.skipped });
      } catch (e) { err(`dispatch: scratchpad copy failed — ${e.message}; not bound`); }
    }
    box = { ...(box || {}), bin: sandboxReady(), writable, readable: [path.dirname(guardExt)], mounts: [...((box && box.mounts) || []), ...frozen] };
  }
  // The judge of a shadow's time (lib/shadow.mjs; shadow.mjs judge runs it on AGY, Claude as fallback).
  const judge = o.shadowOf && jobFiles && judgeOn() ? (w) => askJudge(w, { task, state: () => ({ steps, calls, spent, touched, trace, seen, texts, modelErrs, modelStreak, lastModelErr }) }) : null;
  const { child, isTimedOut } = runChild(bin, [...piCfg.command.slice(1), ...args], { stdin: prompt, box, scrub: !!o.tier, extraEnv: guardEnvVar ? { MC_GUARD: guardEnvVar } : null, judge, outputIsWork: false });
  const texts = [];          // assistant text per model call, in order
  // `weighed` is what --max-tokens holds pi to: every call sends the whole context again, and the
  // cached part of it costs about a tenth of fresh input — counted in full, a read-heavy task that is
  // making progress hits the cap after ~10 calls (seen on the shadows: 75 % of the count was cache).
  let weighed = 0;
  let steps = 0, calls = 0, spent = 0, cost = 0, errStreak = 0, loop = null, apiError = null, stopReason = null, aborted = false, outside = null;
  // Failed model calls (pi retries them itself): all of them, the ones in a row, the last error, when the
  // last call came back. A streak that goes on (MODEL_ERR_MAX, or 2 with no answer for MODEL_ERR_MS) is a
  // model server in trouble — the run stops as CAPACITY instead of waiting out its time limit (seen: four
  // 300 s request timeouts in a row, each retry kept the run "working" and the judge extended it).
  let modelErrs = 0, modelStreak = 0, lastModelErr = null, modelStop = null, lastGoodAt = runStart;
  const usage = { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0 };
  // Every model call and tool step with its timing: kept in the shadow record (time to first token = the
  // first streamed piece after the request went out).
  const trace = pairId ? (piTrace = []) : null;
  let callAt = Date.now(), firstAt = null;
  const open = new Map();    // toolCallId → its trace entry
  const seen = new Map();    // tool name + args → count of calls in a row with the same result
  const asked = new Map();   // toolCallId → that key, until the result is in
  const lastResult = new Map();   // key → hash of its last result
  const touched = new Set(); // files edited / written
  const stopChild = () => {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 5000).unref();
  };
  const trip = (why) => { if (loop) return; loop = why; progress(`✗ loop guard: ${why} — stopping the run`); stopChild(); };
  const argOf = (a) => (a && (a.path || a.file_path || a.pattern || a.command || a.query)) || '';
  const stderrLines = [];
  readline.createInterface({ input: child.stderr }).on('line', (l) => {
    if (!l.trim()) return;
    stderrLines.push(l);
    if (!o.quiet) err(`${el()} ⚠ ${preview(l, 200)}`);
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    line = line.trim(); if (!line.startsWith('{')) { if (line) stderrLines.push(line); return; }
    let ev; try { ev = JSON.parse(line); } catch { return; }
    switch (ev.type) {
      case 'turn_start': callAt = Date.now(); firstAt = null; return;
      case 'message_update': {
        if (firstAt == null) firstAt = Date.now();
        const e = ev.assistantMessageEvent;
        if (!e || e.type !== 'error') lastStepAt = Date.now();   // streamed text / thinking is work
        return;
      }
      case 'auto_retry_start':
        progress(`↪ pi retries the model call (${ev.attempt ?? '?'}/${ev.maxAttempts ?? '?'})${ev.delayMs ? ` in ${Math.round(ev.delayMs / 1000)}s` : ''}`);
        return;
      case 'tool_execution_start': {
        steps++;
        const a = ev.args || {};
        if (trace) { const t = { k: 'tool', tool: ev.toolName, args: a, at: Date.now() }; trace.push(t); if (ev.toolCallId) open.set(ev.toolCallId, t); }
        progress(`⚙ ${ev.toolName}${argOf(a) ? ' ' + preview(argOf(a), 100) : ''}`);
        if (/^(edit|write)$/.test(ev.toolName) && argOf(a)) touched.add(argOf(a));
        // A shadow may write only inside its throwaway worktree. Without a shell tier pi runs with no
        // guard, so a write that targets another place cannot be undone from here: stop the run and say
        // which file. In a tier the guard extension (pi-guard.ts) refuses it before it runs — this event
        // comes first — and allows the temp dir, as for the shell: pi gets the refusal and goes on.
        if (o.shadowOf && worktreePath && /^(edit|write)$/.test(ev.toolName) && (a.path || a.file_path)) {
          const target = path.resolve(viewCwd, String(a.path || a.file_path));
          if (target !== viewRoot && !target.startsWith(viewRoot + path.sep)) {
            if (!o.tier) { outside = target; trip(`a write outside the shadow worktree — ${target}`); return; }
            if (!writableAt(target, viewCwd, [os.tmpdir()])) progress(`! ${ev.toolName} ${target} — outside the worktree, refused by the guard`);
          }
        }
        const key = `${ev.toolName} ${JSON.stringify(a)}`;
        const n = (seen.get(key) || 0) + 1; seen.set(key, n);
        asked.set(ev.toolCallId ?? '', key);
        if (n >= 3) trip(`same call ${n}× — ${ev.toolName} ${preview(argOf(a) || JSON.stringify(a), 80)}`);
        else if (maxSteps && steps > maxSteps) trip(`${steps} tool steps > --max-steps ${maxSteps}`);
        else if (every && steps % every === 0) {
          const last = texts.filter(Boolean).slice(-1)[0];
          progress(`⏸ checkpoint: ${steps} steps · ${calls} calls · ${nfmt(spent)} tokens · ${touched.size} file(s) edited${touched.size ? ' (' + [...touched].slice(-4).join(', ') + ')' : ''}${last ? ' · last said: ' + preview(last, 120) : ''}`);
        }
        return;
      }
      case 'tool_execution_end': {
        lastStepAt = Date.now();
        const t = ev.result && Array.isArray(ev.result.content) ? ev.result.content.map((c) => c.text || '').join(' ') : '';
        // The same call with another result is a fresh look, not a loop: a file edited meanwhile, the tests after a fix.
        const key = asked.get(ev.toolCallId ?? '');
        if (key != null) {
          asked.delete(ev.toolCallId ?? '');
          const sum = createHash('sha1').update(`${ev.isError ? 'E' : 'O'}${t}`).digest('hex');
          if (lastResult.has(key) && lastResult.get(key) !== sum) seen.set(key, 1);
          lastResult.set(key, sum);
        }
        const tr = open.get(ev.toolCallId);
        if (tr) { open.delete(ev.toolCallId); tr.ms = ev.durationMs ?? Date.now() - tr.at; tr.error = !!ev.isError; tr.result = t.slice(0, 2000); }
        if (ev.isError) {
          errStreak++;
          progress(`✗ ${ev.toolName}: ${preview(t || 'error', 160)}`);
          if (errStreak >= 4) trip(`${errStreak} tool errors in a row`);
        } else errStreak = 0;
        return;
      }
      case 'message_end': {
        const m = ev.message;
        if (!m || m.role !== 'assistant') return;
        if (m.stopReason === 'error') {
          apiError = m.errorMessage || 'model call failed';
          modelErrs++; modelStreak++; lastModelErr = apiError;
          if (trace) trace.push({ k: 'call', ttft: null, ms: Date.now() - callAt, in: null, out: null, think: null, cached: null, stop: 'error', text: preview(apiError, 300) });
          progress(`✗ model error${modelStreak > 1 ? ` (${modelStreak} in a row)` : ''}: ${preview(apiError, 200)}`);
          const quiet = Date.now() - lastGoodAt;
          if (!modelStop && !loop && (modelStreak >= MODEL_ERR_MAX || (modelStreak >= 2 && quiet >= MODEL_ERR_MS))) {
            modelStop = apiError;
            progress(`✗ model calls keep failing — ${modelStreak} in a row, no answer for ${Math.round(quiet / 1000)}s — stopping the run`);
            stopChild();
          }
          return;
        }
        // A call that came back: the errors before it were retried away.
        modelStreak = 0; lastGoodAt = Date.now(); lastStepAt = Date.now(); apiError = null;
        calls++;
        stopReason = m.stopReason || stopReason;
        const u = m.usage || {};
        usage.input_tokens += u.input || 0; usage.output_tokens += u.output || 0;
        usage.thinking_tokens += u.reasoning || 0; usage.cache_read_tokens += u.cacheRead || 0;
        spent += u.totalTokens || (u.input || 0) + (u.output || 0);
        weighed += u.input != null || u.output != null
          ? (u.input || 0) + (u.output || 0) + (u.cacheWrite || 0) + (u.cacheRead || 0) / 10
          : (u.totalTokens || 0);
        cost += (u.cost && +u.cost.total) || 0;
        const t = (Array.isArray(m.content) ? m.content : []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
        if (trace) trace.push({ k: 'call', ttft: firstAt != null ? firstAt - callAt : null, ms: m.durationMs ?? Date.now() - callAt, in: u.input ?? null, out: u.output ?? null, think: u.reasoning ?? null, cached: u.cacheRead ?? null, stop: m.stopReason || null, text: t });
        const prev = texts.filter(Boolean).slice(-1)[0];
        texts.push(t);
        if (t) progress(`💬 ${preview(t, 200)}`);
        if (t && t.length > 40 && t === prev && m.stopReason === 'toolUse') trip('the same reply twice');
        if (budget && weighed > budget) trip(`${nfmt(Math.round(weighed))} tokens (cached input counted at 1/10) > --max-tokens ${nfmt(budget)}`);
        return;
      }
      case 'agent_settled': aborted = !!ev.aborted; return;
      default: return;
    }
  });
  // ── salvage (shadows): a run stopped by its time limit or by the judge never wrote its final report — the
  // answer a review reads would be whatever the model last said mid-task (seen: 10 of 20 failed shadows
  // ended so, at the 40-min ceiling, still working). Resume its saved session once, with no tools, and ask
  // for the report. Not after model errors (the server is the trouble) or a run that made no call.
  const WRAP_UP = 'Time is up: no more tool calls are possible. Write your final report now, from what you have already found: what you checked, what you found, and what you could not finish. Do not claim anything you did not see.';
  const salvage = (why) => new Promise((resolve) => {
    let file = null;
    try { file = sessionDir ? readdirSync(sessionDir).filter((f) => f.endsWith('.jsonl')).sort().pop() : null; } catch { /* none */ }
    if (!file || !calls || modelStreak >= 2) { resolve(null); return; }
    const sargs = ['-p', '--mode', 'json', '--session', path.join(sessionDir, file), '--no-tools', '--model', full];
    if (thinking) sargs.push('--thinking', thinking);
    sargs.push(...piCfg.args, ...ext.args);
    progress(`↪ ${why}: asking pi for its final report — no tools, ≤ ${SALVAGE_SEC}s`);
    const t0 = Date.now();
    let ch;
    try {
      const { cmd, argv, env } = childLaunch(bin, [...piCfg.command.slice(1), ...sargs], { box, scrub: !!o.tier });
      ch = spawn(cmd, argv, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch { resolve(null); return; }
    let text = '', partial = '', done = false;
    const stop = () => {
      try { ch.kill('SIGTERM'); } catch { /* gone */ }
      setTimeout(() => { try { ch.kill('SIGKILL'); } catch { /* gone */ } }, 3000).unref();
    };
    const kill = setTimeout(() => { progress(`! the final report took over ${SALVAGE_SEC}s — keeping what it wrote`); stop(); }, SALVAGE_SEC * 1000);
    // runChild's watch on the cancel file ended with the run: a cancel request now stops the report.
    const watch = setInterval(() => {
      if (cancelFile && existsSync(cancelFile)) { try { unlinkSync(cancelFile); } catch { /* ignore */ } cancelRun('request'); }
    }, 2000);
    const end = () => {
      if (done) return;
      done = true; clearTimeout(kill); clearInterval(watch); salvaging = null;
      const secs = Math.round((Date.now() - t0) / 1000);
      resolve(text ? { text, full: true, secs } : partial.trim() ? { text: partial.trim(), full: false, secs } : null);
    };
    salvaging = { abort: (w) => { progress(`✗ cancelled (${w}) — the final report stops too`); stop(); } };
    liveChild = ch;
    readline.createInterface({ input: ch.stdout }).on('line', (line) => {
      let ev; try { ev = JSON.parse(line.trim()); } catch { return; }
      if (ev.type === 'message_update') {
        const e = ev.assistantMessageEvent;
        if (e && e.type === 'text_delta' && e.delta) partial += e.delta;
        return;
      }
      if (ev.type !== 'message_end' || !ev.message || ev.message.role !== 'assistant' || ev.message.stopReason === 'error') return;
      const m = ev.message, u = m.usage || {};
      usage.input_tokens += u.input || 0; usage.output_tokens += u.output || 0;
      usage.thinking_tokens += u.reasoning || 0; usage.cache_read_tokens += u.cacheRead || 0;
      spent += u.totalTokens || (u.input || 0) + (u.output || 0);
      cost += (u.cost && +u.cost.total) || 0;
      const t = (Array.isArray(m.content) ? m.content : []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
      if (t) text = t;
      partial = '';
    });
    ch.stdin.on('error', () => { /* it ended early */ });
    ch.stdin.end(WRAP_UP);
    ch.on('error', end);
    ch.on('close', end);
  });
  // The salvaged report as the run's answer, marked as written afterwards; none → the narration, as before.
  const withReport = (r, after, narration) => {
    if (!r) return narration;
    salvagedAs = r.full ? 'yes' : 'partial';
    proofNotes.push(`salvaged=${salvagedAs}`, `salvage=${r.secs}s`);
    jobWrite({ salvaged: salvagedAs });
    progress(`↪ final report ${r.full ? 'written' : 'cut off — keeping the part streamed'} (${r.secs}s)`);
    return `[final report written after ${after}, with no tools${r.full ? '' : ' — cut off before its end'}]\n\n${r.text}`;
  };
  child.on('error', (e) => { err(`dispatch: failed to launch pi: ${e.message}`); process.exit(127); });
  child.on('close', async (code) => {
    const dur = ((Date.now() - runStart) / 1000).toFixed(1);
    const sc = { steps, calls, usage, cost, tokens: spent || (calls ? 0 : null), dur };
    const scNow = () => ({ ...sc, usage, cost, tokens: spent || (calls ? 0 : null) });
    const lastText = [...texts].reverse().find(Boolean) || '';
    const narration = texts.filter(Boolean).join('\n\n');
    if (lastText !== narration) saveNarration(narration);
    const loopNote = `loop="${String(loop || '').replace(/"/g, "'")}" hint=narrow-the-task-or-reroute`;
    if (outside) finish({ answer: `The shadow run was stopped: it called a write tool on a file outside its worktree.\n${outside}\nThat file may have been changed — check it (git diff / git status there).\n\n${narration}`, status: 'OUTSIDE', ...sc, extra: `outside="${outside.replace(/"/g, "'")}"`, code: 1 });
    if (loop) finish({ answer: narration, status: 'LOOP', ...sc, extra: loopNote, code: 1 });
    if (modelStop) {
      const quota = QUOTA_RE.test(modelStop);
      finish({ answer: narration, status: quota ? 'QUOTA' : 'CAPACITY', ...sc, extra: `${quota ? 'reroute=§5' : 'hint=other-model-or-retry'} model-errors=${modelErrs} error="${preview(modelStop, 200).replace(/"/g, "'")}"`, code: 1 });
    }
    if (isTimedOut()) {
      const r = o.shadowOf && !cancelled ? await salvage('time limit reached') : null;
      finish({ answer: withReport(r, 'the time limit stopped the run', narration), status: 'TIMEOUT', ...scNow(), code: 124 });
    }
    if (cancelled && cancelWhy === 'judge' && o.shadowOf) {
      // A STOP for infra: the model server is the trouble, a report would not come either.
      const stop = judgeLog.find((j) => j.verdict === 'STOP');
      if (!stop || stop.cause !== 'infra') {
        const r = await salvage('stopped by the judge');
        if (r) finish({ answer: withReport(r, 'the judge stopped the run', narration), status: 'CANCELLED', ...scNow(), code: 130 });
      }
    }
    if (apiError) {
      const quota = QUOTA_RE.test(apiError), busy = !quota && (CAPACITY_RE.test(apiError) || PI_BUSY_RE.test(apiError));
      finish({ answer: lastText, status: quota ? 'QUOTA' : busy ? 'CAPACITY' : 'FAILED', ...sc, extra: `${quota ? 'reroute=§5 ' : busy ? 'hint=other-model-or-retry ' : ''}error="${preview(apiError, 240).replace(/"/g, "'")}"`, code: 1 });
    }
    if (!calls) {
      const tail = stderrLines.slice(-5).join('\n');
      err(`dispatch: pi made no model call (exit ${code})${tail ? ':\n' + tail : ''}`);
      finish({ answer: '', status: 'NO_RESULT', ...sc, extra: tail ? `error="${preview(tail, 240).replace(/"/g, "'")}"` : '', code: 1 });
    }
    if (aborted || stopReason === 'length' || stopReason === 'aborted') finish({ answer: narration, status: `PARTIAL/${aborted ? 'aborted' : stopReason}`, ...sc, code: 1 });
    if (!lastText) finish({ answer: '', status: 'EMPTY', ...sc, code: 1 });
    finish({ answer: lastText, status: 'SUCCESS', ...sc, extra: touched.size ? `edited=${touched.size}` : '', code: code && code !== 0 ? 1 : 0 });
  });
}
