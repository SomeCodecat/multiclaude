---
name: probe
description: Use to see which delegates are available right now and which model id each band resolves to today (Codex mech/std/hard/max, AGY opus/sonnet/gem-top/gem-alt/gem-hi/gem-med/gem-lo, Vibe one tier per model, pi lo/med/hi). Pass --smoke to round-trip available CLIs through the runner.
---

# Probe

Prints orchestrate §0's availability check and the live band tables: Codex
bands resolved by role from `~/.codex/models_cache.json`, AGY tiers from
`agy models`, Vibe tiers from the cached catalog under `VIBE_HOME` (default
`~/.vibe`) and pi from its installed models. Vibe has one tier per usable
model, listed with its label, id, family, publisher, reasoning levels,
default effort and role: `default` is the catalog's recommended model, or the
CLI's own default model when the recommended one is legacy (an omitted model
resolves to it); `everyday` is the CLI's own default model when that differs;
`legacy` marks a model of an older generation than the newest of its family (the generation is the first version number in the id): never the default even when the catalog still flags it recommended, and not routed to unless the person names it. A tier label is the model id without its version tokens
and without a hosting-publisher prefix; if two ids would get the same label,
their version tokens stay to tell them apart. The family is the tier label's
first dash-separated word. `dispatch.mjs` takes a tier label, an id or a catalog alias as
`--model`. Credit family and publisher for other families. All Vibe tiers
draw on one monthly wallet. `--smoke` also sends a
tiny prompt through `dispatch.mjs` to each CLI and reports HEALTHY / DEGRADED.

Typed as `/multiclaude:probe`, the plugin's hooks module runs the script and
prints its output directly, with no model turn. Otherwise run it and show the
output to the user **verbatim**:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs"            # bands, tiers + availability
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs" --smoke    # + one round-trip per CLI
```
