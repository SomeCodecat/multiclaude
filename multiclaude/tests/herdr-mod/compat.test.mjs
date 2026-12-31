// node compat.test.mjs — tests plugin 2.22 / 3.0 compatibility mappings (compat-logic.js).
import assert from "node:assert/strict";
import {
  WORK_KINDS, kindsFromRouting, companionsFromData, normPath, inProject, cwdDetail,
} from "../../addons/herdr/mods/multiclaude/compat-logic.js";

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split("\n").join("\n     ")}`);
  }
}

// ── fixtures matching plugin-3.0 scripts/routing.mjs --json and setup.mjs status --json ──
const ROUTING_30 = {
  asOf: "2026-12-24",
  delegation: { on: true },
  kinds: {
    feature: {
      what: "features, ordinary bugs, refactors, tests",
      order: [
        { provider: "agy", pool: "gemini", model: "gemini-4-neon-high", name: "Gemini 4 Neon", effort: "high", rating: 78, own: 0, passed: 0, why: "78 of 100 for feature" },
        { provider: "codex", pool: "codex", model: "gpt-6.3-astra", name: "GPT-6.3 Astra", effort: "high", rating: 76, own: 2, passed: 2, why: "76 of 100 for feature, 2 rated by Claude" },
      ],
      left: [{ provider: "vibe", why: "not installed" }],
    },
    hard: {
      what: "hard bugs, architecture, long runs",
      order: [
        { provider: "agy", pool: "gemini", model: "gemini-4-neon-high", name: "Gemini 4 Neon", effort: "high", rating: 79, own: 0, passed: 0, why: "79 of 100 for hard" },
        { provider: "codex", pool: "codex", model: "gpt-6.3-astra", name: "GPT-6.3 Astra", effort: "xhigh", rating: 68, own: 0, passed: 0, why: "68 of 100 for hard" },
      ],
      left: [{ provider: "vibe", why: "not installed" }],
    },
    review: {
      what: "code and design review",
      order: [
        { provider: "codex", pool: "codex", model: "gpt-6.3-astra", name: "GPT-6.3 Astra", effort: "high", rating: 88, own: 0, passed: 0, why: "88 of 100 for review" },
        { provider: "agy", pool: "gemini", model: "gemini-4-carbon-high", name: "Gemini 4 Carbon", effort: "high", rating: 78, own: 0, passed: 0, why: "78 of 100 for review" },
      ],
      left: [{ provider: "vibe", why: "not installed" }],
    },
    research: {
      what: "research, planning",
      order: [
        { provider: "agy", pool: "gemini", model: "gemini-4-neon-high", name: "Gemini 4 Neon", effort: "high", rating: 84, own: 0, passed: 0, why: "84 of 100 for research" },
      ],
      left: [
        { provider: "codex", why: "100% used, resets in 2h" },
        { provider: "vibe", why: "not installed" },
      ],
    },
    small: {
      what: "small edits, docs, summaries",
      order: [
        { provider: "agy", pool: "gemini", model: "gemini-4-hydrogen-medium", name: "Gemini 4 Hydrogen", effort: "medium", rating: 86, own: 0, passed: 0, why: "86 of 100 for small" },
        { provider: "codex", pool: "codex", model: "gpt-6-luna", name: "GPT-6 Luna", effort: "medium", rating: 81, own: 0, passed: 0, why: "81 of 100 for small" },
      ],
      left: [{ provider: "vibe", why: "not installed" }],
    },
    ui: {
      what: "user interfaces",
      order: [
        { provider: "codex", pool: "codex", model: "gpt-6.3-astra", name: "GPT-6.3 Astra", effort: "high", rating: 89, own: 0, passed: 0, why: "89 of 100 for ui" },
        { provider: "agy", pool: "claude", model: "claude-opus-5-5-high", name: "Claude Opus 5.5", effort: "high", rating: 81, own: 0, passed: 0, why: "81 of 100 for ui" },
      ],
      left: [{ provider: "vibe", why: "not installed" }],
    },
  },
};

const STATUS_30 = {
  ready: true,
  fine: ["node v22.0.0"],
  notes: [],
  rows: [
    { id: "codex", group: "providers", name: "Codex", state: "ready", why: "1.0.0", fix: null },
    { id: "statusline", group: "claude", name: "Change the status line", state: "ready", why: "session line and wallet rows", fix: null },
    { id: "pi", group: "addons", name: "pi and shadow runs", state: "off", why: "a model of your own (the pi CLI was not found)", fix: { kind: "paste", label: "install", text: "npm install -g @earendil-works/pi-coding-agent" } },
    { id: "superpowers", group: "addons", name: "superpowers", state: "ready", why: "workflow skills: brainstorming, plans, tests first", fix: null },
    { id: "claude-mem", group: "addons", name: "claude-mem", state: "off", why: "installed, switched off · memory across sessions", fix: { kind: "run", label: "switch on", text: "/multiclaude:setup fix claude-mem" } },
    { id: "ccstatusline", group: "addons", name: "ccstatusline", state: "off", why: "its own session line above the wallet rows", fix: { kind: "run", label: "add", text: "/multiclaude:setup fix ccstatusline" } },
    { id: "herdr", group: "herdr", name: "herdr", state: "ready", why: "publishes activity", fix: null },
  ],
};

// ── 1. kindsFromRouting ──
await test("kindsFromRouting maps all 6 kinds, extracts codex & agy, preserves left reasons", () => {
  const k = kindsFromRouting(ROUTING_30);
  assert.deepEqual(Object.keys(k), WORK_KINDS);
  assert.deepEqual(k.feature.codex, { model: "gpt-6.3-astra", effort: "high", name: "GPT-6.3 Astra", why: "76 of 100 for feature, 2 rated by Claude" });
  assert.deepEqual(k.feature.agy, { model: "gemini-4-neon-high", effort: "high", name: "Gemini 4 Neon", why: "78 of 100 for feature" });
  assert.equal(k.research.codex, null);
  assert.equal(k.research.left.codex, "100% used, resets in 2h");
  assert.equal(kindsFromRouting(null), null);
  assert.equal(kindsFromRouting({}), null);
});

// ── 2. companionsFromData ──
await test("companionsFromData accepts 2.22 companions --json unchanged", () => {
  const raw = { cli: false, companions: [{ name: "superpowers", installed: true, enabled: true, state: "enabled", what: "skills" }] };
  const c = companionsFromData(raw);
  assert.equal(c.cli, false);
  assert.equal(c.companions.length, 1);
  assert.equal(c.companions[0].name, "superpowers");
  assert.equal(c.companions[0].installed, true);
  assert.equal(c.companions[0].paste, null);
});

await test("companionsFromData maps 3.0 status --json addons rows and flags paste fixes", () => {
  const c = companionsFromData(STATUS_30);
  assert.deepEqual(c.companions.map((x) => x.name), ["pi", "superpowers", "claude-mem", "ccstatusline"]);
  const pi = c.companions[0];
  assert.equal(pi.title, "pi and shadow runs");
  assert.equal(pi.installed, false);
  assert.equal(pi.enabled, false);
  assert.deepEqual(pi.paste, { label: "install", text: "npm install -g @earendil-works/pi-coding-agent" });
  const sp = c.companions[1];
  assert.equal(sp.installed, true);
  assert.equal(sp.enabled, true);
  assert.equal(sp.paste, null);
  const cm = c.companions[2];
  assert.equal(cm.installed, false);
  assert.equal(cm.paste, null);
  assert.throws(() => companionsFromData({ nope: true }));
});

// ── 3. inProject and cwdDetail (POSIX + Windows) ──
await test("inProject uses project when present, cwd only as fallback, and handles Windows paths", () => {
  const ctxPosix = { src: "box", folder: "/home/sam/dev/herdr" };
  // Dispatched from herdr but running in scratchpad: belongs to herdr by project, NOT Elsewhere.
  assert.equal(inProject({ src: "box", project: "/home/sam/dev/herdr", cwd: "/tmp/scratchpad/demo" }, ctxPosix), true);
  // Dispatched from another repo even though cwd is herdr: NOT in herdr.
  assert.equal(inProject({ src: "box", project: "/home/sam/dev/other", cwd: "/home/sam/dev/herdr" }, ctxPosix), false);
  // Legacy 2.22 row without project: falls back to cwd.
  assert.equal(inProject({ src: "box", project: null, cwd: "/home/sam/dev/herdr/mods" }, ctxPosix), true);
  assert.equal(inProject({ src: "box", project: null, cwd: "/home/sam/dev/other" }, ctxPosix), false);
  // Different machine.
  assert.equal(inProject({ src: "wsl", project: "/home/sam/dev/herdr", cwd: "/home/sam/dev/herdr" }, ctxPosix), false);
  // Windows backslashes + drive letter case.
  const ctxWin = { src: "win", folder: "C:\\Users\\Sam\\dev\\herdr\\" };
  assert.equal(inProject({ src: "win", project: "c:/Users/Sam/dev/herdr", cwd: "D:\\scratch\\a" }, ctxWin), true);
  assert.equal(inProject({ src: "win", project: "c:\\Users\\Sam\\dev\\herdr\\sub", cwd: "D:\\scratch" }, ctxWin), true);
  assert.equal(inProject({ src: "win", project: "C:\\Users\\Sam\\dev\\herdr2", cwd: "C:\\Users\\Sam\\dev\\herdr" }, ctxWin), false);
});

await test("cwdDetail formats ./rel inside project, last 3 folders outside, null when same or missing", () => {
  assert.equal(cwdDetail("/home/sam/dev/herdr", "/home/sam/dev/herdr"), null);
  assert.equal(cwdDetail("/home/sam/dev/herdr/", "/home/sam/dev/herdr"), null);
  assert.equal(cwdDetail("C:\\Users\\Sam\\dev\\herdr\\", "c:/Users/Sam/dev/herdr"), null);
  assert.equal(cwdDetail("/tmp/x", null), null);
  assert.equal(cwdDetail(null, "/home/sam/dev/herdr"), null);
  assert.equal(cwdDetail("/home/sam/dev/herdr/mods/multiclaude", "/home/sam/dev/herdr"), "cwd: ./mods/multiclaude");
  assert.equal(cwdDetail("c:\\Users\\Sam\\dev\\herdr\\mods\\mc", "C:/Users/Sam/dev/herdr"), "cwd: ./mods/mc");
  assert.equal(cwdDetail("/var/tmp/scratchpad/demo/src", "/home/sam/dev/herdr"), "cwd: …/scratchpad/demo/src");
  assert.equal(cwdDetail("D:\\work\\a\\scratchpad\\demo\\src", "C:\\Users\\Sam\\dev\\herdr"), "cwd: …/scratchpad/demo/src");
  assert.equal(cwdDetail("/tmp/demo", "/home/sam/dev/herdr"), "cwd: /tmp/demo");
  assert.equal(normPath("C:\\Foo\\Bar\\"), "c:/Foo/Bar");
});

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exitCode = failed ? 1 : 0;
