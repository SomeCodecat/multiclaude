// What the view tests share: the stand-ins for herdr / gpui, a runner, and ways to read a drawn view.
//   import { load, stubs, test, done, draw, text, walk, find, click, makeCx, flush } from "./test-kit.mjs";
//   const { JobsTab } = await load("tab-jobs.js");
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import * as path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The mod's own folder. */
export const MOD = pathToFileURL(path.join(HERE, "..", "..", "addons", "herdr", "mods", "multiclaude") + path.sep);
const url = (f) => (f.startsWith("test-") ? pathToFileURL(path.join(HERE, f)) : new URL(f, MOD)).href;
register("data:text/javascript," + encodeURIComponent(`export async function resolve(s, c, n) {
  if (s === "herdr" || s === "gpui-kit" || s === "gpui-base") return { url: ${JSON.stringify(url("test-stubs.mjs"))}, shortCircuit: true };
  if (s === "fs/promises") return n("node:fs/promises", c); return n(s, c); }`));
if (typeof globalThis.localStorage?.getItem !== "function") { const m = new Map(); Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } }); }

export const stubs = await import(url("test-stubs.mjs"));
/** What the app does with the cx of a render, a click or a key: it is dead once that call has returned.
 * Only the cx that spawn(), a timer or init() hands over may be used after an await. */
export function oneCall(cx, f) {
  let over = false;
  const live = new Proxy(cx, { get(o, k) { if (over) throw new Error("cx is no longer valid: it was captured during an earlier call and used later"); return o[k]; } });
  try { return f(live); } finally { over = true; }
}
const isCx = (x) => Boolean(x && typeof x === "object" && typeof x.spawn === "function" && x.timer);
/** A module; its views get such a cx in render() and keys(). */
export async function load(f) {
  const m = await import(url(f));
  for (const c of Object.values(m)) for (const name of ["render", "keys"]) {
    const own = typeof c === "function" && c.prototype && Object.getOwnPropertyDescriptor(c.prototype, name)?.value;
    if (!own || own.oneCall) continue;
    c.prototype[name] = function (...a) { const i = a.findLastIndex(isCx); return i < 0 ? own.apply(this, a) : oneCall(a[i], (cx) => own.apply(this, a.with(i, cx))); };
    c.prototype[name].oneCall = true;
  }
  return m;
}
/** The theme the views get: every colour is its own name, "t.blocked". */
export const T = stubs.theme();

let failed = 0;
export async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.stack ?? e).split("\n").slice(0, 14).join("\n     ")}`); }
}
export const done = () => process.exit(failed ? 1 : 0);

/** A context: spawn() runs at once (await flush() for its end); timers are kept in cx.timers, tick(cx) fires them. */
export function makeCx() {
  const cx = { notified: 0, timers: [], notify() { cx.notified++; }, stop_propagation() {}, focus_handle: () => ({ focus() {} }), pending: [],
    spawn(f, opts) { (cx.owners ??= []).push(opts?.owner); const p = Promise.resolve().then(() => f(cx)); cx.pending.push(p); p.catch((e) => { cx.error = e; }); return p; },
    timer: { every: (ms, f) => cx.timers.push({ ms, f, every: true }), after: (ms, f) => cx.timers.push({ ms, f }) },
    /** One round of the repeating timers. */
    tick() { for (const x of cx.timers) if (x.every) x.f(cx); } };
  return cx;
}
export const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
export const tick = (cx, max = Infinity) => { const now = cx.timers.filter((x) => x.ms <= max); cx.timers = cx.timers.filter((x) => x.every || !now.includes(x)); for (const x of now) x.f(cx); };
/** What puts multiclaude on machines for a test: found("win", { can: [...] }), found("dev"). */
export async function found(name, plugin = {}, state = "ready") {
  const M = await load("machines.js");
  if (name !== "win") stubs.setMachines([...stubs.machines().filter((m) => m.name !== name), { name, layout: "ready" }]);
  stubs.setShared("mc.machines", { ...(stubs.shared("mc.machines") ?? {}), [name]: { state, at: Date.now(), why: null, plugin: { version: "3.0.0", contracts: null, files: "ok", can: [], ...plugin } } });
  M.forget?.();
}

export const draw = (el) => stubs.tree(el);
export const walk = function* (n) { if (n && typeof n === "object") { yield n; for (const k of n.kids ?? []) yield* walk(k); } };
/** All text of a drawn view, in order. */
// Units hang on their number by a no-break space; the tests read and write it as an ordinary one.
export const plain = (v) => (typeof v === "string" ? v.replace(/\u00a0/g, " ") : v);
export const text = (n) => (n == null ? "" : typeof n !== "object" ? plain(String(n)) : (n.kids ?? []).map(text).filter(Boolean).join(" "));
export const call = (n, name) => plain(n.calls?.find((c) => c[0] === name)?.[1]);
export const byId = (n, id) => { for (const x of walk(n)) if (call(x, "id") === id) return x; return null; };
/** The live element with this id (its handlers can be called): click(view.render(T, cx), "my-id", cx). */
export function live(el, id) {
  const e = el?.__el ?? el;
  if (!e || typeof e !== "object" || !e.kids) return null;
  if (e.calls.some((c) => c[0] === "id" && c[1] === id)) return e;
  for (const k of e.kids) { const hit = live(k, id); if (hit) return hit; }
  return null;
}
// A person's clicks lie apart; two within a moment are a double click (actions.js).
const realNow = Date.now;
let ahead = 0;
/** Lets time pass. */
export const pass = (ms) => { ahead += ms; };
Date.now = () => realNow() + ahead;
export function click(el, id, cx = makeCx(), event = {}) {
  ahead += 400;
  const e = live(el, id);
  if (!e) throw new Error(`no element "${id}"`);
  if (!e.handlers.on_click) throw new Error(`"${id}" can't be clicked`);
  oneCall(cx, (cx) => e.handlers.on_click[0]({ modifiers: {}, ...event }, cx));
  return cx;
}
