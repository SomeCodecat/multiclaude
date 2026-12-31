// node base.test.mjs — what every view stands on: finding machines, plain words, presses, one window, one fold button.
import assert from "node:assert/strict";
import { pass, load, stubs, test, done, draw, text, click, live, makeCx, flush, tick, found, byId, call, T } from "./test-kit.mjs";
const M = await load("machines.js"), W = await load("words.js"), A = await load("actions.js"), N = await load("nav.js"), C = await load("column.js"), { Window, TABS } = await load("window.js"), { button } = await load("ui.js");

await test("machines: found by asking, none without multiclaude, one that has it but is away is only offline()", async () => {
  stubs.setMachines([{ name: "a", layout: "ready" }, { name: "b", layout: "ready" }, { name: "c", layout: "unavailable" }]);
  stubs.setShared("mc.machines", { c: { state: "ready", at: 1, plugin: { version: "2.22.5", can: [] } } }); M.forget();
  const cx = makeCx();
  M.machinesInit({}, cx, async (src) => { if (src.name === "b") return { none: true }; if (src.name === "c") throw new Error("ssh: no such host"); return { plugin: { version: "3.0.0", can: ["cancel"] } }; });
  await flush();
  assert.deepEqual(M.sources().map((s) => s.name), ["win", "a"]);
  assert.deepEqual(M.offline().map((s) => s.name), ["c"]);
  assert.equal(M.source("a").on, "a"); assert.ok(M.can(M.source("a"), "cancel")); assert.ok(!M.can(M.source("c"), "cancel"));
  M.setHidden("a", true); assert.deepEqual(M.sources().map((s) => s.name), ["win"]); M.setHidden("a", false);
});
await test("machines: only one copy asks; a second view stays quiet", async () => {
  M.forget(); stubs.setShared("mc.machines", {}); stubs.setMachines([]); let n = 0;
  const probe = async () => { n++; return { none: true }; };
  M.machinesInit({}, makeCx(), probe); M.machinesInit({}, makeCx(), probe); await flush(); assert.equal(n, 1);
});
await test("machines: one that is switched off is never asked, and is asked again when it is switched on", async () => {
  M.forget(); stubs.setShared("mc.machines", {}); stubs.setShared("mc.machinesHidden", ["prod"]); stubs.setMachines([{ name: "dev", layout: "ready" }, { name: "prod", layout: "ready" }]); const asked = [];
  M.machinesInit({}, makeCx(), async (s) => { asked.push(s.name); return { none: true }; }); await flush(); assert.deepEqual(asked.sort(), ["dev", "win"]);
  M.setHidden("prod", false); await flush(); assert.ok(asked.includes("prod"));
  stubs.setShared("mc.machinesHidden", []); stubs.setMachines([]);
});
await test("machines: the list is Herdr's: one it can't reach yet is asked when it connects, one that drops out or is removed goes at once", async () => {
  M.forget(); stubs.setShared("mc.machines", {}); stubs.setShared("mc.machinesHidden", undefined); const asked = [], cx = makeCx(), view = {}, shown = () => M.sources().map((s) => s.name);
  stubs.setMachines([]);
  M.machinesInit(view, cx, async (s) => { asked.push(s.name); return { plugin: { version: "3.0.0", can: [] } }; }); await flush();
  stubs.setMachines([{ name: "dev", layout: "loading" }, { name: "prod", layout: "loading" }]); cx.tick(); await flush(); assert.deepEqual(asked, ["win"]);
  stubs.setMachines([{ name: "dev", layout: "ready" }, { name: "prod", layout: "unavailable" }]); cx.tick(); await flush(); assert.deepEqual(asked, ["win", "dev"]); assert.deepEqual(shown(), ["win", "dev"]);
  assert.equal(M.source("prod").off, false, "not reachable is not hidden"); assert.equal(M.source("prod").state, "offline");
  stubs.setMachines([{ name: "dev", layout: "ready" }, { name: "prod", layout: "ready" }]); cx.tick(); await flush(); assert.deepEqual(shown(), ["win", "dev", "prod"], "there as soon as it is connected");
  stubs.setMachines([{ name: "dev", layout: "unavailable" }, { name: "prod", layout: "ready" }]); assert.deepEqual(shown(), ["win", "prod"], "gone without waiting for the next check"); assert.deepEqual(M.offline().map((s) => s.name), ["dev"]);
  stubs.setMachines([{ name: "dev", layout: "ready" }, { name: "new", layout: "ready" }]); cx.tick(); await flush(); assert.deepEqual(shown(), ["win", "dev", "new"], "back, one added, one removed in Herdr");
  stubs.setMachines([]);
});
await test("machines: one the old list had switched off is shown, and still is after it has answered; a person's choice stays", async () => {
  M.forget(); stubs.setShared("mc.machines", {}); stubs.setShared("mc.machinesHidden", undefined); stubs.setShared("mc.machinesOff", ["away"]); const cx = makeCx(), shown = () => M.sources().map((s) => s.name);
  stubs.setMachines([{ name: "away", layout: "ready" }, { name: "mine", layout: "ready" }]);
  M.machinesInit({}, cx, async () => ({ plugin: { version: "3.0.0", can: [] } })); await flush(); cx.tick(); await flush();
  assert.deepEqual(shown(), ["win", "away", "mine"]);
  M.setHidden("mine", true); cx.tick(); await flush(); assert.deepEqual(shown(), ["win", "away"]);
  M.setHidden("mine", false); assert.deepEqual(shown(), ["win", "away", "mine"]);
  stubs.setShared("mc.machinesOff", undefined); stubs.setShared("mc.machinesHidden", undefined); stubs.setMachines([]);
});
await test("machines: a newer document version or changed files are said, an unknown state is not", () => {
  assert.match(M.trouble({ plugin: { version: "4.0.0", contracts: { status: 2 } } }), /newer/);
  assert.match(M.trouble({ plugin: { version: "3.0.0", files: "changed" } }), /changed/);
  for (const files of ["ok", "development", "unknown", null]) assert.equal(M.trouble({ plugin: { version: "3.0.0", files, contracts: { status: 1 } } }), null);
});
await test("words: names, steps and ends as a person says them", () => {
  assert.equal(W.modelName("gemini-4-hydrogen-high"), "Gemini 4 Hydrogen"); assert.equal(W.modelName("claude-sonnet-5-6"), "Claude Sonnet 5.6"); assert.equal(W.modelName("gpt-6.3-astra"), "GPT-6.3 Astra");
  assert.equal(W.effortOf({ model: "gemini-4-neon-low" }), "low"); assert.equal(W.effortOf({ model: "gpt-6.3-astra", effort: "high" }), "high");
  assert.equal(W.stepWords("[+3s] ⚙ read_file"), "Reading files"); assert.equal(W.stepWords("⚙ run_command npm test"), "Running: npm test");
  assert.deepEqual([[45, 900], [370, 900], [370, null], [3900, 5400], [370, 10800]].map((a) => W.runTime(...a)), ["45s / 15\u00a0min", "6 / 15\u00a0min", "6\u00a0min", "65 / 90\u00a0min", "6\u00a0min / 3\u00a0h 0\u00a0min"]);
  assert.deepEqual([W.nearLimit(700, 900), W.nearLimit(720, 900), W.nearLimit(9999, null)], [false, true, false]);
  for (const [line, say] of [["⚙ file_system.read_file Reading a.mjs", "Reading files"], ["⚙ search_tool_functions Searching for relevant tools", "Searching for relevant tools"], ["⚙ agents.spawn", "Waiting for a subagent"], ["⚙ some_new_tool", "Working"], ["💬 dispatch.mjs fully read, now the rest", "dispatch.mjs fully read, now the rest"]]) assert.equal(W.stepWords(line), say);
  const end = (status, st, more) => W.outcome({ delegate: "codex", status, proof: st ? `[dispatch codex model=x status=${st} tokens=1]` : "", ...more });
  assert.equal(end("done", "SUCCESS", { result: "All tests pass." }).say, "All tests pass."); assert.equal(end("failed", "QUOTA").state, "refused"); assert.match(end("failed", "QUOTA").say, /limit was full/);
  assert.equal(end("cancelled", "CANCELLED").state, "stopped"); assert.equal(end("failed", null, { lost: true }).state, "lost"); assert.equal(end("failed", "QUOTA", { movedTo: "j2" }).tone, "quiet");
  assert.equal(W.within(Date.now() + 30 * 60000), "in 30\u00a0min"); assert.equal(W.within(1), ""); assert.equal(W.since(3 * 3600e3), "3\u00a0h ago");
});
await test("who did it: provider · model · effort, the same for every spelling in the records", () => {
  const is = (j, text) => assert.equal(W.who(j).text, text);
  is({ delegate: "agy", model: "gemini-4-neon-high" }, "Antigravity · Gemini 4 Neon · high");                         // effort only in the id
  is({ delegate: "agy", model: "gemini-4-neon-high", effort: "high" }, "Antigravity · Gemini 4 Neon · high");         // … and again as a field
  is({ provider: "agy", model: "Gemini Neon (High)" }, "Antigravity · Gemini Neon · high");                           // a catalog name
  is({ delegate: "agy", model: "claude-opus-5-5-high" }, "Antigravity · Claude Opus 5.5 · high");
  is({ delegate: "codex", model: "gpt-6.3-astra", effort: "xhigh" }, "Codex · GPT-6.3 Astra · xhigh");
  is({ delegate: "codex", model: "gpt-6-luna", effort: "medium" }, "Codex · GPT-6 Luna · medium");
  is({ delegate: "vibe", model: "mistral-5-0-flash", effort: "high" }, "Vibe · Mistral Flash 5 · high");
  is({ delegate: "vibe", model: "mistral-flash-5" }, "Vibe · Mistral Flash 5");   // as the rating table has it
  is({ delegate: "vibe", model: "mistral-large-4-0", effort: "medium" }, "Vibe · Mistral Large 4 · medium");
  is({ delegate: "vibe", model: "mistral-medium-latest", effort: "off" }, "Vibe · Mistral Medium · off");
  is({ delegate: "vibe", model: "zai-glm-5-3-flash", effort: "high" }, "Vibe · GLM 5.3 Flash · high");
  is({ delegate: "vibe", model: "deepseek-v4-1-flash-1017", effort: "high" }, "Vibe · DeepSeek V4.1 Flash · high");
  is({ delegate: "claude", model: "claude-opus-5-6[1m]" }, "Claude · Opus 5.6");
  is({ delegate: "claude", model: "claude-haiku-4-5-20251001" }, "Claude · Haiku 4.5");
  is({ delegate: "claude", model: "opus" }, "Claude · Opus");
  for (const model of ["claude", "", null, undefined, "<synthetic>"]) is({ delegate: "claude", model }, "Claude");     // never "claude claude"
  for (const model of ["(default band)", null]) is({ delegate: "codex", model }, "Codex");
  is({ delegate: "pi", model: "local/some-model-low" }, "pi · Some Model · low");
});
await test("words: needs a look only while it is new, bad, not seen and nothing took over", () => {
  const now = Date.now(), j = { src: "win", id: "x", delegate: "agy", status: "failed", proof: "status=TIMEOUT", startedAt: now, endedAt: now };
  assert.ok(W.needsLook(j, [], now)); assert.ok(!W.needsLook(j, ["win:x"], now)); assert.ok(!W.needsLook({ ...j, movedTo: "y" }, [], now)); assert.ok(!W.needsLook({ ...j, endedAt: now - 3 * 86400000 }, [], now)); assert.ok(!W.needsLook({ ...j, status: "cancelled", proof: "" }, [], now));
});
await test("a press: busy blocks a second one, a question comes first, a failure is said", async () => {
  const cx = makeCx(); let runs = 0, end; const spec = { key: "k1", title: "Refresh", run: () => { runs++; return new Promise((r) => { end = r; }); } };
  A.press(cx, spec); await flush(); A.press(cx, spec); await flush(); assert.equal(runs, 1); assert.ok(A.isBusy("k1"));
  end({ ok: true, text: "fine" }); await flush(); assert.equal(A.phaseOf("k1").phase, "ok"); assert.equal(stubs.TOASTS.at(-1).body, "fine");
  const ask = { key: "k2", confirm: "Really?", title: "Delete", run: async () => { runs++; throw new Error("no such job"); } };
  A.press(cx, ask); await flush(); assert.equal(runs, 1); assert.equal(A.phaseOf("k2").phase, "armed"); assert.match(text(draw(A.actionButton(T, { ...ask, label: "Delete" }))), /Really\?/);
  pass(400); A.press(cx, ask); await flush(); assert.equal(runs, 2); assert.equal(stubs.TOASTS.at(-1).title, "Couldn’t delete"); assert.equal(stubs.TOASTS.at(-1).body, "no such job");
  A.press(cx, { ...ask, key: "k3" }); tick(cx, 4000); assert.equal(A.phaseOf("k3"), null, "the question goes by itself");
});
await test("a press goes on when its view is closed, and its button is free again afterwards", async () => {
  const owners = []; let finish, ran = false;
  const cx = { notify() {}, timer: { after() {} }, spawn: (f, o) => { owners.push(o?.owner === null ? "none" : "view"); if (o?.owner === null) return f(cx); } };   // the view's own tasks never run: it is gone
  A.press(cx, { key: "closed", run: () => new Promise((r) => { finish = () => { ran = true; r({ ok: true, text: "done" }); }; }) });
  assert.equal(A.isBusy("closed"), true); finish(); await new Promise((r) => setTimeout(r, 5));
  assert.equal(ran, true); assert.equal(A.isBusy("closed"), false); assert.deepEqual(owners, ["none", "view"]);
  const real = Date.now; Date.now = () => real() + 60000; try { assert.equal(A.phaseOf("closed"), null); } finally { Date.now = real; }
});
await test("one window: asking again turns it, never a second one on top", async () => {
  const cx = makeCx(), before = stubs.OVERLAYS.length;
  N.openWindow("wallets"); N.openWindow("models"); assert.equal(stubs.OVERLAYS.length, before + 1);
  const w = new Window(); w.init(cx, stubs.OVERLAYS.at(-1).props); cx.tick(); await flush(); assert.equal(w.at, "models", "what was asked while it opened");
  N.openWindow("setup"); assert.equal(w.at, "models", "never turned inside the asker's call"); cx.tick(); await flush(); assert.equal(w.at, "setup"); assert.equal(stubs.OVERLAYS.length, before + 1);
  for (const [id, label] of TABS) { w.go(id, {}, cx); assert.ok(byId(draw(w.render(cx)), `tab-${id}`), label); }
  click(w.render(cx), "tab-wallets", cx); assert.equal(w.at, "wallets"); w.go("job", { job: {} }, cx); w.back(cx); assert.equal(w.at, "wallets");
  w.close(cx); await flush(); N.openWindow("jobs"); assert.equal(stubs.OVERLAYS.length, before + 2, "closed: opens again");
});
await test("the fold button is the same and stands at the same place, folded or not", () => {
  const at = (px) => { stubs.setLayout({ id: "root", children: [{ id: "multiclaude", size: { px } }] }); const d = draw(C.columnHead(T, px > 200 ? ["title"] : [])); return { row: [call(d, "h"), call(d, "pr"), call(d, "items_center")], b: byId(d, "mc-column-fold") }; };
  const open = at(346), folded = at(44);
  assert.deepEqual(open.row, folded.row); const plain = (b) => b.calls.filter((c) => c[0] !== "tooltip"); assert.deepEqual(plain(open.b), plain(folded.b)); assert.deepEqual(open.b.kids, folded.b.kids);
  stubs.RUNS.length = 0; click(C.columnHead(T), "mc-column-fold"); assert.deepEqual(stubs.RUNS.at(-1), ["layout.resize", { id: "multiclaude", px: 300 }]);
});
await test("nothing the app does not have: no setTimeout, no Buffer or process outside the scripts for Node", async () => {
  const fs = await import("node:fs"), dir = new URL("../../addons/herdr/mods/multiclaude/", import.meta.url);
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".js"))) {
    const code = fs.readFileSync(new URL(f, dir), "utf8").replace(/String\.raw`[^`]*`|`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, '""').replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal(/\b(?:setTimeout|setInterval|clearTimeout|queueMicrotask|structuredClone|Buffer|process|require|fetch)\s*[.(]/.exec(code)?.[0], undefined, f);
  }
});
await test("stop and more time wait on the action's own clock", async () => {
  const { actions } = await load("actions.js"), lib = await load("lib.js"), waits = [];
  const cx = { timer: { after: (ms, f, o) => { waits.push([ms, o?.owner]); f(); } } };
  let n = 0;
  stubs.setExec(() => ({ code: 0, stdout: JSON.stringify({ meta: { id: "a", status: "running", timeout: n++ ? 480 : 180 }, log: [], md: "" }), stderr: "" }));
  const r = await actions.moreTime({ src: lib.LOCAL.name, id: "a", label: "A" }, cx);
  assert.deepEqual(waits[0], [1000, null]); assert.ok(r.ok !== undefined);
});

await test("no view writes files itself: the app refuses it (only programs it starts may)", async () => {
  const fs = await import("node:fs"), dir = new URL("../../addons/herdr/mods/multiclaude/", import.meta.url);
  for (const f of fs.readdirSync(dir).filter((f) => /\.js$/.test(f)))
    assert.doesNotMatch(fs.readFileSync(new URL(f, dir), "utf8"), /(?<![\w.])fs\.(writeFile|appendFile|rm|unlink|rename|copyFile)\(/, f);
});
await test("work outlasts the view it was started from: a view that stays does it, and work that was cut off leaves no busy button", async () => {
  const work = await load("work.js"), { press, phaseOf } = await load("actions.js"); work.forgetWork();
  const column = {}, chats = {}, menu = {}, ccx = makeCx(), hcx = makeCx(), mcx = makeCx();
  work.workInit(column, ccx, 1); work.workInit(menu, mcx, null); assert.equal(mcx.timers.length, 0, "a view that closes does nobody's work");
  ccx.tick(); let finish, by; const run = (cx) => { by = cx; return new Promise((r) => { finish = r; }); };
  press(mcx, { key: "w1", title: "W", run }); assert.equal(phaseOf("w1").phase, "busy"); assert.equal(by, undefined, "not in the menu's own context");
  ccx.tick(); await flush(); assert.equal(by, ccx); work.workClose(menu); assert.equal(phaseOf("w1").phase, "busy", "closing the menu changes nothing");
  finish({ ok: true, text: "done" }); await flush(); assert.equal(phaseOf("w1").phase, "ok");
  // the view that stays longest takes over
  work.workInit(chats, hcx, 0); hcx.tick(); ccx.tick(); press(mcx, { key: "w2", run }); ccx.tick(); hcx.tick(); await flush(); assert.equal(by, hcx);
  work.workClose(chats); assert.equal(phaseOf("w2"), null, "its host closed: the button can be pressed again");
  // no column at all: the asking view does it, and its close frees the button
  work.forgetWork(); press(mcx, { key: "w3", run }); await flush(); assert.equal(by, mcx); assert.equal(phaseOf("w3").phase, "busy"); work.workClose(menu); assert.equal(phaseOf("w3"), null);
  work.forgetWork();
});
await test("logos: each provider's own in front of its name, a file for every one, nothing for an unknown one", async () => {
  const { logo, whoLine } = await load("ui.js"), fs = await import("node:fs");
  for (const d of ["claude", "codex", "agy", "vibe", "pi"]) {
    const shown = JSON.stringify(draw(logo(d))).match(/mods\/multiclaude\/(logos\/\w+\.svg)/)?.[1];
    assert.ok(shown && fs.existsSync(new URL(shown, new URL("../../addons/herdr/mods/multiclaude/", import.meta.url))), d);
    assert.match(JSON.stringify(draw(whoLine(T, { delegate: d, model: "x-1" }))), /logos\/\w+\.svg/);
  }
  assert.equal(logo("else"), null); assert.doesNotMatch(JSON.stringify(draw(whoLine(T, { delegate: "else", model: "x-1" }))), /logos/);
});
done();
