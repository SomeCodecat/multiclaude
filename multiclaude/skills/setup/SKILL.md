---
name: setup
description: Use when the user wants multiclaude installed, checked or repaired — a delegate (Codex, AGY, Vibe) is missing or signed out, the status line or an add-on (superpowers, claude-mem, ccstatusline …) should be added or removed, or a delegate / usage feature misbehaves.
---

# Setup

Typed as `/multiclaude setup` or `/multiclaude:setup`, the plugin opens the Setup
tab: no model turn, one key per row. This skill is for doing it together with
the user when they ask in words. One script knows what is ready and what is not;
the tab, the check and the fixes all read it.

```bash
S="${CLAUDE_PLUGIN_ROOT}/scripts/setup.mjs"
node "$S"                           # the check as text; changes nothing
node "$S" status --json             # the same rows as data
node "$S" fix <id> | fix all        # what a press on that row does
node "$S" addons                    # the add-ons and their state
node "$S" addons add|remove <name>  # one of them
node "$S" apply --dry-run           # what apply WOULD add or keep
node "$S" apply                     # the plugin entry + the status line
```

## How to go about it

1. Run the check and show its output verbatim: it is already laid out.
2. A row's `fix:` line is a command that exists. Run the ones the user agrees to.
3. A sign-in or a CLI install is the user's: give them the exact line for a
   terminal (`codex login`, `agy`, `vibe --setup`) and check again afterwards.
4. **One ready provider is enough.** A missing CLI is "off", not a fault.
   Add-ons are optional; nothing needs them. Offer, don't push.

## What `apply` does to settings.json

- It only adds. A key the user has is kept and listed as `= kept yours`; a
  marketplace entry and `statusLine` are kept whole. `permissions` and `model`
  are never touched. Every write is preceded by a timestamped backup.
- The status line runs a launcher in the data folder, which finds the current
  plugin version by itself. A status line of the user's own stays; the check
  then prints the commands that embed our rows in it.
- Scopes: `--no-statusline`, `--ccstatusline` (its session line, our rows under
  it), `--companions` (superpowers and claude-mem), `--preferences` (env, theme, effort
  defaults the user lacks), `--full` (both). `--set key=value` is the only way
  to overwrite a value; `--ttl <s>` sets the usage cache time.

## Good to know

- An outdated Codex model list (written by another Codex version, so newer
  models are hidden) is renewed by itself; the row `codex-list` appears only
  when that failed.
- Plugins go through `claude plugin install | enable | uninstall` and load at
  the next start of Claude Code.
- herdr rows show only where herdr is in play. Under a Windows herdr, Claude
  Code in WSL needs herdr's variables forwarded: `fix wslenv` on Windows adds
  them to the user `WSLENV`, then restart herdr.
- Until Setup has been open once, each session shows one short notice.
