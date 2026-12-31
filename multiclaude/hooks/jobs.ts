import type { EngineInterface } from 'claude-code'
import type { Job } from '../types'
import { claimShadowRequests, reviewJobs, shadowParallel, shadowQueue } from './shadows'
import { CANCEL_GRACE_MS, MAX_RUNNING, PANE, TAIL_LINES, WAKE_INLINE_CHARS, answers, chatEnv, delegateOf, fmtDur, hardKill, isLive, jobModel, logPush, logs, otherDir, patchJob, poolOf, queue, readCleared, readJobs, run, running, stripStamp, updateCleared, updateJobs, started } from './state'
import { QUOTA_HOLD_MS, ROOM_HOLD_MS, handOver, handing, latestId, quotaHit } from './dispatch'
import type { Pending, RunnerMeta } from './state'
import { mail } from './mail'

// ── the runner (timer context: outlives every dispatch) ──
async function runJob($: EngineInterface, p: Pending) {
  started.set(p.id, p)
  try { await runOne($, p) } finally { started.delete(p.id) }
}
async function runOne($: EngineInterface, p: Pending) {
  await patchJob($, p.id, j => ({ ...j, status: 'running', startedAt: Date.now(), step: 'starting…' }))
  if (p.cancelled) {
    running.delete(p.id)
    await patchJob($, p.id, j => ({ ...j, status: 'cancelled', endedAt: Date.now(), step: 'cancelled before start' }))
    if (!p.shadow) mail($, p.id, { text: `dispatch job ${p.id} (${p.who ?? p.delegate} · ${p.label}) CANCELLED\nCancelled by dispatch_cancel before it started: nothing ran.` })
    return pump($)
  }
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
  const env = chatEnv()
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
          mail($, p.id, {
            whileLive: true,
            text: `dispatch job ${p.id} (${p.delegate} · ${p.label}) is still running and has used 80% of its timeout${nth}.\n${stripStamp(line)}\nCheck dispatch_status({ id: "${p.id}" }) and decide now:\n- the transcript shows progress → dispatch_extend({ id: "${p.id}", seconds: N }); you will be woken again at 80% of the new limit;\n- it is stuck or looping → dispatch_cancel({ id: "${p.id}" }).\nDoing nothing lets the runner kill it at the limit (TIMEOUT).`,
          })
        }
        // A trial delegate reports every N tool steps; each report wakes the chat to judge the run.
        if (p.delegate === 'pi' && !p.shadow && line.includes('⏸ checkpoint:')) {
          checkpoints++
          const recent = (logs.get(p.id) ?? []).slice(-12, -1).map(stripStamp).join('\n')
          $.ui.toast(`${p.delegate} ${p.label}: checkpoint ${checkpoints}`)
          mail($, p.id, {
            whileLive: true,
            text: `dispatch job ${p.id} (${p.delegate} · ${p.label}) checkpoint ${checkpoints} — still running.\n${stripStamp(line)}\n\n— its last steps —\n${recent || '(none)'}\n\nJudge it now, from these lines alone unless they are unclear (then dispatch_status({ id: "${p.id}" })):\n- converging — new files, new commands, test output changing, edits inside the task → do nothing; the next checkpoint or the result wakes you;\n- going nowhere — the same files re-read, the same command re-run, edits outside the task, a plan that restarts → dispatch_cancel({ id: "${p.id}" }), then dispatch_grade({ id: "${p.id}", grade: "fail", note: "why" }) and re-dispatch narrower or on Codex / AGY.\nDo not wait for the loop guard when you can already see it.`,
          })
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
        const picked = /^dispatch: no --model given — using (\S+)/.exec(line)?.[1]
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
  let status: Job['status'] = stopped ? 'cancelled'
    : code === 0 ? 'done' : code === 3 ? 'denied' : code === 124 ? 'timeout' : code === 2 ? 'usage' : code === 130 ? 'cancelled' : 'failed'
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
      mail($, p.id, {
        text: `Shadow job ${p.id} (${p.label}) was stopped: pi called a write tool on a file outside its throwaway worktree:\n${where}\nThe file may have been changed by that call. Check it now (git diff / git status for that path), restore it if the change is not part of the real agent's work, and tell the user what you found.`,
      })
    }
    return
  }
  $.ui.status(undefined)
  const diag = tail.filter(l => !l.startsWith('[+')).slice(-6).join('\n')
  if (/status=QUOTA/.test(proof) && p.delegate !== 'pi') {   // nothing more goes to this wallet until then
    const roomNo = /\broom=no\b/.test(proof)
    const until = roomNo ? NaN : Date.parse(/\buntil=([^\s\]]+)/.exec(proof)?.[1] ?? '')
    const hold = roomNo ? ROOM_HOLD_MS : QUOTA_HOLD_MS
    quotaHit.set(p.delegate === 'agy' ? /\bpool=(\w+)/.exec(proof)?.[1] ?? poolOf(ran?.[1] ?? '') : p.delegate, { at: Date.now(), until: Number.isFinite(until) && until > Date.now() ? until : Date.now() + hold, ...(roomNo ? { room: true } : {}) })
  }
  let handed = stopped || status === 'done' ? '' : await handOver($, p, proof, diag)
  if (handed === 'moved') return
  if (handed === 'cancelled') {
    handed = '\nCancelled by dispatch_cancel before the next provider started.'
    status = 'cancelled'
    await patchJob($, p.id, j => ({ ...j, status: 'cancelled', step: 'cancelled before the next provider started' }))
  }
  const who = vibe ? `vibe ${jobModel(vibe)}` : p.who ?? p.delegate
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
  const body = answer.length > WAKE_INLINE_CHARS
    ? answer.slice(0, 2000) + `\n…\n[answer is ${answer.length} chars — full text via dispatch_status({ id: "${p.id}" })${outFile ? ' or the file ' + outFile : ''}]`
    : answer
  const hint = status === 'done' ? ''
    : /settings file is not for plugins/.test(diag) ? '\nClaude Code did not let the plugin start this job: its text names a Claude Code settings file, and plugins may not touch those. Nothing ran. Do that part yourself.'
    : status === 'denied' ? '\nagy denied actions — re-dispatch with edit: true if the task needs commands/edits.'
    : status === 'usage' && /is not signed in/.test(diag) ? '\nThe delegate CLI is signed out — nothing is wrong with the task. Tell the person (they sign in in a terminal).'
    : status === 'usage' ? '\nBad usage (unknown model id / prompt too big) — check probe.mjs and re-dispatch.'
    : /status=AUTH\b/.test(proof) ? '\nThe delegate CLI is signed out, so the run was stopped — nothing is wrong with the task. Tell the person (in a terminal: `codex login`, `agy` or `vibe --setup`).'
    : status === 'cancelled' ? '\nCancelled by dispatch_cancel.'
    : status === 'timeout' ? `\nTimed out at its limit${warnings ? ` after ${warnings} warning${warnings > 1 ? 's' : ''}` : ''} — partial edits may be in the tree (git status); re-dispatch with a larger timeout or a narrower task.`
    : `\nDispatch failed (exit ${code}) — ${/\broom=no\b/.test(proof) ? 'nothing was started: the wallet has no room for another job beside the running ones (§5)' : 'the proof line says why'}.`
  const logged = status === 'done' || status === 'cancelled' ? '' : '\nLogged to the failure log — /multiclaude results shows why runs fail and what to change in the prompt.'
  // Every finished job is graded once: grades decide who gets this kind of work.
  const looped = /status=LOOP/.test(proof), pi = p.delegate === 'pi'
  const infra = /status=(QUOTA|CAPACITY|AUTH|NO_RESULT)|could not start |infra=start/.test(proof) || !proof
  const grade = status === 'usage' || (infra && status !== 'cancelled') ? ''
    : status === 'cancelled' ? `\n${pi ? 'TRIAL delegate: if' : 'If'} you stopped it because it was stuck or off-task, record that — dispatch_grade({ id: "${p.id}", grade: "fail", note: "why" }); partial edits may be in the tree (git status).`
    : `${looped ? '\nThe loop guard stopped it: partial edits may be in the tree (git status). Dispatch it again narrower (one file, the exact test command) or to another provider.' : ''}\n${pi ? 'TRIAL delegate — nothing from pi is accepted unjudged. ' : ''}Check it yourself (read the diff, run the tests, hold its claims against the files), then grade it once: dispatch_grade({ id: "${p.id}", grade: "pass" | "rework" | "fail", gates: "what you ran and what it showed", note: "why" }) — pass = accepted as delivered · rework = usable only after a fix · fail = thrown away.`
  // An automatic edit job worked in a worktree of its own: how its result gets here.
  const tree = p.dropAfter ? /\bworktree=(.+?) base=(\w+)/.exec(proof) : null
  const script = `node "${$.plugin.root}/scripts/dispatch.mjs"`
  const take = !tree ? '' : /\bchanged=0\b/.test(proof.replace(/"[^"]*"/g, '')) ? `\nIt changed no file. Remove its worktree: ${script} --drop ${p.id}`
    : `\nIts changes are in a worktree, not here yet. Read them: git -C "${tree[1]}" add -A && git -C "${tree[1]}" diff --cached ${tree[2]}\nTake them over: ${script} --take ${p.id}   ·   throw them away: ${script} --drop ${p.id}`
  const moved = p.spec?.moves.length ? `\nHanded over: ${p.spec.moves.map(m => `${m.who}: ${m.why}`).join(' → ')} → ${p.who} ran it (first id ${p.spec.moves[0]?.id}).` : ''
  const head = `dispatch job ${p.id} (${who} · ${p.label}) ${status.toUpperCase()}`
  const ask = `${handed ? '' : moved}${hint}${handed}${logged}${take}${grade}${rated}`
  mail($, p.id, {
    text: `${head}\n${proof || diag}${ask}\n\n${body || '(no output)'}`,
    brief: `${head}: you have read its answer already.\n${proof || diag}${ask}`,
    ask, answer,
  })
}

export function pump($: EngineInterface) {
  if (run.pumping) return
  run.pumping = true
  try {
    while (queue.length && running.size - run.shadowLive < MAX_RUNNING) {
      const p = queue.shift()!
      running.set(p.id, { stop: () => { p.cancelled = true } })   // holds the slot until the runner is started
      void runJob($, p)
    }
    while (shadowQueue.length && run.shadowLive < shadowParallel()) {
      const p = shadowQueue.shift()!
      run.shadowLive++
      running.set(p.id, { stop: () => { p.cancelled = true } })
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
        if (m && m.session && run.mySession && !run.myChats.has(m.session)) continue   // another chat's job
        if (m?.background) continue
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
          id: m.id, delegate: delegateOf(m.delegate), model: m.model ?? '(default)', effort: m.effort ?? undefined,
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
  id = await latestId($, id)
  const qi = queue.findIndex(p => p.id === id)
  if (qi >= 0) {
    queue.splice(qi, 1)
    await updateJobs($, list => list.map((j): Job => (j.id === id ? { ...j, status: 'cancelled', endedAt: Date.now(), step: 'cancelled before start' } : j)))
    return `job ${id} removed from the queue`
  }
  const between = handing.get(id)
  if (between) { between.cancelled = true; return `job ${id}: cancelled; it does not go on to another provider` }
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
export const canCancel = (j: Job) => running.has(j.id) || handing.has(j.id) || queue.some(p => p.id === j.id) || (j.source === 'runner' && isLive(j))
export async function extendJob($: EngineInterface, id: string, seconds: number) {
  const safe = (await latestId($, String(id ?? ''))).replace(/[^A-Za-z0-9_.-]+/g, '_')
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

// Every job file in the jobs dir (any session, 14-day retention), newest first.
export async function listAllJobs($: EngineInterface) {
  if (!run.jobsDir) return 'jobs dir unknown'
  const entries = (await $.fs.list(run.jobsDir)).filter(e => e.kind === 'file' && e.name.endsWith('.json')).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 200)
  const now = Date.now()
  const rows: string[] = []
  for (const e of entries) {
    try { rows.push(jobFileRow(JSON.parse(await $.fs.read(`${run.jobsDir}/${e.name}`)) as RunnerMeta, now)) } catch { /* partial write */ }
  }
  return rows.length ? `${rows.length} job(s) in ${run.jobsDir} (answers in <id>.md, steps in <id>.log):\n${rows.join('\n')}` : 'no job files'
}
function jobFileRow(m: RunnerMeta, now: number) {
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
