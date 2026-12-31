# multiclaude

A Claude Code plugin that shares the work out. Claude stays the one you talk to; the heavy lifting goes to other AIs
on their own quota: **Codex** (OpenAI), **Antigravity** (`agy`: Gemini and Claude models) and **Vibe** (Mistral). Claude
writes the task, checks the result and puts it together.

- **You do not pick a model.** Claude says what kind of work it is; the plugin picks who does it, by how good each
  model is at that work, how its last jobs went, and how much quota each provider has left. Nobody sits unused.
- **A full provider stops nothing.** It is noticed before a job starts, and a refused job goes to the next one by itself.
- **One window**, `/multiclaude`: who does what, every job live, how full every provider is, what it cost, setup.
  Looking at it costs no tokens.

## Quick start

You need Claude Code and Node.js 18 or newer. It runs on Linux, macOS and Windows.

1. Install it inside Claude Code, then restart Claude Code:

   ```
   /plugin marketplace add SomeCodecat/multiclaude
   /plugin install multiclaude@multiclaude
   ```

2. Open the setup:

   ```
   /multiclaude setup
   ```

   Every row says what is ready and what is missing. A number fixes one row, **f** fixes everything that needs no
   sign-in.

3. Sign in to at least one provider, in a terminal. The rows show these lines and copy them for you:

   ```bash
   curl -fsSL https://chatgpt.com/codex/install.sh | sh && codex login
   curl -fsSL https://antigravity.google/cli/install.sh | bash && agy     # the first start signs in
   uv tool install mistral-vibe && vibe --setup
   ```

From then on give Claude a task as usual. Delegation is on by default.

## Commands

| Command | What it does |
|---|---|
| `/multiclaude [tab]` | Opens the window: `models`, `jobs`, `wallets`, `usage`, `results`, `settings`, `setup`, `help`. Where no window can be shown (`claude -p`), the tab is printed as text. |
| `/multiclaude accounts …` | Several Claude logins as one wallet: `add`, `switch [id]`, `config …`. |
| `/multiclaude:orchestrate [task]` | Starts a task with delegation. Without a task: a short status card, and delegation is on for this chat. |
| `/multiclaude:setup [check \| fix all \| …]` | Opens the Setup tab; with arguments it runs the setup script. |

You can also just ask ("how full are my wallets?"): Claude runs the script behind the tab.

## The window

Every tab has the same frame: the tabs on top, one line that says how things stand, the rows, and the keys that work
here on the last line. **[** and **]** change the tab, a **number** opens or changes a row, **b** goes back. A letter
means the same everywhere. Colour always means something: green is fine, yellow needs a look, red is broken or full.
**ctrl+x tab** gives the window the keyboard, Escape gives it back.

| Tab | Shows | Keys |
|---|---|---|
| **Models** | Who does which kind of work now, who takes over, who is left out and why. | **m** turn the table: what each model is good at · **o** delegation on or off for this project |
| **Jobs** | Every job and every Claude subagent: model, time, current step, cost. A number opens one with its answer. | **c** clear finished · in a job **x** cancel, **e** more time |
| **Wallets** | How full each provider is (used, not left) and when it is back. A number switches the Claude account. | **r** refresh · **a** automatic account switching |
| **Usage** | Tokens and what they would cost at API prices, per provider, account and model. | **p** period · **i** split up |
| **Results** | Per model how many checked jobs were usable, and the failed ones by cause. | **p** period · **g** let another AI read the failures |
| **Settings** | When the window opens by itself, what Jobs lists, the status line, cheaper subagents. | a number changes the row |
| **Setup** | What is ready, what is missing, the add-ons. | a number fixes, adds or removes · **f** fix all · **v** all checks |
| **Help** | Commands, keys, where files live. | |

The window opens by itself when a job starts (Settings switches that off).

## Who does what

Claude names one of six kinds of work: `feature`, `hard`, `review`, `research`, `small`, `ui`. For each, every provider
enters its best model of today. Three things decide:

1. **How good it is at that work**, 0 to 100, from what users report ([how the ratings were made](docs/ratings/)).
2. **Your own results.** Claude checks and grades each job; the grades move a rating. A provider that keeps failing at
   one kind of work is left out there, and only there.
3. **Quota.** The work is spread so that every provider is used and none runs dry before its reset. A provider that is
   full, signed out or missing is skipped.

A review never goes to the provider that wrote the code. Security-sensitive changes and architecture always get such a
second look. The Models tab shows today's order with the reason for each place.

**Code changes** by an automatic job happen in a separate copy of the project (a git worktree, with your uncommitted
files). Claude reads the change, then takes it over or drops it; your files are touched only then.

Every job ends with a line that proves where it ran, which Claude checks first:

```
[dispatch codex model=<id>@high status=SUCCESS tokens=14,196 dur=70s cost≈$0.03]
```

`cost≈$` is the API list price for comparison. It is not a bill: the providers run on your subscriptions.

**What leaves your machine:** the task text, with the code Claude puts in it, goes to the provider that does the job,
and that provider can read the project folder. For a project whose code must not leave, press **o** on the Models tab or
put this line in its `CLAUDE.md`:

```
orchestrate: off
```

**Not every provider is boxed in.** Codex edits inside its own sandbox. Antigravity and Vibe edit jobs run commands with
your rights; the separate copy keeps changes apart, it is no wall.

## Status line

Setup adds a session line and, under it, the quota rows, sized to the terminal:

```
Model: … | Ctx: 45.3k | main | (+33,-2)
Claude 5h ████░░░░░░░░ 20% 32m  wk ██████░░░░░░ 53% Thu 14:59  #2/2 auto | Codex wk ██░░░░░░░░░░ 16% Wed 13:28
Antigravity gem ████░░░░░░░░ 22% Sun 02:55  cl ██████████░░ 89% Sun 02:55
```

Every % is used. A 5-hour window counts down, a weekly one names the day it resets. `#2/2` is the active Claude account.
A status line you already have is kept. Settings hides the quota rows.

## Several Claude accounts

`/multiclaude accounts` treats several Claude logins as one wallet. Log in with each account in turn and run
`/multiclaude accounts add`. **Do not `/logout` in between**: that can revoke the login you just stored.

- `/multiclaude accounts` lists each account's 5-hour, weekly and per-model usage; `switch <number|email>` changes the
  login for every running chat.
- **Automatic switching is off by default.** `config set auto.enabled true` turns it on: the login moves to the account
  that is furthest behind an even weekly pace, and away from one that is nearly full. An account whose week ends within
  5 hours is used up first, to 97 %. Several devices may share the accounts: each reads the same figures. A model with a limit of its own (Fable) counts too while a chat uses it.
- `node <plugin>/scripts/accounts.mjs run 2` starts Claude Code as account 2 in one terminal only.

The logins stay where Claude Code keeps them (`~/.claude/.credentials.json`, or the Windows Credential Manager). The
macOS Keychain is not supported, and the Claude desktop app changes accounts only through its own sign-out.

## Setup in detail

The same as the Setup tab, as text:

```
/multiclaude:setup check                     # changes nothing
/multiclaude:setup fix all                   # what f does
/multiclaude:setup addons add claude-mem     # or remove
/multiclaude:setup apply --dry-run           # what would be added to the settings
```

Setup **only adds** to `~/.claude/settings.json`: a value you set is kept, `permissions` and `model` are never touched,
and a backup is written first (`settings.json.multiclaude-<time>.bak`).

**Add-ons.** Nothing needs them; Setup adds and removes them:

| Add-on | What for |
|---|---|
| **pi** | Test a self-hosted model on small coding tasks: every run is watched, checked and graded, and shadow runs repeat other agents' tasks for comparison. [Its own page](docs/pi.md). |
| **superpowers**, **claude-mem** | Workflow skills; memory across sessions. |
| **ccstatusline** | A configurable session line above the quota rows. |

**herdr.** Inside herdr the window and the quota rows stay closed, because herdr shows them itself.
It gets three documents to draw from: what each
agent does, the chat's inbox, and the quotas with who does what ([the contract](docs/herdr.md)). They are on by
default; Settings switches the first two off. Under a Windows herdr with Claude Code in
WSL, Setup on Windows adds the variables herdr needs (`WSLENV`); restart herdr afterwards.

**Update:**

```
/plugin marketplace update multiclaude
/plugin update multiclaude@multiclaude
```

Then restart Claude Code. If it fails on `git@github.com` (no GitHub SSH key), register the marketplace by its address:
`/plugin marketplace add https://github.com/SomeCodecat/multiclaude.git`.

## Good to know

- **Where the figures come from.** Codex, Antigravity and Vibe are asked through their own command lines, Claude through
  the address its own `/usage` uses; no figure costs a model call. When a provider cannot be read, the last figure is
  kept for half an hour and marked. Tokens come from what the tools record themselves, so older history counts too. Jobs
  that did not run through multiclaude are missing for Antigravity and Vibe.
- **Prices** come from the public LiteLLM table, fetched once a day (`MULTICLAUDE_PRICES=off` stops that). Add one it
  lacks in `~/.config/multiclaude/prices.json`, in USD per million tokens: `{"model-id": {"in": 1, "out": 5}}`.
- **Your files.** Jobs and logs: `~/.cache/multiclaude` (jobs are kept 30 days, their full transcripts 14 days and never more than 300 MB; the usage statistics stay). Settings: `~/.config/multiclaude`.
  Accounts and grades: `~/.local/share/multiclaude`. On Windows the last two are in
  `%APPDATA%\multiclaude`. Vibe jobs are also recorded with the accounts, with task and answer, credentials removed (`MULTICLAUDE_VIBE_RECORD=off`).
- **Cheaper subagents.** When Claude starts a subagent without naming a model, it runs on the expensive model of the
  chat. Settings can hint at a cheaper one (default), choose it, or leave it alone.
- **After an update** a resumed conversation can still show Claude the older tools. A new conversation has the current ones.
- **From a shell**, for scripts and batches:

  ```bash
  node <plugin>/scripts/dispatch.mjs codex --work feature --job auto --out result.md < task.txt
  ```

`docs/references.md` lists the projects multiclaude borrowed from; `THIRD_PARTY_NOTICES.md` in the plugin holds the
license of claude-swap, which the account switching derives from.
