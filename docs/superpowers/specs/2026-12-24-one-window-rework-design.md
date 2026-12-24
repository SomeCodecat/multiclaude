# multiclaude 3.0: one window, one source, less of everything

Date: 2026-12-24
Status: approved 2026-12-24 (the herdr mod itself comes later)
Target release: 3.0.0 (command names change)

## Intent

multiclaude grew feature by feature and looks like it. Four panes and seven text readouts each have their
own header, keys, colours and number formats. Twelve commands exist; on this machine three were ever typed
in the last month. Which model is used for what can only be read by loading the orchestrate skill. Setup
prints 26 ticks and leaves the person to work out the rest.

The person should see one plugin: one window, one look, one place to read and change anything. Looking at
something must never cost tokens.

## Goals

1. One window with tabs replaces all panes and readouts.
2. Three visible commands: `/multiclaude`, `/multiclaude:orchestrate`, `/multiclaude:setup`.
3. Showing data and pressing a button use no model tokens.
4. Setup leads the person to a working state, one step at a time.
5. Who does what is readable at any time, and comes from the same table the routing uses.
6. Every provider gets regular work, mostly what it is best at. No wallet runs dry long before the others, and a full
   one hands over by itself. A provider loses a kind of work only by failing at it.
7. pi and shadow runs stay, as an optional add-on. With it off, pi appears nowhere.
8. herdr is supported out of the box, not as an add-on.
9. Less code: shared helpers instead of copies, dead code gone.

## Non-goals

- No new delegates. No change to how the runner starts Codex, AGY, Vibe or pi.
- No change to accounts switching logic, the shadow records or their file formats.
- No redesign of the status line beyond shared formatting.

## Anti-goals (failure even if it works)

- A display command that starts a model turn, also when its script fails.
- A second place that names which model does what.
- pi, shadow or sandbox words in front of someone who never switched the add-on on.
- Shadow runs or records behaving differently after the move.

## Approaches

| | What | Trade-off |
|---|---|---|
| **1. Staged rebuild (chosen)** | Clean up, then window, setup, routing. Each stage works and can be released | More steps; old and new exist side by side for a while |
| 2. One big change | Everything at once | Faster to the end; a fault is hard to locate, nothing usable in between |
| 3. Restyle only | Same panes and commands, common look | Cheap; keeps the command count, the token use and the setup |

## Design

### 1. The window

`/multiclaude [tab]` opens one pane. It runs at once, also in the middle of a turn, and returns no text.

| Tab | Shows | Actions |
|---|---|---|
| Models (first) | work → models with rating and own record; model → work; when not to use it; what stays with Claude; delegation on / off for this project | switch delegation on / off |
| Jobs | running and finished jobs and subagents; one job's detail | open, cancel, more time, clear finished |
| Wallets | used % and resets per wallet and Claude account | refresh, switch account, auto-switch on / off |
| Usage | tokens and ≈ API cost per wallet, account, model | period, combined / split |
| Results | grades per model, failures with what to change | period, ask for a failure review (starts one AGY job, says so first) |
| Settings | every setting, one line each with its current value | change |
| Setup | section 3 | fix, switch add-ons |
| Help | commands, keys, files | none |
| Shadows (only with the pi add-on) | pairs per model and rules version, one pair, the rules | on / off, parallel, rate, review |

Rules for every tab:

- Same header: name, tab row, one line of state. Same footer: the keys that work here.
- `[` and `]` change tab, numbers pick a row, letters act, `b` goes back. A letter means the same on every tab.
- Same states: loading, empty (what it means and what to do), error (what failed and what to do).
- Colours carry meaning only: good, warning, bad, neutral. A high pass rate is good, a high used % is bad.
  The caller says which; nothing guesses from finished text.

Where no pane can be shown (`claude -p`, SDK), `/multiclaude <tab>` prints the same content as text.

Opening rules stay: settings decide whether the window opens by itself on dispatch, never inside herdr.

### 2. Commands and tokens

| Command | Does | Tokens |
|---|---|---|
| `/multiclaude [tab]` | opens the window | none |
| `/multiclaude accounts …`, `/multiclaude shadow …` | the existing sub-commands with arguments, for scripts and habits | none |
| `/multiclaude:orchestrate [task]` | switches delegation on for this chat, or starts the task | with the next message |
| `/multiclaude:setup` | opens the Setup tab | none |

- `/delegates` and `/wallets` keep working, hidden from the list, and open their tab.
- The other `/multiclaude:<name>` commands go away. They exist only because each is a skill, and every skill's
  description is sent in every chat. A registered command cannot contain a colon, so hidden stand-ins are not possible.
- Printed text is marked display-only (`isTextDisplayOnly`), so it is in no request.
- A handler that fails shows one line with the reason. It never falls through to the skill.
- Only `orchestrate` and `setup` stay as skills. The setup skill is for "Claude, fix my setup" in words.
- When someone asks Claude in words about quota, results or setup, Claude runs the same scripts as today; the
  orchestrate skill names them in one table.

### 3. Setup

The Setup tab has three groups. A row is a name, a state (**ready**, **needs you**, **off**) and one key.

1. **Providers:** Codex, AGY, Vibe. None is required on its own; at least one must be ready. A missing one is
   "off" with an install key, not a failure.
2. **Claude Code:** status line, settings entries. One key fixes all; it only adds, with a backup, as today.
3. **Add-ons:** pi and shadow runs, superpowers, claude-mem, codex plugin, agy plugin, ccstatusline.

- A sign-in cannot be done by the plugin: the row shows the exact line to paste and re-checks by itself every
  few seconds while the tab is open.
- Healthy internals are one line ("everything else is fine, 19 checks"); `v` lists them.
- First start: one notice that points to `/multiclaude setup`, shown until setup ran once.
- `setup.mjs apply` keeps `--dry-run` and `--preferences`; the add-on flags become `setup.mjs addons add|remove`.
  `companions` stays as an alias of `addons`.

Faults to fix here:

- an add-on counts as on when its name merely appears in settings, also when it is disabled;
- a signed-out AGY gives two errors, the second with the wrong advice;
- fix lines name a command that does not exist (`setup apply`);
- **an outdated Codex model list goes unnoticed.** `~/.codex/models_cache.json` written by an older install hides
  newer models. Detected by comparing its `client_version` with `codex --version`; `codex debug models` with the
  current install rewrites it (seen on 2026-12-24: 0.164.0 → 0.177.4, and 6.2 Sol / 6.3 Astra came back). The probe
  does this itself, once per mismatch, with a time limit; if it fails, setup shows a row.

### 4. Models and routing

**One source:** `multiclaude/data/models.json`, read by the window, the probe, the orchestrate skill's
output and the dispatcher. It holds, per model family and version: provider, ratings per kind of work, number of
people behind each, one line "good at", one line "watch out", and the date of the ratings. Docs link to it
and do not repeat it.

**Kinds of work:** `feature` (features, ordinary bugs, refactors, tests), `hard` (hard bugs, architecture, long runs),
`review`, `research` (research, planning), `small` (small edits, docs, summaries), `ui`. The nine grade kinds stay as
they are. A job records its kind of work when it starts, and that decides which rating its grade moves. Only a job without
one (all older jobs, named jobs that leave it out) uses the grade kind: feature, bugfix, refactor, tests → `feature`;
review → `review`; research → `research`; docs → `small`; ops and other count nowhere.

**Grades** are asked for after every finished job, not only Vibe and pi: one short call, together with the check Claude makes
anyway. A job left ungraded counts for nothing and blocks nothing.

**Starting ratings** come from the user-opinion study of 2026-12-24 (four judges, same evidence). They are opinions,
not measurements, so own results outweigh them soon:

`rating = (5 × study rating + sum of own grades) / (5 + number of own grades)`, a pass counting 100, rework 50, fail 0,
over the last 90 days and for this version and kind of work only. A model without a study rating starts with its
family's previous version, else 60, and is marked "not rated yet".

**Choosing.** `dispatch` gets an optional `work`. With `work` and no `delegate`, the plugin chooses; an explicit
`delegate` / `model` always wins.

1. Providers in play: Codex, AGY, Vibe, minus those missing, signed out or out of quota.
2. Model per provider = highest rating for this work among its current models. If a model with a better "value" rating is
   at most 4 points behind, it is taken instead, except for `hard`. That keeps the big models for the work that needs
   them: on Codex, `feature` goes to 6 Luna (72) and not to 6.3 Astra (76). Own grades move this: 6.2 Sol passed 8 of 10
   here. Older generations are left out, as today, unless named.
   AGY is one provider with separate quota pools. A model only counts while its own pool has room, and "quota room" below
   is that pool's.
3. Weight = quota room × (rating − 40, at least 5). The job goes to the provider with the fewest automatically chosen
   jobs **of this kind of work** in the last 7 days for its weight. Named jobs do not count here; they show in the quota. So a better model gets more work and nobody gets none.
   **Quota room** compares what is left with the time until the reset, for the tightest window: 50 % left with one day to
   go is plenty, 50 % left with six days to go is little. A small plan therefore gets fewer jobs from the start,
   not only once it is nearly empty.
4. A provider is left out of one kind of work after 3 fails in its last 5 graded jobs of that kind. Outages, quota and
   missing access do not count. After 14 days or with a new version it gets one try.
5. A review (`reviewOf: <job id>`) goes to a different provider than the one that wrote the code. If Claude wrote it,
   any external provider will do. Security-sensitive and architecture work always gets such a review.

**Saving a wallet for its strengths.** Codex is the wallet that fills first, so it must not be the default for everything.
Any provider that runs ahead of its pace (more used than time gone, by 10 points) goes into *saving*: it only gets the
kinds of work where its model is rated best (for Codex today: review and UI). At 90 % used it gets nothing unless
named. The rule is the same for every provider and ends by itself when the window resets.

**Direct fallback.** Every kind of work has an ordered list, best first, made from the ratings. Starting lists:

| Work | 1st | 2nd | 3rd |
|---|---|---|---|
| feature | Vibe: Mistral Flash 5 | AGY: Neon | Codex: 6 Luna |
| hard | AGY: Neon | Codex: 6.3 Astra | Vibe: GLM 5.3 |
| review | Codex: 6.3 Astra | AGY: Neon | Vibe: Mistral Flash 5 |
| research | AGY: Neon | Vibe: Mistral Flash 5 | Codex: 6.3 Astra |
| small | AGY: Hydrogen | Codex: 6 Luna | Vibe: DeepSeek V4.1 Flash |
| ui | Codex: 6.3 Astra | AGY: Opus 5.5, or Hydrogen when that pool is empty | Vibe: DeepSeek V4.1 Flash |

When a provider refuses or drops a job for quota, overload or sign-in, the plugin starts the same task on the next one
by itself and says so in the result; Claude is not asked and spends nothing. This covers all three providers, not only AGY as
today. An edit job moves on by itself only if it changed no file yet or ran in its own worktree (the next one gets a
fresh worktree). Otherwise Claude is woken with what was changed. A named model falls back too, unless the call says
`fallback: "none"`. A job moves at most twice. A bad result is not a reason to move by itself: Claude judges that.

The answer names the choice and the reason in one line. The Models tab shows shares, exclusions and the reason for each.

**What an automatically chosen job may do.** The call says whether files may be edited; the provider never decides that.
An automatic edit job runs in its own worktree, started from the current state including uncommitted changes (the runner
can already make such a snapshot), and Claude takes the result over after checking it. `worktree: false` runs it in the
folder itself. `sensitive: true` (security, secrets, permissions) keeps a job away from Vibe, because its edit runs have no
sandbox. Without `edit`, every provider runs read-only.

**Claude** takes part as orchestrator, for work that needs this conversation, and through AGY's Claude models. The
plugin cannot start a Claude subagent itself, so Claude is not in the automatic choice.

**pi** is never chosen automatically. It runs when named, or as a shadow.

**Effort:** `small` low to medium, `feature`, `research`, `ui` and `review` high, `hard` the highest regular level.
The band names (mech, std, hard, max, gem-hi …) disappear from what people read. `--band` stays in the runner for
shadows, whose records name it.

**Orchestrate instructions** shrink from about 61,000 characters to at most 20,000: choosing, quota arithmetic and model
tables move into code. What stays: when to delegate, how to write a prompt, checking results, grading, who may edit.

**Delegation switch:** the Models tab writes a per-project flag in multiclaude's config folder. `orchestrate: off`
in the project's CLAUDE.md still counts and wins; the tab then says where it was switched off. **Off** means: the probe
says OFF, no wallet or cost hints, and no automatic choice. A job the person asks for by name still runs. **On** is the
default and means what it means today: Claude may load the orchestrate skill by itself for larger tasks. Typing
`/multiclaude:orchestrate` in a switched-off project switches it on for that chat only and says so.

### 5. The pi add-on

- One add-on, "pi and shadow runs", off by default. On = flag `<config>/multiclaude/pi.on`. Without it nothing looks
  for pi, even if it is installed: no tab, no help lines, no wallet entry, no `pi` in the dispatch tool.
- **Nobody loses it by updating.** On the first start of 3.0 the flag is set by itself if shadows were on, a `pi.json` or
  `pi-rules.md` exists, or a pi run was recorded in the last 90 days. The window says so once.
- The flag governs what is shown and offered. Calling the scripts directly (`dispatch.mjs pi`, `shadow.mjs`) always works:
  whoever types that has asked for pi. So the existing tests need no flag.
- Switching on needs the pi CLI with at least one model. The row says what is missing.
- Switching off keeps all records, rules and settings.
- Its code moves to `multiclaude/addons/pi/`: shadow runs, rules, slots, start settings, sandbox, guard, the pi part of
  the runner. Core code reaches it through one entry point, loaded only with the flag on. The CLI keeps working as
  `scripts/shadow.mjs` (a thin forward), because scripts and herdr call it.
- Two shared pieces stay in core: the credential scrubber (the herdr inbox needs it) and the ratings store.
- The `mc-pi` forwarder agent goes away. Agent descriptions are sent in every chat, and shadows never used it.
- Records, ratings, judge, automatic review, sandbox tiers and file paths stay exactly as they are.

### 6. herdr

herdr support is part of the plugin. Inside herdr it works without switching anything on.

- **Automatic:** activity (mascots) and inbox documents are published by default inside herdr. The `herdr-mascots` add-on
  and its flag go away; Settings gets "herdr: activity" and "herdr: inbox", both on. `MULTICLAUDE_INBOX=0` still works.
  Without a mod that draws them, the documents are invisible, so this disturbs nobody.
- **Wallets and models as a document:** new `mc-status`, one per machine: the wallet figures (same shape as
  `usage-snapshot.mjs --json`), the routing table and the add-ons in use. A mod no longer has to run our scripts. Any
  session may write it; only newer figures replace older ones.
- **Stay out of the way:** as today, no window opens by itself and no wallet rows show inside herdr.
- **Setup row "herdr"**, only shown inside herdr or when herdr is installed: connection to `hc`, forwarding under WSL
  (with the fix), what is being published.
- **One contract document** `docs/herdr.md` replaces the two. Existing documents keep their names and `v: 1`; fields are
  only added.
- **The herdr side:** the mod that draws all this is not in this repository. See "Open question".

### 7. Clean-up

- New shared helpers, replacing the copies the audits listed: files (JSON, JSONL, atomic write, capped append), one lock,
  folders, git, periods, sleep, number formats (money, tokens, time, percent).
- One period syntax everywhere: `24h`, `7d`, `30d`, `all`; `today` where days matter; default `7d`.
- Dead code found by the audits goes; exports nobody imports become private.
- `hooks/register.tsx` (2,571 lines) is split into modules under `hooks/` for the window, jobs, pi, herdr and commands.
  Relative imports work in a hooks module (tried on 2026-12-24). The `on(…)` calls keep literal matchers, and there is still
  one unmatched hook per event.
- One term each: wallet, delegate, job, grade.

## Stages

Each stage ends with all tests passing, `claude plugin validate`, and a try in a real session.

1. **Clean-up:** shared helpers, dead code, split of the hooks module, pi code into the add-on folder with its flag and
   the automatic switch-on. No visible change except that pi is hidden where it was never used.
2. **Window:** drawing kit, tabs with today's content, new commands, old ones removed.
3. **Setup:** Setup tab, add-ons, the faults above, Codex list repair.
4. **Models and routing:** data file, Models tab, automatic choice, shorter instructions, README from the new structure.
5. **herdr:** built-in publishing, `mc-status`, one contract.

Stages 1 to 4 can be released as 3.0 previews; 3.0.0 follows stage 5.

## Constraints

- CLAUDE.md "Do Not Touch" holds: plugin and marketplace names, the tool name `dispatch`, `${CLAUDE_PLUGIN_ROOT}`, the
  person's settings.json only through `setup.mjs apply`, auto-switch off by default.
- Text other programs read stays as it is: probe header and `orchestrate: ON|OFF`, the wallet line, `NO_FAILURES`,
  `NO_PAIRS`, the proof line (fields only added), the herdr documents, `usage-snapshot.mjs --json`.
- Node only, no build step; Linux, macOS, Windows, WSL.
- A reload stops running jobs, so releases say "reload when no job runs".
- The Vibe budget work that is uncommitted today (8 files) is committed on its own before stage 1.

## How we know it worked

- `/multiclaude` and every tab: no request sent, checked in a session transcript.
- A chat that never delegates carries two skill descriptions and three agent descriptions from this plugin, not ten and four.
- On a machine without pi, a search of everything the plugin shows finds no "pi" or "shadow".
- With the add-on on, the existing shadow tests pass unchanged except for import paths, and a real shadow run is
  recorded with its reference.
- Setup from an empty home: every row that is not ready names one action.
- 100 simulated jobs over all kinds of work: every available provider gets some of each kind it is not excluded from,
  unless it is saving. With today's plan sizes, Codex does not reach its weekly limit before the others.
- Each provider made to refuse in turn (fake CLI): the job finishes on the next one without a model turn.

## My calls (say if one is wrong)

- Tabs, not side-by-side windows.
- The old `/multiclaude:quota`-style names disappear instead of being hidden (not technically possible).
- The `mc-pi` forwarder agent goes away.
- Claude is not part of the automatic choice.
- Every finished job gets a grade, one short call each.
- Automatic edit jobs run in their own worktree.
- A cheaper model at most 4 points behind is preferred, except for hard work.
- herdr activity is on by default inside herdr.

## Left to the builder

File names inside the folders, exact wording and spacing, the order of work inside a stage, how a tab refreshes.

## Open question

Should the herdr-side mod (mascots, inbox, wallets inside herdr) live in this repository too? The rest of the design does not
depend on the answer. If yes, it becomes a sixth stage and needs its current source. Its artwork is downloaded at first
start and never committed, because redistribution is not cleared.
