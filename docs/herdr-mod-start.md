# Working on the Herdr add-on

The window for the Herdr app is part of this repository since 3.1. A person installs it with
`/multiclaude:setup addons add herdr`; this page is for changing it. What the plugin hands over is in
[herdr.md](herdr.md): the only thing the two sides share.

## Where things are

| | |
|---|---|
| `multiclaude/addons/herdr/mods/multiclaude/` | the mod: the window, the chat list, the right column |
| `…/mods/mc-projects/`, `…/mods/mc-summary/` | two small ones it opens: jump to a project; what happened in a chat |
| `multiclaude/scripts/lib/herdr-addon.mjs` | install, renew, remove, and how it stands (the Setup row) |
| `multiclaude/tests/herdr-mod/` | the mod's tests, one process each, with stand-ins for the app (`test-stubs.mjs`) |
| `multiclaude/tests/herdr-addon.test.mjs` | the installer, always in a made-up folder |

In the mod, files that end in `-logic.js` or `-data.js` decide and have no drawing in them; `tab-*.js` are the tabs of the
window; `words.js` is the only place for wordings of models, times and outcomes; `ui.js` for looks.

## Trying a change

```bash
cd multiclaude
node --test tests/herdr-mod.test.mjs tests/herdr-addon.test.mjs
node scripts/setup.mjs addons add herdr      # copies it into the Herdr app here, which shows it at once
herdr-app status                             # "errors" must be empty
```

A mod that was changed by hand in Herdr's own folder is never lost: installing keeps a copy in `mod-backups/`.

To try it without your own Herdr, start the app with `HERDR_APP_HOME=<an empty folder>`. Herdr's core goes by the
**user name**, not by the folder: such a window still talks to your real core, unless `USERNAME` (and `USERPROFILE`,
`LOCALAPPDATA`) differ too, also for everything started inside it.

## Rules

- **The mascot artwork is never committed**, not even in a screenshot. The mod downloads it on its first start.
- Names and figures in samples, tests and screenshots are made up.
- A context (`cx`) of a render, a click or a key is dead after an `await`. Use the one `spawn()` or a timer hands over;
  the test kit fails on the other.
- The mod looks at each machine's `plugin.can` before it offers a button (`can(source, "watch")`), so an older multiclaude
  there never gets a call it does not know.
- With no `mc-` document at all it draws its empty states and reports no error.
