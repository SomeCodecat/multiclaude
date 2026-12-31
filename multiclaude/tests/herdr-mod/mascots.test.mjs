// node mascots.test.mjs — the Delegates mascots' rules (mascots-logic.js) and the bridge's
// still-SVG transform (mascots-bridge.mjs).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { readDoc, claudeRuns, present, actorIndex, nextChange, rowMascot, assetFor, titleOf, DONE_MS, SLEEP_MS, ENDED_MS } from "../../addons/herdr/mods/multiclaude/mascots-logic.js";

globalThis.__MASCOTS_BRIDGE_IMPORT__ = true;
const { stillSvg } = await import("../../addons/herdr/mods/multiclaude/mascots-bridge.mjs");

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").join("\n     ")}`);
  }
}

const T = 1_794_000_000_000;
const actor = (o) => ({ id: "main", kind: "main", parent: null, label: "proj", model: "claude-opus-5-5", state: "thinking", detail: "", since: T, ended: null, ...o });
const live = { live: true, app: "claude-code", fg: "claude" };
const docOf = (actors, extra = {}) => ({ v: 1, at: T, terminal: "t1", actors, ...extra });

test("readDoc ignores deleted, malformed and newer documents", () => {
  assert.equal(readDoc(null), null);
  assert.equal(readDoc([]), null);
  assert.equal(readDoc({ v: 1 }), null);
  assert.equal(readDoc({ v: 2, actors: [] }), null);
  assert.equal(readDoc({ actors: [] }), null);
  const d = { v: 1, actors: [] };
  assert.equal(readDoc(d), d);
});

test("claudeRuns: live and still Claude Code", () => {
  assert.equal(claudeRuns(null), false);
  assert.equal(claudeRuns({ ...live, live: false }), false);
  assert.equal(claudeRuns(live), true);
  assert.equal(claudeRuns({ live: true, app: "claude-code", fg: "pwsh.exe" }), true); // Windows reports the shell
  assert.equal(claudeRuns({ live: true, app: "claude-code", fg: "bash" }), false);    // exited on Unix, report left behind
  assert.equal(claudeRuns({ live: true, app: null, fg: "claude" }), true);
  assert.equal(claudeRuns({ live: true, app: null, fg: "node" }), false);
  assert.equal(claudeRuns({ live: true, app: "codex", fg: null }), false);
});

test("present: done plays once, then idle for main", () => {
  const a = actor({ state: "done" });
  assert.deepEqual(present(a, T + 1000), { state: "done", until: T + DONE_MS });
  assert.deepEqual(present(a, T + 6000), { state: "idle", until: T + DONE_MS + SLEEP_MS });
  assert.deepEqual(present(a, T + DONE_MS + SLEEP_MS + 1), { state: "asleep", until: null });
});

test("present: helpers hide after their done", () => {
  const h = actor({ id: "a1", kind: "subagent", state: "done", ended: T });
  assert.equal(present(h, T + 1000).state, "done");
  assert.equal(present(h, T + 6000), null);
});

test("present: idle turns asleep after 10 minutes", () => {
  const a = actor({ state: "idle" });
  assert.deepEqual(present(a, T + 9 * 60_000), { state: "idle", until: T + SLEEP_MS });
  assert.deepEqual(present(a, T + 11 * 60_000), { state: "asleep", until: null });
});

test("present: an ended helper in error stays a little, then hides", () => {
  const h = actor({ id: "j1", kind: "codex", state: "error", since: T, ended: T + 2000 });
  assert.deepEqual(present(h, T + 5000), { state: "error", until: T + 2000 + ENDED_MS });
  assert.equal(present(h, T + 2000 + ENDED_MS + 1), null);
});

test("present: unknown states pass through, the offset moves the clock", () => {
  assert.deepEqual(present(actor({ state: "juggling" }), T + 99_999), { state: "juggling", until: null });
  assert.equal(present(actor({ state: "done" }), T + 6000, 2000).state, "done");
  assert.equal(present(actor({ state: "" }), T).state, "using-tool");
});

test("actorIndex: helpers by id from live documents only", () => {
  const docs = {
    "dev/t1": { value: docOf([actor({ state: "reading" }), actor({ id: "ag1", kind: "subagent", state: "writing", detail: "Edit x.ts" }), actor({ id: "jA", kind: "codex", state: "testing" })]), offset: 0, term: live },
    "dev/t2": { value: docOf([actor({ id: "gone", kind: "subagent", state: "reading" })]), offset: 0, term: { ...live, live: false } }, // stale
    "dev/t3": { value: docOf([actor({ id: "new", kind: "agy", state: "reading" })], { v: 2 }), offset: 0, term: live },               // newer contract
    "dev/t4": { value: null, offset: 0, term: live },
  };
  const idx = actorIndex(docs, T + 1000);
  assert.deepEqual([...idx.keys()].sort(), ["ag1", "jA"]);   // main is not a delegate
  assert.equal(idx.get("ag1").show, "writing");
  assert.equal(idx.get("ag1").actor.detail, "Edit x.ts");
  assert.equal(actorIndex(undefined, T).size, 0);
});

test("actorIndex: done plays ~5 s, then the helper drops out; offset applies", () => {
  const docs = { "dev/t1": { value: docOf([actor({ id: "ag1", kind: "subagent", state: "done", since: T, ended: T })]), offset: 3000, term: live } };
  assert.equal(actorIndex(docs, T + 7000).get("ag1").show, "done");      // 3 s skew: still within its 5 s
  assert.equal(nextChange(actorIndex(docs, T + 7000)), T + 3000 + DONE_MS);
  assert.equal(actorIndex(docs, T + 9000).has("ag1"), false);
  assert.equal(nextChange(actorIndex(docs, T + 9000)), null);
});

test("actorIndex: an old document read late keeps its age (no replayed done)", () => {
  const docs = { "dev/t1": { value: docOf([actor({ id: "ag1", kind: "subagent", state: "done", since: T, ended: T })]), got: T + 13 * 60_000, offset: 0, term: live } };
  assert.equal(actorIndex(docs, T + 13 * 60_000).has("ag1"), false);
});

test("rowMascot: the publisher's state wins, matched by job id or agent-<agentId>", () => {
  const idx = new Map([["jf1", { show: "testing", until: null, actor: { detail: "npm test" } }], ["ae0c2", { show: "reading", until: null, actor: { detail: "Read a.ts" } }]]);
  assert.deepEqual(rowMascot({ id: "jf1", status: "running" }, idx), { state: "testing", animate: true, actor: { detail: "npm test" } });
  assert.equal(rowMascot({ id: "agent-ae0c2", status: "running" }, idx).state, "reading");
  assert.equal(rowMascot({ id: "jf1", status: "done" }, idx).state, "testing");   // still reported: its done hasn't played yet
});

test("rowMascot: unreported rows get a pose from their status", () => {
  const none = new Map();
  assert.deepEqual(rowMascot({ id: "x", status: "running" }, none), { state: "using-tool", animate: true, actor: null });
  assert.equal(rowMascot({ id: "x", status: "queued" }, none).state, "idle");
  assert.deepEqual(rowMascot({ id: "x", status: "done" }, none), { state: "done", animate: false, actor: null });
  assert.equal(rowMascot({ id: "x", status: "cancelled" }, none).state, "idle");
  assert.equal(rowMascot({ id: "agent-x", status: "cancelled", lost: true }, none).state, "asleep");
  assert.equal(rowMascot({ id: "x", status: "failed" }, none).state, "error");
  assert.equal(rowMascot({ id: "x", status: "timeout" }, undefined).state, "error");
});

test("assetFor: gif, still, fallbacks", () => {
  const have = new Set(["reading.gif", "reading.still.svg", "using-tool.gif", "using-tool.still.svg", "reading-fluid.gif"]);
  assert.equal(assetFor("reading", have), "reading.gif");
  assert.equal(assetFor("reading", have, { still: true }), "reading.still.svg");
  assert.equal(assetFor("nope", have), "using-tool.gif");
  assert.equal(assetFor("Bad State!", have), "using-tool.gif");
  assert.equal(assetFor("../x", have), "using-tool.gif");
  assert.equal(assetFor("reading", have, { fluid: true }), "reading-fluid.gif");
  assert.equal(assetFor("nope", have, { fluid: true }), "using-tool.gif");
  assert.equal(assetFor("reading", new Set()), null);
});

test("titleOf", () => {
  assert.equal(titleOf("reading", { reading: "Reading files" }), "Reading files");
  assert.equal(titleOf("running-commands", {}), "Running commands");
});

test("stillSvg: keeps the reduced-motion frame with plain colors", () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" class="cm-root" data-state="x"><title>X</title><style>.cm-frame { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .cm-root[data-state="x"] .cm-frame { animation: none !important; opacity: 0; } .cm-root[data-state="x"] .cm-frame-1 { opacity: 1; } }</style><g class="cm-frame cm-frame-0"><rect fill="var(--cm-color, #DD775B)"/></g>
<g class="cm-frame cm-frame-1"><rect fill="var(--cm-ink, #000000)"/></g></svg>`;
  const s = stillSvg(svg);
  assert.match(s, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 10 10"><title>X<\/title><g><rect fill="#000000"\/><\/g><\/svg>/);
  assert.equal(s.includes("var("), false);
  assert.equal(s.includes("<style"), false);
  assert.equal(stillSvg(svg.replace(/@media[^}]*\}[^}]*\}[^}]*\}/, "")).includes("#DD775B"), true); // no rule → frame 0
  assert.equal(stillSvg("<svg></svg>"), null);
});

// The downloaded art, when this machine has it: every still must parse to plain colors.
const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data", "mascots", "assets");
if (fs.existsSync(assets)) {
  test("stillSvg: every downloaded mascot SVG has a still", () => {
    const svgs = fs.readdirSync(assets).filter((f) => f.endsWith(".svg") && !f.endsWith(".still.svg"));
    assert.ok(svgs.length > 0);
    for (const f of svgs) assert.ok(stillSvg(fs.readFileSync(path.join(assets, f), "utf8")), f);
  });
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
