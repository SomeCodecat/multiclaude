import type { EngineInterface } from 'claude-code'
import type { Job } from '../types'
import { SHADOW_PROMPT_MAX, claimShadowRequests, enqueueShadow, reviewJobs, shadowParallel, shadowQueue, shadowWaiting, shadowsOn } from './shadows'
import { CANCEL_GRACE_MS, MAX_RUNNING, PANE, TAIL_LINES, WAKE_INLINE_CHARS, answers, autoOpen, briefOf, delegateOf, fmtDur, hardKill, isLive, jobModel, logPush, logs, otherDir, patchJob, poolOf, queue, readCleared, readJobs, run, running, shortId, stripStamp, updateCleared, updateJobs } from './state'
import { openWindow } from './window'
import type { Delegate, Pending, RunnerMeta } from './state'

// ── the runner (timer context: outlives every dispatch) ──
export async function runJob($: EngineInterface, p: Pending) {
  await patchJob($, p.id, j => ({ ...j, status: 'running', startedAt: Date.now(), step: 'starting…' }))
  if (!p.shadow) $.ui.status(`${p.delegate} ${p.label}`)

  let out = ''
  let buf = ''
  let code: number | null = null
  let stopped = false
  let warnedTimeout = false
  let warnings = 0
  let checkpoints = 0
  let vibe: Pick<Job, 'model' | 'effort' | 'tier' | 'family' | 'publisher'> | undefined
  // The runner stamps the job file with whose job it is: this chat's session id and project directory.
  const env = { ...(run.mySession ? { MC_SESSION_ID: run.mySession } : {}), ...(run.myProject ? { MC_PROJECT_DIR: run.myProject } : {}) }
  const child = $.process.spawn({ argv: p.argv, cwd: p.cwd, input: p.prompt, ...(Object.keys(env).length ? { env } : {}) })
  const kill = () => { void child.return(undefined as never) }
  running.set(p.id, {
    stop: () => {
      stopped = true
      if (!run.jobsDir) return kill()
      hardKill.set(p.id, { at: Date.now() + CANCEL_GRACE_MS, kill })
      void $.fs.write(`${run.jobsDir}/${p.id}.cancel`, String(Date.now())).catch(kill)
    },
  })
  try {
    for await (const { stream, text } of child) {
      if (stream === 'stdout') { out += text; continue }
      buf += text
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line) continue
        logPush(p.id, line)
        // The runner warns at 80% of every limit it runs under (it re-arms on each extension), and so does the wake.
        if (line.includes('⏱ timeout extended')) warnedTimeout = false
        // A run still working at 80% is extended by the runner itself (dispatch.mjs, twice at most): a toast, no wake.
        if (!p.shadow && line.includes('⏱ timeout extended') && line.includes('(automatic')) $.ui.toast(`${p.delegate} ${p.label}: ${stripStamp(line).replace(/^⏱ /, '')}`)
        // Its 80% warning comes once those are used up, or at once when it has gone quiet: then the chat decides.
        if (!p.shadow && !warnedTimeout && line.includes('⏱ 80% of the')) {
          warnedTimeout = true
          warnings++
          const nth = warnings > 1 ? ` (warning ${warnings}, after ${warnings - 1} extension${warnings > 2 ? 's' : ''})` : ''
          $.ui.toast(`${p.delegate} ${p.label}: 80% of its timeout used${nth}`)
          void $.prompt.submit({
            text: `dispatch job ${p.id} (${p.delegate} · ${p.label}) is still running and has used 80% of its timeout${nth}.\n${stripStamp(line)}\nCheck dispatch_status({ id: "${p.id}" }) and decide now:\n- the transcript shows progress → dispatch_extend({ id: "${p.id}", seconds: N }); you will be woken again at 80% of the new limit;\n- it is stuck or looping → dispatch_cancel({ id: "${p.id}" }).\nDoing nothing lets the runner kill it at the limit (TIMEOUT).`,
          }).catch(() => undefined)
        }
        // A trial delegate reports every N tool steps; each report wakes the chat to judge the run.
        if (p.delegate === 'pi' && !p.shadow && line.includes('⏸ checkpoint:')) {
          checkpoints++
          const recent = (logs.get(p.id) ?? []).slice(-12, -1).map(stripStamp).join('\n')
          $.ui.toast(`${p.delegate} ${p.label}: checkpoint ${checkpoints}`)
          void $.prompt.submit({
            text: `dispatch job ${p.id} (${p.delegate} · ${p.label}) checkpoint ${checkpoints} — still running.\n${stripStamp(line)}\n\n— its last steps —\n${recent || '(none)'}\n\nJudge it now, from these lines alone unless they are unclear (then dispatch_status({ id: "${p.id}" })):\n- converging — new files, new commands, test output changing, edits inside the task → do nothing; the next checkpoint or the result wakes you;\n- going nowhere — the same files re-read, the same command re-run, edits outside the task, a plan that restarts → dispatch_cancel({ id: "${p.id}" }), then dispatch_grade({ id: "${p.id}", grade: "fail", note: "why" }) and re-dispatch narrower or on Codex / AGY.\nDo not wait for the loop guard when you can already see it.`,
          }).catch(() => undefined)
        }
        // Learn the canonical id and tier before the first tool call. A
        // preflight refusal can also report them solely on the proof line.
        if (p.delegate === 'vibe') {
          const start = /^▸ vibe (\S+) \(([^)]+)\)(?: @ (\S+))?(?: · publisher=(\S+))?/.exec(stripStamp(line))
          if (start) {
            vibe = { tier: start[1], family: start[1].split('-')[0], model: start[2], effort: start[3], publisher: start[4] }
            $.ui.status(`vibe ${jobModel(vibe)} · ${p.label}`)
          }
        }
        const picked = /^dispatch: no --model given — using the default band: (\S+)/.exec(line)?.[1]
        await patchJob($, p.id, j => ({
          ...j,
          step: stripStamp(line),
          proof: line.startsWith('[dispatch ') ? line : j.proof,
          model: picked ?? j.model, ...vibe,
        }))
      }
    }
    if (buf.trim()) logPush(p.id, buf.trim())
    code = (await child.result).code
  } catch (err) {
    logPush(p.id, `runner error: ${err instanceof Error ? err.message : String(err)}`)
    code = code ?? 1
  } finally {
    running.delete(p.id)
    hardKill.delete(p.id)
  }

  const tail = logs.get(p.id) ?? []
  const proof = [...tail].reverse().find(l => l.startsWith('[dispatch ')) ?? ''
  // Stopped by the hard kill, so the runner wrote no final status: `--cancel` closes a job file whose runner is gone.
  if (stopped && !proof) void $.process.run(['node', `${$.plugin.root}/scripts/dispatch.mjs`, '--cancel', p.id], { timeoutMs: 10_000 }).catch(() => undefined)
  const outFile = /\bout=([^\s\]]+)/.exec(proof)?.[1]
  const status: Job['status'] = stopped ? 'cancelled'
    : code === 0 ? 'done' : code === 3 ? 'denied' : code === 124 ? 'timeout' : code === 2 ? 'usage' : 'failed'
  const answer = out.trimEnd()
  answers.set(p.id, { code, answer, proof, tail: tail.slice(-8) })
  // Use the actual id and effort from the proof, including a clamped or dropped level.
  const ran = /\bmodel=([^\s@]+)(?:(?:@| effort=)(\S+))?/.exec(proof)
  if (p.delegate === 'vibe' && ran) {
    vibe = {
      model: ran[1], effort: ran[2], tier: /\btier=([^\s\]]+)/.exec(proof)?.[1] ?? vibe?.tier,
      family: /\bfamily=([^\s\]]+)/.exec(proof)?.[1] ?? vibe?.family,
      publisher: /\bpublisher=([^\s\]]+)/.exec(proof)?.[1] ?? vibe?.publisher,
    }
  }
  await patchJob($, p.id, j => ({
    ...j, status, endedAt: Date.now(), proof: proof || j.proof, outFile, step: proof ? stripStamp(proof) : (tail[tail.length - 1] ?? j.step),
    ...(ran && j.model.startsWith('(') ? { model: ran[1], effort: ran[2] ?? j.effort } : {}),
    ...(ran && j.delegate === 'pi' ? { effort: ran[2] } : {}), ...vibe,
  }))
  if (p.shadow) {   // recorded, not reported (/multiclaude shadow has it) — unless it wrote where it must not
    const where = /\boutside="([^"]*)"/.exec(proof)?.[1]
    if (where) {
      $.ui.toast(`pi shadow stopped: it wrote outside its worktree — ${where}`)
      void $.prompt.submit({
        text: `Shadow job ${p.id} (${p.label}) was stopped: pi called a write tool on a file outside its throwaway worktree:\n${where}\nThe file may have been changed by that call. Check it now (git diff / git status for that path), restore it if the change is not part of the real agent's work, and tell the user what you found.`,
      }).catch(() => undefined)
    }
    return
  }
  $.ui.status(undefined)
  const who = vibe ? `vibe ${jobModel(vibe)}` : p.delegate
  $.ui.toast(`${who} ${status}: ${p.label}`)
  // a pairs review: its `VERDICT <pair> <grade>` lines are recorded as ratings of those pi runs
  let rated = ''
  if (reviewJobs.delete(p.id) && status === 'done' && outFile) {
    try {
      const r = await $.process.run(['node', `${$.plugin.root}/scripts/shadow.mjs`, 'rate', '--from', outFile, '--by', `review:${ran ? ran[1] + (ran[2] ? '@' + ran[2] : '') : 'agy'}`], { timeoutMs: 30_000 })
      if (r.exitCode === 0 && r.stdout.trim()) rated = `\n${r.stdout.trim()} (/multiclaude shadow shows them per rules version).`
    } catch { /* the review still arrives; the verdicts can be recorded by hand */ }
  }

  // Wake the chat: a plugin prompt starts a turn of its own once the session is idle.
  const diag = tail.filter(l => !l.startsWith('[+')).slice(-6).join('\n')
  const body = answer.length > WAKE_INLINE_CHARS
    ? answer.slice(0, 2000) + `\n…\n[answer is ${answer.length} chars — full text via dispatch_status({ id: "${p.id}" })${outFile ? ' or the file ' + outFile : ''}]`
    : answer
  const hint = status === 'done' ? ''
    : status === 'denied' ? '\nagy denied actions — re-dispatch with edit: true if the task needs commands/edits.'
    : status === 'usage' && /is not signed in/.test(diag) ? '\nThe delegate CLI is signed out — nothing is wrong with the task. Tell the person (they sign in in a terminal) and route this job to another delegate.'
    : status === 'usage' ? '\nBad usage (unknown model id / prompt too big) — check probe.mjs and re-dispatch.'
    : /status=AUTH\b/.test(proof) ? '\nThe delegate CLI is signed out, so the run was stopped — nothing is wrong with the task. Tell the person (run `agy` for AGY or `vibe --setup` for Vibe in a terminal) and route this job to another delegate.'
    : status === 'cancelled' ? '\nCancelled by dispatch_cancel.'
    : status === 'timeout' ? `\nTimed out at its limit${warnings ? ` after ${warnings} warning${warnings > 1 ? 's' : ''}` : ''} — partial edits may be in the tree (git status); re-dispatch with a larger timeout or a narrower task.`
    : `\nDispatch failed (exit ${code}) — see orchestrate §3 gate 0${/status=QUOTA/.test(proof) ? ': QUOTA → re-route per §5' : ''}.`
  if (/status=QUOTA/.test(proof) && p.delegate !== 'pi') {   // the next dispatch to this wallet is refused at the tool (walletGate)
    const until = Date.parse(/\buntil=([^\s\]]+)/.exec(proof)?.[1] ?? '')
    quotaHit.set(p.delegate === 'agy' ? /\bpool=(\w+)/.exec(proof)?.[1] ?? poolOf(ran?.[1] ?? '') : p.delegate, { at: Date.now(), until: Number.isFinite(until) && until > Date.now() ? until : Date.now() + QUOTA_HOLD_MS })
  }
  const logged = status === 'done' || status === 'cancelled' ? '' : '\nLogged to the failure log — /multiclaude results shows why runs fail and what to change in the prompt.'
  // Vibe gets the same grading request as pi, without the trial controls.
  const looped = /status=LOOP/.test(proof)
  const infra = /status=(QUOTA|CAPACITY|AUTH|NO_RESULT)|could not start |infra=start/.test(proof)
  const grade = (p.delegate !== 'pi' && p.delegate !== 'vibe') || status === 'usage' || (p.delegate === 'vibe' && !proof && status !== 'cancelled') || infra ? ''
    : status === 'cancelled' ? `\n${p.delegate === 'pi' ? 'TRIAL delegate' : 'Vibe'}: if you stopped it because it was stuck or off-task, record that — dispatch_grade({ id: "${p.id}", grade: "fail", note: "why" }); partial edits may be in the tree (git status).`
    : `${looped ? '\nThe loop guard stopped it: partial edits may be in the tree (git status). Re-dispatch narrower (one file, the exact test command) or re-route to Codex / AGY.' : ''}\n${p.delegate === 'pi' ? 'TRIAL delegate — nothing from pi is accepted unjudged.' : 'Grade this Vibe result once. Grades are per model and never control routing.'} (1) run the §3 gates yourself: read the diff of what it touched, run the tests / build, check each claim of its report against the files; (2) record the verdict: dispatch_grade({ id: "${p.id}", grade: "pass" | "rework" | "fail", gates: "what you ran and what it showed", note: "why" }) — pass = accepted as delivered · rework = usable only after a fix · fail = thrown away.`
  void $.prompt.submit({
    text: `dispatch job ${p.id} (${who} · ${p.label}) ${status.toUpperCase()}\n${proof || diag}${hint}${logged}${grade}${rated}\n\n${body || '(no output)'}`,
  }).catch(() => undefined)
}

export function pump($: EngineInterface) {
  if (run.pumping) return
  run.pumping = true
  try {
    while (queue.length && running.size - run.shadowLive < MAX_RUNNING) {
      const p = queue.shift()!
      running.set(p.id, { stop: () => undefined })   // reserve the slot until spawn registers the real stop
      void runJob($, p)
    }
    while (shadowQueue.length && run.shadowLive < shadowParallel()) {
      const p = shadowQueue.shift()!
      run.shadowLive++
      running.set(p.id, { stop: () => undefined })
      void runJob($, p).catch(() => undefined).then(() => { run.shadowLive = Math.max(0, run.shadowLive - 1) })
    }
  } finally { run.pumping = false }
}
export async function scanRunnerJobs($: EngineInterface) {
  if (!run.jobsDir || run.scanning) return
  run.scanning = true
  try {
    const entries = await $.fs.list(run.jobsDir)
    if (entries.some(e => e.kind === 'file' && e.name.endsWith('.shadow-request'))) void claimShadowRequests($)
    const fresh = entries.filter(e => e.kind === 'file' && e.name.endsWith('.json') && e.mtimeMs >= run.sessionStartedAt - 60_000)
    if (!fresh.length) return
    const list = await readJobs($)
    const own = new Set(list.filter(j => j.source !== 'runner').map(j => j.id))
    run.clearedAt = Math.max(run.clearedAt, await readCleared($))
    const gone = (m: RunnerMeta) => m.status !== 'running' && m.status !== 'queued' && (m.endedAt ?? m.updatedAt ?? m.startedAt ?? 0) <= run.clearedAt
    const metas: RunnerMeta[] = []
    for (const e of fresh) {
      const id = e.name.slice(0, -5)
      if (own.has(id)) continue   // the tool's own jobs are tracked live
      try {
        const m = JSON.parse(await $.fs.read(`${run.jobsDir}/${e.name}`)) as RunnerMeta
        if (m && m.session && run.mySession && m.session !== run.mySession) continue   // another chat's job
        metas.push(m)
      } catch { /* partial write */ }
    }
    if (!metas.length) return
    await updateJobs($, cur => {
      const byId = new Map(cur.map(j => [j.id, j] as const))
      for (const m of metas) {
        if (!m || !m.id || gone(m)) continue   // cleared, maybe while this scan was reading
        const prev = byId.get(m.id)
        const row: Job = {
          id: m.id, delegate: delegateOf(m.delegate), model: m.model ?? (m.delegate === 'vibe' ? '(default tier)' : '(default band)'), effort: m.effort ?? undefined,
          ...(m.delegate === 'vibe' ? { tier: m.tier, family: m.family, publisher: m.publisher } : {}),
          label: m.label ?? m.id, startedAt: m.startedAt ?? Date.now(), endedAt: m.endedAt, status: m.status ?? 'running',
          step: m.step ?? '', proof: m.proof ?? '', outFile: m.proof ? /\bout=([^\s\]]+)/.exec(m.proof)?.[1] : undefined, source: 'runner',
          ...(m.shadowOf ? { shadowOf: String(m.shadowOf) } : {}),
          ...(!m.shadowOf && otherDir(m.cwd, m.project || run.myProject) ? { cwd: String(m.cwd) } : {}),   // a shadow's worktree is no news
        }
        // A runner that died without finishing leaves 'running' behind: stale after 15 min without an update.
        if (row.status === 'running' && m.updatedAt && Date.now() - m.updatedAt > 15 * 60_000) { row.status = 'failed'; row.step = 'runner stopped reporting' }
        if (!prev || JSON.stringify(prev) !== JSON.stringify(row)) byId.set(m.id, row)
      }
      return [...byId.values()].slice(-60)
    })
  } catch { /* jobs dir absent or unreadable */ }
  finally { run.scanning = false }
}

// Drop finished rows and keep the jobs-dir scan from folding them back in.
export async function clearFinished($: EngineInterface) {
  run.clearedAt = Date.now()
  await updateCleared($, () => run.clearedAt)
  await updateJobs($, l => l.filter(isLive))
}

// Cancel / extend, shared by the tools and the pane's buttons.
export async function cancelJob($: EngineInterface, id: string) {
  const qi = queue.findIndex(p => p.id === id)
  if (qi >= 0) {
    queue.splice(qi, 1)
    await updateJobs($, list => list.map((j): Job => (j.id === id ? { ...j, status: 'cancelled', endedAt: Date.now(), step: 'cancelled before start' } : j)))
    return `job ${id} removed from the queue`
  }
  const r = running.get(id)
  if (r) { r.stop(); return `job ${id}: cancel requested — its runner stops the delegate within a few seconds and records CANCELLED; the final status follows in the wake-up message` }
  // A runner this module did not start (backgrounded Bash, an mc-* forwarder, another session):
  // leave a request in the jobs dir — its runner polls for one every 2 s, stops the delegate
  // and records CANCELLED (dispatch.mjs --cancel does the same from a shell).
  const safe = String(id ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_')
  if (!safe) return 'dispatch_cancel needs { id }'
  if (!run.jobsDir) return `job ${safe} is not running under this tool, and the jobs dir is unknown — stop its runner process instead`
  let meta: RunnerMeta | undefined
  try { meta = JSON.parse(await $.fs.read(`${run.jobsDir}/${safe}.json`)) as RunnerMeta } catch { /* no such job file */ }
  if (!meta) return `no job ${safe}: not running under this tool and no job file in ${run.jobsDir}`
  if ((meta.status ?? 'running') !== 'running') return `job ${safe} is ${meta.status} — nothing to cancel`
  await $.fs.write(`${run.jobsDir}/${safe}.cancel`, String(Date.now()))
  return `job ${safe}: cancel requested — its runner stops the delegate within 2 s and records CANCELLED (dispatch_status({ id: "${safe}" }) shows it; a runner that already died never answers)`
}
export const canCancel = (j: Job) => running.has(j.id) || queue.some(p => p.id === j.id) || (j.source === 'runner' && isLive(j))
export async function extendJob($: EngineInterface, id: string, seconds: number) {
  const safe = String(id ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_')
  const sec = Math.round(Number(seconds))
  if (!safe || !(sec > 0)) return 'dispatch_extend needs { id, seconds > 0 }'
  if (!run.jobsDir) return 'jobs dir unknown — cannot reach the runner'
  const j = (await readJobs($)).find(x => x.id === safe)
  if (j && !isLive(j)) return `job ${safe} is ${j.status} — nothing to extend`
  await $.fs.write(`${run.jobsDir}/${safe}.extend`, String(sec))
  return `job ${safe}: +${sec}s requested — the runner confirms with a ⏱ line in its transcript within 2 s`
}
// A job's transcript: the module's own log for tool jobs; the runner's .log file for the rest.
export async function transcriptOf($: EngineInterface, id: string) {
  const own = logs.get(id)
  if (own?.length) return own
  if (!run.jobsDir) return []
  try { return (await $.fs.read(`${run.jobsDir}/${id}.log`)).split('\n').filter(Boolean) } catch { return [] }
}
export async function answerOf($: EngineInterface, j: Job) {
  const a = answers.get(j.id)?.answer
  if (a !== undefined) return a
  if (j.outFile) { try { return (await $.fs.read(j.outFile)).trimEnd() } catch { /* gone */ } }
  return undefined
}
// First meaningful line of a finished job's answer, cached per job.
export const resultLines = new Map<string, string>()
export async function resultLine($: EngineInterface, j: Job) {
  const hit = resultLines.get(j.id)
  if (hit !== undefined) return hit
  const ans = await answerOf($, j)
  if (ans === undefined) return ''
  const line = ans.split('\n').map(l => l.replace(/^[\s#>*-]+|[*_`]/g, '').trim()).find(l => l.length > 3 && !/^(```|---)/.test(l)) ?? ''
  resultLines.set(j.id, line)
  return line
}
// Close the pane once every job has ended and `autoClose` seconds passed, only after a job
// ended while it was open, and never while the person has it focused.
export async function maybeAutoClose($: EngineInterface) {
  if (!(run.cfg.autoClose > 0) || run.paneFocused || run.tab !== 'jobs') return
  const list = await readJobs($)
  if (!list.length || list.some(isLive)) return
  const last = Math.max(...list.map(j => j.endedAt ?? 0))
  if (last < run.paneOpenedAt || Date.now() - last < run.cfg.autoClose * 1000) return
  if (!(await $.ui.panes()).some(p => p.id === PANE)) { run.paneOpenedAt = Date.now(); return }
  if (run.paneFocused || run.tab !== 'jobs') return   // the person came back while this was looking
  run.paneOpenedAt = Date.now()
  await $.ui.close({ id: PANE })
}

// Queue one dispatch job (the dispatch tool's body; the Results tab's review uses it too).
export type DispatchInput = {
  delegate: Delegate; prompt: string; model?: string; effort?: string; edit?: boolean
  sandbox?: string; label?: string; cwd?: string; timeout?: number
  worktree?: boolean; maxTokens?: number; fallback?: string
  /** pi only: the loop guard's step cap, and how often a checkpoint wakes the chat. */
  maxSteps?: number; checkpoint?: number
  /** The Claude subagent that called dispatch (tool.call's agentId); its row folds into this job. */
  parent?: string
  /** The dispatch tool sets it: with setting 8 on, a pi shadow runs beside this job and both are recorded. */
  shadow?: boolean
}
// A wallet known to be empty refuses the dispatch HERE: a job that only fails its preflight still
// costs a worktree, a wake and a turn, and several were dispatched in a row before the first
// refusal came back. Two sources: the wallet itself, read live (`--fresh`; the cache when that fails), and
// `quotaHit` — a job of this chat that just ended QUOTA, which the cache may not know yet.
export const quotaHit = new Map<string, { at: number; until: number }>()   // pool → refused at, blocked until (ms)
export const QUOTA_HOLD_MS = 600_000   // a refusal that named no time
export const NEAR_FULL = 90
export type Headroom = {
  readAt?: Record<string, number> | null
  codex?: { windows?: { label: string; pct: number | null }[]; exhausted?: boolean; until?: number | null; source?: string } | null
  agy?: Record<string, { fiveHour: number | null; weekly: number | null; exhausted?: boolean; until?: number | null; fiveHourReset?: number | null; weeklyReset?: number | null }> | null
  vibe?: { pct: number | null; exhausted?: boolean; reset?: number | null } | null
}
export const untilText = (ms: number | null | undefined, now: number) => {
  if (!ms || ms <= now) return ''
  const min = Math.round((ms - now) / 60_000), d = new Date(ms).toISOString()
  return ` until ${min < 24 * 60 ? d.slice(11, 16) + ' UTC' : d.slice(0, 10)} (in ${min < 90 ? min + ' min' : min < 48 * 60 ? Math.round(min / 60) + ' h' : Math.round(min / 1440) + ' d'})`
}
export async function walletGate($: EngineInterface, delegate: Job['delegate'], model: string, hasFallback: boolean): Promise<{ deny?: string; note?: string }> {
  if (delegate === 'pi' || delegate === 'claude') return {}
  const pool = delegate === 'agy' ? poolOf(model) : delegate
  let f: Headroom = {}
  // --fresh: this wallet is read live (Codex about a second, AGY two), the others come from the cache.
  const facts = async (args: string[], timeoutMs: number) => {
    const r = await $.process.run(['node', `${$.plugin.root}/scripts/usage-snapshot.mjs`, '--json', ...args], { timeoutMs })
    if (r.exitCode !== 0 || !r.stdout.trim()) throw new Error('no figures')
    return JSON.parse(r.stdout) as Headroom
  }
  try { f = await facts(['--fresh', pool], 7_000) } catch { try { f = await facts([], 1_500) } catch { /* the runner's preflight still stands */ } }
  const now = Date.now()
  for (const [k, t] of quotaHit) if (t.until <= now) quotaHit.delete(k)
  // Codex itself said AFTER the refusal that there is room again (a reset used, credits bought): it is history.
  if (pool === 'codex' && f.codex?.source === 'live' && !f.codex.exhausted && (f.readAt?.codex ?? 0) > (quotaHit.get('codex')?.at ?? 0)) quotaHit.delete('codex')
  const pct = (n: number | null | undefined) => (n == null ? '?' : Math.round(n) + '%')
  const a = f.agy?.[pool]
  // undefined = not blocked · null = blocked, end unknown · number = blocked until then
  const cached = pool === 'codex' ? (f.codex?.exhausted ? f.codex.until ?? null : undefined)
    : pool === 'vibe' ? (f.vibe?.exhausted ? f.vibe.reset ?? null : undefined)
    : a?.exhausted ? a.until ?? ((a.fiveHour ?? 0) >= 100 ? a.fiveHourReset : a.weeklyReset) ?? null : undefined
  const blocked = cached !== undefined ? cached : quotaHit.get(pool)?.until
  const name = pool === 'codex' ? 'Codex' : pool === 'vibe' ? 'Mistral Vibe' : `AGY ${pool}`
  const free = [
    pool !== 'codex' && f.codex && !f.codex.exhausted && !quotaHit.has('codex') && f.codex.windows?.length ? `Codex ${f.codex.windows.map(w => `${w.label} ${pct(w.pct)}`).join(' / ')}` : '',
    ...Object.entries(f.agy ?? {}).filter(([k, p]) => k !== pool && !p.exhausted && !quotaHit.has(k)).map(([k, p]) => `AGY ${k} 5h ${pct(p.fiveHour)} / wk ${pct(p.weekly)}`),
    pool !== 'vibe' && f.vibe && f.vibe.pct != null && !f.vibe.exhausted && !quotaHit.has('vibe') ? `Vibe mo ${pct(f.vibe.pct)}` : '',
  ].filter(Boolean)
  const others = free.length ? ` Wallets with room (% used): ${free.join(' · ')}.` : ''
  if (blocked !== undefined && !(delegate === 'agy' && hasFallback)) {
    return { deny: `dispatch refused — nothing was started: the ${name} wallet is out of quota${untilText(blocked, now)}. ${pool === 'codex' ? 'Every Codex model shares it' : pool === 'vibe' ? 'Every Vibe tier shares it' : `Every ${pool}-pool AGY model shares it`}, so another model or effort of the same wallet fails the same way; do not dispatch to it again before then.${others} Re-route this task per orchestrate §5 (the probe names each wallet's bands), or do it yourself if nothing fits.` }
  }
  const top = pool === 'codex' ? Math.max(-1, ...(f.codex?.windows ?? []).map(w => w.pct ?? -1)) : pool === 'vibe' ? f.vibe?.pct ?? -1 : Math.max(a?.fiveHour ?? -1, a?.weekly ?? -1)
  return top >= NEAR_FULL ? { note: `\nHeadroom: the ${name} wallet is at ${Math.round(top)}% used — this job may end QUOTA part-way. Keep it small, or put the next one elsewhere.${others}` } : {}
}

export async function enqueueDispatch($: EngineInterface, input: DispatchInput): Promise<{ deny: string } | { id: string; text: string }> {
  const delegate = delegateOf(input.delegate)
  const prompt = String(input.prompt ?? '')
  if (!prompt.trim()) return { deny: 'dispatch: empty prompt' } as const
  const asked = Date.now()
  const gate = await walletGate($, delegate, String(input.model ?? ''), !!input.fallback)
  if (gate.deny) return { deny: gate.deny } as const
  const id = shortId()
  const label = (input.label ?? prompt.replace(/\s+/g, ' ').slice(0, 60)).slice(0, 60)

  // --no-shadow-request: this module decides a tool job's shadow itself (below).
  const argv = ['node', `${$.plugin.root}/scripts/dispatch.mjs`, delegate, '--job', id, '--label', label, '--no-shadow-request']
  if (input.model) argv.push('--model', String(input.model))
  if (input.effort) argv.push('--effort', String(input.effort))   // pi: the runner drops it for an id that carries its effort
  if (delegate !== 'codex' && input.edit) argv.push('--edit')
  if (delegate === 'codex' && input.sandbox) argv.push('--sandbox', String(input.sandbox))
  if (input.timeout) argv.push('--timeout', String(Math.round(input.timeout)))
  if (input.worktree) argv.push('--worktree')
  if (delegate !== 'codex' && input.maxTokens != null) argv.push('--max-tokens', String(Math.round(input.maxTokens)))
  if (delegate === 'pi' && input.maxSteps != null) argv.push('--max-steps', String(Math.max(0, Math.round(input.maxSteps))))
  if (delegate === 'pi' && input.checkpoint != null) argv.push('--checkpoint', String(Math.max(0, Math.round(input.checkpoint))))
  if (delegate === 'agy' && input.fallback) argv.push('--fallback', String(input.fallback))
  const shadowIt = !!input.shadow && delegate !== 'pi' && delegate !== 'vibe' && shadowsOn() && run.piReady === true && prompt.length <= SHADOW_PROMPT_MAX && shadowQueue.length < shadowWaiting()
  if (shadowIt) argv.push('--reference')

  const job: Job = {
    id, delegate, model: input.model ?? (delegate === 'vibe' ? '(default tier)' : '(default band)'), effort: input.effort, label, brief: briefOf(prompt),
    startedAt: Date.now(), status: 'queued', step: 'queued', proof: '', source: 'tool',
    ...(input.parent ? { parent: input.parent } : {}),
    ...(otherDir(input.cwd) ? { cwd: String(input.cwd) } : {}),
  }
  const before = await readJobs($)
  const poolFor = (d: Job['delegate'], model: string) => (d === 'codex' || d === 'pi' || d === 'vibe' ? d : poolOf(model))
  const pool = poolFor(delegate, job.model)
  const sharing = before.filter(j => isLive(j) && j.delegate !== 'claude' && poolFor(j.delegate, j.model) === pool)
  await updateJobs($, list => [...list.filter(j => j.id !== id), job].slice(-80))
  queue.push({ id, argv, cwd: input.cwd ? String(input.cwd) : undefined, prompt, delegate, label })
  if (autoOpen(run.cfg.openOnDispatch)) void openWindow($, 'jobs').catch(() => undefined)
  pump($)
  const shadowId = shadowIt
    ? await enqueueShadow($, {
      of: id, prompt, label, cwd: input.cwd ? String(input.cwd) : undefined, asOf: Date.now(), deadline: asked + 9000,
      edit: delegate === 'codex' ? input.sandbox !== 'read-only' : !!input.edit,
    }).catch(() => null)
    : null
  return {
    id,
    text:
    `dispatched job ${id}: ${delegate} ${job.model}${job.effort ? '@' + job.effort : ''} — ${label}\n` +
    'Running in the background on the delegate\'s quota. You will be woken with the proof line + answer when it finishes; ' +
    `do not poll. Progress + transcript: dispatch_status({ id: "${id}" }). Cancel: dispatch_cancel({ id: "${id}" }).` +
    (sharing.length
      ? `\nNote: ${sharing.length} other job(s) already draw on the ${pool === 'codex' ? 'Codex' : pool === 'pi' ? 'pi' : pool === 'vibe' ? 'Vibe monthly' : 'AGY ' + pool} pool (${sharing.map(j => j.id).join(', ')}). Parallel agentic runs drain a pool fast — two Claude-pool edit jobs once emptied a 5h window in 150 s.`
      : '') +
    (shadowId
      ? `\nShadow: pi job ${shadowId} runs the same task for the record (setting 8). It works in a throwaway worktree or read-only, changes nothing in your tree, never wakes you and needs no grade — do not wait for it or use its result.`
      : '') +
    (gate.note ?? '') +
    (delegate === 'vibe' ? '\nVibe is graded for now. Apply the §3 gates and dispatch_grade once on delivery.' : delegate === 'pi'
      ? `\nTRIAL delegate: you are woken at every checkpoint to judge the run (cancel one that is going nowhere), and its result must pass your gates and be graded — dispatch_grade({ id: "${id}", grade }).`
      : ''),
  }
}

// Every job file in the jobs dir (any session, 14-day retention), newest first.
export async function listAllJobs($: EngineInterface) {
  if (!run.jobsDir) return 'jobs dir unknown'
  const entries = (await $.fs.list(run.jobsDir)).filter(e => e.kind === 'file' && e.name.endsWith('.json')).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 200)
  const now = Date.now()
  const rows: string[] = []
  for (const e of entries) {
    try { rows.push(jobFileRow(JSON.parse(await $.fs.read(`${run.jobsDir}/${e.name}`)) as RunnerMeta, now)) } catch { /* partial write */ }
  }
  return rows.length ? `${rows.length} job(s) in ${run.jobsDir} (answers in <id>.md, transcripts in <id>.log):\n${rows.join('\n')}` : 'no job files'
}
export function jobFileRow(m: RunnerMeta, now: number) {
  const when = new Date(m.startedAt).toISOString().slice(0, 16).replace('T', ' ')
  return `${m.id} · ${when} · ${m.status} · ${m.delegate} ${jobModel(m)}${m.effort ? '@' + m.effort : ''} · ${fmtDur(Math.max(0, Math.round(((m.endedAt ?? now) - m.startedAt) / 1000)))} · ${m.label}${m.proof ? '\n    ' + m.proof : ''}`
}
// A job this chat does not track (another chat's, or one older than this
// session), looked up by id in the jobs dir: its line, then the answer or the
// transcript tail. So `dispatch_status({ id })` works for any id, and `all` is
// only for browsing.
export async function jobFileStatus($: EngineInterface, id: string) {
  if (!run.jobsDir || !/^[A-Za-z0-9_.-]+$/.test(id)) return undefined
  let m: RunnerMeta
  try { m = JSON.parse(await $.fs.read(`${run.jobsDir}/${id}.json`)) as RunnerMeta } catch { return undefined }
  const head = `${jobFileRow(m, Date.now())}\n(not a job of this chat — read from its job file)`
  let answer: string | undefined
  try { answer = (await $.fs.read(`${run.jobsDir}/${id}.md`)).trimEnd() } catch { /* none yet */ }
  if (answer) return `${head}\n\n${answer}`
  const tail = (await transcriptOf($, id)).slice(-TAIL_LINES).join('\n')
  return `${head}\n\n— transcript tail —\n${tail || '(nothing yet)'}`
}
