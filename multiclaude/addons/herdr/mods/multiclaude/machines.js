// The machines with multiclaude on them: found, not written down. The list is Herdr's own, as it is
// now: a machine that is added, connects, drops out or is removed there does the same here. Each is
// asked whether multiclaude is installed, which version, and what that version can do. Only the
// person hides one (Setup). A machine without multiclaude is left out everywhere; one that can't be reached is only a
// small mark (offline()), never a text in a list. Decide by can(src, "word"), never by a version number.

import { machines as herdrMachines, shared, setShared } from "herdr";

/** This computer. Its key in job rows and shared state stays "win". */
export const LOCAL = { name: "win", local: true, label: "This PC" };
/** The document versions this mod reads (herdr.md); a machine that writes a newer one is said so in Setup. */
export const KNOWS = { activity: 1, inbox: 1, status: 1, jobs: 1 };

const KEY = "mc.machines";        // name → what was found, kept for the next start
// Names the person switched off in Setup, nobody else's. (The older "mc.machinesOff" also held machines
// that only weren't reachable when they were first seen; the two can't be told apart, so it isn't read.)
const HIDE = "mc.machinesHidden";
const AGAIN = 10 * 60000, RETRY = 3 * 60000;
const M = { found: null, owner: null, busy: new Map(), probe: null };

const found = () => (M.found ??= { ...(shared(KEY) ?? {}) });
const hidden = () => shared(HIDE) ?? [];
const names = () => {
  let list = [];
  try { list = herdrMachines() ?? []; } catch {}
  return list.filter((m) => m?.name).map((m) => ({ name: m.name, on: m.name, label: m.name, reach: m.layout }));
};

/** Every machine there is, with what was found: state "ready" | "none" | "offline" | "checking". */
export function allMachines() {
  return [{ ...LOCAL, reach: "ready" }, ...names()].map((m) => {
    const f = found()[m.name];
    // What Herdr says about the connection counts at once; what was found is asked again only now and then.
    const state = m.reach === "unavailable" ? "offline" : f?.state ?? "checking";
    return { ...m, off: hidden().includes(m.name), state, at: f?.at ?? 0, why: f?.why ?? null, plugin: f?.plugin ?? null };
  });
}
/** The machines to read and offer: multiclaude is there and answers. This PC first. */
export const sources = () => allMachines().filter((m) => m.state === "ready" && !m.off);
/** Machines that have multiclaude but can't be reached now. */
export const offline = () => allMachines().filter((m) => m.state === "offline" && m.plugin && !m.off);
export const source = (name) => allMachines().find((m) => m.name === name) ?? (name && name !== LOCAL.name ? { name, on: name, label: name, state: "checking", plugin: null } : { ...LOCAL });
export const labelOf = (name) => source(name).label;
export const can = (src, word) => Boolean((src?.plugin ?? source(src?.name ?? src).plugin)?.can?.includes(word));
/** A document newer than this mod knows, or files that are not as shipped: one sentence, or null. */
export function trouble(m) {
  const p = m?.plugin;
  if (!p) return null;
  const newer = Object.keys(KNOWS).filter((k) => (p.contracts?.[k] ?? 0) > KNOWS[k]);
  if (newer.length) return `multiclaude ${p.version} on this machine is newer than this window. Some details may not show here.`;
  if (["changed", "missing"].includes(p.files)) return `Some files of multiclaude ${p.version} are ${p.files === "missing" ? "missing" : "changed"}. Install it again to fix this.`;
  return null;
}
export function setHidden(name, off) {
  setShared(HIDE, off ? [...new Set([...hidden(), name])] : hidden().filter((n) => n !== name));
  if (!off) check(name);   // it was not asked while it was off
}

const same = (a, b) => JSON.stringify([a?.state, a?.why, a?.plugin]) === JSON.stringify([b?.state, b?.why, b?.plugin]);

/** Asks one machine now. `probe(src)` → { plugin } | { none: true }, from lib.js. */
export async function check(name) {
  if (Date.now() - (M.busy.get(name) ?? 0) < 30000 || !M.probe) return;   // a check whose view went away counts as over
  M.busy.set(name, Date.now());
  const was = found()[name];
  let now;
  try {
    const r = await M.probe(source(name));
    now = r.none ? { state: "none", why: r.why ?? null, plugin: null } : { state: "ready", why: null, plugin: r.plugin };
  } catch (e) {
    // What it had is kept: "offline" means "it has multiclaude, but can't be asked now".
    now = { state: "offline", why: String(e?.message ?? e).slice(0, 200), plugin: was?.plugin ?? null };
  }
  M.found = { ...found(), [name]: { ...now, at: Date.now() } };
  M.busy.delete(name);
  if (!same(was, now)) setShared(KEY, M.found);   // re-renders every view
}

function due(m, now = Date.now()) {
  const f = found()[m.name];
  if (!f) return true;
  if (m.reach === "ready" && f.state === "offline" && now - f.at > 15000) return true;   // it is back
  return now - f.at > (f.state === "ready" ? AGAIN : RETRY);
}
/** The machines that may be asked. One never seen before is asked as soon as Herdr is connected to it. */
const askable = () => names().filter((m) => !hidden().includes(m.name) && (found()[m.name] || m.reach === "ready"));
/** For a view's init: one view (of all copies) keeps the list current. */
export function machinesInit(view, cx, probe) {
  M.probe = probe;
  const tick = () => {
    if (M.owner && M.owner.view !== view && Date.now() - M.owner.beat < 12000) return;
    const first = M.owner?.view !== view;
    M.owner = { view, beat: Date.now() };
    // A machine switched off in Setup is not asked at all.
    for (const m of [{ ...LOCAL, reach: "ready" }, ...askable()]) if (first ? !found()[m.name] || due(m, Date.now() + AGAIN - 60000) : due(m)) check(m.name);
  };
  tick();
  cx.timer.every(4000, tick);
}
/** Tests: read what is found again from the shared state. */
export const forget = () => { M.found = null; M.owner = null; };
export const machinesClose = (view) => { if (M.owner?.view === view) M.owner = null; };
