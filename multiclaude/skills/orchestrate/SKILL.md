---
name: orchestrate
description: Use at the start of any substantive task (implementation, review, research, analysis, heavy reasoning), also when ultracode is on, to route work to Codex, AGY and Vibe before spending Claude Code's own tokens. Claude acts as orchestrator - dispatch, verify with mechanical gates, synthesize.
---

# Orchestrate

Other AIs do the substantive work on their own quota: Codex (OpenAI), Antigravity (AGY: Gemini and Claude
models) and Vibe. You decide what to hand over, write the task, check the result and put it together.
Claude's own quota is the scarce one.

**You say what kind of work it is; the plugin chooses who does it.** It knows the ratings, your grades, today's
models and how full every wallet is, and it hands a job on when a provider refuses it. Never pick a provider by
habit, never recall a model id from memory.

**What costs Claude's quota:** every Agent, subagent and Workflow node is a Claude model, whatever its type is
called. Work leaves Claude's quota only through the `dispatch` tool or the `dispatch.mjs` runner. The proof line
of a job is the evidence.

## 0. Once per session

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs"
```

- `orchestrate: OFF` → tell the person once and work normally. Only a job they ask for by name is dispatched.
- A provider that is missing or signed out: say so once, with the line the probe prints. The others carry on.
- The rest shows who takes which kind of work now. It is for your information: you do not have to act on it.

If `/multiclaude:orchestrate` was typed, its output is in your context already; do not run the probe again.

## 1. What to hand over

Substantive work goes out by default, also when you are unsure: a wasted job is cheap, a habit of keeping work is
not. Keep a task only when

1. it is trivial: writing the task down and checking the result costs more than doing it;
2. it lives from this conversation and cannot be written into a prompt;
3. it is the person's decision, or the talk with them;
4. nobody has room (the dispatch says so).

Reviews, research, planning and hard thinking are the most often forgotten: they feel like your own work, and go
out just as well as code.

## 2. Dispatching

```
dispatch({ work: "feature", edit: true, label: "add rate limiter", prompt: "…" })
dispatch({ work: "review", reviewOf: "<job id>", label: "review rate limiter", prompt: "…" })
```

| `work` | For |
|---|---|
| `feature` | building, changing, refactoring and testing ordinary code; ordinary bugs |
| `hard` | architecture, a bug nobody found, many parts at once, long runs |
| `review` | judging a diff, a design, a plan |
| `research` | reading a lot, looking things up, planning |
| `small` | mechanical edits, renames, docs, summaries, scans |
| `ui` | anything people look at |

Between two kinds take the easier one; go up when the result falls short.

- **`edit: true`** when the job may change files or must run commands (tests, builds, fetching a page). Without
  it a job reads and runs read-only commands only; any other command ends it on some providers (`DENIED`).
- **`sensitive: true`** for security, secrets, permissions and money. Such work, and architecture, always gets a
  second job afterwards: `work: "review"` with `reviewOf`, which goes to another provider than the writer.
- **`cwd`** = the checkout the job is about. A read-only job cannot run `git -C <path>`.
- **`delegate`** (with `model`, `effort`) only when the person named one, or for a comparison. A named job moves
  on like any other when its provider refuses; `fallback: "none"` keeps it there.
- The call returns a job id at once. Do not poll. You are woken with the proof line and the answer; while you work
  they arrive between two tool calls. Carry on with other work or end your turn.

### Writing the prompt

The prompt is all the delegate knows: it does not see this conversation.

- Goal, exact files, what must stay as it is, the project's conventions, the narrow test command to use while
  working, and that the full suite runs once at the end. Say what the final report must contain.
- **Put the facts in.** Paste the diff to review, the real excerpts, signatures and schema. A model that was given
  the code cannot invent it, and long read loops over many files are where runs hang.
- One bounded piece per job: one screen, one system, one numbered part. Split a feature with several parts.
- Name what outside the checkout must not be touched. Not every provider runs in a sandbox.
- Codex's sandbox blocks local sockets (`tsx` fails with `listen EPERM`): run such scripts yourself afterwards.
- AGY takes at most about 120 KB of prompt (24 KB on Windows). The plugin leaves it out above that.
- Verbatim in every prompt: *"Ground every factual claim in files you actually read. If you cannot read a file or
  get a command's output that your answer depends on, say so with the exact error and do not fill the gap — never
  invent or guess file contents, signatures, schema, routes, or names. A tool missing from PATH or a failing
  environment command is something to work around or report, not a reason to stop. If unsure, say so explicitly."*

### When the tool is not there, or older than this text

A conversation resumed after a plugin update can show an older `dispatch` (without `work`, say). Try the call once
as described here; if it is refused, use the runner and tell the person that a new conversation has the current tools:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" auto --work feature --edit --timeout 1800 --label "<short task>" --out /tmp/mc_<name>.md <<'MC_TASK'
<task text>
MC_TASK
```

`auto` chooses and hands over like the tool. Without `--edit` the job only reads; with it, it works in its own worktree
(§4). `--sensitive` and `--review-of <job>` as above. `--timeout` is the limit for everything, in seconds (570 without it).

Run it with `run_in_background: true` and read only the `--out` file at the end. This is also the way for batches
from a script. The agents `multiclaude:mc-codex`, `mc-agy` and `mc-vibe` do the same through a Haiku driver, for
hosts that have neither the tool nor background commands. Never use the `codex:codex-rescue` or `agy:agy-rescue`
agents, the AGY MCP tools, or a hand-written `codex` / `agy` / `vibe` command.

## 3. Checking a result

**First the proof line:** `[dispatch <cli> model=<id> status=<S> tokens=<N> …]`. No such line means the work did
not leave Claude's quota: treat it as failed, not as "nothing found".

| On the line | Means | Do |
|---|---|---|
| `SUCCESS` | it ran on the delegate's wallet | check the work, below |
| `QUOTA`, `CAPACITY`, `AUTH` | refused; the plugin has already tried the others | §5 |
| `DENIED` | a command the read-only job may not run | again with `edit: true`, or paste what it wanted to see |
| `TIMEOUT`, `EMPTY`, `NO_RESULT` | no usable end | once more, smaller and with the content pasted in |
| `BUDGET` | hit its token limit | narrow the task |
| `TOO_COMPLEX` | too much for one run | split it |
| `PATCH_FAILED` | its patch did not fit | look at what it left, again with fresh excerpts |
| `CANCELLED` | stopped | grade `fail` if you stopped it because it was stuck |
| `changed=N` on a failed run | it left changes | look at them before anything else runs there |
| `envChanged=…` | it changed `.env` or local config, which git does not show | undo it unless the task asked for it |
| `denied=N` | N of its commands were refused | what it claims to have run may not have run: run it yourself |
| exit 2 | the call was wrong | fix the call |

**Then the work.** After an edit job: the tests that matter, type check, lint, and `git diff --stat` against the files
the task named. All good → read the changed parts of the critical files and accept. Something fails → §6. A project
without tests: read the whole diff.

A review or research result has no test. Check the claims that carry weight against the real files: a few reads or
greps. If one was made up, throw the result away and ask again with the facts in the prompt. A finding you have not
confirmed is not a finding.

**Then grade it, once per job:** `dispatch_grade({ id, grade, gates: "what you ran and what it showed", note: "why" })`
— `pass` accepted as delivered, `rework` usable after a fix, `fail` thrown away, with `cause` for the last two. The
grades decide who gets this kind of work next. Not graded: a job refused for quota, overload or sign-in.

## 4. Who may edit

1. One writer at a time in a folder: while an edit job works in a folder, neither you nor another job edits there.
2. **An automatic edit job works in its own worktree**, started from the files as they are, uncommitted ones
   included. So several can run at once, and you may go on working. Its wake carries the commands: read the diff,
   then `dispatch.mjs --take <id>` puts the changes into the checkout (all or nothing, not staged, not committed; refused when one of its files has changed here since), or
   `--drop <id>` throws them away. Check before you take over, test after it. Take them over one by one.
3. Files git ignores (`node_modules`, `.venv`, build output) are not in a worktree. Give the install command in the
   prompt, and a free port when the job starts a server; or `worktree: false` when it must work in the folder itself.
4. A **named** edit job works in the folder itself unless you pass `worktree: true` (a worktree of the last commit).
   Give it a clean tree, so its changes can be told apart and undone.
5. Undo only what the job changed. Never reset a tree that holds the person's own changes.
6. When the work is to be committed: one commit per accepted job, with the trailer of §9.

## 5. Full wallets and refusals

- The plugin reads the wallet before it starts a job. A full one is passed over; the answer says who took the job and
  until when the other is out. A refused job goes to the next provider with the same prompt, twice at most, without
  waking you. The wake names every move.
- **A job that was not moved on** had changed files in the folder (or nobody can tell). Look at `git status`, keep or
  undo the changes, then dispatch what is left.
- **Everybody refuses** → do the work yourself and tell the person once.
- `signed out` → give the person the line for a terminal: `codex login`, `agy`, or `vibe --setup`.
- The wallet line in your context (`[multiclaude wallets @ …]`; every % is used, not left) tells you how much to start:
  do not begin a long job shortly before a nearly full window ends, and send several jobs in one go rather than testing
  a wallet with the first.
- **A batch has to fit.** The line says how many more jobs fit the 5-hour window (`~8 more jobs fit`): start no more than
  that on one provider and give the rest to another. A job that no longer fits beside the running ones is refused with
  `room=no`; nothing was started. A script starts its jobs with `dispatch.mjs auto`, which chooses anew for each one.
- Several Claude accounts are one wallet; the line shows the pool. Switch accounts only when the person asks:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/accounts.mjs" switch [id]`. That moves the login of every running chat, so say
  which account is active now.

## 6. When a result falls short

Small slip → fix it yourself. Otherwise dispatch it again with what was wrong, in words: the failing output, the wrong
assumption, what to keep. `reviewOf` or a harder `work` kind brings in another model. After two failed attempts do it
yourself. Grade each attempt.

## 7. Several at once

Independent jobs go out together, in one turn: a review per module, several research questions, edit jobs in their own
worktrees. Only what needs another job's result waits for it.

**Three or more independent parts, or a pipeline (find → fix → check):** a Workflow can drive it. It needs the person's
yes: ask one question, with the rough number of jobs, against plain parallel dispatches. Never start one unasked.
With ultracode on that yes is given (below).

A node is a **messenger**: a Haiku driver with one command, and no `schema`, no Read or Edit, no task-shaped prompt.
Otherwise the driver does the work itself on Claude's quota.

```js
const send = (work, id, task, more = '') => agent(`Run exactly this one Bash command in the foreground, with the Bash timeout 600000, and return its complete output, stdout and stderr:
node "${PLUGIN_ROOT}/scripts/dispatch.mjs" auto --work ${work} ${more} --quiet --label '${id}' <<'MC_TASK'
${task.replaceAll('MC_TASK', 'MC-TASK')}
MC_TASK`, { model: 'haiku', effort: 'low', label: `auto:${work}:${id}` })
// only the last such line counts: an answer may quote others
const end = (out) => [...(out || '').matchAll(/^dispatch: job id (\S+) status=(\w+)/gm)].pop() ?? []
const done = (out) => end(out)[2] === 'SUCCESS'
const nobody = (out) => end(out)[2] === 'NOBODY'
const jobId = (out) => end(out)[1]
```

- `PLUGIN_ROOT` is the value of `${CLAUDE_PLUGIN_ROOT}` here. `id`: letters, digits, spaces and dashes, another one for
  each node. The `dispatch` tool does not work in a node: it wakes the main chat.
- `more`: `--edit` for a builder (its own worktree; take the changes over one by one afterwards, §4), `--sensitive`,
  `--review-of ${jobId(out)}` for a check, `--cd <folder>`.
- No `done()` means the job failed (§3), whatever the text says. Need structured results? Ask for a JSON block at the end
  of the task and parse it in the script.
- A node has about nine minutes. Split what takes longer, or send it with the `dispatch` tool.

### Ultracode

Ultracode is this skill with Claude's own agents: it wants a Workflow for every substantive task, and each of its agents
is a Claude model on Claude's quota, on this chat's model when the node names none. So, when it is on or the person asks
for it (with delegation off, §0, none of this applies):

1. **It is the yes of this section.** Start the workflow without asking. What §1 keeps with you stays with you.
2. **Its agents are messengers.** Finder, builder, verifier, judge: every one is a `send()`, and there are no subagents
   of your own beside them. "Be exhaustive" and "tokens do not matter" mean more jobs at the providers, never Claude
   nodes that do the work.
3. **A check goes to another provider** than the writer: `--review-of`.
4. **Not more jobs at once than fit** by the wallet line; the rest is the next round. Vibe's line has only the month:
   count its jobs against that.
5. **A Claude node does the work itself only** when `nobody(out)` says so, for that one job: `model: 'haiku'` for
   lookups, `'sonnet'` for the rest. Tell the person once. A failed job is no reason: send it again, smaller.
6. You read the results, check them (§3), grade each job and put it together.

Without ultracode, for the subagents you do need: name a small model for lookups and mechanical work.

## 8. Waiting

You are woken when a job ends, and at 80 % of its time limit when the runner has used up its own two extensions: then
look at `dispatch_status({ id })` and either `dispatch_extend({ id, seconds })` or `dispatch_cancel({ id })`. New files or
commands since the last look mean it is getting somewhere; the same file or the same failing command again means it is
stuck. Never write a waiting loop. If you must wait for something that cannot wake you, give the loop a deadline and watch
a process id, not a name (a `pgrep -f` pattern finds the loop itself).

## 9. Say who did it

A delegated job never looks like Claude's work. Provider, exact model id from the proof line and effort go into

- your words when it starts and when it ends,
- the task list, when you keep one: `[Codex · <id> @ <effort>]`,
- the final summary: each part with who did it and its tokens,
- the commit: `Implemented-by: <Provider> (<id>, effort <effort>)`. A model hosted by another company is credited with its
  publisher, as the proof line names it (`publisher=`).

Models misreport themselves: take the id from the proof line, not from their text.

## 11. Asked about multiclaude itself

The person has one window, `/multiclaude`, which costs no tokens. When they ask in words, run the script, answer from its
output, and name the tab once.

| They ask about | Run (`node "${CLAUDE_PLUGIN_ROOT}/scripts/…"`) |
|---|---|
| who does what, which model is good at what | `show.mjs models` |
| switching delegation off or on for this project | `routing.mjs delegation off` / `on` |
| what is running, an answer they missed | `dispatch_status`, or `show.mjs jobs` |
| limits, quota | `show.mjs wallets` |
| tokens, cost | `show.mjs usage 7d` (`today`, `30d`, `all`) |
| how a model does, why runs fail | `show.mjs results` |
| whether the providers really answer | `probe.mjs --smoke` (sends each one tiny prompt) |
| Claude accounts | `accounts.mjs list`, `switch <id>`, `config set auto.enabled true`; adding one: `accounts.mjs add` right after they logged in with it |
| what multiclaude can do | `show.mjs help` |
| something is broken or missing | the `setup` skill |
