---
name: orchestrate
description: Use at the start of any substantive task (implementation, review, research, analysis, heavy reasoning) to route work to Codex, AGY and Mistral Vibe before spending Claude Code's own tokens. Claude acts as orchestrator - dispatch, verify with mechanical gates, synthesize.
---

# Orchestrate

Spend the wallet with headroom. Claude Code's own 5-hour quota is the scarce,
shared resource; AGY, Codex and Vibe run on separate, independently-paid quotas that
normally sit idle. Default to delegating substantive work to them and reserve
Claude's own quota. Claude's job: classify, dispatch, verify cheaply,
synthesize, spot-fix.

> **What runs on whose quota — read this first.** The Agent tool, every
> Workflow `agent()`, and every subagent run a **Claude driver on an Anthropic
> model — your own quota** (by default the inherited main-loop model).
> `agentType` / `subagent_type` swap only the system prompt and tools, **not the
> provider**. Work lands on AGY / Codex / Vibe quota ONLY when something actually
> executes the `agy` / `codex` / `vibe` CLI. The plugin gives you exactly two ways that
> do: the **`dispatch` tool** (`mcp__multiclaude__dispatch`, no driver at all)
> and the **`dispatch.mjs` runner** via Bash. A fan-out of N "rescue"
> subagents is **N Claude drivers = N× your own quota**, not offload (observed:
> a 15-way `agy:agy-rescue` workflow burned ~800k of *own* Opus quota and
> offloaded nothing). Mechanics in §2 and §7.

Two directional rules sharpen this:

- **AGY's Claude tier before your own Sonnet/Opus.** Any reasoning you'd
  otherwise run on your own Sonnet/Opus goes to AGY's Claude tier FIRST — same
  model family, separate paid quota. Spend your own Sonnet/Opus only when AGY's
  Claude pool is exhausted (§5) or unavailable (§0).
- **When unsure, delegate.** A wasted dispatch is cheap; a habit of keeping work
  local is what leaves the external quotas idle. Codex is the wallet
  that fills first, so it is not the default for everything: spread edit work
  over Codex, AGY (`edit: true`) and Vibe by the headroom line, and keep Codex
  for what it does best (review, UI, hard code) once it runs ahead of its week.

## 0. Session setup (run once per session, cache the results)

§0 is mechanical — a script does it, you read the result. Don't run availability,
tier-resolution, or health commands by hand and interpret them; that's exactly
the AI work this plugin pushes into code.

1. **Run the probe once, read its block:**

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs"
   ```

   It emits one labeled block covering, deterministically:
   - **opt-out** — `orchestrate: OFF` if the project CLAUDE.md has `orchestrate:
     off`. If OFF: tell the user once, work normally, skip §1–§10.
   - **availability** — `codex` / `agy` present or MISSING (with the exact install
     command), and whether the optional companion plugins (superpowers,
     claude-mem) are enabled — informational only; nothing below needs them.
     The optional `vibe:` line reports Mistral Vibe availability. Skip it
     when missing or signed out. The probe lists one tier per usable Vibe
     model: its label, family, publisher, reasoning levels, default effort
     and role (`default`, `everyday`, `legacy`). **Never route to a `legacy`
     tier** (an older generation than its family's newest, weaker than the
     small current ones) unless the person names it.
     A `pi:` line appears only when the `pi` CLI is installed: a **trial**
     delegate on a self-hosted model, with its own band block (`lo` / `med` /
     `hi`) and its scorecard verdict per model. No `pi:` line → there is no
     pi; ignore §10.
   - **Codex bands** — `mech` / `std` / `hard` / `max`, each as `<slug> @
     <effort>`, resolved by **role** off the live catalog (the server's own
     description: "fast / affordable" → mech, "workhorse" → std, "frontier / most
     demanding" → hard). The catalog's `priority` is only the picker's list
     order, never a capability rank. Slugs drift every generation; **never
     recall one from memory — use the probe's.**
   - **AGY tiers** — `opus` / `sonnet` / `gem-top` / `gem-hi` / `gem-med` /
     `gem-lo` as **bare model ids** (e.g. `claude-sonnet-5-5-high`,
     `gemini-4-neon-medium`), resolved by family + version + effort off `agy
     models`. The display name after `//` is for attribution only. A tier shown
     as `none` carries its step-down. `gem-hi` / `gem-med` / `gem-lo` are the
     **everyday Gemini family**: the newest Flash while the catalog has one,
     else the newest generation's first family. A Gemini generation can bring
     several families at once: `gem-top` is another family of it that goes
     higher than the everyday one (at `high`; often `none`), and every other
     family of it prints as a `gem-alt` line with the efforts its ids come in
     and the pool it draws on. AGY ids carry the effort: an id one step above
     `high` (`…-xhigh`; the `gem-hi` line names the everyday family's own) is
     for the hardest task only.

   Add `--smoke` to also round-trip each CLI through the runner (`reply with
   exactly: OK`) for a HEALTHY/DEGRADED verdict — install ≠ authenticated ≠
   working. It spends a little external quota, so it's **opt-in**.

2. **Act on the probe block (this part is judgment — yours):**
   - **`codex: present — QUOTA EXHAUSTED (… until …)`** → Codex is installed
     but its plan refuses every run (a run fails in ~2 s with `QUOTA` and only
     burns a turn). Treat it like a missing CLI until that time: do not pick
     Codex, use Vibe within its scope or AGY as below, and say so once. The runner refuses
     it as well (`status=QUOTA … preflight pool=codex`).
   - **Missing CLI** → warn ONCE with the fix the probe printed, mark it
     unavailable for the whole session, re-route its work cross-agent:
     - Codex missing → small and ordinary tasks to Vibe when available, other implementation to AGY Sonnet/Opus tier (`edit: true`)
     - AGY missing → scans, docs and second opinions to Vibe, heavy reasoning to Codex if suitable, else local
     - Vibe missing → use Codex and AGY normally. If all suitable delegates are missing, work locally.
   - **Plugin not enabled** → run `node
     "${CLAUDE_PLUGIN_ROOT}/scripts/setup.mjs" apply` (idempotent).
   - **Tier `none`** → use the step-down the probe noted. **DEGRADED** (with
     `--smoke`) → route around that CLI this session.
3. **Wallet headroom snapshot (proactive).** The multiclaude hooks inject a
   compact headroom line automatically — at session start and before every
   Agent/Task/Workflow dispatch:
   `[multiclaude wallets @ …] CODEX … | CLAUDE … | AGY gemini 5h N%/wk N% ·
   claude 5h N%/wk N% · argon wk N% … | VIBE mo N% (reset <date>)`. Normally you run nothing: read that
   line from context and let it bias routing (§5). With pi installed it ends
   `| PI no quota · $… today / $… 7d …`: pi has no window to fill, which is
   **not** headroom to route to — pi gets work by §10 only. It carries:
   - **Codex** — each rate-limit window the plan has (`5h` and/or `wk`) with %
     used + reset, asked from Codex itself (no tokens; the last run's log when it
     does not answer). `CODEX EXHAUSTED (reset …) — do not dispatch Codex` means
     there is no room for a job: trust the word, not the number.
   - **Claude (own)** — official 5h + weekly utilization %, weekly by model,
     block cost and burn rate.
   - **Vibe** — `| VIBE mo N% (reset <date>)` is the monthly percentage used
     by all models together. With an unknown budget the line gives runs and
     tokens today and over 7 days. These totals say nothing about headroom.
   - **AGY** — **real per-pool quota** from `agy -p /usage`: `gemini`
     (the Gemini families), `claude` (Claude Opus/Sonnet + GPT-OSS) and, on paid plans,
     a separate `argon` bucket (Gemini 4 Argon). Each pool has a 5h and a weekly
     window.

   The snapshot is cached and refreshed in the background, so it can lag a few
   minutes and the first of a session may read `CLAUDE refreshing` / `AGY
   refreshing` — never block on it. If the line is absent, run it by hand; the
   full readout is always at `/multiclaude wallets`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/usage-snapshot.mjs"
   ```

## 1. What to delegate

Default action for any substantive task: **delegate.** Keep a task local ONLY
when one of these holds:

1. **Trivial** — a one-liner or tiny edit where dispatch overhead (context
   serialization, gates, diff skim) clearly exceeds the work.
2. **Un-serializable context** — the task depends on conversation-history nuance
   that can't be written into a prompt without effectively re-deriving it.
   Context transfer is the dominant hidden cost: delegates don't share this
   conversation, so a context-heavy task can cost MORE delegated than done
   locally.
3. **No agent available** — all suitable externals exhausted (§5) or unavailable
   (§0).

If none hold, delegate — even when unsure.

**Route by task size and kind**

- **Small tasks** → use Vibe for clearly-specced edits, mechanical work,
  summaries, docs, scans and second opinions. Prefer it when it has headroom.
- **Other edit tasks** (write / refactor / test code) → the wallet with the most room among Codex, AGY and Vibe, not Codex by habit; AGY Claude
  tier (`edit: true`) for rework/fallback. Codex idling is under-delegation just
  as much as AGY idling.
- **Other non-edit tasks** (review, research, analysis, architecture, heavy reasoning,
  docs) → AGY: gem-med by default, gem-hi / gem-top or the Claude tiers by
  difficulty. These have no file surface and no mechanical gate, and are
  delegated anyway.

**File surface & mechanical checkability are verification aids, not gates.** For
edit tasks they decide how cheaply you verify (clean file list + passing gates →
skim only, per §3). Their ABSENCE never bars delegation — it just means you
verify by reading the diff or judging the output (degraded, note it). Non-edit
tasks never have them.

**Self-check floor.** Before running a substantive task on your OWN quota, ask:
would Codex, AGY or Vibe handle this? If yes, route it out. AGY is the most-missed
target, and its Claude tier the easiest to forget — heavy reasoning feels like
your own job. Heavy-reasoning work that belongs on AGY Claude / gem-hi:
multi-step planning, tricky-bug analysis, architecture trade-offs, synthesizing
large material, deep code review. If several substantive tasks have passed and
AGY *or* Codex stayed idle, you're under-delegating — fix it on the next task.

## 2. Routing

Bands and tiers come from §0's probe — the table names them, the probe
resolves them to today's ids. Never type a slug or model id from memory.

| Task type | Delegate | Band / tier (from probe) |
|---|---|---|
| Ordinary, clearly-specced work when Codex / AGY wallets are tight; bounded coding tasks, docs, second implementations | Vibe | the default tier (an omitted `model` resolves to it) |
| Mechanical work otherwise on Codex `mech` or AGY `gem-lo`: boilerplate, renames, scans, summaries | Vibe | the everyday tier (the default tier when the probe lists none) |
| Classification, extraction, bulk summaries | Vibe | the smallest first-party tier (its catalog description in the probe says what it is for) |
| Second opinions, bake-offs, explicit user requests | Vibe | a tier of another family (third-party models Mistral hosts) |
| Mechanical code: boilerplate, renames, config/doc edits, small clearly-specced fixes, formatting | Codex | `mech` |
| Standard code: features, ordinary bug fixes, refactors, test writing, everyday implementation | Codex | `std` (the default) |
| Hard code: complex refactors, tricky bugs, architecture, long agentic runs, security-sensitive | Codex | `hard` |
| Escalation only: a hard-band task that already failed a §3 gate, or a whole-system design/security audit | Codex | `max` |
| Code review, research, analysis, docs | AGY | `gem-med` (the default) |
| Hard review/research, architecture analysis | AGY | `gem-hi` (or `gem-top` / a `gem-alt` when the newest Gemini generation is a clear step up and its pool has headroom) |
| Heavy reasoning (would use own Sonnet) | AGY | `sonnet` |
| Hardest reasoning (would use own Opus) | AGY | `opus` |
| Implementation rework / Codex fallback | AGY | `sonnet` or `opus`, with `edit: true` |

**Vibe is a normal route.** Keep hard-band tasks, security-sensitive work and
architecture off every Vibe tier, on Codex / AGY. A tier of another family
goes to second opinions, bake-offs (`vs` in `dispatch_grade`) and explicit
user requests only, and its attribution names family and publisher (§9).
**One wallet:** every tier and family spends the same monthly Mistral Vibe
budget, so switching tiers buys no headroom. A larger tier costs roughly ten
times a small one, so no bulk work on the default tier. Edit runs are
unsandboxed: `worktree: true`. Every Vibe run is gated (§3) and **graded for
now, the grades decide later tweaks**; **grades are per model** — one tier's
failures say nothing about another. Its scorecard verdict never changes
routing. No checkpoints, pi slots or shadows apply.

**Size a Vibe edit job small.** One bounded piece per job — one screen, one
system, one numbered part of a brief — never a whole multi-part feature: on
real feature work the multi-part jobs took 25 to 80 minutes and 10 to 16
million tokens each, and one was still on part 1 of 3 when it was cancelled
with nothing committed, while Codex finished the same brief in a third of the
time. A feature with several parts goes to Codex / AGY, or is split into one
Vibe job per part. Give an edit job a `timeout` of at most 1800 s: nothing
wakes you before the runner's two automatic extensions are used up, so a long
limit hides a loop for over an hour. In the brief, name the narrow test to run
while iterating and say the full suites run once at the end (a suite that
takes minutes, re-run after every edit, was most of a lost run), and ask for a
commit per finished part. In a Vibe edit run **nothing is contained**: one job
overwrote and deleted a settings file in the user's profile while testing —
name in the brief what outside the checkout must not be touched.

**pi is not in this table.** It is a trial delegate, not a default route: it
gets work only under the rules of §10 (small coding tasks, judged and graded).

**Band rules.** Name the band's model + effort explicitly on EVERY dispatch —
never rely on a CLI's config default (that is the user's interactive setting).
When unsure between two bands, pick the lower and escalate one band only if a
§3 gate fails. If the `hard` model is rejected (account gating, old CLI), use
the probe's `hard-fallback`; the mechanical and standard bands are unaffected.

**Everyday Gemini tiers and cross-cutting fixes.** The everyday Gemini tiers
(`gem-hi` / `gem-med` / `gem-lo`; observed on Flash) are reliable on single-file or well-bounded fixes and
on exploration-heavy work (they found 12 real bugs with exact causes across
~8M tokens), but on fixes that cut across modules they have ignored project
rules the brief repeated (i18n, "this config is private") and added a
circular import. Route cross-cutting fixes to Codex `std`/`hard` or `gem-top` (when the probe
names one);
if an everyday Gemini tier does one anyway, review its diff for convention breaks,
leaked private data and new import cycles before accepting it.
The newest Gemini generation draws on two pools: Gemini 4 Argon on its **own**
`argon` bucket (paid plans), the other families (Neon, Hydrogen — the catalog
changes) on the main `gemini` pool. The probe names the pool on the `gem-top` and
`gem-alt` lines: an Argon tier is a cheap way to keep the `gemini` pool free,
and a bucket to avoid once the hook line shows it near its cap.

### Dispatch mechanics — three paths, in order of preference

1. **The `dispatch` tool (default — no driver, non-blocking, native UI).**
   The plugin registers `mcp__multiclaude__dispatch`. Call it directly:

   ```
   dispatch({ delegate: "agy", model: "<probe id>", label: "review auth middleware",
              prompt: "<grounded task text>" })
   dispatch({ delegate: "vibe", model: "<probe tier or id>", effort: "<probe level>",
              label: "summarize the diff", prompt: "<grounded task text>" })
   dispatch({ delegate: "codex", model: "<probe slug>", effort: "high",
              label: "add rate limiter", prompt: "<grounded task text>" })
   ```

   It returns a **job id immediately**; the job runs in the background on the
   delegate's quota and the chat is never blocked. **Do not poll.** When the
   job finishes the plugin wakes you with a message carrying the proof line
   `[dispatch agy model=… status=SUCCESS tokens=N dur=Ns out=<file>]` and the
   answer (long answers are truncated in the wake-up; the full text is one
   `dispatch_status({ id })` away, or in the `out=` file). Meanwhile carry on
   with other work or end your turn. `dispatch_status()` (no id) lists this
   chat's jobs with status, elapsed time and current step; `dispatch_status({ id })`
   gives one job's progress, or its full answer once done (any chat's id;
   `all: true` lists every chat's jobs of 14 days, ~15k tokens: only on request);
   `dispatch_cancel({ id })` stops one — also a runner job started from Bash
   (path 2) or by a forwarder (path 3), by its job id. At 80% of its `timeout`
   the runner extends a job that is still working (a step or any CLI output in the last 2 min) by
   itself — by half its first limit, ≥ 300 s, twice at most (`--no-auto-extend`
   turns that off). After that, or at once for a run that has gone quiet, the
   80% mark wakes you: check its transcript and either
   `dispatch_extend({ id, seconds })` (you are woken again at 80% of the new
   limit) or `dispatch_cancel` a stuck one; doing nothing lets it time out.

   **Vibe edits are unsandboxed.** `edit: true` enables `--auto-approve`.
   Prefer `worktree: true` to separate edits, and give exact paths and scope.
   A worktree cannot prevent writes outside the checkout. Without edit,
   Vibe can read files and run read-only shell commands. Writes and some
   commands are refused. Tell it to report a refusal and continue without
   retrying. `maxTokens` is optional, with no default cap.

   `edit: true` (agy) lets the delegate run commands and modify files — without
   it agy may run only a read-only allowlist (git status/log/show/diff/blame,
   ls, cat, head, tail, wc, grep, `sed -n`, jq …; pipes between them are fine).
   **Any other command** (tests, builds, curl, `&&`, redirects) is denied, the
   run ends at once with no answer, and the job is `status=DENIED`. A review
   that needs only reading runs without `edit`; one that must run tests or fetch
   URLs needs `edit: true` (or paste the content into the prompt).

   `cwd` is the checkout the delegate works in (default: the session's). **For
   a review of a worktree or of another checkout, set `cwd` to it** (runner:
   `--cd <path>`). The allowlist is command prefixes, so a read-only agy job
   cannot run `git -C <path> …`: that call ends the run as `DENIED`, and its
   plain `git grep` / `git show` calls read whatever branch the `cwd` has
   checked out — not the commit under review. Never write `git -C` into a
   read-only agy prompt.

   `sandbox` (codex) defaults to `workspace-write`. The job
   runs the CLI through `scripts/dispatch.mjs`, so the model id is validated
   against the live catalog before anything is spent and the prompt never
   touches a shell. While it runs, the **Jobs tab** of the multiclaude window (it opens when this skill
   loads; `/multiclaude jobs` reopens it, `/multiclaude wallets` shows the wallets) and the status line show provider · model · elapsed · current step —
   non-Claude execution is always visible, and it costs you zero driver
   tokens. Several dispatches run concurrently (§7). Edit jobs still obey the
   one-writer rule (§4): don't touch the tree while one runs.

   **When the tool as listed is older than this skill.** A resumed
   conversation can keep the tool list it began with (seen to refresh after a
   compaction), so one that was started before a plugin update
   can show a `dispatch` whose `delegate` lacks `"vibe"` or `"pi"`, no
   `maxSteps` / `checkpoint`, or no `dispatch_grade` at all. The plugin's
   code is current all the same. Make the call this skill describes once; if
   it is refused (the input is rejected, or the tool does not exist), send that
   job by path 2 — **never by a forwarder** — and grade with
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/scorecard.mjs" grade <job> <pass|rework|fail> --gates "…" --note "…" [--vs <job>]`.
   Tell the user once that a new conversation gets the current tools. Read the
   tool as it is listed now, not as it was earlier in the conversation.

2. **Batches, loops, very long jobs — the runner via backgrounded Bash**
   (`run_in_background: true`; a foreground Bash call ends after 2 minutes by
   default, 10 at most, and the runner would be left running behind it). Same
   runner, same validation and proof line, but you end your turn and the
   harness notifies you on completion (§8). Live step lines go to stderr (the
   background-task panel); the final answer goes ONLY to `--out`, so you read
   one small file, never the event stream:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" agy --model <id> [--edit] \
       --job auto --label "<short task>" --out /tmp/mc_<id>.md <<'MC_TASK'
   <task text>
   MC_TASK
   ```

   (`codex` takes `--model <slug> --effort <e> [--sandbox …]`, `vibe` takes
   `[--model <tier or id>] [--effort <level>] [--edit] [--max-tokens N]`, `pi` takes
   `--model <id> [--edit] [--max-steps N] [--checkpoint N]`; the prompt rides
   stdin on all four — a quoted heredoc or `< file` — so no shell quoting
   rules apply. `--job auto` registers the run in the Jobs tab and
   `dispatch_status`, with its full transcript; the runner prints
   `dispatch: job id <id>` first, and `dispatch_cancel({ id })` — or
   `dispatch.mjs --cancel <id>` — stops it.) Nothing wakes you at a
   checkpoint on this path: the `⏸ checkpoint` lines only go to the
   transcript. Exit codes: 0 ok · 1 failed (proof says `QUOTA` for a quota
   error) · 2 bad usage (unknown id, agy prompt over ~120 KB) · 3 agy DENIED
   (needs `--edit`) · 124 timeout · 130 cancelled.

3. **Fallback forwarders — `multiclaude:mc-agy` / `multiclaude:mc-codex` / `multiclaude:mc-vibe`.**
   Thin Haiku drivers that make exactly one Bash call to the same runner. Use
   them ONLY where the `dispatch` tool isn't listed (a host that doesn't load
   plugin modules) and you cannot background a Bash call yourself. A listed
   tool that lacks a field is not that case (see path 1). A forwarder holds a
   Claude driver open for the whole run and caps it at 570 s (its one Bash
   call cannot run longer); if it answers `STILL RUNNING — job <id>`, the
   runner outlived it: `dispatch_status({ id })` / `dispatch_cancel({ id })`.
   On any host with the tool, never use them. Always pass `model: "haiku"` on the Agent call and put the
   runtime controls (`--model <id> --effort <e> --edit`) first in the prompt.

> ⚠️ Never dispatch to the external `codex:codex-rescue` / `agy:agy-rescue`
> agents (observed: codex-rescue backgrounds and returns a placeholder;
> agy-rescue's driver answers the task itself with `tool_uses: 0`), never use
> the AGY MCP tools (`agy_rescue` / `agy_review` / …) or `--background` +
> `agy_status` polling (their job files never leave `queued`), and never call
> `agy` / `codex` / `vibe` by hand with a prompt on the command line — the runner exists
> so that the prompt-as-argv, display-name-as-model, and silent-picker failure
> classes cannot happen.

**Codex sandbox limits.** `workspace-write` blocks local IPC sockets: anything
that opens one (e.g. `tsx`, which listens on a pipe under `/tmp/tsx-<uid>/`)
fails with `listen EPERM`. Don't ask Codex to run `tsx` scripts; run them
yourself after the job, or have the task use plain `node` on built output.

**AGY prompt size.** agy takes the prompt as ONE argv value (no stdin form since
agy 1.1), capped at ~128 KB. The runner refuses anything bigger (exit 2):
chunk the material across several AGY calls, or route the synthesis to Codex
(stdin, no cap).

**Every delegation prompt must contain:** the task spec, the expected file
list, project conventions that matter (test command, lint command, style
notes), and the instruction to run the project's tests before finishing.

**Ground the prompt, and forbid fabrication.** Delegated agents — AGY especially,
when it fans out to its own subagents — will sometimes fabricate file contents
rather than admit a read failed, and the result reads as confident, plausible,
and wrong. Two defenses, both required:

- **Supply ground truth in the prompt.** Put the code the agent needs INTO the
  prompt — paste the diff for a review, the real file excerpts / signatures /
  schema for research. Claude reads these cheaply with its own tools; an agent
  handed the facts cannot hallucinate them. Reserve "let the agent read the repo
  itself" for small / broad exploration — not for anything whose correctness
  depends on exact code, and not for synthesis over many files, where an agentic
  read loop is also **hang-prone** (observed: a ~35-file read loop ran 59 min at
  near-zero CPU and emitted nothing; inlined and run single-shot, the same task
  finished in seconds). For multi-file synthesis, inline the content and run
  single-shot.
- **Anti-fabrication clause, verbatim in every prompt:** *"Ground every factual
  claim in files you actually read. If you cannot read a file or get a command's
  output that your answer depends on, say so with the exact error and do not
  fill the gap — never invent or guess file contents, signatures, schema,
  routes, or names. A tool missing from PATH or a failing environment command
  is something to work around or report, not a reason to stop. If unsure, say
  so explicitly."*

### Workflow fan-out (many offload nodes)

For ≥3 independent offload nodes (parallel review sweep, multi-angle
research, edit fan-out under §4 isolation), drive the fan-out with the native
Workflow tool: the script gives deterministic loops and barriers while every
node's compute stays on an external wallet.

**Ask before you fan out.** The Workflow tool requires explicit user opt-in.
When a task classifies as big and multi-step (≥3 independent substantive
nodes, or a multi-phase pipeline), ask the user ONE question — Workflow
fan-out (say roughly how many nodes and which wallets) vs. parallel `dispatch`
calls — and launch a Workflow only on a yes. Never launch one unprompted;
small tasks never trigger the question.

- **Node shape (the only supported one):** default workflow subagent,
  `model: 'haiku'`, `effort: 'low'`, and a command-shaped prompt that runs
  the runner through Bash **synchronously** (`--job auto` registers it in
  the Jobs tab and `dispatch_status`) and returns its raw output. Not
  the `dispatch` tool — that one returns a job id and wakes the *main* chat,
  which a workflow node cannot wait on:

  ```js
  const results = await parallel(items.map(it => () =>
    agent(`Run exactly this one Bash command (foreground, no edits to it) and
  return its complete output verbatim — stdout and stderr, including the final
  [dispatch …] proof line. Do not read files, analyze, or summarize.
  node "${PLUGIN_ROOT}/scripts/dispatch.mjs" agy --model ${AGY_GEMHI} --job auto --label "${it.id}" <<'MC_TASK'
  ${it.task}
  MC_TASK`,
      { model: 'haiku', effort: 'low', label: `agy:${AGY_GEMHI}:${it.id}` })))
  ```

  No `schema`, no Read/Edit expectations — §7 applies per node; parse the
  raw text in the script's plain JS. Each node is a Haiku driver that makes
  one Bash call: the work lands on the external wallet, `/workflows` shows
  every node live under its `label` (`<provider>:<model>:<item>`), and the
  Jobs tab shows the same runs tagged `·bash`. That is as close as the
  Workflow UI gets to a non-Claude executor — the harness only tracks Claude
  agents, so the thin driver is the price of the native card; the `dispatch`
  tool outside a workflow costs no driver at all. (`PLUGIN_ROOT` = the value
  of `${CLAUDE_PLUGIN_ROOT}` in your context; a Bash node has no such
  variable of its own.)

- **Mix wallets.** Nodes are independent — mix Codex, Vibe,
  AGY, and (sparingly) own-Claude nodes in the same
  `parallel()`/`pipeline()`. Two named patterns: a **cross-provider judge
  panel** (same question to Codex `hard`, AGY `gem-hi`, and one own-quota
  driver; majority or synthesis wins) and **headroom-weighted partitioning**
  (split a work list across wallets in proportion to the hook's headroom line).

- **Do NOT use `agentType: 'codex:codex-rescue'` / `'agy:agy-rescue'` inside
  workflows** (they background or self-answer; see above).

- **Concurrency:** a workflow runs ~10 nodes concurrently against the
  external wallets' own rate limits, and the wallet-headroom hook fires once
  per Workflow call — not per node. Size the fan-out to the headroom line;
  batch smaller when a wallet is tight (§5).

- **Edit nodes** fan out only with `isolation: 'worktree'` or provably
  disjoint file sets — the §4 one-writer rule governs inside workflows too.

## 3. Acceptance Gates (verify mechanically, not by re-reading)

**Gate 0 — read the proof line, every time.** Every dispatch ends with
`[dispatch <cli> model=<id> status=<S> tokens=<N> …]`:

- `status=SUCCESS` with a token count → the work ran on the delegate's wallet.
  Carry the id + tokens into §9 attribution. For Vibe, check `denied=N`; its proof line carries the real id plus `tier=`, `family=` and `publisher=`.
  Denied calls did not run even when the answer is successful. Verify that
  any remaining claims are supported and run missing checks yourself.
- `status=QUOTA` → a quota / rate-limit error. Not a quality failure: re-route
  per §5, no rework hop consumed. `preflight` on the line means the runner
  refused before spending anything (the pool was already empty;
  `pool=codex until=…` or `pool=vibe until=…` names the wallet and reset).
- `status=BUDGET` → an agy or Vibe run hit its token cap (`maxTokens`; 350k by default
  on the AGY claude pool) and was stopped. Narrow the task or inline more of
  the ground truth, then re-dispatch; raise `maxTokens` only deliberately.
- `status=LOOP` → the runner stopped a pi run that was going in circles (the
  same call three times with the same result, the same reply twice, four tool errors in a row, or — only
  when you set them — more than `maxSteps` steps or past `maxTokens`, cached input counted at a tenth); the line names which. A
  quality result: grade it `fail` (§10), reset what it left (§4.4), re-route.
  `status=CANCELLED` → the run was killed (`dispatch_cancel`); grade a pi or Vibe job
  `fail` when you stopped it because it was stuck.
- `status=AUTH` → the CLI is signed out. Ask the person to run `agy` for
  AGY or `vibe --setup` for Vibe in a terminal. Re-route and skip grading.
- `status=CAPACITY` → the provider said the model is at capacity / overloaded.
  Transient, not quota and not the prompt: re-dispatch on another band or model
  of the same delegate (e.g. codex `std` ↔ `hard`), or the same one a minute
  later. No rework hop consumed. A pi run with `model-errors=N` on the line
  was stopped by the runner after a streak of failed model calls (the model
  server timed out, refused or reset): infra, not pi — not graded (§10);
  route the task elsewhere while the server is down.
- `status=TOO_COMPLEX` (codex "exceeds complexity limits") → split the task.
  `status=PATCH_FAILED` → codex's patch did not apply; the tree is partly
  edited — inspect, reset (§4.4), re-dispatch with fresh file excerpts.
- `changed=N` on any failed line → the run left N changed files; the answer
  ends with their `git status --short`. Inspect or reset before rework.
- `envChanged=<files>` on ANY line, success included → the delegate changed
  untracked local config (`.env*`, `*.local*`) that git diff does not show.
  Treat it as a gate failure until you have looked: revert it unless the task
  asked for it (one delegate flipped a feature flag in `.env.local` to make
  its tests pass, and the tests failed in every other checkout).
- `fallback-from=<id>` → the preflight found that model's pool empty and ran
  the `fallback` instead; attribute to the model actually named in `model=`.
  `shared-pool=<pool>:N` → N other live jobs drew on the same quota window.
- `status=DENIED` (exit 3) → agy tried a command outside its read-only
  allowlist; the log names it. Re-dispatch with `edit: true` if the task needs
  it, or rewrite the task as read-only (paste what the command would have
  shown) — no rework hop consumed.
- `steps=` counts the delegate's tool steps, `calls=` its model calls (agy).
  `tokens=` is the CLI's own total; each call re-sends the conversation, so
  cost grows with the square of the calls — the breakdown (in/out/cached)
  follows it.
- exit 2 → **your** bug (unknown model id, prompt too big): re-run the probe,
  fix the call, re-dispatch.
- `status=EMPTY` / `NO_RESULT` / `TIMEOUT` → dispatch failure: re-dispatch
  once (single-shot, inlined content), then re-route per §5.
- No proof line at all → the dispatch didn't go through the runner. Treat as
  a delegation failure, never as "no findings".

Then, after a delegated **edit** task returns, run in order:

1. Project test suite (or the relevant subset).
2. Typecheck.
3. Lint.
4. `git diff --stat` — touches only the expected file set (± clearly
   justified additions like new test files).

**All pass:** skim `git diff --stat` plus changed hunks in critical files
only. Accept. NO deep read.
**Any fail:** read the failing output + relevant hunks. Then: (a) spot-fix if
small; (b) dispatch rework to the OTHER agent with a failure summary; (c)
after 2 failed reworks, take over directly.

Projects without tests/typecheck/lint: diff-scope check + actually read the
diff (degraded, more expensive — note it).

**Non-edit delegations (review/research):** the gates above are for edit tasks.
A review or research result has no mechanical gate — accept it by judging
completeness and usefulness yourself. A weak result is simply re-requested
(optionally with a sharper prompt or a different tier); it does NOT enter the
edit-rework loop in §6, which applies only to failed edit tasks.

**Verify code-fact claims before trusting them.** When a research/review
deliverable asserts specific code facts — file contents, function signatures,
schema columns, enum values, route names — do NOT accept them on read. Spot-check
the load-bearing claims against the real files (cheap and targeted: a couple of
Reads/greps). If any were fabricated, discard the deliverable and re-dispatch
with the real facts embedded in the prompt (see "Ground the prompt" in §2). This
is the one gate non-edit work does get, because a confidently-wrong spec is worse
than none. (Observed: AGY's subagents invented a whole data model and DAL
signatures after silent read failures; only a diff against the real files caught
it.)

**Grade each Vibe result once after §3, on every dispatch path.** Read the
diff, run the relevant tests or build and check claims against the files.
Use `dispatch_grade({ id, grade, gates: "checks and results", note: "why" })`
with `pass` for accepted as delivered, `rework` for usable after a fix or
`fail` for discarded work. Include timeouts and token stops. Skip infrastructure
(`QUOTA`, `AUTH`, `CAPACITY`, failed starts), bad usage and unrelated cancels.
The runner records the prompt and answer locally unless
`MULTICLAUDE_VIBE_RECORD=off`. The grade is still required with recording off.

## 4. One-Writer Protocol

1. Working tree MUST be clean before delegating an edit task (commit or stash
   first). Dirty tree blocks delegation.
2. While a delegated edit job runs, do NOT edit files in that workspace.
3. Every accepted delegated change lands as its own commit, so it stays clear
   which agent produced which change. Commit messages carry no co-author
   trailers (they carry the §9 `Implemented-by:` trailer instead).
4. Rejected work: `git checkout . && git clean -fd` (safe — tree was clean at
   dispatch), THEN send the rework.
5. Parallel EDIT tasks are allowed only under isolation: provably disjoint file
   sets, or separate git worktrees — `dispatch({ …, worktree: true })` (runner:
   `--worktree`) creates `<repo>/.claude/worktrees/mc-<job>` on branch
   `mc/<job>` and names it on the proof line; inside a Workflow, its
   `isolation: 'worktree'`. If the task runs a dev server or needs installed
   deps, say so in the prompt (install command, a free port per job). Two agents writing one working tree at once breaks
   this protocol — serialize them instead. Non-edit tasks have no writes and
   parallelize freely (§7).

## 5. Quota-aware routing (proactive headroom + reactive re-routing)

### Proactive — bias by the §0 headroom snapshot

Prefer the wallet with the most headroom and keep your own Claude block in
reserve. Headroom **biases** routing; it does not override task-fit (§2) — a
near-cap wallet is deprioritized, not banned, and a tiny task that obviously
fits is still fine.

- **An EXHAUSTED wallet is not a choice.** When the probe or the headroom line
  says Codex, Vibe or an AGY pool is EXHAUSTED, route the task straight to its §5
  alternative — never dispatch to it "to see", then re-route on the `QUOTA`.
  The `dispatch` tool enforces this: it reads the wallet live before it starts
  anything, and a call to one that is 98 % used or more, or one a job of this chat just ended `QUOTA` on, is **refused with
  nothing started**. The refusal names when the wallet is back and the wallets
  that have room — re-route from that line in the same turn; another model or
  effort of the same wallet is refused too. When you plan several jobs, read the
  headroom line first and spread them: do not send a batch to one wallet and
  learn it was empty from three failures. A `Headroom:` note on an accepted
  dispatch means that wallet is above 90 % used — send the next job elsewhere.
- **Don't start work a wallet can't finish.** A 5-hour, weekly or monthly window resets
  on a clock; a task that crosses an exhaustion boundary is killed mid-flight and
  the tokens already spent on it are wasted — the failure mode the snapshot
  exists to prevent. If a Codex window is near its cap (≳90%) with little time
  left before reset, don't hand it a long edit task: route to AGY's Claude tier
  (`edit: true`), give Codex only work that clearly fits, or — if the user isn't
  blocked — wait for the reset. Size every dispatch to the headroom you saw.
- **Several Claude accounts are ONE wallet.** When the snapshot reads
  `CLAUDE pool of N acct …`, the numbers are the mean used % across the
  stored accounts (`/multiclaude accounts`), and auto-switch keeps the accounts'
  weeks in step (the login goes to the account furthest behind its weekly pace)
  and moves it before the active one hits its line. Judge Claude headroom by
  the pool line, not by the active account alone. Claude is exhausted only when
  the pool is (or auto-switch reports `blocked`). Do not switch accounts on
  your own initiative to dodge a limit mid-task, and do not treat accounts as
  separate wallets to route between. When the user asks for a switch, do it:
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/accounts.mjs" switch [id]` (no id rotates
  to the next usable account), or `auto --once` to let the plugin pick. The ask
  covers that one switch, not later ones. A switch moves the login of every
  running session, so say which account is now active.
- **Watch your own block.** If the Claude snapshot shows a high burn rate or a
  projection that runs past the block with few minutes left, delegate harder and
  avoid local heavy reasoning — your own window is the scarce, shared one.
- **Vibe has one monthly window.** Every tier and family draws on it. Keep long
  work off it near reset if it might run out. At 100% with pay-as-you-go
  off the runner refuses before starting. An unknown budget allows a run
  but gives no reason to prefer Vibe. With PAYG on, respect spending limits.
- **The AGY claude pool is small.** Agentic edit runs on `sonnet`/`opus`
  re-send their whole context every step: two parallel Sonnet edit jobs that
  `cat` whole files drained its full 5h window (and half the weekly one) in
  150 s, and both died with nothing to show. Run at most one long Claude-pool
  edit job at a time, inline the ground truth so it reads less, and pass
  `fallback: <gem-hi id>`. The runner checks the pool before
  starting (`agy /usage`, cached 60 s), stops a run at its token budget, and
  prepends read-discipline rules to every agy prompt (`--no-preamble` skips
  them). The `dispatch` tool and the proof line (`shared-pool=`) tell you
  when other live jobs share the pool — the same holds for `argon`: three
  parallel Gemini 4 Argon jobs emptied its weekly bucket in ~45 min.
- **AGY pools are separate.** `gemini` and `claude` have independent 5h +
  weekly windows, and `argon` (Gemini 4 Argon) is a third bucket on paid plans.
  Spread load: a review sweep on the Gemini pool, reasoning on the Claude pool,
  and an Argon tier (`gem-top` or `gem-alt`, whichever the probe says is
  Argon) only while `argon` has room. A pool ≥ 90% in either window is
  "tight" — prefer another pool for anything long.

### Reactive — re-route on a quota error (errors are NOT quality failures)

Exhaustion also shows up as `status=QUOTA` on a proof line (or a quota /
rate-limit error from a CLI). On one:

- **Vibe exhausted:** move edits to Codex `mech` / `std`, scans and docs to
  AGY `gem-lo` / `gem-med`. Switching Vibe tiers cannot buy headroom.
- **AGY pool exhausted:** step to the other pool first, either direction
  (gemini out → `sonnet`/`opus` or the Argon tier; claude out → `gem-hi`/`gem-top`). Both out →
  use Vibe for suitable small or ordinary work, then Codex where suitable, else local.
- **Codex exhausted:** use Vibe for suitable small and ordinary work. AGY-suitable? → AGY (implementation
  rework → `sonnet`/`opus` with `edit: true`, review/research → Gemini tier);
  else local.
- **Everything exhausted:** work normally on own quota; tell the user ONCE
  that orchestration is suspended.

A quota failure does NOT consume a rework hop (no work product was produced).

**Session exhaustion marks:** after a quota error, mark that delegate/pool
exhausted for the REST OF THE SESSION and skip it immediately for later tasks.
Tell the user once per session which are marked. Fresh sessions re-probe
naturally.

## 6. Fallback summary (quality failures)

Vibe fails gates → send edits to Codex and reviews or docs to AGY with the failure summary.
Codex fails gates → AGY reworks (`sonnet`/`opus`, `edit: true`, failure summary
in prompt).
AGY fails gates → Codex reworks (failure summary in prompt).
Hard limit: 2 rework attempts total, then Claude takes over.
Rework prompts MUST summarize what the previous attempt got wrong.

## 7. Parallelize independent work

Delegation is only fast if independent tasks run concurrently. Default to
dispatching in parallel; serialize ONLY when one task's output feeds the next.

- **Non-edit tasks (review, research, reasoning)** never touch the working tree
  — fan them out freely. Issue several `dispatch` tool calls in a SINGLE turn
  (they run concurrently; each wakes you as it finishes), or several
  backgrounded runner jobs. A review across N modules or several independent research
  questions should all be in flight at once, not one after another.
- **Edit tasks** parallelize only under isolation (§4.5): disjoint file sets or
  separate worktrees. Otherwise serialize.
- **Small fan-out (2 independent tasks):** just issue the dispatches together in
  one turn and gather the results — no extra machinery needed. At ≥3
  independent substantive nodes the Workflow opt-in question applies (§2 "Ask
  before you fan out"); if the user declines, dispatch directly in parallel as
  here.
- **Pure offload fan-out** (N independent CLI jobs, no pipeline / verify
  stages): N parallel `dispatch` calls (or N backgrounded runner jobs) — never a
  Workflow of rescue agents, which spends N Claude drivers on YOUR quota.
- **Large or multi-stage fan-out** (many files; find→fix→verify pipelines;
  migrations; broad audits): the **Workflow** tool for the *orchestration* (§2
  "Workflow fan-out") — it pipelines deterministically, runs concurrent edits
  safely via `isolation: 'worktree'`, and the harness tracks each node's
  completion so no waiter is hand-rolled. Every node must still call the
  `dispatch` tool / runner with a command-shaped prompt and no `schema`, or it
  is a Claude driver doing the work itself.

**Driver-thin rule (the top-of-file box, operationalized):** an offload node
must be **schema-free, with a command-shaped prompt** that calls the `dispatch`
tool or the runner — *"Call the dispatch tool exactly once with {…} and return
its result verbatim. Do not read files, analyze, or summarize."* A `schema`,
Read/Edit tools, or a task-shaped prompt ("map this module") makes the driver do
the work itself on YOUR quota (observed: 15 `agy:agy-rescue` drivers given a
`schema` + read tools burned ~800k own tokens and offloaded nothing).

**Verify the quota, not just the result.** The proof line is the evidence: a
`tokens=N` count on `status=SUCCESS` means the delegate's wallet paid. (Its
`cost=$…` is what the provider billed; `cost≈$…` is those tokens at API list
price — a comparison figure for a subscription wallet, not a charge.) For
Workflow / Agent jobs, open `/workflows` — nodes showing **your** main model
with high token counts mean you are NOT offloading. Treat unexpectedly-high
local spend as a delegation failure, fix the node, and re-run before continuing.

Acceptance gates (§3) and the one-writer protocol (§4) still apply to every
delegated change, parallel or not: gate each result and land it as its own
commit.

## 8. Waiting on delegated work (don't hand-roll waiters)

The `dispatch` tool wakes you with the result; backgrounded runner jobs and
tracked agents re-invoke you automatically when they finish — so the default
is to **not poll at all** (`dispatch_status` is for a deliberate progress check,
not a loop). Dispatch (`run_in_background: true`, or an Agent / Workflow call), end
your turn, and act on the completion notification. Do NOT read a background
job's live output into your context (that pays for the whole step stream);
read ONLY its `--out` file when it completes. A hand-rolled wait loop is pure
waste, and it is where the runaway-waiter failures come from.

When you genuinely must poll something the harness can't notify you about (an
external queue, a status that lives only behind a tool call), every wait MUST
be:

- **Bounded** — a max attempt count or wall-clock deadline. Never a loop whose
  only exit is the condition you're hoping for.
- **Matched by PID, not substring** — `pgrep -f "<task-id>"` matches the
  *waiter's own command line* (which contains that id), so it never sees the
  worker exit and spins forever. Capture the worker PID and watch that.
- **Watching a field you've confirmed changes** — never block on a status value
  until you've seen it transition at least once (the AGY `agy_status` trap).

Canonical bounded, PID-based wait (only when notifications aren't available):

```bash
# $WORKER_PID = the PID to wait on (NOT a -f substring of it)
deadline=$(( SECONDS + 1800 ))          # 30-min hard cap
while kill -0 "$WORKER_PID" 2>/dev/null; do
  [ "$SECONDS" -ge "$deadline" ] && { echo "wait: deadline hit for $WORKER_PID" >&2; break; }
  sleep 5
done
```

**Hung vs. working.** The runner already kills a delegate at `--timeout`
(default agy 600 s / codex 900 s) and reports `TIMEOUT`; at 80% it extends a run
still working by itself (twice at most), then warns, and
`dispatch_extend` (or `dispatch.mjs --extend <id> <s>` for a Bash-launched
`--job`) adds time to a run that is still making progress. For anything else: a
healthy agentic job accrues CPU as it makes tool calls; a stalled model/auth
call does not — compare accumulated CPU to elapsed time
(`ps -o pid,etime,time,stat -p <PID>`). Near-zero CPU + long elapsed + zero
output = **hung — kill it** (`kill -9`) and re-dispatch single-shot with the
content inlined (the 59-minute `agy --print` hang showed 0.41 CPU-seconds).

**Recovering a killed / partial Workflow.** Completed `agent()` outputs survive
a `TaskStop` — they're already written to the run's transcript dir. When you
only need the finished subset, extract their StructuredOutput inputs with `jq`
instead of `resumeFromRunId`:

```bash
jq -c '.. | objects
  | select(.type? == "tool_use" and .name? == "StructuredOutput") | .input' \
  agent-*.jsonl
```

## 9. Attribution — make the executor visible

Every delegated task must show who actually ran it — the provider, the
**exact model id**, and (for Codex and Vibe) the effort. It must be obvious at every
moment that a non-Claude agent is executing.

For Vibe, name Mistral Vibe, the canonical id and actual effort from the
proof, with the `tier=` and `family=` it carries. For a model of another
family (third-party, hosted by Mistral) include its family and publisher
from the probe and `publisher=` too, including in the label, subject,
synthesis and trailer (`Implemented-by: <publisher> via Vibe (<id>, effort <level>)`).

1. **Live dispatch line.** The `dispatch` tool's `label` and the Delegates
   pane / status line show `<provider> <model> · <elapsed> · <label>` while it
   runs; for Bash or Agent dispatches, start the `description` with the
   executor tag — `Codex gpt-… @ high: <short task>`, `AGY gemini-…: <short
   task>` — and name the delegate in narration at dispatch and at result.
   Delegated work must never look like Claude did it.
2. **Task tracker.** When dispatching work tracked as a task, append the
   executor to the subject — `[Codex · <slug> @ <effort>]`, `[AGY · <model
   id>]`, `[Claude · <driver model id>]` — and update it on escalation or
   re-dispatch so the FINAL executor is always visible. Move prior executors
   into task metadata (`executorHistory`, an array of the same bracket
   strings), not the subject.
3. **Synthesis.** The final report lists each subtask with its executor and
   the proof line's token count. Exact-model rules: Codex = catalog slug +
   effort; AGY = the probe-resolved model id verbatim (ids drift — never
   paraphrase); own Claude = the actual driver model id.
4. **Commits and workflow labels.** Delegated-edit commits carry a body
   trailer `Implemented-by: <Provider> (<exact model>[, effort <effort>])`
   — e.g. `Implemented-by: Codex (<std slug>, effort high)` or
   `Implemented-by: AGY (<sonnet id>)`, ids exactly as the probe prints them.
   When the delegate commits itself, the runner tells it its exact id (a
   prompt header and `$MC_MODEL_ID`); still check the trailer against the
   proof line's `model=` before accepting — models misreport themselves
   (an Argon run named an older Gemini, a Flash run wrote the product name).
   Workflow fan-out nodes (§2) encode the executor in `label` as
   `<provider>:<model>[@<effort>]:<item>` so `/workflows` shows it live.

Attribution is not optional bookkeeping: it is what makes §5 quota decisions
and §6 rework routing auditable after the fact.

## 10. The pi trial delegate (only when the probe lists `pi:`)

pi runs a self-hosted model. Nobody knows yet whether it is good enough for
coding work — the point of the trial is to find out. So the rules invert the
rest of this skill: with Codex and AGY you trust the gates and move on; with pi
you watch the run, judge every result, and write the verdict down, so the
scorecard can answer "keep using it?" with numbers.

**What to send.** Coding tasks only, small and clearly specced: one or two
files, a stated acceptance command, the relevant excerpts inlined. Nothing
security-sensitive, nothing cross-cutting, nothing where a wrong answer is
hard to see. Take such tasks from what would otherwise go to Codex `mech` or
the low end of `std`. One pi job at a time unless each has its own worktree.

**How to send.**

```
dispatch({ delegate: "pi", model: "<probe id for the band>", edit: true,
           label: "pi: <short task>", prompt: "<grounded task text>" })
```

If this conversation's `dispatch` refuses `"pi"` (a tool list older than the
plugin, §2 path 1), run the same job by path 2:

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
  what it left (§4.4) and re-dispatch narrower or on Codex / AGY.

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
(`QUOTA`, `CAPACITY`, `AUTH`, a failed start) is not graded.

**Rate it against the others.** A pass rate means little alone, so build the
comparison as you go:

- **Bake-off**, for a task small enough to run twice: dispatch the same task
  text to pi and to the delegate that would normally get it (Codex `mech` /
  `std`, or AGY `sonnet` with `edit: true`), each with `worktree: true`.
  Run the same gates on both, grade both, and link them:
  `dispatch_grade({ id: <pi job>, grade, vs: <other job> })`. Keep the
  better diff. Do this for roughly one pi task in three while the verdict is
  `UNDECIDED`, and ask the user first if the second run would be expensive.
- **Reference grades.** `dispatch_grade` works for Codex and AGY jobs too.
  Grade those you gate anyway on comparable tasks, so the scorecard has a
  baseline on the same scale.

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

## 11. Asked in words about multiclaude itself

The person has one window, `/multiclaude`, which costs no tokens. When they ask in
words instead, run the script and answer from its output; name the tab once.

| They ask about | Run (`node "${CLAUDE_PLUGIN_ROOT}/scripts/…"`) |
|---|---|
| what is running, an answer they missed | `dispatch_status`, or `show.mjs jobs` |
| limits, quota, headroom | `show.mjs wallets` |
| tokens, cost | `show.mjs usage 7d` (`today`, `30d`, `all`) |
| how a model does, why runs fail | `show.mjs results` |
| which model does what, which delegates work | `probe.mjs` (`--smoke` sends each CLI one tiny prompt) |
| Claude accounts | `accounts.mjs list`, `switch <id>`, `config set auto.enabled true`; adding one: `accounts.mjs add` right after they logged in with it |
| what multiclaude can do | `show.mjs help` |
| something is broken or missing | the `setup` skill |
| shadow runs (pi add-on) | `shadow.mjs`, `shadow.mjs pair <id>`, `shadow.mjs rate <id> <pass\|rework\|fail>` |
