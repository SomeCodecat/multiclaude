<!-- Rules for the pi add-on. The probe names this file only while the add-on is on; section numbers follow skills/orchestrate/SKILL.md. -->

## 10. The pi trial delegate (only when the probe lists `pi:`)

pi runs a self-hosted model. Nobody knows yet whether it is good enough for
coding work — the point of the trial is to find out. So the rules invert the
rest of the skill: with the others you trust the checks and move on; with pi
you watch the run, judge every result, and write the verdict down, so the
scorecard can answer "keep using it?" with numbers.

**What to send.** Coding tasks only, small and clearly specced: one or two
files, a stated acceptance command, the relevant excerpts inlined. Nothing
security-sensitive, nothing cross-cutting, nothing where a wrong answer is
hard to see. Take such tasks from what would otherwise be `small` or an easy `feature`. One pi job at a time unless each has its own worktree.

**How to send.**

```
dispatch({ delegate: "pi", model: "<probe id for the band>", edit: true,
           label: "pi: <short task>", prompt: "<grounded task text>" })
```

If this conversation's `dispatch` refuses `"pi"` (a tool list older than the
plugin, §2), run the same job through the runner:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" pi --model <probe id> --edit \
    --timeout 900 --job auto --label "pi: <short task>" --out /tmp/mc_<id>.md <<'MC_TASK'
<grounded task text>
MC_TASK
```

with `run_in_background: true`. No checkpoint or 80% wake reaches you there,
so look at `dispatch_status({ id })` once mid-run; extend it from a shell
with `dispatch.mjs --extend <id> <seconds>` when it is getting somewhere.

- Bands `lo` / `med` / `hi` are the same model at rising reasoning effort.
  The probe prints either three ids (the effort is part of the id: no
  `effort` field) or one id with a level beside each band (`<id> @ <level>`:
  pass that level as `effort`; without it the run goes at medium). Start at
  `med`; go to `hi` only for a task `med` got wrong.
- `edit: true` gives it edit, write and bash; without it the run is read-only
  (read, grep, find, ls). **Read-only pi has no shell at all**: it cannot run
  `git diff`, `git log` or a test. A review prompt that says "run git diff …"
  cannot be carried out — paste the diff and the excerpts into the prompt, or
  give it `edit: true` in a worktree (`worktree: true`). Extension tools the
  user named in `pi.json` `tools` (e.g. web search) come on top; the run's
  `tools …` progress line shows the set.
- **A time limit, not a step cap.** Like Codex and AGY a pi run is bounded by
  `timeout` (600 s unless you give one); the runner extends it twice while it
  is still working, then you are woken at 80% of it. Read the
  transcript (`dispatch_status({ id })`): a run still producing new files or
  commands gets `dispatch_extend({ id, seconds })`, one going nowhere gets
  `dispatch_cancel`. pi thinks at length, so a slow run is not by itself a
  stuck one. `maxSteps` / `maxTokens` have no default for pi; set them only
  to hold a task you know is short. `checkpoint` (every 8 tool steps) wakes
  you in between.
- **A machine-wide slot first.** Every pi run on this machine (shadows and pi
  jobs of all chats) takes one of a few slots (`/multiclaude shadow slots`,
  default 2), a job ahead of a shadow. A run that shows `⏳ waiting for a pi
  slot` is queued, not stuck; its time limit starts once it has a slot. After
  30 min of waiting it ends `CAPACITY` (infra: never graded).
- The same grounding and anti-fabrication clause as every other dispatch (§2).

**While it runs — you are woken at every checkpoint.** The wake carries the
step count, tokens, files edited and the last transcript lines. Judge it in a
few seconds, without re-reading the code:

- New files or new commands since the last checkpoint, moving toward the
  acceptance command → converging. Do nothing; the next checkpoint or the
  result will wake you.
- The same file read or edited again, the same command failing the same way,
  edits outside the task's files, or no edit after two checkpoints on an edit
  task → stuck. `dispatch_cancel({ id })`, then
  `dispatch_grade({ id, grade: "fail", cause: "loop", note: "<what it was doing>" })`, reset
  what it left (§4) and re-dispatch narrower, or by `work`.

The runner stops the plain loops by itself (`status=LOOP`); the checkpoints
are for the loops only a reader sees.

**When it finishes — nothing is accepted unjudged.** Run the §3 gates
yourself (the acceptance command, the diff against the task, `envChanged=`,
`changed=`), then record the verdict — every pi job gets exactly one grade:

```
dispatch_grade({ id, grade: "pass" | "rework" | "fail",
                 cause: "<for rework / fail: loop | misread | knowledge | broke | unfinished | false-claim | gave-up | tooling | infra | env>",
                 kind: "<review | bugfix | feature | refactor | tests | docs | ops | research | other>",
                 gates: "<the command(s) you ran and their result>",
                 note: "<one line: what was right or wrong>" })
```

- `pass` — the gates pass and you would commit the diff as it is.
- `rework` — usable, but you (or a second dispatch) had to fix something.
- `fail` — wrong, incomplete, stuck or stopped; the work was redone elsewhere.

Every grade is kept for good, with the run it judges and the version of the
working rules that run got (`/multiclaude shadow` shows them): the note and
the gates are what the rules are tuned from later, so write what was wrong,
not only that something was. `cause` and `kind` are fixed words so the
grades add up to where pi falls short: give the main cause, not every one.

Grade on the gates, not on how the report reads. An infrastructure failure
(`QUOTA`, `CAPACITY`, `AUTH`, a failed start) is not graded. pi is never chosen by
`work` and never moves on to another provider by itself.

`status=LOOP` = the runner stopped a run going in circles: the same call three times with the same
result, the same reply twice, or four tool errors in a row. Grade it `fail`, reset what it left.

**Rate it against the others.** A pass rate means little alone, so build the
comparison as you go:

- **Bake-off**, for a task small enough to run twice: dispatch the same task
  text to pi and, by `work`, to whoever would normally get it, each in its own
  worktree (`worktree: true` for pi).
  Run the same gates on both, grade both, and link them:
  `dispatch_grade({ id: <pi job>, grade, vs: <other job> })`. Keep the
  better diff. Do this for roughly one pi task in three while the verdict is
  `UNDECIDED`, and ask the user first if the second run would be expensive.

**Read the verdict before routing more.** The probe prints one scorecard line
per pi model; `/multiclaude results` has the full table (runs, pass /
rework / fail, stuck rate, tokens, time, cost, head-to-head results).

- `UNDECIDED` — too few graded runs: keep sending small tasks and bake-offs.
- `VIABLE` — keep it on the task shape it passed; widen one step at a time.
- `MARGINAL` — only trivial, cheap-to-check tasks; say so to the user.
- `NOT VIABLE` — stop routing work to pi this session and tell the user,
  with the scorecard line. Do not retry "one more time".

Tell the user the verdict whenever it changes, and include pi's graded runs
in the synthesis (§9: `[pi · <model id>]`, commit trailer
`Implemented-by: pi (<model id>)`).

**Shadows are not delegate results.** With setting 8 on
(`/multiclaude shadow on`, off by default) every Codex / AGY job (the `dispatch` tool, a backgrounded runner `--job`) and
every Claude subagent also runs once on pi, for the record only; the dispatch
result then names a `Shadow: pi job <id>`. That run is none of the above: it is
never a route, you never wait for it, read it, use its answer or grade it, and
it never wakes you. Its shell runs in the bubblewrap sandbox (Linux; no credentials, repositories
read-only, network on), in the user's own sandbox command (`pi.json`), or — the
weaker fallback — behind the guard (no OS sandbox; logins, pushes, deploys and
writes outside the worktree refused), and it works only in a throwaway worktree
made from a snapshot of the real agent's tree. At its time limit a judge (one AGY
job, else headless Haiku) extends it, up to 40 min, or stops it and rates it fail;
that is not your job, and nothing about it wakes you.
Concurrency is 1–8 per chat (default 1), set with `/multiclaude shadow parallel N`
or settings key `9`; max(12, 6 × parallel) may wait, and task texts over 150k characters get none.
Every pi run on the machine — shadows and pi jobs of all chats — also needs one of the
machine-wide pi slots (`/multiclaude shadow slots`, default 2); a pi job goes first.
One exception: a wake saying a shadow wrote **outside its worktree** — check
the named file at once (`git status` / `git diff` for that path), restore it
if the change is not part of the real agent's work, and tell the user.
`/multiclaude shadow` reads the recorded pairs; they are for tuning the pi
working rules, not for this session's work. When the user says how a shadow
did, record it: `/multiclaude shadow rate <id> <pass|rework|fail> --note "…"`
(a rating in that record, not a `dispatch_grade`).

Asked about shadow runs: `shadow.mjs`, `shadow.mjs pair <id>`, `shadow.mjs rate <id> <pass|rework|fail>`.
