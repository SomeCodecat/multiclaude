# The pi add-on: a self-hosted model on trial, and shadow runs

An optional part of multiclaude, off until you switch it on (`/multiclaude setup`). While it is off, nothing the
plugin shows or tells Claude mentions it. It needs the `pi` CLI with a model it can reach; multiclaude reads
pi's own model list and holds no provider, address or model name of its own.

## The trial delegate

With the add-on on, the session check lists pi with
three bands (`lo` / `med` / `hi`: pi's default model at three reasoning
efforts — three model ids when the effort is part of the id, else one id run
with `pi --thinking low | medium | xhigh`). multiclaude reads pi's own model list at run time and holds no
provider, endpoint or model name of its own.

pi is on trial, so the rules are stricter than for Codex, Antigravity and Vibe:

- **Small coding tasks only**, and only when Claude names pi: the automatic choice
  never takes it. [Its rules](../multiclaude/addons/pi/orchestrate.md) say which tasks qualify.
- **Loop guard.** The runner stops a run that makes the same tool call three
  times with the same result (a re-read of a file that changed meanwhile, or
  the tests after a fix, does not count), gives the same reply twice, hits four tool errors in a row, or passes
  `maxSteps` or `maxTokens` when given (cached input counted at a tenth,
  roughly what it costs; neither has a default). Otherwise a pi run is bounded
  by its time limit, as Codex and AGY are: Claude is woken at 80% of it and
  extends a run that is making progress. Such a run ends as `status=LOOP`.
- **Checkpoints.** Every 8 tool steps (`checkpoint`) the chat is woken with
  the step count, tokens, files edited and the last transcript lines. Claude
  lets a converging run continue and cancels one that is going nowhere.
- **Nothing is accepted unjudged.** A pi result wakes the chat with the
  instruction to run the acceptance gates and record a verdict:
  `dispatch_grade({ id, grade: "pass" | "rework" | "fail", gates, note })`.
- **Rated against the others.** The same task can run on pi and on Codex or
  Antigravity, each in its own worktree; both are graded and linked with
  `vs`. Codex and Antigravity jobs can be graded too, as the baseline.
- **Read-only pi has no shell.** Without `edit: true` pi gets read, grep, find
  and ls only: it cannot run `git diff` or a test, so a review prompt has to
  carry the diff.

- **Every rating is kept.** A grade goes to the scorecard and, with the run
  it judges (task, answer, patch, steps) and the version of the working rules
  that run got, into the ratings record described under Shadow runs. Job
  files live 14 days; the ratings and the recorded runs stay.

`/multiclaude results` turns the grades into a verdict per model (see
[Verdicts](#verdicts)). Once it says NOT VIABLE, Claude stops sending work to pi and says so.

## Verdicts

`/multiclaude results` joins every finished run with its grade. For pi that gives a verdict per model:

| Verdict | Rule |
|---|---|
| UNDECIDED | fewer than 5 graded runs |
| VIABLE | at least 70 % pass and at most 15 % stuck |
| MARGINAL | at least 70 % pass or rework and at most 30 % stuck |
| NOT VIABLE | anything below that |

Runs that failed for quota, overload or a failed start count for nobody. A run can be graded by hand as well:
`node <plugin>/scripts/scorecard.mjs grade <job> <pass|rework|fail> --note "…"`. A run through a gateway that
reports its cost shows that cost (`billed $…`), any other is priced at list price (`≈ $…`); add a price for a model
that has none in `~/.config/multiclaude/prices.json`.

## Shadow runs: tuning the prompts pi gets

A trial needs runs to judge, and hand-picked pi tasks come slowly. With shadows
on, **pi repeats Codex, Antigravity and Claude subagent tasks**. Vibe runs
and the mc-* forwarders are excluded from subagent shadowing. The pi run is
the *shadow*. Its result is never used. Both ends are recorded as a pair, so
you can see where the self-hosted model gets stuck on real work and change the
**prompts** it gets: its working rules and the way tasks are written for it.
Nothing here trains a model.

```
/multiclaude shadow on        # or /multiclaude settings → 8
/multiclaude shadow parallel 4 # 4 at once per chat, 24 may wait; settings key 9 cycles 1 → 2 → 4 → 8
```

Off by default: each shadow is a real pi run that costs what a pi run costs
and uses the model's serving capacity.

- **Which pi model.** The `med` band, every 5th shadow on `hi`, never `lo`.
  The records showed that the band, not the agent beside it, decides how a
  shadow goes: on medium nearly every shadow finished, on high many more got
  stuck at 5–10× the tokens, on low none finished. The share on `hi` keeps
  measuring it.
- **1–8 at once per chat** (default 1), with max(12, 6 × parallel) waiting; a task text over 150k characters gets
  none. The real jobs keep their own six slots.
- **A shell where it can be contained.** A shadow reads, edits when the real
  agent may edit, and gets a shell to look things up and check them (a
  version, an image tag, a test) in one of three tiers — see *How pi starts*
  below: the bubblewrap sandbox (Linux), your own sandbox command, or the
  guard, the weaker fallback with no OS sandbox. A read-only shadow with a
  shell works in a throwaway worktree too; outside a git repository it gets
  no shell. `shadowShell: "off"` takes the shell away.
- **Works on a snapshot of the real agent's tree.** When the real agent
  starts, the runner commits its working tree as it is — uncommitted and
  untracked files included, ignored files (`.venv`, `node_modules`, build
  output) left out — to a loose commit on top of `HEAD`. No branch, no ref,
  the real index untouched; `git gc` removes it later. The shadow gets a
  detached throwaway worktree at that commit, removed after the run, and its
  patch is what it changed against the snapshot. A read-only shadow gets one
  too. A file git cannot read is left out of the snapshot and named in the
  record (`snapError`) instead of the shadow falling back to `HEAD`; a
  snapshot that fails altogether is not used as the start. Outside a git
  repository the shadow reads the real directory, read-only.
- **At the real path, the live checkout hidden** (bubblewrap tier). The
  worktree is mounted over the real checkout's path, so the task's paths and
  `cwd` are the real ones and the live checkout cannot be read behind its
  back. `git status`, `diff`, `log` and `show` work; the repository itself is
  read-only, so `git add`, `commit`, `stash` or `checkout` fail (the working
  rules say so). The real `.venv` / `venv` / `node_modules` are bound
  read-only where the snapshot leaves them out, so tests and tools run. In
  the other tiers paths in the task text are pointed at the worktree.
- **Silent.** No wake, no checkpoint, no grade, not on the scorecard, not in
  the failure log. In the Jobs tab it is one `◌ shadow · pi …` line
  under the job it runs beside.
- **A judge for its time.** A shadow starts with 600 s, and the runner adds
  time twice by itself while it is still working (up to 1200 s). Nobody is
  woken for a shadow, so at 80% of its limit after that a **judge** reads
  where the run stands: its steps, repeated calls, tool errors, files
  edited, the last thing it said, and how the real agent ended. The judge
  is one Antigravity job (medium effort; if Antigravity cannot answer, one
  headless Claude call on Haiku, Sonnet when busy, as for the automatic
  review). It answers with one line:
  - `EXTEND` gives up to 600 s more, up to a **ceiling of 40 min**
    (`MULTICLAUDE_SHADOW_CEILING`, seconds, at least 300).
  - `STOP <cause>` ends the run as `CANCELLED` (`stopped-by=judge` on the
    proof line) and records a `fail` rating with that cause, by
    `judge:<model>`.

  With no verdict the run ends at its limit as before. The judge also sees
  the run's pace (steps in the last 5 min, how long ago the last one was,
  how long the last model calls took) and its failed model calls, and is told
  to stop early with `env` when the task needs a live host or a login the
  shadow does not have, and with `infra` when the model server is failing.
  The kill waits up to 5½ min for the judge. Its jobs are background work (`shadow judge` in the
  pane), and the task text and steps go to that provider. To switch it off:
  `/multiclaude shadow judge off` or `MULTICLAUDE_SHADOW_JUDGE=off`.
- **A final report after a stop.** A shadow keeps its pi session while it
  runs (under `~/.cache/multiclaude/pi-sessions/`, removed at the end). When
  its time limit or a judge `STOP` (any cause but `infra`) ends it before its
  final report, the runner resumes that session once with no tools and asks
  for the report — what it checked, what it found, what it could not finish —
  for at most 4 min. That report is the shadow's answer, marked as written
  after the stop; the status stays `TIMEOUT` / `CANCELLED` and the proof line
  says `salvaged=yes` (`partial` when it was cut off). Without it a stopped
  shadow left only its narration, and most could not be rated.
- **Failed model calls stop it early.** pi retries a failed model call by
  itself; the runner counts the failures and stops the run as `CAPACITY`
  (`model-errors=N`) after 4 in a row, or 2 in a row with no answer for
  5 min, instead of letting it sit until the time limit. A failed call is no
  progress for the time limit. This holds for every pi run, not only shadows.
- **Writes outside the worktree** are refused by the guard extension and,
  in the bubblewrap tier, by the sandbox itself; pi gets the refusal and goes
  on (a `! … refused by the guard` progress line). The temp dir is scratch,
  for pi's write tool as for its shell (private inside bubblewrap). A shadow
  without a shell runs with no guard: there an `edit` / `write` outside the
  worktree stops the run (`status=OUTSIDE`), names the file, and that one
  shadow does wake the chat so the file gets checked.
- **Which tier ran** is in the record (`sandbox`: `bwrap` / `custom` /
  `guard`, or none) and in the Jobs tab's progress line.

**What is recorded** (`~/.local/share/multiclaude/shadow/records.jsonl`, this
machine only, mode 0600, credentials scrubbed, 64 MB cap): for both sides the
task text, the answer, the files changed and the patch, status, time, tokens
and cost; for the shadow also every step — each model call with its time to
first token, duration, input / output / cached tokens, each tool call with
its arguments, duration and whether it failed — and the **version of the
working rules** it got. A shadow's record also says what it started from
(`base`: `snapshot` or `head`), whether it ran at the real path (`masked`),
the judge's verdicts (`judge`), whether its final report was written after a
stop (`salvaged`), what the snapshot left out (`snapError`) and when the real
agent started (`asOf`). A shadow record with no `base` was made
before the snapshot existed. It started at `HEAD` without the real agent's
uncommitted files, and a bubblewrap one could read the live checkout. Read
its result with that in mind; rate such a contaminated pair `--cause env`.
The file holds your code; treat it like the repositories it came from.

**Every rating of a pi run is recorded** beside it (`ratings.jsonl`, same
folder, same rules), whoever gave it:

- Claude's grade of a pi job (`dispatch_grade`: pass / rework / fail, the
  cause, the task kind, the gates it ran, its note). pi runs of their own are recorded like shadows —
  `MULTICLAUDE_PI_RECORD=off` keeps them out (`MULTICLAUDE_VIBE_RECORD=off` for Vibe) — so the rating stays attached to
  the run after the job file is gone.
- the verdict a review gives each pair it reads — `/multiclaude shadow review`,
  or the **automatic review** (below);
- your own: `/multiclaude shadow rate <id> <pass|rework|fail> --cause <c> --kind <k> --note "…"`.

A rating says **why** a run fell short and **what kind of task** it was, in
fixed words, so they add up:

| cause | meaning |
|---|---|
| `loop` | went in circles: re-read, re-ran, ran out of steps or time |
| `misread` | misread the task, or worked in the wrong place |
| `knowledge` | lacked knowledge of the repository, a tool or the domain |
| `broke` | the change is wrong or breaks something |
| `unfinished` | left part of the task undone |
| `false-claim` | the report claims what the steps do not show |
| `gave-up` | stopped, refused or asked instead of doing the task |
| `tooling` | misused its tools (failed edits, wrong arguments) |
| `infra` | the provider or gateway failed, not the model |
| `env` | the shadow lacked a file, login or tool the real agent had, not the model |
| `none` | a pass |

`infra` and `env` count for nobody: such a rating stays on record but is left
out of the grades, of "where pi fell short" and of the task kinds, and the
scorecard treats a `dispatch_grade` with either cause like an infra status.

Task kinds: `review` · `bugfix` · `feature` · `refactor` · `tests` · `docs` ·
`ops` (deploy / config / infrastructure) · `research` · `other`.

Each rating carries the pi model and the rules version, so the report shows
`rated 7: 4 pass · 2 rework · 1 fail — loop 2 · knowledge 1` per rules
version, then **where pi fell short** overall (the causes) and the grades
**per task kind**, and the next review reads the ratings as given.

**The automatic review** rates what nobody else did. While shadows are on,
every open chat asks every 10 minutes; when 6 pairs with the real agent's
result wait unrated (at most once an hour, or as soon as one has waited a
day), **one Antigravity job** at medium effort gets them and answers with
verdict lines only, recorded as ratings by `review:<model>`. One review runs at
a time on the machine; a pair shown twice without a verdict is left for you.
**When Antigravity cannot answer** (pool spent — the runner refuses before any
token is paid —, provider busy, signed out, not installed) the same prompt goes
**once to Claude**: a headless `claude -p` on Haiku (Sonnet when Haiku is
overloaded), with no tools and no settings — so no plugin, hook or CLAUDE.md —
on the Claude login active at that moment, recorded as `review:<model>`. That
is your Claude wallet; `MULTICLAUDE_REVIEW_CLAUDE=sonnet` (or
`model,fallback`) picks other models, `=off` turns it off. When neither
answers, the pairs are not counted as shown and the next round, an hour later,
tries again.
**The pairs' text — task prompts, answers, file names, step excerpts — goes
to that provider**, as with `review`. `/multiclaude shadow auto` says whether
one is due, `/multiclaude shadow auto off` stops it (in every chat),
`shadow.mjs auto --force` runs one now. The answers are kept under
`shadow/reviews/`. Only `dispatch_grade` counts on the scorecard and
its trial verdict; a hand rating or a review verdict is for tuning.

**The loop.**

1. `/multiclaude shadow` — per pi model × rules version: ok / stuck / failed,
   median steps, tokens, time, first-token time, share of the input served from
   cache, spend, the ratings, and time / tokens / files in common against the
   real agent.
2. `/multiclaude shadow pair <id>` — both answers, the shadow's steps and its
   ratings; `rate` adds yours. The most frequent cause is the next rule to
   write.
3. `/multiclaude shadow review [N]` — one Antigravity job gives each unrated
   pair a verdict (recorded as a rating) and proposes rule lines. **The
   pairs' text goes to that provider.**
4. Put the rules you accept in `~/.config/multiclaude/pi-rules.md`, one
   `- rule` per line (30 at most). Every pi run gets them after the built-in
   ones (`/multiclaude shadow rules` prints the set and its version).
5. A changed file is a new rules version: its row — ok, stuck, ratings —
   shows whether it helped.

*ok* and *stuck* are what the runner saw, not whether the answer was right;
that is what the ratings are for. Runner jobs started from a shell inside a
chat (a backgrounded Bash call, an mc-* forwarder) ask that chat for a shadow
(`MULTICLAUDE_SHADOW_REQUEST=off` stops it); by hand, `dispatch.mjs pi
--shadow-of <job id> --band <lo|med|hi> [--edit --worktree]` runs one beside
a run started with `--reference`.

## How pi starts: `pi.json`

multiclaude starts pi the way you tell it to. Nothing about your setup is
built in: a wrapper, extra flags, packages to leave out and your own sandbox
all go into one file per machine, `~/.config/multiclaude/pi.json`
(`$XDG_CONFIG_HOME`; `%APPDATA%\multiclaude\pi.json` on Windows). Every key
is optional:

```jsonc
{
  "command":     ["pi"],     // the argv a runner pi run starts with: a wrapper (["mywrap", "pi"])
                             // or a sandbox of your own (["firejail", "--quiet", "pi"])
  "args":        [],         // added to every runner pi run, e.g. ["--offline"]
  "exclude":     [],         // pi packages a runner run leaves out, e.g. ["billion-context"]
  "tools":       [],         // extension tools a runner run may use, e.g. a web search package's
  "sandboxed":   false,      // true: `command` is a sandbox you trust; a shadow's shell runs in it
  "shadowShell": "auto",     // auto | sandbox | guard | off (below)
  "parallel":    2           // pi runs at once on this machine (/multiclaude shadow slots N)
}
```

The environment wins over the file: `MULTICLAUDE_PI_COMMAND` and
`MULTICLAUDE_PI_ARGS` (a JSON array, or words split on spaces),
`MULTICLAUDE_PI_EXCLUDE` and `MULTICLAUDE_PI_TOOLS` (names joined by `,`; `none` = none),
`MULTICLAUDE_SHADOW_SHELL`, `MULTICLAUDE_PI_PARALLEL`. Reading pi's model
list (`pi --list-models`) always uses plain `pi`; the wrapper is for runs.
A `command` that is not on `PATH` ends the run with exit 127 and names the
file.

**`exclude`.** pi runs with every extension you installed. A package you leave
out is dropped with `--no-extensions` and every other extension is named
again with `-e`, so a provider registered by an extension stays. When a
package cannot be named again exactly, the run keeps pi's own set and says
why.

**`tools`.** A runner pi run gets the core tools only (`--tools`
allowlist: read / grep / find / ls, plus edit / write / bash where the run
may use them), so tools from your pi packages stay out unless you name them
here. Names only; a core tool or a pattern is ignored. The named tools go to
every runner pi run, shadows included, and the working rules list them (a
new rules version). With [pi-web-access](https://www.npmjs.com/package/pi-web-access)
installed, for example:

```json
{ "tools": ["web_search", "fetch_content", "get_search_content", "source_check", "web_enable"] }
```

The package's own configuration (`~/.pi/agent/web-search.json`, or its API key
variables such as `BRAVE_API_KEY`) picks the search provider; without one it
uses Exa's keyless endpoint. **Search queries and fetched URLs go to that
provider**, and a query can carry words from the task text. The guard does not
filter these tools: they are pi's own network calls, not shell commands.

**A shadow's shell, by tier.** `shadowShell` picks how a shadow's shell is
contained; it never affects a pi job you dispatch yourself (read-only pi has
no shell, `edit: true` pi has bash as pi gives it).

| Tier | When | What holds |
|---|---|---|
| `bwrap` | Linux with `bwrap` usable | `/` read-only, private `/tmp`, `$HOME` empty except a short read-only allowlist (no `~/.ssh`, no CLI logins), agent and container sockets gone, the worktree the only writable place, an environment allowlist. Network stays. A shadow's worktree is mounted at the real checkout's path (the live checkout hidden, the repository read-only, the real `.venv` / `venv` / `node_modules` read-only beside it). The Claude Code scratchpad files the task names (`/tmp/claude-<uid>/<project>/<session>/…`) are bound back read-only — only those, never another session's, and as copies of what they held when the real agent started: what it wrote there later (its results) stays out. |
| `custom` | `sandboxed: true` and a `command` other than plain `pi` | your sandbox command, as strong as you made it; the guard extension still refuses edits outside the worktree and strips each command's environment. |
| `guard` | no sandbox available (Windows, macOS, Linux without `bwrap`) | **the weaker fallback.** No OS sandbox: commands run with your rights. A pi extension (`addons/pi/pi-guard.ts`) refuses edits outside the worktree, gives each command an environment allowlist (no tokens, no agent sockets), and refuses commands that log in, deploy, push, publish or change a remote system — ssh / scp, ansible, git push / remote, tea / gh / glab, docker / podman, kubectl / helm, terraform, cloud CLIs, vault / bw / gpg, sudo / runas, PowerShell remoting, a curl / `Invoke-WebRequest` that sends data or credentials — also behind `env`, `timeout`, `xargs`, `bash -c`, `pwsh -Command`, `eval` or `find -exec`, and redirects / `rm` / `mv` / `cp` / `sed -i` / `git -C` writes outside the worktree and the temp dir. |

`shadowShell` modes: `auto` (default) takes `bwrap`, else `custom`, else the
guard; `sandbox` takes `bwrap` or `custom` and gives no shell otherwise;
`guard` always the guard; `off` no shell. Each tier gets its own working
rules, so its runs form their own rules version.

**What the guard does not stop.** It reads command lines; it is not a
boundary. Code it cannot see through — `python -c`, `node -e`, a script in
the repository, a build tool — runs with your rights, can read any file you
can read (including `/proc/<pid>/environ` of your other processes) and can
reach the network. pi is told not to work around a refusal, and the shadow
starts from task text another agent got, but treat the guard as a filter
for honest mistakes. Where you can, use `bwrap` or point `command` at a
sandbox of your own. `MULTICLAUDE_SANDBOX_ENV` (names joined by `,`) adds
variables a command may see in every tier — only add ones that are not
secrets.
