// Stand-ins for "herdr", "gpui-kit" and "gpui-base" so views.test.mjs can run the views under node.
// An element records every builder call and child; `.when(c, f)` applies f only when c holds, as
// GPUI does, so the record is what the view would draw.

export class El {
  constructor(tag, args) { this.tag = tag; this.args = args; this.calls = []; this.kids = []; this.handlers = {}; }
}
function el(tag, ...args) {
  const target = new El(tag, args.map(plain));
  const proxy = new Proxy(target, {
    get(t, prop) {
      if (typeof prop === "symbol" || prop === "then" || prop === "toJSON") return undefined;
      if (prop === "__el") return t;
      if (prop === "when") return (c, f) => (c ? f(proxy) : proxy);
      if (prop === "child") return (x) => { t.kids.push(x); return proxy; };
      if (prop === "children") return (xs) => { t.kids.push(...xs); return proxy; };
      return (...a) => {
        t.calls.push([prop, ...a.map(plain)]);
        if (a.some((v) => typeof v === "function")) t.handlers[prop] = a;
        return proxy;
      };
    },
  });
  return proxy;
}
const plain = (a) => (typeof a === "function" ? "ƒ" : a?.__el ? a.__el : a && typeof a === "object" && !Array.isArray(a) && !(a instanceof El) ? "{…}" : a);

/** The record as plain JSON: { tag, args, calls, kids }. */
export function tree(x) {
  const e = x?.__el ?? x;
  if (!(e instanceof El)) return x;
  return { tag: e.tag, args: e.args, calls: e.calls, kids: e.kids.map(tree) };
}

// ── gpui-kit / gpui-base ──
export const div = () => el("div");
export const svg = (p) => el("svg", p);
export const image = (p) => el("image", p);
export const v_flex = () => el("v_flex");
export const h_flex = () => el("h_flex");
export class View {}
/** A text field a test can fill: field.set_value("x") fires its "change" handlers; field.fire("submit", e, cx). */
export const InputState = { new: (o = {}) => { let v = o.value ?? ""; const h = {}; return { options: o, value: () => v, set_value(x) { v = String(x ?? ""); this.fire("change", {}); }, focus() {}, on(n, f) { (h[n] ??= []).push(f); },
  fire(n, e = {}, cx = { notify() {}, timer: { after() {}, every() {} }, spawn() {} }) { for (const f of h[n] ?? []) f(e, cx); } }; } };
export const TextareaState = InputState;
export const Input = { new: () => el("Input") };
export const Textarea = Input;
export const TextView = { new: () => el("TextView") };

// ── herdr ──
export const theme = () => new Proxy({}, { get: (_t, k) => (typeof k === "string" ? `t.${k}` : undefined) });
let LAYOUT = null;
export const layout = () => LAYOUT;
export const setLayout = (l) => { LAYOUT = l; };
/** Every run() a view made, as [name, args]. */
export const RUNS = [];
export const run = (name, args) => { RUNS.push([name, args]); };
export const notify = (n) => { TOASTS.push(n); return "n"; };
const SHARED = {};
export const shared = (k) => SHARED[k];
export const setShared = (k, v) => { SHARED[k] = v; };
export const nextCommand = () => new Promise(() => {});
export const exec = async (cmd, args = [], options = {}) => { CALLS.push([cmd, args, options]); return EXEC ? await EXEC(cmd, args, options) : { code: 1, stdout: "", stderr: "stub" }; };
export const hc = (args) => exec("hc", args);
export const spaces = () => [];
let AGENTS = [];
export const agents = () => AGENTS;
export const setAgents = (a) => { AGENTS = a; };
let TERMINALS = [];
export const terminals = () => TERMINALS;
export const setTerminals = (t) => { TERMINALS = t; };
export const panes = () => [];
/** The last order a view gave agent.next / agent.prev. */
export const ORDER = [];
export const setAgentOrder = (list) => { ORDER.splice(0, ORDER.length, ...list); };
let FOCUSED = null;
export const focused = () => FOCUSED;
export const setFocused = (f) => { FOCUSED = f; };
export const appHome = () => "/stub-home";
export const home = () => "/stub-home";
export const readTextFile = async () => null;
export const watchFolder = () => new Promise(() => {});
export const props = () => ({});
/** Every openOverlay() a view made. */
export const OVERLAYS = [];
export const openOverlay = (o) => { OVERLAYS.push(o); };
export const closeOverlay = () => {};
let MACHINES = [];
export const machines = () => MACHINES;
export const setMachines = (m) => { MACHINES = m; };
/** The next answers of exec() / hc() when a test sets them: (command, args, options) → result. */
let EXEC = null;
export const setExec = (f) => { EXEC = f; };
/** Every exec() / hc() a view made. */
export const CALLS = [];
/** Every notify(). */
export const TOASTS = [];
