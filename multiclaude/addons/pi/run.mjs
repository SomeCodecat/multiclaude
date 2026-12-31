// The pi part of the runner (scripts/dispatch.mjs pi …): start pi, follow its event stream, stop a run that
// goes in circles, ask the judge about a shadow's time, and get a final report out of a stopped shadow.
// dispatch.mjs owns the arguments, the job file, the timeout and finish(); it hands them over with setup().
import { readFileSync, existsSync, mkdirSync, readdirSync, statSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { writeRating } from '../../scripts/lib/ratings.mjs';
import { stepOf } from '../../scripts/lib/transcript.mjs';
import { createHash } from 'node:crypto';
import { piConfig } from './piconfig.mjs';
import { which, nfmt } from '../../scripts/lib/mc.mjs';
import { piModels, findPiModel, piTakesEffort, piThinking, piExtensionArgs, resolvePiBands, PI_THINKING } from './models.mjs';
import { piRules, rulesHash, judgeOn, judgeCeiling } from './shadow.mjs';
import { acquireSlot } from './pislots.mjs';
import { scratchPaths, freezeScratch, sandboxReady, sandboxArgs, sandboxEnv, shellTier } from './sandbox.mjs';
import readline from 'node:readline';
import { writableAt } from './guard.mjs';
import os from 'node:os';

// What dispatch.mjs needs before and around the run.
export { shellTier, piConfig, sandboxEnv, sandboxArgs, judgeCeiling, resolvePiBands, piModels, PI_THINKING };

const HERE = path.dirname(fileURLToPath(import.meta.url));
let JOBS_DIR, o, jobFiles, runId, JUDGE_HOLD_MS, pairId, which_, taskPrompt, start, err, progress, warned, jobWrite, preambleFor, viewCwd, cwd, viewRoot, preview, cancelRun, finish, worktreePath, masked, git, shadowBase, runChild, el, childLaunch, proofNotes, saveNarration, QUOTA_RE, judgeLog, CAPACITY_RE;
// What both sides change while a run goes on (one object, shared).
let live;
export function setup(runner) {
  ({ JOBS_DIR, o, jobFiles, runId, JUDGE_HOLD_MS, pairId, which_, taskPrompt, start, err, progress, warned, jobWrite, preambleFor, viewCwd, cwd, viewRoot, preview, cancelRun, finish, worktreePath, masked, git, shadowBase, runChild, el, childLaunch, proofNotes, saveNarration, QUOTA_RE, judgeLog, CAPACITY_RE, live } = runner);
}

const MODEL_ERR_MAX = 4;        // pi: failed model calls in a row that stop the run (CAPACITY) …
const MODEL_ERR_MS = 300_000;   // … or 2 in a row with no model answer for this long
const SALVAGE_SEC = 240;        // a stopped shadow's final report (salvage) gets this long
// pi talks to a model server of the user's own: a request that timed out or a connection that broke is the
// server's trouble, not the task's (seen: "Request timed out." after 300 s, every few calls).
const PI_BUSY_RE = /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|fetch failed|connection (?:error|reset|refused)/i;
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
    idle: live.lastStepAt ? Math.round((now - live.lastStepAt) / 1000) : null,
    recentSteps: tr.filter((t) => t.k === 'tool' && t.at && now - t.at <= 300_000).length,
    callSecs: tr.filter((t) => t.k === 'call').slice(-3).map((t) => (t.ms != null ? Math.round(t.ms / 1000) : null)),
  };
  const cli = path.join(HERE, 'shadow-cli.mjs');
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
          job: jobFiles ? jobFiles.id : runId, pair: pairId, delegate: which_, model: o.model, rules: live.piRulesId, grade: 'fail',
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
// ═══════════════════════════════════════════════════════════ PI ══
const TIER_LABEL = { bwrap: 'sandboxed shell (bwrap)', custom: 'shell in your sandbox command', guard: 'guarded shell — weaker: no OS sandbox' };

// A TRIAL delegate: a self-hosted model through the pi harness. pi exits 0 on a
// failed model call (stopReason "error" + errorMessage in the JSON stream), so
// the stream decides, never $?.
export async function runPi() {
  // How pi is started is the user's (addons/pi/piconfig.mjs, <config>/multiclaude/pi.json): a wrapper or a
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
  const task = live.prompt;
  const rules = piRules({ edit: o.edit, shell, shadow: !!o.shadowOf, sandbox: o.tier || false, extraTools: piCfg.tools });
  live.piRulesId = rulesHash(rules);
  if (o.preamble) live.prompt = preambleFor('pi', o.model, o.edit, viewCwd || cwd, rules) + live.prompt;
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
      live.piSessionDir = sessionDir;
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
  // A shadow's shell, in every tier, runs behind the guard extension (addons/pi/pi-guard.ts): each command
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
  progress(`▸ pi ${full}${thinking ? ' @ ' + thinking : ''}${o.shadowOf ? ` · shadow of ${o.shadowOf}` : ''}${o.edit ? ' · edit' : ' · no-edit'}${o.tier ? ` · ${TIER_LABEL[o.tier]}` : ''}${ext.dropped.length ? ` · without ${ext.dropped.join(', ')}` : ''} · rules ${live.piRulesId} · tools ${tools} · ${maxSteps ? `max ${maxSteps} steps` : 'no step cap'} · checkpoint every ${every || '—'} · "${preview(task, 70)}"`);

  // One model server for every chat: take a machine-wide pi slot first (addons/pi/pislots.mjs; a job of its
  // own goes before a shadow). The wait is not part of the time limit or of the run's duration.
  const cancelFile = jobFiles ? path.join(JOBS_DIR, `${jobFiles.id}.cancel`) : null;
  const slot = await acquireSlot({
    job: jobFiles ? jobFiles.id : `p${process.pid}`, shadow: !!o.shadowOf,
    onWait: ({ running, ahead, limit }) => progress(`⏳ waiting for a pi slot — ${running}/${limit} running${ahead ? `, ${ahead} ahead` : ''} (limit: /multiclaude shadow slots N)`),
    cancelled: () => live.cancelled || (cancelFile && existsSync(cancelFile) && (cancelRun('request'), true)),
  });
  if (!slot) {
    if (live.cancelled) await new Promise(() => {});   // cancelRun is finishing the run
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
        live.gitFile = path.join(path.dirname(worktreePath), `${runId}.gitfile`);
        try { writeFileSync(live.gitFile, `gitdir: ${inner}/worktrees/${name}\n`); } catch { live.gitFile = null; }
        if (live.gitFile) mounts.push({ src: live.gitFile, dst: path.join(viewRoot, '.git') }, { src: common, dst: inner }, { src: admin, dst: `${inner}/worktrees/${name}`, rw: true });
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
    // The scratchpad files the task names (addons/pi/sandbox.mjs scratchPaths), read-only and as they were when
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
        live.scratchCopy = path.join(root, runId);
        const fz = freezeScratch(scratch, { asOf, dest: live.scratchCopy });
        frozen = fz.mounts;
        progress(`▸ scratchpad bound read-only as of ${new Date(asOf).toISOString().slice(11, 19)} UTC: ${fz.copied} file${fz.copied === 1 ? '' : 's'}${fz.skipped ? `, ${fz.skipped} newer or unreadable left out` : ''}`);
        jobWrite({ scratch, scratchAsOf: asOf, scratchCopied: fz.copied, scratchSkipped: fz.skipped });
      } catch (e) { err(`dispatch: scratchpad copy failed — ${e.message}; not bound`); }
    }
    box = { ...(box || {}), bin: sandboxReady(), writable, readable: [path.dirname(guardExt)], mounts: [...((box && box.mounts) || []), ...frozen] };
  }
  // The judge of a shadow's time (addons/pi/shadow.mjs; shadow.mjs judge runs it on AGY, Claude as fallback).
  const judge = o.shadowOf && jobFiles && judgeOn() ? (w) => askJudge(w, { task, state: () => ({ steps, calls, spent, touched, trace, seen, texts, modelErrs, modelStreak, lastModelErr }) }) : null;
  const { child, isTimedOut } = runChild(bin, [...piCfg.command.slice(1), ...args], { stdin: live.prompt, box, scrub: !!o.tier, extraEnv: guardEnvVar ? { MC_GUARD: guardEnvVar } : null, judge, outputIsWork: false });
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
  const trace = pairId ? (live.piTrace = []) : null;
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
    warned(l);
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    line = line.trim(); if (!line.startsWith('{')) { if (line) stderrLines.push(line); return; }
    let ev; try { ev = JSON.parse(line); } catch { return; }
    switch (ev.type) {
      case 'turn_start': callAt = Date.now(); firstAt = null; return;
      case 'message_update': {
        if (firstAt == null) firstAt = Date.now();
        const e = ev.assistantMessageEvent;
        if (!e || e.type !== 'error') live.lastStepAt = Date.now();   // streamed text / thinking is work
        return;
      }
      case 'auto_retry_start':
        progress(`↪ pi retries the model call (${ev.attempt ?? '?'}/${ev.maxAttempts ?? '?'})${ev.delayMs ? ` in ${Math.round(ev.delayMs / 1000)}s` : ''}`);
        return;
      case 'tool_execution_start': {
        steps++;
        const a = ev.args || {};
        if (trace) { const t = { k: 'tool', tool: ev.toolName, args: a, at: Date.now() }; trace.push(t); if (ev.toolCallId) open.set(ev.toolCallId, t); }
        live.transcript.add('do', { id: ev.toolCallId, ...stepOf(ev.toolName, a) });
        progress(`⚙ ${ev.toolName}${argOf(a) ? ' ' + preview(argOf(a), 100) : ''}`, false);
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
        live.lastStepAt = Date.now();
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
        live.transcript.add('out', { id: ev.toolCallId, text: t, ok: !ev.isError, ms: ev.durationMs });
        if (ev.isError) {
          errStreak++;
          progress(`✗ ${ev.toolName}: ${preview(t || 'error', 160)}`, false);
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
        modelStreak = 0; lastGoodAt = Date.now(); live.lastStepAt = Date.now(); apiError = null;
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
        if (t) { live.transcript.add('say', { text: t }); progress(`💬 ${preview(t, 200)}`, false); }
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
      done = true; clearTimeout(kill); clearInterval(watch); live.salvaging = null;
      const secs = Math.round((Date.now() - t0) / 1000);
      resolve(text ? { text, full: true, secs } : partial.trim() ? { text: partial.trim(), full: false, secs } : null);
    };
    live.salvaging = { abort: (w) => { progress(`✗ cancelled (${w}) — the final report stops too`); stop(); } };
    live.liveChild = ch;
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
    live.salvagedAs = r.full ? 'yes' : 'partial';
    proofNotes.push(`salvaged=${live.salvagedAs}`, `salvage=${r.secs}s`);
    jobWrite({ salvaged: live.salvagedAs });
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
      const r = o.shadowOf && !live.cancelled ? await salvage('time limit reached') : null;
      finish({ answer: withReport(r, 'the time limit stopped the run', narration), status: 'TIMEOUT', ...scNow(), code: 124 });
    }
    if (live.cancelled && live.cancelWhy === 'judge' && o.shadowOf) {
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
