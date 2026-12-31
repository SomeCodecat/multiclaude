<div align="center">

# multiclaude

**One Claude to talk to. A whole team to do the work.**

A Claude Code plugin that hands the heavy work to other AIs, on their own limits:<br>
**Codex** (OpenAI) · **Antigravity** (Gemini & Claude models) · **Vibe** (Mistral)

[Quick Start](#quick-start) · [Examples](#examples) · [Herdr Window](#the-herdr-window) · [Who Does What](#who-does-what) · [Accounts](#several-claude-accounts) · [Good to Know](#good-to-know)

<img src="docs/images/herdr.png" alt="The Herdr app with multiclaude: chats on the left, a Claude Code session in the middle, running jobs and limits on the right" width="100%">

<sub>multiclaude in the <a href="#the-herdr-window">Herdr app</a>, with example data. It works in any terminal, too.</sub>

</div>

Give Claude a task as always. Claude turns it into jobs, hands them over, checks the results, and puts them together.

- **You never pick a model.** Claude says what kind of work it is. multiclaude picks the best model with room.
- **A full limit stops nothing.** multiclaude checks for room before a job starts. If a provider refuses a job, the next
  one takes it.
- **You see everything.** Every job, limit, and cost in one window. Looking costs no tokens.

## Quick Start

You need Claude Code and Node.js 18 or newer, on Linux, macOS, or Windows.

**1. Install multiclaude** in Claude Code, then restart Claude Code:

```
/plugin marketplace add SomeCodecat/multiclaude
/plugin install multiclaude@multiclaude
```

**2. Open Setup.** It shows what’s ready and what’s missing. Press a row’s number to fix it, or **f** to fix everything
that needs no sign-in:

```
/multiclaude setup
```

**3. Sign in to at least 1 provider** in a terminal. Setup shows the commands for your system. On Linux and macOS:

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh && codex login
curl -fsSL https://antigravity.google/cli/install.sh | bash && agy     # the first start signs you in
uv tool install mistral-vibe && vibe --setup
```

You’re set. Claude now hands work over by itself.

## Examples

Say what you want in your own words:

| You say | What happens |
|---|---|
| *Add a rate limit to the login page.* | A job builds it in a copy of your project and runs the tests. Claude reads the changes, then applies them. |
| *Find out why the cart loses items.* | A strong model hunts the bug. Claude confirms the cause in your code. |
| *Review what I changed today, in depth.* | Several reviewers work at once, one per part. Claude checks each finding and drops the false ones. |
| *Compare 3 search libraries for us.* | A research job reads the docs. You get the answer. |
| *Let Codex do this one.* | Codex does it. The provider you name comes first. |
| *How full are my limits?* | Claude looks it up and tells you. |

In a chat, it looks like this:

```
> Add a rate limit to the login page and have somebody check the checkout flow

  2 jobs, side by side: Codex builds the rate limit in its own copy of the project,
  Antigravity reviews the checkout flow.

  (a few minutes later)

  The rate limit works: after 5 wrong passwords, the page asks you to wait a minute.
  All 9 login tests pass, and so does the whole suite.
  The review found 1 real problem: pressing the button twice can send a payment
  twice. Want me to have it fixed?
```

You can also start a job from a script, without a chat:

```bash
node <plugin>/scripts/dispatch.mjs codex --work feature --job auto --out result.md < task.txt
```

## The Herdr Window

[Herdr](https://herdr.dev) is a desktop app that keeps your terminals and agents running. multiclaude adds **your chats
on the left**, so you see which one waits for you, and **your jobs and limits on the right**.

**Install it with 1 command** in Claude Code, on the computer where Herdr runs:

```
/multiclaude:setup addons add herdr
```

Herdr shows it right away. Your own layout and keys stay as they are, and Herdr’s `mod-backups` folder keeps a copy of
everything the installer replaces. To take the window out again, run `/multiclaude:setup addons remove herdr`.

### Watch a Job Work

Hover over a running job and click the eye. You see what the job says, reads, runs, and changes, as it happens. Click
**+5&nbsp;min** to give it more time, or **Stop** to end it.

<img src="docs/images/live-view.png" alt="The live view of a job: its task, what it reads, the lines it changes, and the tests it runs" width="100%">

If you use the [pi add-on](docs/pi.md), pi’s copy of a job hangs right under that job, with its time and how it ended.

### See Your Limits & Who Does What

<table>
<tr>
<td width="50%"><img src="docs/images/limits.png" alt="The Limits tab: how full every account and provider is, and when it resets"></td>
<td width="50%"><img src="docs/images/models.png" alt="The Models tab: which model does which kind of work now, and which one takes over when it’s full"></td>
</tr>
<tr>
<td><b>Limits.</b> See how full every account is and when it resets. Switch accounts with 1 click.</td>
<td><b>Models.</b> See which model does which kind of work, and which one takes over.</td>
</tr>
</table>

| Key | What it does |
|---|---|
| **Ctrl+Shift+M** | Opens the window: Jobs, Limits, Models, Results, Setup, Settings, and Help |
| **Ctrl+Shift+D** | Hides or shows the right column |
| **Ctrl+Shift+G** | Jumps to a project and starts Claude there |

The window also shows chats and jobs on the other machines you connected in Herdr, if multiclaude is installed there. On
its first start, it downloads the mascots from [mascot-studio](https://github.com/Harriszed/mascot-studio).

## The Terminal Window

`/multiclaude` opens the same information inside Claude Code. The tabs are at the top, and the last line shows the keys
you can use.

- Press **[** or **]** to change the tab, a **number** to open or change a row, and **b** to go back.
- Press **Ctrl+X Tab** to give the window the keyboard, and **Esc** to give it back.
- Green is fine, yellow needs a look, and red is broken or full.

| Tab | Shows | Keys |
|---|---|---|
| **Models** | Which model does which kind of work, which one takes over, and which ones are left out and why | **m** what each model is good at · **o** delegation on or off for this project |
| **Jobs** | Every job and Claude subagent with its model, time, and current step, and its cost at the end | **c** clear finished jobs · in a job: **x** cancel, **e** more time |
| **Wallets** | How much of each limit you’ve used and when it resets. A number switches the Claude account. | **r** refresh · **a** automatic account switching |
| **Usage** | Your tokens and what they’d cost at API prices, per provider, account, and model | **p** period · **i** split up |
| **Results** | How many of each model’s checked jobs were usable, and why jobs fail | **p** period · **g** let another AI read the failures |
| **Settings** | When the window opens by itself, what Jobs lists, the status line, and cheaper subagents | a number changes the row |
| **Setup** | What’s ready, what’s missing, and the add-ons | a number fixes, adds, or removes · **f** fix all · **v** all checks |
| **Help** | Commands, keys, and where your files are | |

The window opens by itself when a job starts. You can turn that off in Settings.

### Commands

| Command | What it does |
|---|---|
| `/multiclaude [tab]` | Opens the window. Without a window (`claude -p`), it prints the tab as text. |
| `/multiclaude accounts …` | Manages your Claude accounts: `add`, `switch [id]`, `config …` |
| `/multiclaude:orchestrate [task]` | Starts a task with delegation. Without a task, it turns delegation on for this chat and shows a short status. |
| `/multiclaude:setup [check \| fix all \| …]` | Opens Setup. With arguments, it runs the setup script. |

### Status Line

The status line under your prompt always shows your limits:

```
Model: … | Ctx: 45.3k | main | (+33,-2)
Claude 5h ████░░░░░░░░ 20% 32m  wk ██████░░░░░░ 53% Thu 14:59  #2/2 auto | Codex wk ██░░░░░░░░░░ 16% Wed 13:28
Antigravity gem ████░░░░░░░░ 22% Sun 02:55  cl ██████████░░ 89% Sun 02:55
```

Every percentage is what you’ve used. A 5-hour limit counts down to its reset, and a weekly limit shows the day and time.
`#2/2` is the active Claude account. Setup keeps a status line you already have, and Settings can hide the limits.

## Who Does What

Claude names 1 of 6 kinds of work: `feature`, `hard`, `review`, `research`, `small`, or `ui`. Each provider enters its
best current model for it. 3 things decide:

1. **How good the model is at that work**, from 0 to 100, based on what users report
   ([how we rated the models](docs/ratings/)).
2. **Your own results.** Claude checks and grades each job, and the grades move the rating. A provider that keeps failing
   at one kind of work pauses there, and only there.
3. **Room.** multiclaude spreads the work so that you use every provider and none runs out before its reset. It skips
   providers that are full, signed out, or not installed.

multiclaude tells Claude to have a second provider review security-sensitive changes and architecture, never the one that
wrote the code.

**Automatic jobs leave your files alone.** They edit a separate copy of your project (a Git worktree that includes your
uncommitted files). Claude reads the changes, then applies or discards them.

**Every job proves where it ran.** Claude checks this line first:

```
[dispatch codex model=<id>@high status=SUCCESS tokens=14,196 dur=70.0s cost≈$0.03]
```

`cost≈$` compares the job with API prices. You don’t pay it: the providers run on your subscriptions.

> [!IMPORTANT]
> **Know what leaves your machine.** The provider that does a job gets the task and the code Claude puts in it, and it can
> read the project folder. To keep a project private, press **o** on the Models tab, or add the line `orchestrate: off` to
> the project’s `CLAUDE.md`.

> [!WARNING]
> **Not every provider runs in a sandbox.** Codex does when it edits. Antigravity and Vibe run their commands with your
> rights when they edit. The separate copy keeps their changes apart, but it doesn’t lock them in.

## Several Claude Accounts

Use several Claude accounts as one. Log in with each account in turn, and run `/multiclaude accounts add` each time.
**Don’t run `/logout` in between:** it can revoke the login you just stored.

- **See your accounts:** `/multiclaude accounts` lists the 5-hour, weekly, and per-model usage of each one.
- **Switch by hand:** `/multiclaude accounts switch <number|email>` changes the login for every running chat.
- **Switch automatically:** run `/multiclaude accounts config set auto.enabled true`. multiclaude then uses the account
  that is furthest behind an even weekly pace and leaves one that is nearly full. It uses up an account whose week ends
  within 5 hours first, to 97%. A model with its own limit (Fable) counts while a chat uses it. This is off by default.
- **Use several devices:** add your accounts once on each device. All devices read the same limits.
- **Use another account in 1 terminal:** `node <plugin>/scripts/accounts.mjs run 2` starts Claude Code with account 2.

Your logins stay where Claude Code keeps them: in `~/.claude/.credentials.json` or the Windows Credential Manager.
multiclaude doesn’t support the macOS Keychain. In the Claude desktop app, sign out to change accounts.

## Setup & Add-Ons

Everything in the Setup tab also works as a command:

```
/multiclaude:setup check                     # changes nothing
/multiclaude:setup fix all                   # fixes what needs no sign-in
/multiclaude:setup addons add claude-mem     # or remove
/multiclaude:setup apply --dry-run           # shows what it would add to your settings
```

Setup **only adds** to `~/.claude/settings.json`. It keeps the values you set and writes a backup first
(`settings.json.multiclaude-<time>.bak`). To overwrite a value, name it yourself with `apply --set` or `--model`.

All add-ons are optional:

| Add-on | What it does |
|---|---|
| **herdr** | Shows your chats, jobs, and limits [in the Herdr app](#the-herdr-window) |
| **pi** | Tests a self-hosted model on small coding tasks. Claude checks and grades every run, and pi can copy other agents’ jobs for comparison. [Read more](docs/pi.md) |
| **superpowers** | Adds workflow skills |
| **claude-mem** | Remembers your work across sessions |
| **ccstatusline** | Adds a session line you can configure above your limits |

### Update

```
/plugin marketplace update multiclaude
/plugin update multiclaude@multiclaude
```

Then restart Claude Code. If the Herdr window has an update too, the Setup tab tells you.

If the update can’t reach `git@github.com`, add the marketplace by its web address:
`/plugin marketplace add https://github.com/SomeCodecat/multiclaude.git`

## Good to Know

<details>
<summary><b>Where the Numbers Come From</b></summary>

multiclaude asks Codex and Antigravity through their own command lines, Vibe through its own sign-in, and Claude through
the address its own `/usage` uses. None of this costs a model call. If a provider can’t be reached, multiclaude keeps the
last numbers for 30&nbsp;minutes and marks them.

Tokens come from what each tool records, so your older history counts, too. For Antigravity and Vibe, only jobs that ran
through multiclaude count.

Prices come from the public LiteLLM table once a day. To turn that off, set `MULTICLAUDE_PRICES=off`. To add a missing
price, put it in `~/.config/multiclaude/prices.json`, in USD per million tokens: `{"model-id": {"in": 1, "out": 5}}`

</details>

<details>
<summary><b>Where Your Files Are & How Long They Stay</b></summary>

- **Jobs and logs:** `~/.cache/multiclaude`. Jobs stay for 30&nbsp;days. Full transcripts stay for 14&nbsp;days, up to
  about 300&nbsp;MB. Usage statistics stay.
- **Settings:** `~/.config/multiclaude`
- **Accounts and grades:** `~/.local/share/multiclaude`
- **On Windows,** settings, accounts, and grades are in `%APPDATA%\multiclaude`.
- **Vibe jobs** are also recorded next to your accounts, with their task and answer but without credentials. To turn that
  off, set `MULTICLAUDE_VIBE_RECORD=off`.

</details>

<details>
<summary><b>Inside Herdr & for Other Herdr Mods</b></summary>

Inside Herdr, the terminal window and the limits in the status line stay hidden, because Herdr shows them itself.
multiclaude gives Herdr 3 documents: what each agent does, the chat’s inbox, and your limits with who does what
([see the contract](docs/herdr.md)). They’re on by default, and you can turn off the first 2 in Settings. Any mod can read
them, with or without the add-on.

If Herdr runs on Windows and Claude Code in WSL, run Setup on Windows. It adds the variables Herdr needs (`WSLENV`).
Restart Herdr afterwards. Install the add-on from Claude Code on Windows, too.

</details>

<details>
<summary><b>Cheaper Subagents & Chats From Before an Update</b></summary>

If Claude starts a subagent without naming a model, the subagent uses the chat’s expensive model. In Settings, you can
have multiclaude suggest a cheaper one (the default), choose it, or leave it alone.

After an update, a resumed conversation can still show Claude the older tools. Start a new conversation to get the current
ones.

</details>

`docs/references.md` lists the projects multiclaude borrowed from. `THIRD_PARTY_NOTICES.md` in the plugin has the license of
claude-swap, the basis for account switching. The provider logos come from Lobe Icons (MIT).
