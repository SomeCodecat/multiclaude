---
name: probe
description: Use to see which delegates are available right now and which model id each band resolves to today (Codex mech/std/hard/max, AGY opus/sonnet/gem-top/gem-alt/gem-hi/gem-med/gem-lo, Vibe lo/med/hi/alt, pi lo/med/hi). Pass --smoke to round-trip available CLIs through the runner.
---

# Probe

Prints orchestrate §0's availability check and the live band tables: Codex
bands resolved by role from `~/.codex/models_cache.json`, AGY tiers from
`agy models`, Vibe bands from the cached catalog under `VIBE_HOME` (default
`~/.vibe`) and pi from its installed models. Vibe `med` is the default.
Use an `alt` id explicitly and credit its publisher. All Vibe models draw on
one monthly wallet. `--smoke` also sends a
tiny prompt through `dispatch.mjs` to each CLI and reports HEALTHY / DEGRADED.

Typed as `/multiclaude:probe`, the plugin's hooks module runs the script and
prints its output directly, with no model turn. Otherwise run it and show the
output to the user **verbatim**:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs"            # bands + availability
node "${CLAUDE_PLUGIN_ROOT}/scripts/probe.mjs" --smoke    # + one round-trip per CLI
```
