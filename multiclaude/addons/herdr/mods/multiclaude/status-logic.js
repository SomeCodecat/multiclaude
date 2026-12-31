// Status documents (mc-status: wallets, routing, add-ons): pure rules, no herdr or Node imports.
// Contract: multiclaude's docs/herdr.md.

const KNOWN_VERSION = 1;
const KIND_ORDER = ["feature", "hard", "review", "research", "small", "ui"];
export const DOC_MAX_AGE_SEC = 30 * 60;

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");

function validVersion(v) {
  return typeof v === "number" && Number.isFinite(v) && v <= KNOWN_VERSION;
}

/** The status document, or null when deleted, malformed or a newer contract. */
export function readStatus(value) {
  if (!isObj(value)) return null;
  if (!validVersion(value.v)) return null;
  return value;
}

/** The validated status document for `machine` (null / "" = this computer), or null. */
export function statusFor(state, machine = "") {
  if (!isObj(state) || !isObj(state.status)) return null;
  const key = machine == null ? "" : String(machine);
  return readStatus(state.status[key]?.value);
}

/**
 * Snapshot object for the wallets views (`walletRows`): `{ ...doc.wallets, at, ageSec }`.
 * Applies `offset` (local − publisher clock) to `at` and clamps `ageSec` to >= 0.
 * Returns null when `wallets` is missing or `at` is 0 / absent (no figures yet).
 */
export function snapFromStatus(doc, now = Date.now(), offset = 0) {
  if (!isObj(doc)) return null;
  if (doc.v !== undefined && !validVersion(doc.v)) return null;
  if (!isObj(doc.wallets)) return null;
  if (typeof doc.at !== "number" || !Number.isFinite(doc.at) || doc.at <= 0) return null;
  const off = Number.isFinite(offset) ? offset : 0;
  const at = doc.at + off;
  const ageSec = Number.isFinite(now) ? Math.max(0, Math.floor((now - at) / 1000)) : 0;
  return { ...doc.wallets, at, ageSec };
}

function kindRank(id) {
  const i = KIND_ORDER.indexOf(id);
  return i < 0 ? KIND_ORDER.length : i;
}

function readOrderEntry(o) {
  if (!isObj(o)) return null;
  const provider = str(o.provider);
  const model = str(o.model);
  if (!provider && !model) return null;
  return {
    provider,
    pool: typeof o.pool === "string" ? o.pool : null,
    model,
    name: str(o.name),
    effort: typeof o.effort === "string" ? o.effort : null,
    rating: typeof o.rating === "number" && Number.isFinite(o.rating) ? o.rating : null,
    own: typeof o.own === "number" && Number.isFinite(o.own) ? o.own : isObj(o.own) ? o.own : null,
    passed: typeof o.passed === "boolean" ? o.passed : typeof o.passed === "number" && Number.isFinite(o.passed) ? o.passed : false,
    why: str(o.why),
  };
}

function readLeftEntry(l) {
  if (!isObj(l)) return null;
  const provider = str(l.provider);
  if (!provider) return null;
  return { provider, why: str(l.why) };
}

/**
 * Normalised routing view from a status document, or null when `routing` is missing / has no
 * valid kinds. Kinds are ordered feature, hard, review, research, small, ui, then unknown kinds
 * alphabetically; `models` is a Map keyed by model id.
 */
export function routingView(doc) {
  if (!isObj(doc)) return null;
  if (doc.v !== undefined && !validVersion(doc.v)) return null;
  const r = doc.routing;
  if (!isObj(r) || !isObj(r.kinds)) return null;

  const ids = Object.keys(r.kinds).sort((a, b) => {
    const d = kindRank(a) - kindRank(b);
    return d !== 0 ? d : a.localeCompare(b);
  });

  const kinds = [];
  for (const id of ids) {
    const entry = r.kinds[id];
    if (!isObj(entry)) continue;
    const order = Array.isArray(entry.order) ? entry.order.map(readOrderEntry).filter(Boolean) : [];
    const left = Array.isArray(entry.left) ? entry.left.map(readLeftEntry).filter(Boolean) : [];
    kinds.push({ id, what: str(entry.what), order, left });
  }
  if (!kinds.length) return null;

  const models = new Map();
  if (Array.isArray(r.models)) {
    for (const m of r.models) {
      if (!isObj(m) || typeof m.id !== "string" || !m.id) continue;
      models.set(m.id, { ...m });
    }
  }

  return { asOf: str(r.asOf), kinds, models };
}

/** Optional add-on names in use, as an array of strings. */
export function addonsOf(doc) {
  if (!isObj(doc)) return [];
  if (doc.v !== undefined && !validVersion(doc.v)) return [];
  if (!Array.isArray(doc.addons)) return [];
  return doc.addons.filter((a) => typeof a === "string" && a.length > 0);
}

/** True when a status-document snapshot exists and its figures are at most 30 minutes old. */
export function docUsable(docSnap, now = Date.now()) {
  if (!isObj(docSnap)) return false;
  if (typeof docSnap.at !== "number" || !Number.isFinite(docSnap.at) || docSnap.at <= 0) return false;
  const ageSec = typeof docSnap.ageSec === "number" && Number.isFinite(docSnap.ageSec)
    ? docSnap.ageSec
    : (Number.isFinite(now) ? Math.max(0, Math.floor((now - docSnap.at) / 1000)) : 0);
  return ageSec <= DOC_MAX_AGE_SEC;
}

/**
 * Pick the snapshot to show for one machine: a usable `mc-status` document (<= 30 min old) wins
 * immediately unless `scriptState.snap` has a strictly newer `at` (e.g. a manual Refresh). Missing
 * or older documents fall back to `scriptState`.
 */
/**
 * Within one window usage only grows: a lower figure for the same reset time is an older reading (multiclaude
 * before 2.22.5 takes Codex's from its last run), so the higher one stays. A window that reset has another time.
 */
export function neverBack(prev, next) {
  const old = prev?.codex?.windows, now = next?.codex?.windows;
  if (!Array.isArray(old) || !Array.isArray(now) || next.codex.source === "live") return next;
  const windows = now.map((w) => {
    const o = old.find((x) => x.label === w.label && Math.abs((x.reset ?? 0) - (w.reset ?? 0)) < 5 * 60000);
    return o && o.pct > w.pct ? { ...w, pct: o.pct } : w;
  });
  return { ...next, codex: { ...next.codex, windows } };
}
export function mergeState(scriptState, docSnap, now = Date.now()) {
  const usable = docUsable(docSnap, now) ? docSnap : null;
  if (!usable) return scriptState ?? null;
  const scriptSnap = isObj(scriptState?.snap) ? scriptState.snap : null;
  const scriptAt = typeof scriptSnap?.at === "number" && Number.isFinite(scriptSnap.at) ? scriptSnap.at : 0;
  if (scriptAt > usable.at) return { ...scriptState, fromDoc: false };
  return {
    at: Math.max(typeof scriptState?.at === "number" && Number.isFinite(scriptState.at) ? scriptState.at : 0, usable.at),
    snap: usable,
    snapError: null,
    acc: scriptState?.acc ?? null,
    accError: scriptState?.accError ?? null,
    cli: scriptState?.cli ?? null,
    why: scriptState?.why ?? null,
    error: scriptState?.error ?? null,
    fromDoc: true,
  };
}
