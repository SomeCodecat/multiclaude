// node settings-tab.test.mjs — SettingsTab, HelpTab and Menu under test-stubs.mjs.
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import * as path from "node:path";
import { load, stubs, test, done, draw, text, walk, call, byId, live, click, makeCx, flush, found, T } from "./test-kit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUBS = pathToFileURL(path.join(HERE, "test-stubs.mjs")).href;

// Expose keys() and track closeOverlay() on the "herdr" module without modifying test-stubs.mjs.
globalThis.__mcTestKeys = () => [];
globalThis.__mcEvents = [];
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(s, c, n) {
  if (s === "herdr") return { url: "data:text/javascript," + encodeURIComponent(\`import * as S from ${JSON.stringify(STUBS)}; export * from ${JSON.stringify(STUBS)}; export const keys = () => globalThis.__mcTestKeys(); export const closeOverlay = (...a) => { globalThis.__mcEvents.push("closeOverlay"); return S.closeOverlay(...a); }; export const openOverlay = (o) => { globalThis.__mcEvents.push(["openOverlay", o?.props?.tab]); return S.openOverlay(o); };\`), shortCircuit: true };
  return n(s, c);
}`));

const { SettingsTab, HIDE_IDLE_OPTIONS, parseStatusLine } = await load("tab-settings.js");
const { HelpTab, keyRows } = await load("tab-help.js");
const { Menu, menuEntries } = await load("menu.js");
const { Window } = await load("window.js");
const { settingsOf, saveSettings } = await load("lib.js");
const M = await load("machines.js");

const ALLOWED_ICONS = new Set([
  "archive", "branch", "check", "chevron-down", "chevron-left", "chevron-right",
  "circle-check", "clock", "file-text", "files", "folder-plus", "folder",
  "git-branch", "git-compare", "layers", "minus", "monitor", "panel-bottom",
  "panel-left", "panel-right", "pin", "plus", "search", "server", "settings",
  "sidebar", "spinner", "square-pen", "square", "terminal", "x",
]);

function keyDown(el, key, cx = makeCx()) {
  const e = el?.__el ?? el;
  if (!e?.handlers?.on_key_down) throw new Error("no on_key_down handler");
  e.handlers.on_key_down[0]({ key, modifiers: {} }, cx);
  return cx;
}

function resetMachines() {
  stubs.setMachines([]);
  stubs.setShared("mc.machines", {});
  stubs.setShared("mc.machinesHidden", []);
  M.forget?.();
}

// ── SettingsTab ──
await test("SettingsTab: Jobs section shows all options at once, omits old show/tail, and saves changes", async () => {
  resetMachines();
  await found("win", { version: "3.0.0", can: ["cancel"] });
  await found("dev", { version: "2.22.5", can: [] });
  stubs.setShared("mc.settings", undefined);
  stubs.setExec(async () => ({ code: 0, stdout: "on\n", stderr: "" }));

  const cx = makeCx();
  const went = [];
  const win = { src: "win", setSrc() {}, go: (tab, p) => went.push([tab, p]), back() {} };
  const tab = new SettingsTab();
  tab.init(cx, {}, win);
  await flush();

  const el = tab.render(T, cx);
  const view = draw(el);
  const visible = text(view);

  assert.match(visible, /Show the right column when a job starts/);
  assert.match(visible, /Hide the right column when nothing is running/);
  assert.match(visible, /Hides after a job ends, but never while you point at it\./);
  assert.match(visible, /Show Claude’s subagents/);
  assert.match(visible, /Claude helpers that a chat starts for its own work\./);
  assert.match(visible, /Notify you when a job ends/);
  assert.doesNotMatch(visible, /Jobs listed|Live lines per running job|statusline\.off|\bwin\b/);
  assert.match(visible, /This PC/);
  assert.match(visible, /dev/);

  for (const opt of HIDE_IDLE_OPTIONS) {
    assert.ok(byId(view, `set-hideIdle-${opt.value}`), `chip for ${opt.label}`);
  }
  assert.ok(call(byId(view, "set-hideIdle-0"), "bg")?.includes("t.selected") || byId(view, "set-hideIdle-0").calls.some((c) => c[0] === "bg" && c[1] === "t.selected"));

  click(el, "set-hideIdle-120", cx);
  assert.equal(settingsOf().hideIdle, 120);
  click(el, "set-showOnStart", cx);
  assert.equal(settingsOf().showOnStart, false);
  click(el, "set-claude", cx);
  assert.equal(settingsOf().claude, false);
  click(el, "set-notify", cx);
  assert.equal(settingsOf().notify, false);

  click(tab.render(T, cx), "settings-machines-link", cx);
  assert.deepEqual(went, [["setup", {}]]);

  saveSettings({ showOnStart: true, hideIdle: 0, claude: true, notify: true });
  tab.close();
});

await test("SettingsTab: status line covers reading, ready, re-reading, failed retry, empty, and stale answers", async () => {
  resetMachines();
  const cx = makeCx();
  const tabEmpty = new SettingsTab();
  tabEmpty.init(cx, {}, { go() {} });
  assert.match(text(draw(tabEmpty.render(T, cx))), /No machines found/);
  tabEmpty.close();

  await found("win", { version: "3.0.0" });
  await found("dev", { version: "2.22.5" });

  let resolveWin, resolveDev;
  stubs.setExec((_cmd, args, opts) => {
    if (opts?.on === "dev") return new Promise((r) => { resolveDev = r; });
    return new Promise((r) => { resolveWin = r; });
  });

  const tab = new SettingsTab();
  tab.init(cx, {}, { go() {} });
  await flush();

  // State 1: initial reading shows "Reading…" and disables the toggles.
  let view = draw(tab.render(T, cx));
  assert.match(text(view), /Loading…/);
  assert.ok(byId(view, "statusline-win").calls.some((c) => c[0] === "opacity" && c[1] === 0.45));
  assert.equal(live(tab.render(T, cx), "statusline-win").handlers.on_click, undefined);

  // State 2: dev fails, win succeeds ("off").
  resolveWin({ code: 0, stdout: "off\n", stderr: "" });
  resolveDev({ code: 1, stdout: "", stderr: "Error: ssh connection closed" });
  await flush();

  view = draw(tab.render(T, cx));
  assert.doesNotMatch(text(view), /Loading…/);
  assert.match(text(view), /dev: ssh connection closed/);
  assert.ok(byId(view, "statusline-retry-dev"), "failed read shows Try Again");
  assert.equal(call(byId(view, "statusline-win"), "bg"), "t.border", "win is off");

  // Retry dev -> succeeds ("on").
  stubs.setExec(async () => ({ code: 0, stdout: "on\n", stderr: "" }));
  click(tab.render(T, cx), "statusline-retry-dev", cx);
  await flush();
  view = draw(tab.render(T, cx));
  assert.equal(byId(view, "statusline-retry-dev"), null, "error cleared after retry");
  assert.equal(call(byId(view, "statusline-dev"), "bg"), "t.accent", "dev is on");

  // Re-reading after first answer: keeps old figures, hides "Reading…", disables toggle.
  let resolveReread;
  stubs.setExec(() => new Promise((r) => { resolveReread = r; }));
  tab.readStatus(M.source("dev"), cx);
  await flush();
  view = draw(tab.render(T, cx));
  assert.doesNotMatch(text(view), /Loading…/);
  assert.equal(call(byId(view, "statusline-dev"), "bg"), "t.accent", "old figure stays while re-reading");
  assert.ok(byId(view, "statusline-dev").calls.some((c) => c[0] === "opacity" && c[1] === 0.45));

  // Stale answer: start a newer read for dev before resolving the old one.
  let resolveNewer;
  stubs.setExec(() => new Promise((r) => { resolveNewer = r; }));
  tab.readStatus(M.source("dev"), cx);
  await flush();
  resolveReread({ code: 0, stdout: "off\n", stderr: "" });
  await flush();
  assert.equal(tab.rows.dev.reading, true, "older read answer dropped");
  resolveNewer({ code: 0, stdout: "on\n", stderr: "" });
  await flush();
  assert.equal(tab.rows.dev.on, true);

  // Toggling status line uses press() -> actions.statusRows and re-reads (dev uses sh(), which test-stubs supports).
  stubs.CALLS.length = 0;
  stubs.TOASTS.length = 0;
  stubs.setExec(async (_cmd, args) => {
    if (args.some((a) => String(a).includes("usage-snapshot.mjs"))) return { code: 0, stdout: "ok\n", stderr: "" };
    return { code: 0, stdout: "off\n", stderr: "" };
  });
  click(tab.render(T, cx), "statusline-dev", cx);
  await flush();
  assert.ok(stubs.CALLS.some(([, args]) => args.some((a) => String(a).includes("usage-snapshot.mjs")) && args.includes("--wallet-rows") && args.includes("off")));
  assert.match(stubs.TOASTS.at(-1).title, /Status line limits are off/);
  assert.equal(tab.rows.dev.on, false);

  // Answers arriving after close() are dropped.
  let resolveAfterClose;
  stubs.setExec(() => new Promise((r) => { resolveAfterClose = r; }));
  tab.readStatus(M.source("dev"), cx);
  await flush();
  tab.close();
  resolveAfterClose({ code: 0, stdout: "on\n", stderr: "" });
  await flush();
  assert.equal(tab.rows.dev.on, false, "answer after close() dropped");

  assert.equal(parseStatusLine({ code: 0, stdout: "on\n", stderr: "" }), true);
  assert.equal(parseStatusLine({ code: 0, stdout: "off\n", stderr: "" }), false);
  assert.throws(() => parseStatusLine({ code: 1, stdout: "", stderr: "boom" }));
  tab.close();
});

// ── HelpTab ──
await test("HelpTab: plain-word sections, all tabs, and live shortcuts from keys()", () => {
  globalThis.__mcTestKeys = () => [
    { section: "Mods", keys: "ctrl-shift-m", action: "mod.open:multiclaude" },
    { section: "Layout", keys: "ctrl-shift-d", action: "layout.toggle:multiclaude" },
    { section: "Mods", keys: "ctrl-alt-shift-left", action: "multiclaude.back" },
    { section: "Mods", keys: "ctrl-alt-shift-right", action: "multiclaude.forward" },
  ];

  const rows = keyRows(globalThis.__mcTestKeys());
  assert.deepEqual(rows.map((r) => r.keys), ["ctrl-shift-m", "ctrl-shift-d", "ctrl-alt-shift-left", "ctrl-alt-shift-right", "o", "r"]);

  const help = new HelpTab();
  help.init(makeCx(), {}, {});
  const view = draw(help.render(T));
  const out = text(view);

  for (const heading of ["About multiclaude", "Right Column", "Chats", "Tabs", "Job Changes", "Limits & Accounts", "Keys"]) {
    assert.match(out, new RegExp(heading));
  }
  for (const tabLabel of ["Jobs", "Limits", "Models", "Results", "Setup", "Settings", "Help"]) {
    assert.match(out, new RegExp(`\\b${tabLabel}\\b`));
  }
  assert.match(out, /ctrl-shift-m/);
  assert.match(out, /ctrl-shift-d/);
  assert.match(out, /ctrl-alt-shift-left/);
  assert.match(out, /ctrl-alt-shift-right/);
  assert.doesNotMatch(out, /statusline\.off|mod\.open:|layout\.toggle:|multiclaude\.back|gem-med|2\.22|3\.0|~\/\.cache|dispatch\.mjs/);

  // Missing bindings fall back to "No shortcut".
  globalThis.__mcTestKeys = () => [];
  assert.match(text(draw(help.render(T))), /No shortcut/);
});

// ── Menu ──
await test("Menu: entries, allowed icons, content height, disabled hand-over, keys and openWindow", async () => {
  resetMachines();
  await found("win", { version: "3.0.0" });
  stubs.setFocused(null);
  stubs.OVERLAYS.length = 0;
  stubs.RUNS.length = 0;
  stubs.CALLS.length = 0;

  const cx = makeCx();
  const menu = new Menu();
  menu.init(cx);

  let el = menu.render();
  let view = draw(el);
  assert.equal(call(view, "w"), 560);
  assert.ok(call(byId(view, "mc-items"), "h") > 0, "popup list has explicit content height");

  for (const n of walk(view)) {
    if (n.tag === "svg") {
      const m = /^mods\/workspace-chrome\/(.+)\.svg$/.exec(n.args?.[0] ?? "");
      assert.ok(m && ALLOWED_ICONS.has(m[1]), `allowed icon: ${n.args?.[0]}`);
    }
  }

  const out = text(view);
  for (const label of ["Jobs", "Limits", "Models", "Results", "Setup", "Settings", "Let This Chat Hand Over Work", "Open Project", "Toggle Right Column"]) {
    assert.match(out, new RegExp(label));
  }
  assert.ok(byId(view, "menu-divider"));
  assert.ok(byId(view, "menu-help"));
  assert.match(out, /Select a chat first/);
  assert.ok(byId(view, "menu-orchestrate").calls.some((c) => c[0] === "opacity" && c[1] === 0.45));
  assert.equal(live(el, "menu-orchestrate").handlers.on_click, undefined, "disabled when No chat focused");

  // Pressing "o" while disabled does nothing.
  keyDown(el, "o", cx);
  assert.equal(stubs.CALLS.length, 0);

  // Opening a tab via letter closes menu first, then opens the window.
  globalThis.__mcEvents.length = 0;
  keyDown(el, "w", cx);
  assert.deepEqual(globalThis.__mcEvents, ["closeOverlay", ["openOverlay", "wallets"]]);
  const w = new Window();
  w.init(cx, stubs.OVERLAYS.at(-1).props);
  await flush();
  assert.equal(w.at, "wallets");

  click(el, "menu-help", cx);
  cx.tick(); await flush();
  assert.equal(w.at, "help");
  w.close(cx);
  await flush();

  click(el, "menu-projects", cx);
  assert.deepEqual(stubs.RUNS.at(-1), ["mod.open", { name: "mc-projects" }]);

  click(el, "menu-column", cx);
  assert.deepEqual(stubs.RUNS.at(-1), ["layout.toggle", { id: "multiclaude" }]);

  // Arrow keys and Enter navigate items.
  const entries = menuEntries(null).filter((e) => !e.divider);
  assert.equal(menu.at, 0);
  keyDown(menu.render(), "down", cx);
  assert.equal(menu.at, 1);
  keyDown(menu.render(), "up", cx);
  assert.equal(menu.at, 0);
  keyDown(menu.render(), "up", cx);
  assert.equal(menu.at, entries.length - 1);
  keyDown(menu.render(), "enter", cx);
  assert.deepEqual(stubs.RUNS.at(-1), ["layout.toggle", { id: "multiclaude" }]);

  // Escape closes the menu.
  globalThis.__mcEvents.length = 0;
  keyDown(el, "escape", cx);
  assert.deepEqual(globalThis.__mcEvents, ["closeOverlay"]);

  // With a focused agent, "o" is enabled and sends orchestration via press().
  stubs.setAgents([{ address: "t1", app: "claude-code" }, { address: "t2", app: null }]);
  stubs.setFocused({ agent: "t1", terminal: "t2" });
  assert.equal(live(menu.render(), "menu-orchestrate").handlers.on_click, undefined, "a shell is no chat: the command would be typed into it");
  stubs.setFocused({ agent: null, terminal: "t1" });
  stubs.setExec(async () => ({ code: 0, stdout: "", stderr: "" }));
  stubs.TOASTS.length = 0;
  el = menu.render();
  view = draw(el);
  assert.match(text(view), /Claude can then give tasks to other models/);
  assert.ok(live(el, "menu-orchestrate").handlers.on_click);
  click(el, "menu-orchestrate", cx);
  await flush();
  assert.deepEqual(stubs.CALLS.at(-1).slice(0, 2), ["hc", ["send", "t1", "/multiclaude:orchestrate"]]);
  assert.equal(stubs.TOASTS.at(-1).title, "Ready to hand over work");
});

done();
