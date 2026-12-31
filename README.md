<div align="center">

# multiclaude

**One Claude to talk to. A whole team to do the work.**

A Claude Code plugin that hands the heavy work to other AIs on their own quota:<br>
**Codex** (OpenAI) · **Antigravity** (Gemini and Claude models) · **Vibe** (Mistral)

[Quick start](#quick-start) · [Examples](#examples) · [Herdr window](#the-herdr-window) · [Who does what](#who-does-what) · [Accounts](#several-claude-accounts) · [Good to know](#good-to-know)

<img src="docs/images/herdr.png" alt="The Herdr app with multiclaude: chats on the left, a Claude Code session in the middle, running jobs and limits on the right" width="100%">

<sub>multiclaude in the <a href="#the-herdr-window">Herdr app</a>, with example data. It works just as well in any terminal.</sub>

</div>

You give Claude a task as always. Claude writes the job, hands it over, checks the result and puts it together.

- **You never pick a model.** Claude says what kind of work it is. The plugin picks who does it: by how good each model
  is at that work, how its last jobs went, and how much quota each provider has left.
- **A full provider stops nothing.** It is noticed before a job starts, and a refused job goes to the next one by itself.
- **You see everything.** Every job live, every limit, every cost, in one window. Looking costs no tokens.

## Quick start

You need Claude Code and Node.js 18 or newer, on Linux, macOS or Windows.

**1. Install it** inside Claude Code, then restart Claude Code:

```
/plugin marketplace add SomeCodecat/multiclaude
/plugin install multiclaude@multiclaude
```

**2. Open the setup.** Every row says what is ready and what is missing. A number fixes one row, **f** fixes everything
that needs no sign-in.

```
/multiclaude setup
```

**3. Sign in to at least one provider**, in a terminal. Setup shows the lines for your system; on Linux and macOS they are:

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh && codex login
curl -fsSL https://antigravity.google/cli/install.sh | bash && agy     # the first start signs in
uv tool install mistral-vibe && vibe --setup
```

That's all. From now on Claude hands work over by itself.

## Examples

Just say what you want. There is nothing new to learn:

| You say | What happens |
|---|---|
| *Add a rate limit to the login page.* | One job builds it in a copy of your project and runs the tests. Claude reads the change and takes it over. |
| *Find out why the cart loses items.* | A strong model hunts the bug. Claude checks the cause in your code before it believes it. |
| *Review what I changed today, in depth.* | Several reviewers at once, one per part. Claude checks each finding and drops the invented ones. |
| *Compare three search libraries for us.* | A research job reads the docs. You get the answer, not the reading. |
| *Let Codex do this one.* | Codex does it. A name you say always wins. |
| *How full are my limits?* | Claude looks it up and tells you. |

What that looks like in a chat:

```
> Add a rate limit to the login page and have somebody check the checkout flow

  Two jobs, side by side: Codex builds the rate limit in a worktree of its own,
  Antigravity reviews the checkout flow.

  … a few minutes later …

  The rate limit is in: after 5 wrong passwords the page asks to wait a minute.
  9 login tests pass, and so does the whole suite.
  The review found one real problem: a payment can be sent twice when the
  button is pressed twice. Shall I have it fixed?
```

And from a script, without a chat:

```bash
node <plugin>/scripts/dispatch.mjs codex --work feature --job auto --out result.md < task.txt
```

## The Herdr window

[Herdr](https://herdr.dev) is a desktop app that keeps your terminals and agents running. multiclaude brings its own
view for it: **your chats on the left** (who waits for you, who works), **jobs and limits on the right**.

**Install it with one line** in Claude Code, on the computer where Herdr runs:

```
/multiclaude:setup addons add herdr
```

Herdr shows it at once. Nothing of yours is lost: your own layout stays as it is, keys you use already stay yours, and
whatever is replaced is kept in Herdr's `mod-backups` folder. `addons remove herdr` takes it out again.

### Watch a job work

Move the mouse over a running job and press the eye. You see what it says, reads, runs and changes, while it happens.
**+5 min** gives it more time, **Stop** ends it.

<img src="docs/images/live-view.png" alt="The live view of a job: its task, what it reads, the lines it changes, and the tests it runs" width="100%">

With the [pi add-on](docs/pi.md), a line under a job says that pi is repeating it for comparison, how long it has been at it,
and how that ended.

### See the limits, the order, and the results

<table>
<tr>
<td width="50%"><img src="docs/images/limits.png" alt="The Limits tab: every account and provider with how full it is and when it resets"></td>
<td width="50%"><img src="docs/images/models.png" alt="The Models tab: who does which kind of work now, and who takes over when it is full"></td>
</tr>
<tr>
<td><b>Limits.</b> How full every account is and when it resets. One press switches the account.</td>
<td><b>Models.</b> Who does which kind of work now, and who takes over.</td>
</tr>
</table>

| Key | |
|---|---|
| **ctrl+shift+M** | opens the window: Jobs, Limits, Models, Results, Setup, Settings, Help |
| **ctrl+shift+D** | hides or shows the right column |
| **ctrl+shift+G** | jumps to a project and starts Claude there |

It also shows the chats and jobs of the other machines you connected in Herdr, when multiclaude is installed there. On its
first start it downloads the pictures of the little mascots from [mascot-studio](https://github.com/Harriszed/mascot-studio).

## The window in the terminal

`/multiclaude` opens the same information inside Claude Code. The tabs are on top, the keys that work are on the last
line. **[** and **]** change the tab, a **number** opens or changes a row, **b** goes back. Green is fine, yellow needs a
look, red is broken or full. **ctrl+x tab** gives the window the keyboard, Escape gives it back.

| Tab | Shows | Keys |
|---|---|---|
| **Models** | Who does which kind of work now, who takes over, who is left out and why. | **m** what each model is good at · **o** delegation on or off for this project |
| **Jobs** | Every job and every Claude subagent: model, time, current step, and what it cost once it is done. | **c** clear finished · in a job **x** cancel, **e** more time |
| **Wallets** | How full each provider is (used, not left) and when it is back. A number switches the Claude account. | **r** refresh · **a** automatic account switching |
| **Usage** | Tokens and what they would cost at API prices, per provider, account and model. | **p** period · **i** split up |
| **Results** | Per model how many checked jobs were usable, and the failed ones by cause. | **p** period · **g** let another AI read the failures |
| **Settings** | When the window opens by itself, what Jobs lists, the status line, cheaper subagents. | a number changes the row |
| **Setup** | What is ready, what is missing, the add-ons. | a number fixes, adds or removes · **f** fix all · **v** all checks |
| **Help** | Commands, keys, where files live. | |

The window opens by itself when a job starts (Settings switches that off).

**The commands:**

| Command | What it does |
|---|---|
| `/multiclaude [tab]` | Opens the window. Where none can be shown (`claude -p`), the tab is printed as text. |
| `/multiclaude accounts …` | Several Claude logins as one wallet: `add`, `switch [id]`, `config …`. |
| `/multiclaude:orchestrate [task]` | Starts a task with delegation. Without a task: a short status card, and delegation is on for this chat. |
| `/multiclaude:setup [check \| fix all \| …]` | Opens the Setup tab; with arguments it runs the setup script. |

**The status line** under your prompt shows the limits all the time:

```
Model: … | Ctx: 45.3k | main | (+33,-2)
Claude 5h ████░░░░░░░░ 20% 32m  wk ██████░░░░░░ 53% Thu 14:59  #2/2 auto | Codex wk ██░░░░░░░░░░ 16% Wed 13:28
Antigravity gem ████░░░░░░░░ 22% Sun 02:55  cl ██████████░░ 89% Sun 02:55
```

Every % is used. A 5-hour window counts down, a weekly one names the day it resets. `#2/2` is the active Claude account.
A status line you already have is kept. Settings hides the quota rows.

## Who does what

Claude names one of six kinds of work: `feature`, `hard`, `review`, `research`, `small`, `ui`. For each, every provider
enters its best model of today. Three things decide:

1. **How good it is at that work**, 0 to 100, from what users report ([how the ratings were made](docs/ratings/)).
2. **Your own results.** Claude checks and grades each job; the grades move a rating. A provider that keeps failing at
   one kind of work is left out there, and only there.
3. **Quota.** The work is spread so that every provider is used and none runs dry before its reset. A provider that is
   full, signed out or missing is skipped.

Claude is told to have security-sensitive changes and architecture checked by a second provider, and such a review never
goes to the one that wrote the code.

**Your files are safe while a job works.** An automatic job changes code in a separate copy of the project (a git
worktree, with your uncommitted files). Claude reads the change, then takes it over or drops it.

**Every job proves where it ran.** Claude checks this line first:

```
[dispatch codex model=<id>@high status=SUCCESS tokens=14,196 dur=70.0s cost≈$0.03]
```

`cost≈$` is the API list price for comparison. It is not a bill: the providers run on your subscriptions.

> [!IMPORTANT]
> **What leaves your machine:** the task text, with the code Claude puts in it, goes to the provider that does the job,
> and that provider can read the project folder. For a project whose code must not leave, press **o** on the Models tab
> or put `orchestrate: off` on a line of its own in the project's `CLAUDE.md`.

> [!WARNING]
> **Not every provider is boxed in.** Codex edits inside its own sandbox. Antigravity and Vibe edit jobs run commands with
> your rights; the separate copy keeps changes apart, it is no wall.

## Several Claude accounts

`/multiclaude accounts` treats several Claude logins as one wallet. Log in with each account in turn and run
`/multiclaude accounts add`. **Do not `/logout` in between**: that can revoke the login you just stored.

- `/multiclaude accounts` lists each account's 5-hour, weekly and per-model usage; `switch <number|email>` changes the
  login for every running chat.
- **Automatic switching is off by default.** `/multiclaude accounts config set auto.enabled true` turns it on: the login
  moves to the account that is furthest behind an even weekly pace, and away from one that is nearly full. An account
  whose week ends within 5 hours is used up first, to 97 %. A model with a limit of its own (Fable) counts too while a
  chat uses it.
- **Several devices** may use the same accounts: each one adds them once and reads the same figures.
- `node <plugin>/scripts/accounts.mjs run 2` starts Claude Code as account 2 in one terminal only.

The logins stay where Claude Code keeps them (`~/.claude/.credentials.json`, or the Windows Credential Manager). The
macOS Keychain is not supported, and the Claude desktop app changes accounts only through its own sign-out.

## Setup and add-ons

The same as the Setup tab, as text:

```
/multiclaude:setup check                     # changes nothing
/multiclaude:setup fix all                   # what f does
/multiclaude:setup addons add claude-mem     # or remove
/multiclaude:setup apply --dry-run           # what would be added to the settings
```

Setup **only adds** to `~/.claude/settings.json`: a value you set is kept, and a backup is written first
(`settings.json.multiclaude-<time>.bak`). It overwrites something only when you name it yourself (`apply --set`, `--model`).

Nothing needs the add-ons; Setup adds and removes them:

| Add-on | What for |
|---|---|
| **herdr** | [The window for the Herdr app](#the-herdr-window): chats, jobs and limits. |
| **pi** | Test a self-hosted model on small coding tasks: every run is watched, checked and graded, and shadow runs repeat other agents' tasks for comparison. [Its own page](docs/pi.md). |
| **superpowers**, **claude-mem** | Workflow skills; memory across sessions. |
| **ccstatusline** | A configurable session line above the quota rows. |

**Update:**

```
/plugin marketplace update multiclaude
/plugin update multiclaude@multiclaude
```

Then restart Claude Code. The Setup tab says when the Herdr window has an update too. If the update fails on
`git@github.com` (no GitHub SSH key), register the marketplace by its address:
`/plugin marketplace add https://github.com/SomeCodecat/multiclaude.git`.

## Good to know

<details>
<summary><b>Where the figures come from</b></summary>

Codex and Antigravity are asked through their own command lines, Vibe through its own sign-in, Claude through the address
its own `/usage` uses; no figure costs a model call. When a provider cannot be read, the last figure is kept for half an
hour and marked. Tokens come from what the tools record themselves, so older history counts too. Jobs that did not run
through multiclaude are missing for Antigravity and Vibe.

Prices come from the public LiteLLM table, fetched once a day (`MULTICLAUDE_PRICES=off` stops that). Add one it lacks in
`~/.config/multiclaude/prices.json`, in USD per million tokens: `{"model-id": {"in": 1, "out": 5}}`.

</details>

<details>
<summary><b>Where your files are, and how long they stay</b></summary>

- Jobs and logs: `~/.cache/multiclaude`. Jobs stay 30 days, their full transcripts 14 days and about 300 MB in all. The
  usage statistics stay.
- Settings: `~/.config/multiclaude`. Accounts and grades: `~/.local/share/multiclaude`. On Windows both are in
  `%APPDATA%\multiclaude`.
- Vibe jobs are also recorded with the accounts, with task and answer, credentials removed
  (`MULTICLAUDE_VIBE_RECORD=off`).

</details>

<details>
<summary><b>Inside Herdr, and for other Herdr mods</b></summary>

Inside Herdr the terminal window and the quota rows stay closed, because Herdr shows them itself. multiclaude hands it
three documents: what each agent does, the chat's inbox, and the quotas with who does what
([the contract](docs/herdr.md)). They are on by default; Settings switches the first two off. Any mod can read them, with
or without the add-on.

Under a Windows Herdr with Claude Code in WSL, Setup on Windows adds the variables Herdr needs (`WSLENV`); restart Herdr
afterwards. The add-on itself is installed on the Windows side, from a Claude Code on Windows.

</details>

<details>
<summary><b>Cheaper subagents, and chats from before an update</b></summary>

When Claude starts a subagent without naming a model, it runs on the expensive model of the chat. Settings can hint at a
cheaper one (default), choose it, or leave it alone.

After an update a resumed conversation can still show Claude the older tools. A new conversation has the current ones.

</details>

`docs/references.md` lists the projects multiclaude borrowed from. `THIRD_PARTY_NOTICES.md` in the plugin holds the license
of claude-swap, which the account switching derives from; the provider logos of the Herdr window come from Lobe Icons (MIT).
