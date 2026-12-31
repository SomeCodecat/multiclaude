// Mascots in the Delegates column: pure rules, no herdr imports (mascots.test.mjs runs them
// under node). Documents: multiclaude's mc-activity-<terminal>, as mascots-bridge.mjs keeps them.

export const DONE_MS = 5_000;          // "done" plays once, about this long
export const SLEEP_MS = 10 * 60_000;   // idle longer than this → asleep
export const ENDED_MS = 10_000;        // an ended helper that didn't finish "done" (error) stays this long
export const FALLBACK = "using-tool";
export const KNOWN_VERSION = 1;

// Shells that sit in the foreground once Claude Code has gone (Unix: Claude Code is the
// foreground process group while it runs). Windows shells are left out on purpose: there the
// core reports pwsh.exe even while Claude Code runs inside it.
const UNIX_SHELLS = new Set(["bash", "zsh", "fish", "sh", "dash", "ksh", "mksh", "tcsh", "csh", "nu", "xonsh", "elvish"]);

/** The document, or null when it must be ignored (deleted, malformed, or a newer contract). */
export function readDoc(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (typeof value.v !== "number" || value.v > KNOWN_VERSION) return null;
  if (!Array.isArray(value.actors)) return null;
  return value;
}

/** Only while the terminal is live and still runs Claude Code: a hard exit leaves the last write. */
export function claudeRuns(term) {
  if (!term || term.live !== true) return false;
  const fg = String(term.fg ?? "").toLowerCase().replace(/\.exe$/, "");
  if (UNIX_SHELLS.has(fg)) return false;
  return term.app === "claude-code" || fg === "claude";
}

function idleFrom(start, now) {
  const sleepAt = start + SLEEP_MS;
  return now < sleepAt ? { state: "idle", until: sleepAt } : { state: "asleep", until: null };
}

/**
 * What one actor shows now, in local time (`offset` = local clock − publisher clock), or null
 * when it is hidden. `until`: when that changes by itself (null: only a new write changes it).
 * The publisher writes only on events; these time rules are the mod's.
 */
export function present(actor, now, offset = 0) {
  const isMain = actor.kind === "main" || actor.id === "main";
  const since = (Number(actor.since) || 0) + offset;
  const state = typeof actor.state === "string" && actor.state ? actor.state : FALLBACK;
  if (state === "done") {
    const end = since + DONE_MS;
    if (now < end) return { state: "done", until: end };
    return isMain ? idleFrom(end, now) : null;
  }
  if (!isMain && actor.ended != null) {
    const end = Math.max(since, (Number(actor.ended) || 0) + offset) + ENDED_MS;
    return now < end ? { state, until: end } : null;
  }
  if (state === "idle") return idleFrom(since, now);
  return { state, until: null };
}

/**
 * Every reported helper (subagent, codex / agy job) as it shows now, by actor id, across the
 * bridge's documents ({ address: { value, offset, term } }): Map id → { show, until, actor }.
 * Documents of terminals no longer running Claude Code are skipped; `offset` is the bridge's
 * estimate of local − publisher clock (from fresh writes only, so an old document read late
 * stays old). A helper whose done has played is left out: its row shows its finished pose.
 */
export function actorIndex(docs, now) {
  const out = new Map();
  for (const entry of Object.values(docs ?? {})) {
    const doc = readDoc(entry?.value);
    if (!doc || !claudeRuns(entry.term)) continue;
    const offset = Number.isFinite(entry.offset) ? entry.offset : 0;
    for (const a of doc.actors) {
      if (!a || typeof a !== "object" || typeof a.id !== "string" || a.id === "main" || a.kind === "main") continue;
      const p = present(a, now, offset);
      if (p) out.set(a.id, { show: p.state, until: p.until, actor: a });
    }
  }
  return out;
}

/** When the index's pictures change by themselves next (ms epoch), or null. */
export function nextChange(index) {
  let next = Infinity;
  for (const v of index?.values() ?? []) if (v.until != null) next = Math.min(next, v.until);
  return next === Infinity ? null : next;
}

/**
 * A Delegates row's mascot: { state, animate, actor }. The publisher's live state when it
 * reports that job (by job id) or subagent (row id `agent-<agentId>`); else a pose from the
 * row's own status: running → using-tool, queued → idle, done → done, cancelled → idle, a lost
 * subagent → asleep, anything else (failed, timeout, quota …) → error. Finished rows are stills.
 */
export function rowMascot(job, index) {
  const id = String(job?.id ?? "");
  const hit = index?.get(id) ?? (id.startsWith("agent-") ? index?.get(id.slice(6)) : undefined);
  if (hit) return { state: hit.show, animate: true, actor: hit.actor };
  const s = job?.status;
  if (s === "running") return { state: "using-tool", animate: true, actor: null };
  if (s === "queued") return { state: "idle", animate: true, actor: null };
  const final = s === "done" ? "done" : s === "cancelled" ? (job?.lost ? "asleep" : "idle") : "error";
  return { state: final, animate: false, actor: null };
}

/**
 * The file to draw for a state: <state>.gif (animated: herdr plays GIFs natively) or, for reduced
 * motion, <state>.still.svg (the install step's CSS-free still pose), else using-tool's.
 */
export function assetFor(state, available, { still = false, fluid = false } = {}) {
  const ext = still ? "still.svg" : "gif";
  const has = (name) => (available.has(`${name}.${ext}`) ? `${name}.${ext}` : null);
  const base = /^[a-z0-9][a-z0-9-]*$/.test(state ?? "") ? state : FALLBACK;
  return (fluid && has(`${base}-fluid`)) || has(base) || (fluid && has(`${FALLBACK}-fluid`)) || has(FALLBACK);
}

/** "running-commands" → "Running commands" (when the manifest has no title). */
export function titleOf(state, titles) {
  if (titles?.[state]) return titles[state];
  const s = String(state ?? "").replace(/-/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

