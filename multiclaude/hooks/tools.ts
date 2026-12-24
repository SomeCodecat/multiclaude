
// `pi`: the pi add-on is on. Without it no text of a tool names pi.
export const inputSchema = (pi: boolean) => ({
  type: 'object',
  properties: {
    delegate: {
      type: 'string',
      enum: ['agy', 'codex', ...(pi ? ['pi'] : []), 'vibe'],
      description:
        'agy = Antigravity (review, research, analysis, heavy reasoning; Gemini + Claude tiers on a separate wallet). codex = OpenAI Codex (implementation, edits, refactors, tests). vibe = Mistral Vibe for small clearly-specced coding tasks, mechanical edits, scans, summaries, docs and second opinions. Use the default tier for ordinary work when Codex / AGY wallets are tight, everyday (else the default) for mechanical work; never a tier the probe marks legacy unless the person names it. All tiers share one monthly budget. Vibe edits are unsandboxed. Gate and grade each model separately for now.' + (pi ? ' pi = the pi harness on a self-hosted model — a TRIAL delegate, only when the probe lists it: small, clearly-specced coding tasks; you are woken at every checkpoint to judge its progress, and you must gate and grade every result (dispatch_grade).' : ''),
    },
    prompt: {
      type: 'string',
      description:
        'The full task text: spec, expected files, project conventions, test command, and the anti-fabrication clause. Ground it with real file excerpts. agy prompts must stay under ~120 KB; codex and vibe have no cap.',
    },
    model: {
      type: 'string',
      description:
        'Bare model id from the probe band table (agy: e.g. gemini-3.8-flash-medium, claude-sonnet-5-5-high; codex: a catalog slug e.g. gpt-6.2-sol). Never a display name.' + (pi ? ' pi: a pi band id from the probe (the effort is part of the id, or the probe names it beside the id).' : '') + ' Omit for the default band (agy gem-med / codex std' + (pi ? ' / pi med' : '') + '). Vibe takes a tier label or id from the probe\'s vibe table. Omit for the default tier.',
    },
    effort: {
      type: 'string',
      enum: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'none', 'off', 'minimal'],
      description: 'Reasoning effort. codex: the band effort (mech medium / std high / hard xhigh / max ultra). agy: optional. vibe: use the probe level (nearest supported level wins).' + (pi ? ' pi: the level the probe prints beside the band id (one id at three efforts); ignored for an id that carries its effort.' : ''),
    },
    edit: {
      type: 'boolean',
      description:
        'Vibe allows reads and read-only shell commands. edit: true runs Vibe unsandboxed (--auto-approve), even outside the checkout. Use worktree: true for edits. agy' + (pi ? ' / pi' : '') + ': allow the delegate to run commands and modify files (agy: --dangerously-skip-permissions' + (pi ? '; pi: the edit, write and bash tools' : '') + '). Without it agy may only run read-only commands (git status/log/diff/show, ls, grep, sed -n, wc …); anything else is denied and ends the run' + (pi ? '; pi gets only read / grep / find / ls — no shell at all, so no git diff and no test run: paste the diff or excerpts a pi review needs into the prompt' : '') + '. A review/research task normally runs without it' + (pi ? '; a pi coding task needs it' : '') + '.',
    },
    sandbox: {
      type: 'string',
      enum: ['read-only', 'workspace-write', 'danger-full-access'],
      description: 'codex only: sandbox mode (default workspace-write).',
    },
    label: {
      type: 'string',
      description: 'Short task label (≤ 60 chars) for the Delegates pane and the task tracker, e.g. "review auth middleware".',
    },
    cwd: { type: 'string', description: 'Working directory for the delegate (default: the session cwd). Set it to the checkout or worktree a review is about: a read-only agy job cannot run `git -C <path>` (denied, ends the run), and its git commands read the branch this directory has checked out.' },
    worktree: {
      type: 'boolean',
      description: 'Run in a fresh git worktree (<repo>/.claude/worktrees/mc-<job>, branch mc/<job>) so parallel edit jobs never share a tree. The proof line names it (worktree=…); install deps / pick ports in the prompt if the task runs a server.',
    },
    maxTokens: {
      type: 'number',
      description: 'agy / vibe' + (pi ? ' / pi' : '') + ': stop the run cleanly once it has used this many tokens (agy and vibe: status=BUDGET' + (pi ? '; pi: status=LOOP, cached input counted at 1/10' : '') + '). Default 350000 on the AGY claude pool (Claude / GPT models), none on Gemini or vibe' + (pi ? ', none on pi (its timeout bounds it)' : '') + '; 0 disables.',
    },
    ...(pi ? {
      maxSteps: {
        type: 'number',
        description: 'pi only: tool steps before the loop guard stops the run (status=LOOP). No default — a pi run is bounded by its timeout, like Codex and AGY: the runner extends a still-working run twice by itself, then you are woken at 80% of it: extend a run that is making progress with dispatch_extend. Set it only to hold a task you know is short.',
      },
      checkpoint: {
        type: 'number',
        description: 'pi only: wake you every N tool steps with what the run has done so far, so you can judge it and cancel a run that is going nowhere. Default 8; lower it (4–5) for a first run on a new kind of task, 0 disables.',
      },
    } : {}),
    fallback: {
      type: 'string',
      description: 'agy only: bare model id to run instead if the preflight finds the chosen model\'s pool exhausted (nothing spent yet), e.g. a Gemini tier for a Claude-pool job.',
    },
    timeout: { type: 'number', description: 'Seconds before the runner kills the delegate (default agy 600 / codex 900 / vibe 600' + (pi ? ' / pi 600' : '') + '). At 80% the runner extends a still-working run by itself (twice, by half this limit, ≥ 300 s); after that you are woken at 80% (again after each extension); dispatch_extend adds time.' },
  },
  required: ['delegate', 'prompt'],
})

export const dispatchDescription = (pi: boolean) => [
  'Start a task on an EXTERNAL delegate CLI — agy (Antigravity: review / research / analysis / heavy reasoning) codex (OpenAI Codex: implementation / edits / tests) or vibe (Mistral Vibe, small tasks and ordinary work when wallets are tight, unsandboxed edits, graded for now)' + (pi ? ' or pi (a self-hosted model on trial: small coding tasks, judged and graded by you)' : '') + ' — on that delegate\'s own quota, not Claude\'s.',
  'NON-BLOCKING: returns a job id immediately and the job runs in the background. Do not poll: when it finishes the plugin wakes you with a message carrying the proof line `[dispatch <cli> model=… status=SUCCESS tokens=N …]` and the answer. Meanwhile carry on with other work or end your turn.',
  'Check progress + the delegate\'s live transcript any time with dispatch_status({ id }) (no id: this chat\'s jobs); dispatch_cancel({ id }) stops one. Prefer this over any subagent or Bash call to agy/codex/vibe' + (pi ? '/pi' : '') + '.',
].join(' ')

export const STATUS_DESCRIPTION =
  'Progress of a background delegate job: with `id`, that job\'s status, elapsed time, the last lines of its live transcript (tool steps, narration), the proof line and — once done — the full answer; works for another chat\'s job id too. Without `id`, one line per job of THIS chat (newest 20), including runner jobs it launched from Bash or a workflow node. Use it to check on a dispatch before its wake-up arrives, or to re-read an answer. Leave `all` out unless the person asks to browse other chats\' jobs.'

export const CANCEL_DESCRIPTION = 'Stop a running background delegate job by `id` (from dispatch / dispatch_status, or the `dispatch: job id …` line of a runner started from Bash or by an mc-* forwarder agent). A job this tool started is killed; any other runner job gets a cancel request its runner picks up within 2 s — either way the delegate is stopped and the run recorded as CANCELLED.'

export const gradeDescription = (pi: boolean) =>
  'Record your verdict on a finished delegate job AFTER you ran the gates on its result yourself (read the diff, ran the tests): pass = accepted as delivered; rework = usable only after a fix, an edit of yours or a second dispatch; fail = thrown away (wrong, fabricated, looped, broke the gates). REQUIRED for every Vibe result for now (informational verdict only, skip infrastructure failures)' + (pi ? ' and every pi job — pi is a trial delegate and its scorecard verdict (VIABLE / MARGINAL / NOT VIABLE) comes from these grades' : '') + '. Grade Codex / AGY jobs too when you can. `cause` says why a rework / fail fell short and `kind` what the task was (fixed words). `vs` names another model\'s job on the same task (a bake-off). Returns the model\'s tally and verdict so far.'

export const EXTEND_DESCRIPTION =
  'Give a running delegate job more time: adds `seconds` to its timeout (the runner picks it up within 2 s). The runner first extends a still-working job twice by itself; after that the plugin wakes you each time a job passes 80% of its current timeout (again after every extension): extend it if its transcript (dispatch_status) shows progress, else dispatch_cancel it. Works for runner jobs launched from Bash with --job too.'
