// multiclaude hooks module — native, NON-BLOCKING delegate dispatch for Claude Code.
//
// The tools and the pane:
//   mcp__multiclaude__dispatch        enqueue a job on agy / codex / vibe / pi, return its id at once
//   mcp__multiclaude__dispatch_status progress + recent transcript of one job (any chat's) or a list of this chat's jobs, the answer once done
//   mcp__multiclaude__dispatch_cancel stop a running job (its own: kill; any other runner job: an <id>.cancel request)
//   mcp__multiclaude__dispatch_extend add time to a running job
//   mcp__multiclaude__dispatch_grade  record the orchestrator's verdict on a finished job (scripts/scorecard.mjs)
//   /delegates                         the Delegates pane: live provider · model · elapsed · step
//
// Vibe is graded for now. It runs without pi checkpoints or shadows.
// pi is a TRIAL delegate: the chat is also woken at every runner checkpoint of a
// pi job (to stop a run going nowhere), and a pi result asks for the gates and a grade.
//
// Why a queue: a tool.call hook has a 10 s own-time budget, so it cannot host a
// multi-minute CLI run. The hook only records the job; a runner tick started
// from session.start (a timer, which outlives any dispatch) spawns
// scripts/dispatch.mjs for each queued job, streams its progress into `$.state`,
// and when it ends wakes the chat with a plugin prompt carrying the proof line +
// the answer. The chat is never blocked, and nothing typed mid-turn kills a job.
//
// Every runner invocation with `--job` (the tool's, a backgrounded Bash job's, a
// workflow node's, a forwarder's) writes <id>.json / <id>.log / <id>.md under the
// jobs dir; the tick folds those files in, so the pane and dispatch_status show
// ALL delegate runs, whichever way they were launched.
import type { Register } from 'claude-code'
import type { Job, Settings, UsagePeriod, UsageView } from '../types'
import { FORWARDER, agentRows, agentStepAt, agentUsd, isAgentRow, orchestrateAsked, priceAgent, reconcileAgents, steerModel, stepOf, topFamily } from './agents'
import { MASCOT_HOLD_MS, actorOf, actors, checkInbox, checkMascots, inboxCallEnd, inboxCallStart, inboxCheck, inboxTurnEnd, inboxTurnStart, publishInbox, publishMascots, setActor, setInbox, thinkLater, toolState, writeInbox, writeMascots } from './herdr'
import { answerOf, cancelJob, enqueueDispatch, extendJob, jobFileStatus, listAllJobs, maybeAutoClose, pump, resultLines, scanRunnerJobs, transcriptOf } from './jobs'
import type { DispatchInput } from './jobs'
import { ONBOARDED, ONBOARD_TEXT, PERIOD_ORDER, USAGE_VIEW_KEY, WALLETS, autoSwitchTick, noteModel, openCompanions, openWallets, probeCard, readUsageView, refreshUsage, refreshWallets, runScript, scoreCache, splitArgs, updateUsageView } from './loaders'
import { NO_SHADOW, PI_OFF, READ_ONLY_AGENT, autoReview, checkPi, enqueueShadow, recordReference, reviewJobs, readAddons, shadowParallel, shadowWaiting, shadowed, shadowedOnce, shadowsOn, structuredOut } from './shadows'
import { DEFAULT_SETTINGS, SETTINGS_KEY, TAIL_LINES, answers, briefOf, costText, fmtDur, hardKill, isLive, logPush, openPane, patchJob, queue, readJobs, run, running, saveSettings, summary, syncSettings, syncSteer, syncWalletRows, updateJobs, updateSettings, withCost } from './state'
import { CANCEL_DESCRIPTION, EXTEND_DESCRIPTION, STATUS_DESCRIPTION, dispatchDescription, gradeDescription, inputSchema } from './tools'
import { CAUSES, KINDS } from '../scripts/lib/words.mjs'
import { shown } from './ui/colors'
import { HELP, helpText } from './ui/help'
import { drawDelegates } from './ui/delegates'
import { drawSetup } from './ui/setup'
import { drawWallets } from './ui/wallets'
import { drawHelp } from './ui/help-pane'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    run.sessionStartedAt = Date.now()
    try { run.mySession = await $.session.id() } catch { run.mySession = '' }
    run.myProject = typeof e.cwd === 'string' ? e.cwd : ''
    // Settings saved in an earlier session, then which add-ons are on: the tool texts depend on it.
    try {
      const saved = (await $.store.get(SETTINGS_KEY)) as Partial<Settings> | undefined
      run.cfg = { ...DEFAULT_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) }
    } catch { run.cfg = DEFAULT_SETTINGS }
    await updateSettings($, () => run.cfg).catch(() => undefined)
    await readAddons($)
    await $.tool.register({ name: 'dispatch', description: dispatchDescription(!!run.piOn), inputSchema: inputSchema(!!run.piOn), isDeferred: false })
    await $.tool.register({
      name: 'dispatch_status', description: STATUS_DESCRIPTION, isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'job id (from dispatch, a wake-up or a list); any chat\'s job. Omit to list this chat\'s jobs' },
          all: { type: 'boolean', description: 'rarely needed: with no id, list EVERY chat\'s jobs of the last 14 days (often 100+ rows, ~15k tokens) instead of this chat\'s. Only when the person asks about another chat\'s or an older job and has no id; never to check your own jobs' },
        },
      },
    })
    await $.tool.register({
      name: 'dispatch_cancel', description: CANCEL_DESCRIPTION, isDeferred: false,
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    })
    await $.tool.register({
      name: 'dispatch_grade', description: gradeDescription(!!run.piOn), isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'job id of the finished run' },
          grade: { type: 'string', enum: ['pass', 'rework', 'fail'], description: 'pass = accepted as delivered · rework = usable only after a fix · fail = thrown away' },
          gates: { type: 'string', description: 'What you checked and what it showed, e.g. "node --test 14/14 green; diff read; report matches the files".' },
          note: { type: 'string', description: 'Why this grade: what was wrong or missing, or what stood out.' },
          vs: { type: 'string', description: 'Job id of another model\'s run of the same task (a bake-off pair).' },
          kind: { type: 'string', enum: [...KINDS], description: 'What the task was: review · bugfix · feature · refactor · tests · docs · ops (deploy / config / infrastructure) · research · other.' },
          cause: { type: 'string', enum: Object.keys(CAUSES), description: 'For rework / fail, the main reason it fell short: loop (went in circles, ran out of steps or time) · misread (the task or the place) · knowledge (of the repo, a tool, the domain) · broke (wrong change) · unfinished · false-claim (report not backed by its steps) · gave-up · tooling (misused its tools) · infra (provider / gateway) · env (the run lacked a file, login or tool the task needed — infra and env count for nobody). A pass is none.' },
        },
        required: ['id', 'grade'],
      },
    })
    await $.tool.register({
      name: 'dispatch_extend', description: EXTEND_DESCRIPTION, isDeferred: false,
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'job id' },
          seconds: { type: 'number', description: 'seconds to add to the job\'s timeout' },
        },
        required: ['id', 'seconds'],
      },
    })
    await $.command.register({
      name: 'delegates',
      description: 'Open the Delegates pane: live delegate jobs with model, elapsed time and current step',
      immediate: true,   // opens mid-turn too, without waiting for (or starting) a model turn
      argumentHint: '[settings]',
    })
    await $.command.register({
      name: 'multiclaude:help',
      description: 'multiclaude help: every command, pane hotkey and model tool, in a pane',
      immediate: true,
    }).catch(() => undefined)
    await $.command.register({
      name: 'wallets',
      description: 'Open the Wallets pane: live Claude (per account) / Codex / AGY usage bars, from the cached snapshot',
      immediate: true,
    })
    try {
      const uv = (await $.store.get(USAGE_VIEW_KEY)) as Partial<UsageView> | undefined
      if (uv && typeof uv === 'object') await updateUsageView($, v => ({ period: PERIOD_ORDER.includes(uv.period as UsagePeriod) ? uv.period as UsagePeriod : v.period, split: typeof uv.split === 'boolean' ? uv.split : v.split }))
    } catch { /* defaults */ }
    try {
      const r = await $.process.run(['node', `${$.plugin.root}/scripts/dispatch.mjs`, '--jobs-dir'], { timeoutMs: 15_000 })
      run.jobsDir = r.exitCode === 0 ? r.stdout.trim() : ''
    } catch { run.jobsDir = '' }
    try {
      const r = await $.process.run(['node', `${$.plugin.root}/scripts/usage-snapshot.mjs`, '--herdr'], { timeoutMs: 15_000 })
      run.inHerdr = r.exitCode === 0 && r.stdout.trim() === 'herdr'
    } catch { run.inHerdr = false }
    run.mainLabel = (e.cwd ?? '').split(/[\\/]/).filter(Boolean).pop() || 'chat'
    if (shadowsOn()) void checkPi($)
    if (run.inHerdr) void checkMascots($)
    if (run.inHerdr) void checkInbox($, e.cwd ?? '')
    if (run.cfg.statusline === false) void syncWalletRows($)   // the flag file follows the saved setting (a cleared cache dir, another machine)
    void syncSteer($)
    // Onboarding: until the person has run /multiclaude:setup once, say plainly
    // that nothing in their setup was changed and where to look first.
    const onboarded = await $.store.get(ONBOARDED).catch(() => true)
    if (!onboarded) {
      $.ui.toast(ONBOARD_TEXT)
      $.ui.status('multiclaude: not set up yet — /multiclaude:setup (read-only check)')
    }
    // Mark rows a previous module instance left running (a reload dropped them).
    await updateJobs($, list => list.map((j): Job => isLive(j) && j.source !== 'runner' && !isAgentRow(j) && !running.has(j.id) && !queue.some(p => p.id === j.id)
      ? { ...j, status: 'failed', endedAt: Date.now(), step: 'lost on reload' } : j)).catch(() => undefined)
    // Subagent rows outlive a reload (the agents do); keep tracking the live ones.
    for (const j of await readJobs($).catch(() => [] as Job[])) if (isAgentRow(j) && isLive(j)) agentRows.add(j.id)
    // The runner tick: start queued jobs, fold in runner-launched jobs, redraw timers while any runs.
    let tick = 0
    $.clock.every(1000, () => {
      pump($)
      for (const [id, k] of hardKill) if (Date.now() >= k.at) { hardKill.delete(id); k.kill() }
      if (tick++ % 3 === 0) void scanRunnerJobs($)
      if (Date.now() >= run.autoNextAt) void autoSwitchTick($)
      if (tick % 5 === 0) void maybeAutoClose($).catch(() => undefined)
      if (tick % 5 === 2) void reconcileAgents($).catch(() => undefined)
      if (tick % 5 === 3) void syncSettings($).catch(() => undefined)
      if (shadowsOn() && run.piReady === false && Date.now() >= run.piCheckAt) { run.piCheckAt = Date.now() + 300_000; void checkPi($) }
      if (run.autoReviewAsked && !run.autoReviewBusy) { const a = run.autoReviewAsked; run.autoReviewAsked = null; void autoReview($, a) }
      else if (shadowsOn() && run.cfg.shadowAutoReview !== false && tick % 600 === 120) void autoReview($)
      if (run.inHerdr && Date.now() >= run.mascotsCheckAt) void checkMascots($)
      if (run.mascotsOn) void publishMascots($, tick % 2 === 0).catch(() => undefined)
      if (run.inboxOn) void publishInbox($).catch(() => undefined)
      if (Date.now() >= run.walletsNextAt) {
        run.walletsNextAt = Date.now() + 30_000
        void $.ui.panes().then(ps => { if (ps.some(p => p.id === WALLETS)) void refreshWallets($) }).catch(() => undefined)
      }
      if (Date.now() >= run.usageNextAt) {
        run.usageNextAt = Date.now() + 300_000
        void $.ui.panes().then(async ps => { if (ps.some(p => p.id === WALLETS)) void refreshUsage($, (await readUsageView($)).period) }).catch(() => undefined)
      }
      void readJobs($).then(list => {
        if (list.some(isLive)) $.ui.invalidate('ui.render')
      }).catch(() => undefined)
    })
    return next(e)
  })

  on('command.run', { command: 'delegates' }, async ($, e) => {
    const opened = await openPane($, /^\s*settings\b/.test(e.args ?? '') ? { mode: 'settings' } : { mode: 'list' })
    return { text: opened.isPlaced ? 'Delegates pane opened.' : `Delegates pane waits: ${opened.reason}` }
  })
  on('command.run', { command: 'wallets' }, async $ => {
    const opened = await openWallets($)
    return { text: opened.isPlaced ? 'Wallets pane opened.' : `Wallets pane waits: ${opened.reason}` }
  })
  // /multiclaude:help: the help pane; as text where no pane can be placed.
  on('command.run', { command: 'multiclaude:help' }, async $ => {
    const opened = await $.ui.open({ id: HELP, title: 'multiclaude help' }).catch(() => ({ isPlaced: false }))
    return opened.isPlaced ? { text: 'multiclaude help opened in a pane (d Delegates · w Wallets).' } : shown($, { text: helpText(!!run.piOn) })
  }).catch(($, e, next) => next(e))

  // ── Stats commands answered by the module: the script runs and its output is
  // printed as the command's own output — no model turn, no tokens. Each
  // command is also a skill (skills/<name>/SKILL.md), which stays the fallback
  // on hosts that do not load plugin modules and whenever this hook fails.
  on('command.run', { command: 'multiclaude:quota' }, async ($, e) =>
    shown($, await runScript($, 'skills/quota/quota.mjs', splitArgs(e.args), 'reading wallet quotas…', 180_000)),
  ).catch(($, e, next) => next(e))
  on('command.run', { command: 'multiclaude:usage' }, async ($, e) =>
    shown($, await runScript($, 'scripts/tracker.mjs', splitArgs(e.args), 'counting tokens…', 300_000)),
  ).catch(($, e, next) => next(e))
  on('command.run', { command: 'multiclaude:setup' }, async ($, e) => {
    if (/^\s*companions\s*$/.test(e.args ?? '')) {
      const opened = await openCompanions($).catch(() => ({ isPlaced: false as const, reason: 'no pane surface' }))
      if (opened.isPlaced) return { text: 'Setup pane opened: the companions menu (a key installs or removes one).' }
      return shown($, await runScript($, 'scripts/setup.mjs', ['companions'], 'listing the companions…', 30_000))
    }
    const r = await runScript($, 'scripts/setup.mjs', splitArgs(e.args), 'checking the multiclaude environment…', 300_000)
    await $.store.set(ONBOARDED, Date.now()).catch(() => undefined)
    return shown($, r)
  }).catch(($, e, next) => next(e))
  // A bare command shows a short card without a model turn. Only the next turn
  // gets the full probe and the rules. With a task the skill runs as usual.
  on('command.run', { command: 'multiclaude:orchestrate' }, async ($, e, next) => {
    orchestrateAsked($)
    if ((e.args ?? '').trim()) return next(e)
    const root = $.plugin.root
    const [full, card] = await Promise.all([
      runScript($, 'scripts/probe.mjs', [], 'probing delegates…', 120_000),
      probeCard($),
    ])
    const probe = full.text.replaceAll('${CLAUDE_PLUGIN_ROOT}', root)
    const skill = (await $.fs.read(`${root}/skills/orchestrate/SKILL.md`))
      .replace(/^---\n[\s\S]*?\n---\n/, '')
      .replaceAll('${CLAUDE_PLUGIN_ROOT}', root)
      .trim()
    let underWay = false
    try { const m = await $.session.messages(); underWay = Array.isArray(m) && m.some(x => x.role === 'assistant') } catch { /* no transcript to read */ }
    const intro = 'The person switched orchestration on with /multiclaude:orchestrate. From now on, for the rest of this session, follow the orchestrate rules below. ' +
      'Delegating is the default and needs no confirmation: do not ask whether to delegate, which delegate to use or whether to split — classify, dispatch and report (§1–§2). ' +
      "Only the Workflow fan-out question of §2 is still asked. §0.1 is already done: the probe block below is this session's result — do not run the probe again; act on it per §0.2." +
      (underWay ? " This covers the work already under way in this conversation: when the person's next message continues it, split what is left across the delegates and dispatch it without asking first." : '')
    return shown($, {
      text: `${card ? card + '\n\n' : ''}Orchestration is on for this chat (no model turn spent): your next message is routed to the delegates.`,
      context: [`${intro}\n\n${probe}\n\n${skill}`],
    })
  }).catch(($, e, next) => next(e))
  // /multiclaude:failures [N] [--since 7d] — the runner's failure log, why each
  // class happens and what to change in the prompt (no model turn).
  // /multiclaude:failures review — one AGY job reads the log against the
  // orchestrate prompt rules and proposes fixes; its answer wakes the chat.
  on('command.run', { command: 'multiclaude:failures' }, async ($, e) => {
    const args = splitArgs(e.args)
    if (args[0] !== 'review') return shown($, await runScript($, 'scripts/failures.mjs', args, 'reading the failure log…', 60_000))
    const r = await runScript($, 'scripts/failures.mjs', ['--review-prompt', ...args.slice(1)], 'building the review prompt…', 60_000)
    if (/^NO_FAILURES/.test(r.text)) return { text: `No failed runs to review (${r.text.replace(/^NO_FAILURES\s*/, '')}).` }
    if (!/^You are reviewing/.test(r.text)) return r   // the script failed: show why
    const q = await enqueueDispatch($, { delegate: 'agy', prompt: r.text, label: 'failure log review' })
    return { text: 'deny' in q ? q.deny : `Failure log review queued on AGY (default band) as job ${q.id}. Its report arrives as a message when it finishes; progress in /delegates.` }
  }).catch(($, e, next) => next(e))
  // /multiclaude:shadow [7d|30d|all] — the shadow pairs: how pi did beside the real agents, per rules version (no model turn).
  // /multiclaude:shadow on|off — setting 8. /multiclaude:shadow auto on|off — the automatic review of the
  // unrated pairs (on by default while shadows are on; bare `auto` asks the script whether one is due — --dry —, `auto --force` runs one in the background).
  // /multiclaude:shadow review [N] — one AGY job reads the newest pairs and
  // proposes changes to the pi working rules; its answer wakes the chat.
  on('command.run', { command: 'multiclaude:shadow' }, async ($, e) => {
    if (run.piOn === false) return { text: PI_OFF }
    const args = splitArgs(e.args)
    if (args[0] === 'parallel') {
      if (args.length > 2 || (args.length === 2 && (!/^[+-]?\d+$/.test(args[1]!) || !Number.isFinite(Number(args[1])))))
        return { text: 'Usage: /multiclaude:shadow parallel [N] — integer N, clamped to 1–8.' }
      if (args.length === 2) await saveSettings($, { shadowParallel: shadowParallel(Number(args[1])) })
      else await syncSettings($)
      return { text: `Shadows: up to ${shadowParallel()} at once, ${shadowWaiting()} may wait — in every open chat within a few seconds.` }
    }
    if (args[0] === 'auto' && (args[1] === 'on' || args[1] === 'off') && args.length === 2) {
      await saveSettings($, { shadowAutoReview: args[1] === 'on' })
      return { text: args[1] === 'on'
        ? 'Automatic review on: while shadows are on, the unrated pairs (the shadow and the agent it ran beside) go to one AGY job when 6 wait, at most hourly — or one has waited a day — and its verdicts (grade, cause, task kind) are recorded as ratings by review:<model>. Task text, both answers and the shadow\'s steps go to that provider. /multiclaude:shadow auto shows whether one is due; auto --force runs one now.'
        : 'Automatic review off: unrated pairs wait for /multiclaude:shadow review or a rating by hand.' }
    }
    // Bare `auto` (any flags but --force) only asks whether a review is due (--dry). A run is long — one
    // AGY job, then headless Claude — so `auto --force` hands it to the tick (autoReviewAsked), which runs it in the background.
    if (args[0] === 'auto') {
      if (!args.includes('--force')) return shown($, await runScript($, 'scripts/shadow.mjs', [...args.filter(a => a !== '--dry'), '--dry'], 'reading the shadow records…', 60_000))
      if (run.autoReviewBusy || run.autoReviewAsked) return { text: 'An automatic review is already running in this chat.' }
      run.autoReviewAsked = args
      return { text: 'Shadow review started in the background: the unrated pairs (task, both answers, the shadow\'s steps) go to one AGY job, else headless Claude; its verdicts are recorded as ratings. /multiclaude:shadow shows them when it ends.' }
    }
    if (args[0] === 'on' || args[0] === 'off') {
      await saveSettings($, { shadow: args[0] === 'on' })
      if (args[0] === 'off') return { text: 'Shadows are off: no pi run is started beside an agent. The records stay (/multiclaude:shadow).' }
      const ok = await checkPi($)
      return { text: ok
        ? `Shadows are on: every Codex / AGY job (dispatch tool, Bash runner, forwarder) and every Claude subagent also runs once on pi, up to ${shadowParallel()} at once per chat (${shadowWaiting()} may wait), and both results are recorded — in this chat now, in every other open chat within a few seconds, and in later ones. Each shadow is a paid pi run. /multiclaude:shadow off stops it everywhere.`
        : 'Shadows are switched on, but pi is not installed or lists no model (pi --list-models), so nothing is started.' }
    }
    if (args[0] !== 'review') return shown($, await runScript($, 'scripts/shadow.mjs', args, 'reading the shadow records…', 60_000))
    const r = await runScript($, 'scripts/shadow.mjs', ['review-prompt', ...args.slice(1)], 'building the review prompt…', 60_000)
    if (/^NO_PAIRS/.test(r.text)) return { text: `No pairs to review (${r.text.replace(/^NO_PAIRS\s*/, '')}).` }
    if (!/^You are tuning/.test(r.text)) return r   // the script failed: show why
    const q = await enqueueDispatch($, { delegate: 'agy', prompt: r.text, label: 'shadow pairs review' })
    if (!('deny' in q)) reviewJobs.add(q.id)
    return { text: 'deny' in q ? q.deny : `Shadow review queued on AGY (default band) as job ${q.id}: the newest pairs (task, both answers, the shadow's steps) go to that provider. Its verdicts are recorded as ratings of those pi runs; its proposals for the pi working rules arrive as a message, and nothing is changed by itself.` }
  }).catch(($, e, next) => next(e))
  // /multiclaude:scorecard [7d|30d|all] [--delegate d] — runs, grades, bake-offs and the trial verdict (no model turn).
  on('command.run', { command: 'multiclaude:scorecard' }, async ($, e) =>
    shown($, await runScript($, 'scripts/scorecard.mjs', splitArgs(e.args).filter(a => a !== 'grade'), 'reading the scorecard…', 60_000)),
  ).catch(($, e, next) => next(e))
  on('command.run', { command: 'multiclaude:probe' }, async ($, e) =>
    shown($, await runScript($, 'scripts/probe.mjs', splitArgs(e.args), 'probing delegates…', 720_000)),
  ).catch(($, e, next) => next(e))
  on('command.run', { command: 'multiclaude:accounts' }, async ($, e) => {
    const a = splitArgs(e.args)
    // `run` needs the terminal and plain `auto` loops forever; neither belongs in a command's output.
    if (a[0] === 'run' || (a[0] === 'auto' && !a.includes('--once')))
      return { text: `Run this in a terminal instead:\n  node "${$.plugin.root}/scripts/accounts.mjs" ${a.join(' ')}\n(auto-switch already runs inside Claude Code every 60 s: /multiclaude:accounts auto --once --dry-run shows its next decision)` }
    const r = await runScript($, 'scripts/accounts.mjs', a, 'reading Claude accounts…', 90_000)
    if (a[0] === 'switch' || a[0] === 'add') run.autoNextAt = Date.now() + 20_000
    return shown($, r)
  }).catch(($, e, next) => next(e))

  // ── Claude subagents: a row per spawn, its tool calls as live steps, ended by its last turn ──
  on('agent.spawn', async ($, e, next) => {
    const model = steerModel(e.parentModel, e.model, e.subagentType, run.cfg.steer)
    const r = await next(model ? { ...e, model } : e)
    if (r.deny !== undefined || !r.agentId || FORWARDER.test(e.subagentType ?? '')) return r
    const id = r.agentId
    agentRows.add(id)
    const steered = model ? `${topFamily(e.parentModel)} → ${model}` : undefined
    const row: Job = {
      id, delegate: 'claude', model: r.model || model || e.model || e.parentModel || 'claude', label: (e.description || e.subagentType || 'subagent').slice(0, 60),
      brief: briefOf(e.prompt ?? ''), agentType: e.subagentType || 'general-purpose',
      startedAt: Date.now(), status: 'running', steered, step: steered ? `started · steered ${steered}` : 'started', proof: '', source: 'agent',
    }
    void updateJobs($, list => [...list.filter(j => j.id !== id), row].slice(-60)).catch(() => undefined)
    setActor(id, { kind: 'subagent', parent: actorOf((e as { agentId?: string }).agentId) ?? 'main', label: row.label, model: row.model, state: 'thinking', detail: row.brief ?? '', ended: null }, $)
    // A pi shadow beside it (setting 8) — not beside a driver that only forwards to a delegate: that job gets its own.
    const type = row.agentType ?? ''
    if (shadowsOn() && run.piReady === true && e.prompt && !shadowedOnce.has(id) && !NO_SHADOW.test(type) && !/^(agy|codex|pi|vibe):/.test(row.label)) {
      shadowedOnce.add(id)
      // The chat's project dir, named: the snap and the runner must not depend on the module's own cwd.
      const sid = await enqueueShadow($, { of: id, prompt: String(e.prompt), label: row.label, edit: !READ_ONLY_AGENT.test(type), cwd: run.myProject || undefined, asOf: Date.now() }).catch(() => null)
      if (sid) shadowed.set(id, { prompt: String(e.prompt), label: row.label, type })
    }
    return r
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    if (e.tool === 'Skill' && /^(multiclaude:)?orchestrate$/.test(String((e as unknown as { skill?: unknown }).skill ?? ''))) orchestrateAsked($)
    if (id && agentRows.has(id)) {
      if (String(e.tool) === 'StructuredOutput' && shadowed.has(id)) {   // a Workflow agent's schema tool: not in the engine's tool names
        try {
          const { tool: _tool, agentId: _agent, ...input } = e as unknown as Record<string, unknown>
          structuredOut.set(id, JSON.stringify(input, null, 1).slice(0, 30_000))
        } catch { /* the answer stays empty */ }
      }
      const step = stepOf(e as unknown as Record<string, unknown>)
      logPush(id, step)
      const now = Date.now()
      if (now - (agentStepAt.get(id) ?? 0) >= 1000) {
        agentStepAt.set(id, now)
        void patchJob($, id, j => (isLive(j) ? { ...j, step } : { ...j, step, status: 'running', endedAt: undefined }))
      }
    }
    // herdr inbox: a question / plan the chat puts to the person (a no-op unless the inbox is on)
    const ib = run.inboxOn && id === undefined
    if (ib) inboxCallStart($, e.tool, e as unknown as Record<string, unknown>)
    // herdr mascots: what the chat / this subagent is doing (a no-op unless the companion is on)
    const mid = run.mascotsOn ? actorOf(id) : undefined
    if (!mid) { const r = await next(e); if (ib) inboxCallEnd($); return r }
    try { const rec = e as unknown as Record<string, unknown>; setActor(mid, { state: toolState(e.tool, rec), detail: stepOf(rec) }, $) } catch { /* the tool runs regardless */ }
    const r = await next(e)
    if (ib) inboxCallEnd($)
    try {
      // A foreground helper call returns when the helpers are done; anything else goes back to thinking.
      const failed = 'isError' in r && r.isError === true
      const a = actors.get(mid)
      if (a && a.ended == null) {
        if (failed) setActor(mid, { state: 'error' }, $)
        else if (Date.now() - a.since < MASCOT_HOLD_MS) thinkLater.set(mid, { at: a.since + MASCOT_HOLD_MS, since: a.since })
        else setActor(mid, { state: 'thinking', detail: '' }, $)
      }
    } catch { /* never change the result */ }
    return r
  }).catch(($, e, next) => (next.called ? Promise.reject(new Error('tool.call hook failed after the tool ran')) : next(e)))

  on('turn.complete', async ($, e, next) => {
    noteModel(e.usage?.model)
    const id = e.agentId
    if (id && agentRows.has(id)) {
      const reason = 'reason' in e ? e.reason : 'refusal'
      const status: Job['status'] = e.isAborted || reason === 'aborted' ? 'cancelled' : reason === 'answer' ? 'done' : 'failed'
      answers.set(id, { code: status === 'done' ? 0 : 1, answer: String(e.answer ?? '').trimEnd(), proof: '', tail: [] })
      resultLines.delete(id)
      const secs = Math.round((e.durationMs ?? 0) / 1000)
      const tok = e.usage?.output_tokens
      const summaryLine = withCost([reason === 'answer' ? 'answered' : reason, tok ? `${tok.toLocaleString('en-US')} output tokens` : '', secs ? fmtDur(secs) : ''].filter(Boolean).join(' · '), agentUsd.has(id) ? costText(agentUsd.get(id) as number) : undefined)
      void patchJob($, id, j => ({ ...j, status, endedAt: Date.now(), step: summaryLine, proof: summaryLine, model: e.usage?.model || j.model }))
        .then(() => (e.usage ? priceAgent($, id, e.usage) : undefined)).catch(() => undefined)
      setActor(id, { state: status === 'done' ? 'done' : 'error', detail: summaryLine, ended: Date.now(), ...(e.usage?.model ? { model: e.usage.model } : {}) }, $)
      const sh = shadowed.get(id)
      if (sh) {
        shadowed.delete(id)
        const structured = structuredOut.get(id)
        structuredOut.delete(id)
        const u = e.usage
        void recordReference($, {
          pair: id, role: 'reference', job: id, delegate: 'claude', model: u?.model ?? null, kind: sh.type, label: sh.label,
          edit: !READ_ONLY_AGENT.test(sh.type), shell: !READ_ONLY_AGENT.test(sh.type),
          status: status === 'done' ? 'SUCCESS' : status.toUpperCase(), dur: Math.round((e.durationMs ?? 0) / 100) / 10,
          in: u?.input_tokens ?? null, out: u?.output_tokens ?? null, cached: u?.cache_read_input_tokens ?? null, cacheWrite: u?.cache_creation_input_tokens ?? null,
          tokens: u ? (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) : null,
          prompt: sh.prompt, answer: String(e.answer ?? '').trim() || structured || '',
        })
      }
    }
    // herdr mascots: the chat finished its turn
    if (run.mascotsOn && e.agentId === undefined) {
      const reason = 'reason' in e ? e.reason : 'refusal'
      const state = e.isAborted || reason === 'aborted' ? 'idle' : reason === 'answer' ? ((run.ctxPct ?? 0) >= 80 ? 'context-nearly-full' : 'done') : 'error'
      setActor('main', { state, detail: '', ...(e.usage?.model ? { model: e.usage.model } : {}) }, $)
    }
    // herdr inbox: what the chat answered
    if (run.inboxOn && e.agentId === undefined) await inboxTurnEnd($, String(e.answer ?? ''), e.isAborted ? 'aborted' : 'reason' in e ? e.reason : 'refusal', e.usage?.model)
    return next(e)
  }).catch(($, e, next) => next(e))

  // ── herdr mascots: turns, permission asks, compaction, context, typing (no-ops unless the companion is on) ──
  on('tool.check', async ($, e, next) => {
    const r = await next(e)
    try {
      const id = run.mascotsOn ? actorOf(e.agentId) : undefined
      if (id && r.decision === 'ask') setActor(id, { state: 'waiting-for-you', detail: `permission: ${e.tool}` }, $)
    } catch { /* never block a check */ }
    if (run.inboxOn && e.agentId === undefined) inboxCheck($, e.tool, e.input, e.tool_use_id, r.decision)
    return r
  })

  on('turn.start', async ($, e, next) => {
    const r = await next(e)
    const id = run.mascotsOn ? actorOf(e.agentId) : undefined
    if (id) setActor(id, { state: 'thinking', detail: '', ended: null }, $)
    if (run.inboxOn && e.agentId === undefined) inboxTurnStart($, String(e.text ?? ''))
    return r
  }).catch(($, e, next) => next(e))

  on('session.compact', async ($, e, next) => {
    const id = run.mascotsOn ? actorOf(e.agentId) : undefined
    if (id) setActor(id, { state: 'compacting', detail: '' }, $)
    const r = await next(e)
    if (id) setActor(id, { state: 'thinking' }, $)
    return r
  }).catch(($, e, next) => next(e))

  on('session.measure', async ($, e, next) => {
    const pct = e.context?.percent
    if (typeof pct === 'number' && Math.round(pct) !== run.ctxPct) { run.ctxPct = Math.round(pct); if (run.mascotsOn) run.mascotsDirty = true }
    return next(e)
  }).catch(($, e, next) => next(e))

  // The person typing in the prompt box while the chat waits.
  on('prompt.edit', async ($, e, next) => {
    const a = run.mascotsOn ? actors.get('main') : undefined
    if (a && /^(?:idle|done|greeting|context-nearly-full|error)$/.test(a.state)) setActor('main', { state: 'typing', detail: '' }, $)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('session.end', async ($, e, next) => {
    if (run.mascotsOn) { run.mascotsOn = false; run.mascotsSent = ''; await writeMascots($, null).catch(() => undefined) }
    // herdr inbox: a /clear or a resume goes on in the same terminal under a new session id (no session.start
    // follows): the card starts over. Any other end takes it away.
    if (run.inboxOn && (e.reason === 'clear' || e.reason === 'resume')) {
      const r = await next(e)
      setInbox($, { session: await $.session.id().catch(() => ''), prompt: '', promptFrom: 'unknown', outcome: '', final: '', ask: null },
        { n: 0, state: 'ended', startedAt: null, endedAt: null, reason: null })
      return r
    }
    if (run.inboxOn) { run.inboxOn = false; run.inboxSent = ''; await writeInbox($, null, 'null').catch(() => undefined) }
    return next(e)
  }).catch(($, e, next) => next(e))

  // ── herdr inbox: a prompt the person did not type (a wake, a notice) starts the next turn ──
  on('prompt.submit', async ($, e, next) => {
    if (run.inboxOn && !e.command) run.inboxNextMeta = e.isMeta === true
    return next(e)
  }).catch(($, e, next) => next(e))

  // ── herdr inbox: where the main chat keeps its plan (the plan-mode reminder names the file) ──
  on('prompt.attachment', async ($, e, next) => {
    if (run.inboxOn && e.agentId === undefined && (e.type === 'plan_mode' || e.type === 'plan_mode_reentry') && e.detail?.planFilePath) run.inboxPlanFile = e.detail.planFilePath
    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'mcp__multiclaude__dispatch' }, async ($, e) => {
    const input = { ...(e as unknown as DispatchInput), parent: e.agentId, shadow: true }
    const r = await enqueueDispatch($, input)
    return 'deny' in r ? r : { result: r.text }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${$.plugin.name}: dispatch could not be queued` }))

  on('tool.call', { tool: 'mcp__multiclaude__dispatch_status' }, async ($, e) => {
    const { id, all } = e as unknown as { id?: string; all?: boolean }
    if (!id && all) return { result: await listAllJobs($) }
    await scanRunnerJobs($)
    const list = (await readJobs($)).filter(j => !isAgentRow(j))
    const now = Date.now()
    if (!id) {
      const rows = [...list].sort((a, b) => b.startedAt - a.startedAt).slice(0, 20)
      return { result: rows.length ? rows.map(j => summary(j, now)).join('\n') : 'no delegate jobs yet' }
    }
    const j = list.find(x => x.id === id)
    if (!j) return { result: (await jobFileStatus($, id)) ?? `no job ${id}` }
    const head = summary(j, now)
    const transcript = await transcriptOf($, id)
    const recent = transcript.slice(-TAIL_LINES).join('\n')
    if (isLive(j)) return { result: `${head}\n\n— live transcript (last ${Math.min(TAIL_LINES, transcript.length)} of ${transcript.length} lines) —\n${recent || '(nothing yet)'}` }
    const answer = await answerOf($, j)
    return { result: `${head}\n\n${answer ?? '(answer not available — the job file is gone)'}${j.status !== 'done' && recent ? '\n\n— transcript tail —\n' + recent : ''}` }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${$.plugin.name}: status lookup failed` }))

  on('tool.call', { tool: 'mcp__multiclaude__dispatch_cancel' }, async ($, e) =>
    ({ result: await cancelJob($, String((e as unknown as { id: string }).id ?? '')) }),
  ).catch(($, e, next) => (next.called ? next(e) : { deny: `${$.plugin.name}: cancel failed` }))

  on('tool.call', { tool: 'mcp__multiclaude__dispatch_grade' }, async ($, e) => {
    const g = e as unknown as { id?: string; grade?: string; gates?: string; note?: string; vs?: string; kind?: string; cause?: string }
    const id = String(g.id ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_')
    const grade = String(g.grade ?? '')
    if (!id || !['pass', 'rework', 'fail'].includes(grade)) return { result: 'dispatch_grade needs id and grade: pass | rework | fail' }
    if (running.has(id) || queue.some(p => p.id === id)) return { result: `job ${id} has not finished — grade it once its result is in (or dispatch_cancel it first)` }
    const argv = ['node', `${$.plugin.root}/scripts/scorecard.mjs`, 'grade', id, grade]
    if (g.cause && !Object.hasOwn(CAUSES, g.cause)) return { result: `dispatch_grade: cause is one of ${Object.keys(CAUSES).join(', ')}` }
    for (const k of ['gates', 'note', 'vs', 'kind', 'cause'] as const) if (g[k]) argv.push(`--${k}`, String(g[k]).slice(0, 600))
    const r = await $.process.run(argv, { timeoutMs: 20_000 })
    scoreCache.clear()
    return { result: (r.exitCode === 0 ? r.stdout : r.stderr || r.stdout).trim() || `scorecard exited ${r.exitCode}` }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${$.plugin.name}: grade could not be recorded` }))

  on('tool.call', { tool: 'mcp__multiclaude__dispatch_extend' }, async ($, e) => {
    const { id, seconds } = e as unknown as { id?: string; seconds?: number }
    return { result: await extendJob($, String(id ?? ''), Number(seconds)) }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: `${$.plugin.name}: extend failed` }))

  // ── the Delegates pane: list · one job · settings ──

  // ── the Wallets pane: Claude pool + each account, Codex windows, AGY pools ──
  on('ui.render', { component: 'Pane', requestId: 'delegates' }, ($, e) => drawDelegates($, e))
  on('ui.render', { component: 'Pane', requestId: 'multiclaude-setup' }, ($, e) => drawSetup($, e))
  on('ui.render', { component: 'Pane', requestId: 'wallets' }, ($, e) => drawWallets($, e))
  on('ui.render', { component: 'Pane', requestId: 'multiclaude-help' }, ($, e) => drawHelp($, e))
}
