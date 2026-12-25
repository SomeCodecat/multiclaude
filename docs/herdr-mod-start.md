# herdr mod: where to start

For a Claude Code session on the machine where the herdr app and its mod live (usually Windows). The plugin's side is
done on the branch `rework-3.0`; this is what is left on the mod's side. The contract is [herdr.md](herdr.md): read it
first, it is the only thing the two sides share.

## What 3.0 changes for the mod

| | Before | Now |
|---|---|---|
| Contract | `herdr-mascots.md` and `herdr-inbox.md` | one file, `herdr.md` |
| `mc-activity-<terminal>` | only with the `herdr-mascots` flag | on by default inside herdr, same shape, still `v: 1` |
| `mc-inbox-<terminal>` | on by default inside herdr | the same; a fresh chat has a card before its first turn, `/clear` starts the card over |
| `mc-status` | did not exist | new, one per herdr-core: wallets, who does which kind of work, add-ons in use |
| Wallet figures | the mod ran `usage-snapshot.mjs --json` | read them from `mc-status`; only a Refresh button runs `usage-snapshot.mjs --json --force` |
| pi and shadows | always possible | only while the pi add-on is on: no `pi` in the wallets means draw nothing for it |

## Steps

1. **Find the mod.** Look where the herdr app keeps its mods on this machine and read the whole mod. Say what it
   already draws (activity, inbox, wallets) before changing anything, and keep a copy of it as it is.
2. **Compare it with `herdr.md`**, section by section, and list what is missing or different.
3. **Activity and inbox:** they should work unchanged. Check them against a real chat, fix only what is off.
4. **Subscribe to `mc-status`:** the name has no terminal in it, so code that cuts a terminal id off every `mc-` name
   must let it through. It is no terminal's document: the rule that drops documents of dead terminals is not for it.
5. **Wallets from `mc-status`:** one per machine. Work out the age from `at`; `at: 0` means no figures yet.
6. **Routing view:** per kind of work the `order` with its reason, and under it who is left out (`left`) and why.
   `routing` can be `null`.
7. **Unknown things:** ignore a field you do not know, and a document whose `v` is higher than 1.

Do not commit the mascot artwork anywhere: it is downloaded on first run (see `herdr.md`, "The mod's job").

## Seeing real data

Only chats that run 3.0 write `mc-status`. In a herdr terminal, in the folder of this repository:

```
claude --plugin-dir multiclaude
```

`/multiclaude setup` there has a **herdr** row that says whether `hc` answers. The document itself, over `hc connect`
(add `"on": "<machine>"` to the params for another machine):

```
{"id":1,"method":"doc.get","params":{"name":"mc-status"}}
```

## Done when

- a chat on 3.0 shows its activity and its inbox card, and both go away when the chat ends;
- wallets and routing show without the mod running a script;
- a chat on the released 2.22.5 still shows what it showed before;
- with no `mc-` document at all the mod draws nothing and reports no error.

## Not tried yet

3.0 itself has only been run on Linux. Anything that breaks in the plugin on Windows is worth a note with the exact
error: known so far are Linux install lines printed by the probe, and one test that needs a pipe.
