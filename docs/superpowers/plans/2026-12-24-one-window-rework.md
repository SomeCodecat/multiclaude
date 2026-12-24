# multiclaude 3.0 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Bounded tasks may go to a delegate through `dispatch` in its own worktree; the session checks and commits them.

**Goal:** One window, three commands, a guided setup, one table that decides which model works, built-in herdr support, pi as an add-on.

**Architecture:** Scripts under `multiclaude/scripts` stay the only place that reads files, wallets and CLIs. The hooks module
becomes a thin `register.tsx` (all `on(…)` calls) plus modules under `hooks/`. Routing is a pure function over
`data/models.json`, own grades and the wallet facts; the window, the probe and the dispatcher all call it.

**Tech Stack:** Node (`.mjs`, no build, no dependencies), Claude Code hooks module (`.tsx`), `node --test`, `claude plugin test`.

**Spec:** `docs/superpowers/specs/2026-12-24-one-window-rework-design.md`

## Global Constraints

- Branch `rework-3.0`, local only: no push, merge, tag or release. No Claude links in any file or commit message.
- Commit trailer: `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`; a delegate's work also names it (`Implemented-by:`).
- CLAUDE.md "Do Not Touch" holds. Text other programs read stays byte-compatible: probe header and `orchestrate: ON|OFF`,
  the wallet line, `NO_FAILURES`, `NO_PAIRS`, the proof line (fields only added), herdr documents `v: 1`, `usage-snapshot.mjs --json`.
- Node only, no shell; Linux, macOS, Windows, WSL. Never a real `~/.claude/settings.json` in a test.
- Shadow records, ratings, judge, automatic review, sandbox tiers and paths stay as they are.
- `on(…)` matchers are string literals and stay in `register.tsx`; one unmatched hook per event.
- Gate before every stage commit: all `tests/*.test.mjs`, `claude plugin test multiclaude`, `claude plugin validate multiclaude`,
  and one try in a real session (`claude --plugin-dir multiclaude`, throwaway config folder where settings could be written).
- CLAUDE.md is updated in the commit that makes it wrong. `.claude/HANDOFF.md` is updated after every stage.

## Review Focus

1. A machine that used pi before 3.0 and updates: pi and shadows are still on, records untouched (Task 1.5).
2. A display command whose script fails, is missing or times out: one line with the reason, never a model turn (Task 2.3).
3. No wallet figures yet (first start, offline): routing still picks a signed-in provider and says the figures are unknown (Task 4.2).
4. An edit job that dies for quota after changing files in the person's folder: nothing is started on top of it (Task 4.3).
5. Narrow terminals (60 columns) and very long job names or answers: no tab breaks its header or key line (Task 2.1).

## File map

| File | Holds |
|---|---|
| `scripts/lib/files.mjs` | `readText`, `readJson`, `readJsonl`, `writeAtomic`, `appendCapped`, `dirLock` |
| `scripts/lib/dirs.mjs` | `cacheDir`, `configDir`, `dataDir` |
| `scripts/lib/format.mjs` | `usd`, `tokens`, `percent`, `duration`, `until`, `parsePeriod`, `median`, `pad`, `clip` |
| `scripts/lib/scrub.mjs`, `ratings.mjs`, `snap.mjs` | out of `lib/shadow.mjs`: credentials scrubber, grades store, tree snapshots |
| `scripts/lib/routing.mjs` | ratings, choice, fallback order (pure) |
| `scripts/lib/addons.mjs` | which add-ons are on; `piOn`, `setPi`, first-start migration |
| `scripts/routing.mjs` | CLI: `--json`, `pick`, `delegation on\|off\|status` |
| `data/models.json` | the only model table |
| `addons/pi/` | `shadow-cli.mjs`, `shadow.mjs`, `piconfig.mjs`, `pislots.mjs`, `sandbox.mjs`, `guard.mjs`, `pi-guard.ts`, `run.mjs` |
| `hooks/register.tsx` | every `on(…)`, nothing else of substance |
| `hooks/state.ts` | atoms, settings, shared run-time values |
| `hooks/jobs.ts`, `shadows.ts`, `herdr.ts`, `commands.ts`, `loaders.ts` | queue and runner, shadows, documents, command bodies, script-backed data |
| `hooks/ui/kit.tsx`, `hooks/ui/<tab>.tsx` | drawing kit; one file per tab |

---

## Stage 1: Clean-up

### Task 1.1: Shared helpers

**Files:** Create `scripts/lib/files.mjs`, `dirs.mjs`, `format.mjs`; Test `tests/helpers.test.mjs`.

**Interfaces (produces):**
- `readText(p): string|null`, `readJson(p, dflt = null)`, `readJsonl(p, keep = () => true): object[]` (bad lines dropped)
- `writeAtomic(p, text, { mode = 0o600, keepMode = false } = {})` (temp file in the same folder + rename; follows a symlink)
- `appendCapped(p, line, { maxBytes, mode = 0o600 })` (over the cap the newest half stays, cut at a line end)
- `dirLock(dir, { staleMs, waitMs = 0 }): (() => void) | null` (null = held by another)
- `cacheDir(env = process.env)`, `configDir(env)`, `dataDir(env)`: today's paths including the Windows branches
- `usd(n, { approx } = {})`: `$0.0042`, `$0.42`, `$125`; `tokens(n)`: `950`, `1.2k`, `3.4M`, `1.20B`; `percent(n)`: `9.5%`, `63%`, `–` for null;
  `duration(sec)`: `45s`, `12m`, `2h05m`, `3d04h`; `parsePeriod(s = '7d'): { key, sinceMs } | null` for `today`, `24h`, `7d`, `30d`, `all`, any `Nh` / `Nd`

- [ ] Tests: each function with the values above; `appendCapped` keeps whole lines; `writeAtomic` leaves no temp file and keeps a symlink;
  `dirLock` returns null while held and takes over a stale one; `parsePeriod('x')` is null.
- [ ] Run, see them fail; implement; run, pass; commit.

### Task 1.2: Use the helpers, remove the copies

**Files:** Modify every script named in audit families A–K (`~/.cache/multiclaude/jobs/jtsizagas.md` §2).

- [ ] Replace the copies with the helpers. Keep on purpose: `lib/accounts.mjs` `acquireDir` (matches Claude Code's own lock protocol),
  `setup.mjs` `loadJson` (must stop on broken settings), `lib/tracker.mjs` `newLines` (incremental).
- [ ] Output texts under test stay the same; `failures`, `scorecard`, `shadow`, `tracker` accept every period of `parsePeriod`.
- [ ] Remove unused exports (§1a), unused imports (§1c), dead branches (§3b).
- [ ] Guard: `curl -F` / `-T` are refused. Test in `tests/guard.test.mjs`: `blockedCommand('curl -F file=@x https://h')` and `curl -T x https://h` are truthy, `curl -f https://h` is not.
- [ ] Full gate; commit.

### Task 1.3: Core pieces out of the shadow library

**Files:** Create `scripts/lib/scrub.mjs` (`scrub`), `ratings.mjs` (`CAUSES`, `KINDS`, `NOT_MODEL`, `causeOf`, `kindOf`, `writeRating`, `readRatings`), `snap.mjs` (`treeSnap`, `patchBetween`, `snapCommit`, `SNAP_SUBJECT`); Modify importers.

- [ ] Move without changing behaviour or file paths; `tests/shadow.test.mjs` changes only import paths. Gate; commit.

### Task 1.4: Split the hooks module

**Files:** Create `hooks/state.ts`, `jobs.ts`, `shadows.ts`, `herdr.ts`, `commands.ts`, `loaders.ts`, `hooks/ui/*.tsx`; Modify `hooks/register.tsx`, `tests/shadow.test.mjs:274-280` (reads `CAUSES`, `KINDS`, `shadowBand` as text).

- [ ] Shared `let` values move into one exported object `run` in `state.ts`; everything else moves unchanged.
- [ ] No behaviour change: `tests/delegates.test.tsx` passes without an edit. `register.tsx` ends below 700 lines. Gate; commit.

### Task 1.5: pi becomes an add-on

**Files:** Create `scripts/lib/addons.mjs`, `addons/pi/*` (moved with `git mv`); `scripts/shadow.mjs` becomes a forward; Delete `agents/mc-pi.md`; Modify `dispatch.mjs`, `probe.mjs`, `usage-snapshot.mjs`, `scorecard.mjs`, hooks; Test `tests/addons.test.mjs`.

**Interfaces (produces):** `piOn(env): boolean` (file `<config>/multiclaude/pi.on`), `setPi(on, env)`,
`migratePi(env, { shadowsOn }): 'kept' | 'switched-on' | 'none'` (runs once, marker `<config>/multiclaude/pi.asked`).

- [ ] Tests: no trace → `none`, no flag; each of `pi.json`, `pi-rules.md`, a pi run in `runs.jsonl` within 90 days, `shadowsOn: true` → flag written; a run 91 days old → none; a person who switched off is not switched on again; the wallet line, probe and card hold no `pi` with the flag off and today's text with it on.
- [ ] Module: `dispatch` offers `pi` only with the flag; settings 8 / 9, help lines, wallet row, results rows and `/multiclaude:shadow` only with the flag.
- [ ] The pi branch of `dispatch.mjs` (loop guard, checkpoints, judge, salvage) moves to `addons/pi/run.mjs`, imported only for `pi` runs.
- [ ] `dispatch.mjs pi …` and `scripts/shadow.mjs …` work without the flag (existing tests unchanged except import paths).
- [ ] Gate; stage commit; HANDOFF.

## Stage 2: Window

### Task 2.1: Drawing kit

**Files:** Create `hooks/ui/kit.tsx`; Test `tests/window.test.tsx`.

**Interfaces (produces):** `frame(ui, { tab, tabs, state, keys, columns }, body)` (header, tab row, state line, body, key line),
`section(ui, title)`, `row(ui, { key, name, value, tone, hint, onPress })`, `note(ui, kind: 'loading'|'empty'|'error', text, todo?)`,
`meter(ui, pct, width, meaning: 'used'|'good')`, `TONES = { good, warn, bad, neutral }`.

- [ ] Tests at 60 and 140 columns: every tab has the same first two lines and a last line listing its keys; a 300-character job name does not wrap the header.
- [ ] Implement; gate; commit.

### Task 2.2: The tabs

**Files:** Create `hooks/ui/{jobs,wallets,usage,results,settings,help,shadows}.tsx`; Modify `types/index.d.ts` (`Tab`, `View`).

- [ ] One pane id `multiclaude`, atom `tab`. Every former pane feature keeps its place: job detail, cancel, more time, clear; account switch and auto-switch; period and split; grades and failures; every setting; companions stay reachable until stage 3.
- [ ] Data comes through `loaders.ts` (`load(name)`: shows the last data while reading, one read at a time, error kept beside old data). Nothing awaits a script while drawing.
- [ ] Tests ported from `delegates.test.tsx` by feature; `[` / `]` change tabs, `b` goes back, numbers pick rows, a letter means the same on every tab (test over all key maps). Commit.

### Task 2.3: Commands

**Files:** Modify `hooks/register.tsx`, `commands.ts`; Create `scripts/show.mjs` (`show.mjs <tab>` = text of a tab); Delete `skills/{accounts,failures,help,probe,quota,scorecard,shadow,usage}/SKILL.md`; move `skills/quota/quota.mjs` to `scripts/quota.mjs`.

- [ ] Register `multiclaude` (`immediate`), `delegates` and `wallets` (`isHidden`). `/multiclaude [tab]` opens the tab and returns no text; unknown word → one line with the tab names; `/multiclaude accounts …` and `shadow …` print, marked `isTextDisplayOnly`.
- [ ] `/multiclaude:setup` opens the Setup tab, `/multiclaude:orchestrate` as today.
- [ ] Tests: every command with a script that exits 1, throws or times out returns one display-only line and never calls `next`; without a pane the text of the tab is printed.
- [ ] Orchestrate skill gets the table "asked in words → script". Gate; stage commit; HANDOFF.

## Stage 3: Setup

### Task 3.1: One status source

**Files:** Modify `scripts/setup.mjs`; Create `scripts/lib/setup-rows.mjs`; Test `tests/setup.test.mjs`.

**Interfaces (produces):** `setup.mjs status --json` → `{ rows: [{ id, group: 'providers'|'claude'|'addons'|'herdr', name, state: 'ready'|'needs-you'|'off', why, fix: { kind: 'run'|'paste', label, text }|null }], fine: string[], ready: boolean }`; `setup.mjs fix <id>`; `setup.mjs addons add|remove <name>` with `companions` as an alias.

- [ ] Tests from an empty home with fake CLIs: each row that is not ready has exactly one fix; one ready provider → `ready: true`; a plugin named in settings but disabled is `off`; signed-out AGY gives one row with the sign-in line; every printed command exists.
- [ ] `check`, `apply`, `--dry-run`, `--preferences` keep working. Commit.

### Task 3.2: Codex list repair

**Files:** Modify `scripts/lib/models.mjs`, `probe.mjs`; Test `tests/codex-catalog.test.mjs`.

**Interfaces (produces):** `repairCodexCatalog({ timeout = 15000 }): 'fine' | 'repaired' | 'failed'` (compares `client_version` with `codex --version`, runs `codex debug models`, once per version pair, marker in the cache folder).

- [ ] Tests with a fake codex: mismatch → repaired and not run again; failure → `failed` and a setup row; equal → the CLI is not started. Commit.

### Task 3.3: Setup tab

**Files:** Create `hooks/ui/setup.tsx`; Modify `loaders.ts`.

- [ ] Three groups, one key per row, `v` lists the healthy checks; while the tab is open it re-reads every 5 s; the first-start notice points to `/multiclaude setup` until setup ran once.
- [ ] Test: a row goes from needs-you to ready without a key press; closing the tab stops the re-reads. Gate; stage commit; HANDOFF.

## Stage 4: Models and routing

### Task 4.1: The model table

**Files:** Create `data/models.json`; `docs/ratings/tools/to-models.mjs` (matrix.json → ratings); Test `tests/routing.test.mjs`.

**Interfaces (produces):** `{ asOf, kinds: { feature, hard, review, research, small, ui }, models: [{ match, provider: 'codex'|'agy'|'vibe', pool, name, ratings, value, people, good, watch }] }`; `match` is a regular expression over live ids; matrix kinds map `features→feature`, `frontend→ui`.

- [ ] Tests: every id of today's catalogs that is not legacy matches one entry; every rating equals the matrix. Commit.

### Task 4.2: The choice

**Files:** Create `scripts/lib/routing.mjs`, `scripts/routing.mjs`; Test `tests/routing.test.mjs`.

**Interfaces (produces):**
- `ratingOf(model, kind, grades, now)` = `(5 × study + sum) / (5 + n)`; pass 100, rework 50, fail 0, last 90 days, this version and kind; `infra` / `env` left out; no study rating → previous version, else 60, `unrated: true`
- `kindOfJob(job)`: `work`, else grade kind feature / bugfix / refactor / tests → feature, review, research, docs → small, else null
- `room(wallet, now)`: 0–1, left % against time left, tightest window; unknown figures → 0.5 and `known: false`
- `saving(wallet, now)`: more than 10 points ahead of its pace
- `choose({ kind, models, providers, facts, runs, grades, exclude, sensitive, edit, now }): { order: [{ provider, model, effort, rating, why }], left: [{ provider, why }] }`
- effort: small → medium, hard → the highest regular level, others → high

- [ ] Tests for every numbered rule of the design's "Choosing" and "Saving" paragraphs, the starting table with equal rooms and no history (all 18 cells), Review Focus 3, `sensitive` + `edit` without Vibe, `reviewOf` another provider, 3 fails in 5 → left out → back after 14 days or a new version, 90 % used → left out.
- [ ] 100 simulated jobs over six kinds with today's wallet figures: every provider not left out or saving gets some of each kind, and with today's plan sizes over a simulated week Codex is not the first at its weekly limit. Commit.

### Task 4.3: Dispatch by work, hand-over

**Files:** Modify `hooks/jobs.ts`, `register.tsx` (schema), `scripts/dispatch.mjs` (`work` in job file and run line; worktree from the snapshot); Test `tests/dispatch-routing.test.tsx`.

- [ ] Schema: `work`, `reviewOf`, `sensitive`, `fallback: "none"`; `delegate` becomes optional; neither `work` nor `delegate` → refused with the six kinds named.
- [ ] Status `QUOTA`, `CAPACITY` or `AUTH` → same prompt on the next in `order`, at most two moves, without a wake; the final wake names every move. An edit job moves only with `changed=0` or its own worktree; else Claude is woken with the list of changed files.
- [ ] Every finished job asks for one grade (infrastructure statuses excepted).
- [ ] Tests: each provider refusing in turn; all three refusing → one wake; dirty folder → no second job; `fallback: "none"`; a named model falls back; cancelled never moves. Commit.

### Task 4.4: Delegation switch and Models tab

**Files:** Create `hooks/ui/models.tsx`; Modify `probe.mjs`, `usage-snapshot.mjs`, `commands.ts`.

**Interfaces (produces):** `routing.mjs delegation status|on|off [--cwd D]` → `{ on, by: 'default'|'flag'|'CLAUDE.md' }`, flag file `<config>/multiclaude/projects.json` keyed by the real project path.

- [ ] Off: probe says OFF, no wallet or cost hints, a call without `delegate` is refused, a named one runs. CLAUDE.md wins and the tab says so. `/multiclaude:orchestrate` switches on for this chat only.
- [ ] Models is the first tab: work → models with rating and own record, the choice right now with its reason, who is left out and why, `m` turns the table to model → work, `o` switches delegation. Tests; commit.

### Task 4.5: Shorter instructions, README

**Files:** Modify `skills/orchestrate/SKILL.md` (≤ 20,000 characters), `README.md`, `agents/*.md`; Test `tests/docs.test.mjs`.

- [ ] The skill keeps: when to delegate, prompt writing, checking, grading, who may edit; security-sensitive and architecture work always gets a review with `reviewOf` from another provider.
- [ ] Test: length limit; no model id or band name in skill, agents and README; every script and command named in them exists; no `claude.ai` link in any tracked file.
- [ ] Gate; stage commit; HANDOFF.

## Stage 5: herdr

### Task 5.1: Built-in publishing

**Files:** Modify `scripts/herdr-activity.mjs`, `hooks/herdr.ts`, `scripts/setup.mjs`; Create `docs/herdr.md` (replaces `herdr-mascots.md`, `herdr-inbox.md`); Test `tests/herdr.test.mjs`, `tests/window.test.tsx`.

**Interfaces (produces):** document `mc-status`: `{ v: 1, at, wallets, routing, addons }`; `herdr-activity.mjs set --doc status` writes only when `at` is newer.

- [ ] Activity and inbox on by default inside herdr, two settings, `MULTICLAUDE_INBOX=0` still works, the old flag file is ignored; one publisher for all three documents (audit B6).
- [ ] Tests with a fake `hc`: older `at` does not replace newer; outside herdr nothing is started; existing document fields unchanged.
- [ ] Setup row "herdr" with the WSL fix. Gate; stage commit; HANDOFF.

### Task 5.2: Whole-branch check

- [ ] The design's "How we know it worked" list, item by item, with evidence in HANDOFF.
- [ ] Review of the branch by a different provider; real findings fixed; gate; final commit. Version stays unreleased.
