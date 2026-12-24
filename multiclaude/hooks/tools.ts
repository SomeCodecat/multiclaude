
// `pi`: the pi add-on is on. Without it no text of a tool names pi.
export const inputSchema = (pi: boolean) => ({
  type: 'object',
  properties: {
    work: {
      type: 'string',
      enum: ['feature', 'hard', 'review', 'research', 'small', 'ui'],
      description:
        'The kind of work. Give this and no `delegate`: the plugin picks the provider and model by rating, your grades and the quota left, says why, and hands the job on when a provider refuses it. feature = build, change, refactor, test ordinary code · hard = architecture, a bug nobody found, many parts at once · review = judge a diff or a design · research = read a lot, look things up · small = mechanical edits, docs, summaries, scans · ui = something people look at.',
    },
    prompt: {
      type: 'string',
      description:
        'The full task text: it is all the delegate knows. Goal, files, conventions, test command, real excerpts, and that it must not invent results.',
    },
    edit: {
      type: 'boolean',
      description:
        'true: the job may change files and run commands. An automatic edit job then works in a git worktree of its own, started from the files as they are now; the result says how to take its changes over. Without it the job only reads and runs read-only commands' + (pi ? ' (pi has no shell at all then: paste the diff)' : '') + '. A named codex job edits unless sandbox is "read-only".',
    },
    label: { type: 'string', description: 'Short task label (≤ 60 chars) for the Jobs tab, e.g. "review auth middleware".' },
    reviewOf: { type: 'string', description: 'With work "review": the id of the job whose result is reviewed. Another provider than its writer gets it.' },
    sensitive: { type: 'boolean', description: 'true for security, secrets, permissions, money: such a job never edits without a sandbox.' },
    cwd: { type: 'string', description: 'Working directory (default: this chat\'s). Set it to the checkout or worktree the job is about.' },
    worktree: {
      type: 'boolean',
      description: 'false: an automatic edit job works in the folder itself. true: a named job gets a fresh worktree of HEAD (<repo>/.claude/worktrees/mc-<job>, branch mc/<job>).',
    },
    delegate: {
      type: 'string',
      enum: ['agy', 'codex', ...(pi ? ['pi'] : []), 'vibe'],
      description:
        'Name a provider only when the person asked for it, or to compare: codex = OpenAI Codex, agy = Antigravity (Gemini and Claude models), vibe = Mistral Vibe.' + (pi ? ' pi = a self-hosted model on trial: small, clear coding tasks only; you judge it at every checkpoint and grade every result.' : ''),
    },
    model: { type: 'string', description: 'With `delegate`: a model id as the Models tab (or `probe.mjs`) lists it. Omit for the provider\'s default.' },
    effort: {
      type: 'string',
      enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'none', 'off', 'minimal'],
      description: 'With `delegate`: the reasoning effort; the nearest one the model has is used.',
    },
    sandbox: {
      type: 'string',
      enum: ['read-only', 'workspace-write', 'danger-full-access'],
      description: 'With delegate codex: sandbox mode (default workspace-write).',
    },
    fallback: {
      type: 'string',
      description: '"none": stay with the named provider even when it refuses. By default the next one takes over. (With delegate agy also a model id its runner falls back to.)',
    },
    maxTokens: { type: 'number', description: 'agy / vibe' + (pi ? ' / pi' : '') + ': stop the run once it has used this many tokens. 0 = no limit.' },
    ...(pi ? {
      maxSteps: { type: 'number', description: 'pi only: tool steps before the loop guard stops the run. No default; its timeout bounds it.' },
      checkpoint: { type: 'number', description: 'pi only: wake you every N tool steps to judge the run (default 8, 0 = never).' },
    } : {}),
    timeout: { type: 'number', description: 'Seconds before the run is stopped (default 600, codex 900). A run still working is extended twice by itself; after that you are woken at 80% and can use dispatch_extend.' },
  },
  required: ['prompt'],
})

export const dispatchDescription = (pi: boolean) => [
  'Give a task to another AI (Codex, Antigravity or Mistral Vibe' + (pi ? ', or pi on trial' : '') + ') on its own quota instead of Claude\'s. Say what kind of `work` it is and the plugin chooses who does it; name a `delegate` only when the person asked for one.',
  'NON-BLOCKING: returns a job id at once. Do not poll: when the job finishes the plugin wakes you with a message carrying the proof line `[dispatch <cli> model=… status=SUCCESS tokens=N …]` and the answer. Meanwhile carry on with other work or end your turn.',
  'dispatch_status({ id }) shows progress, dispatch_cancel({ id }) stops a job. Check every result yourself, then grade it once with dispatch_grade: the grades decide who gets that kind of work. Prefer this over any subagent or Bash call to agy/codex/vibe' + (pi ? '/pi' : '') + '.',
].join(' ')

export const STATUS_DESCRIPTION =
  'Progress of a background delegate job: with `id`, that job\'s status, elapsed time, the last lines of its live transcript (tool steps, narration), the proof line and — once done — the full answer; works for another chat\'s job id too. Without `id`, one line per job of THIS chat (newest 20), including runner jobs it launched from Bash or a workflow node. Use it to check on a dispatch before its wake-up arrives, or to re-read an answer. Leave `all` out unless the person asks to browse other chats\' jobs.'

export const CANCEL_DESCRIPTION = 'Stop a running background delegate job by `id` (from dispatch / dispatch_status, or the `dispatch: job id …` line of a runner started from Bash or by an mc-* forwarder agent). A job this tool started is killed; any other runner job gets a cancel request its runner picks up within 2 s — either way the delegate is stopped and the run recorded as CANCELLED.'

export const gradeDescription = (pi: boolean) =>
  'Record your verdict on a finished delegate job AFTER you ran the gates on its result yourself (read the diff, ran the tests): pass = accepted as delivered; rework = usable only after a fix, an edit of yours or a second dispatch; fail = thrown away (wrong, fabricated, looped, broke the gates). Once for every finished job: the grades move its model up or down for that kind of work (a job refused for quota, overload or sign-in needs none)' + (pi ? '. Every pi job must be graded — pi is a trial delegate and its scorecard verdict (VIABLE / MARGINAL / NOT VIABLE) comes from these grades' : '') + '. `cause` says why a rework / fail fell short and `kind` what the task was (fixed words). `vs` names another model\'s job on the same task (a bake-off). Returns the model\'s tally and verdict so far.'

export const EXTEND_DESCRIPTION =
  'Give a running delegate job more time: adds `seconds` to its timeout (the runner picks it up within 2 s). The runner first extends a still-working job twice by itself; after that the plugin wakes you each time a job passes 80% of its current timeout (again after every extension): extend it if its transcript (dispatch_status) shows progress, else dispatch_cancel it. Works for runner jobs launched from Bash with --job too.'
