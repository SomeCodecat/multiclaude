// node --no-deprecation models-tab.test.mjs
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { load, stubs, test, done, draw, text, walk, click, byId, call, makeCx, flush, found, T } from "./test-kit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROUTING_SAMPLE = JSON.parse(fs.readFileSync(path.join(HERE, "./samples/routing.json"), "utf8"));

const { ModelsTab, whyWords, modelNote } = await load("tab-models.js");

const hasCall = (n, name) => Boolean(n.calls?.some((c) => c[0] === name));
const tipOf = (n) => call(n, "tooltip");

await test("whyWords turns routing why text into plain words and drops unknown parts", () => {
  assert.equal(whyWords("85 of 100 for feature, 9 own grades · its turn"), "rated 85 of 100 · rated by Claude 9 times · next in turn");
  assert.equal(whyWords("78 of 100 for ui, 1 own grade · saving its quota, last way out · internal_debug_flag"), "rated 78 of 100 · rated by Claude once · saving its limit");
  assert.equal(whyWords("unknown_token_only"), "");
  assert.equal(whyWords(""), "");
});

await test("modelNote converts provider unavailability to plain words", () => {
  const kinds = [
    { order: [], left: [{ provider: "codex", why: "95% used until 2026-12-26 05:07 UTC" }, { provider: "vibe", why: "signed out" }] },
  ];
  assert.equal(modelNote({ provider: "codex", current: true }, kinds, Date.parse("2026-12-25T10:00:00Z")), "Full until Saturday");
  assert.equal(modelNote({ provider: "vibe", current: true }, kinds), "Signed out");
  assert.equal(modelNote({ provider: "agy", current: false }, [{ order: [{ provider: "agy" }], left: [] }]), "Older version");
  assert.equal(modelNote({ provider: "agy", current: true }, [{ order: [{ provider: "agy" }], left: [] }]), "");
});

await test("3.0 routing: draws sentence, 40px rows in words, tooltips, All Models bars, no raw ids", async () => {
  stubs.CALLS.length = 0;
  await found("dev3", { version: "3.0.0", can: ["routing"] });
  const sample = structuredClone(ROUTING_SAMPLE);
  sample.kinds.hard.left = [{ provider: "vibe", why: "signed out" }];
  // Remove vibe from all orders to test "Signed out" note in All Models
  for (const k of Object.values(sample.kinds)) k.order = k.order.filter((o) => o.provider !== "vibe");

  stubs.setExec(async (_cmd, args) => {
    if (args[1]?.includes("routing.mjs")) return { code: 0, stdout: JSON.stringify(sample), stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  });

  const cx = makeCx();
  const tab = new ModelsTab();
  tab.src = "dev3";
  tab.init(cx, {}, { src: "dev3" });
  // Reading state before first answer
  assert.match(text(draw(tab.render(T, cx))), /Loading…/);
  await flush();

  const tree = draw(tab.render(T, cx));
  const full = text(tree);
  assert.match(full, /Claude names the kind of work\. multiclaude picks the best model with room\./);
  // How the choice is made stands in the window, Ultracode included; 2.22's table is another story
  for (const w of ["How Claude Chooses", "Who’s left out", "Whose turn", "at most twice", "With Ultracode", "use your Claude limit"]) assert.ok(full.includes(w), `missing "${w}"`);
  assert.ok(!full.includes("Go to Antigravity."));
  for (const label of ["Code changes", "Hard problems", "Reviews", "Research", "Small tasks", "UI & design"]) {
    assert.ok(full.includes(label), `missing kind label ${label}`);
  }
  assert.match(full, /Code changes Antigravity · Gemini 4 Neon · high If it’s full: Codex · GPT-6\.3 Astra · high/);
  assert.match(full, /All Models .*Codex · GPT-6\.3 Astra /);
  assert.match(full, /All Models/);
  assert.match(full, /Signed out/);

  // First model tooltip has plain whyWords, not raw kind id
  const firstUi = byId(tree, "mod-k-ui-0");
  assert.equal(tipOf(firstUi), "rated 78 of 100 · rated by Claude 2 times · next in turn");
  assert.ok(!/for ui/.test(tipOf(firstUi)));

  // All Models bar tooltip has 0-100 rating
  const barTip = tipOf(byId(tree, "mod-bar-0-feature"));
  assert.equal(barTip, "Code changes: 76 of 100");

  // No raw model ids or raw kind keys visible
  for (const raw of ["gemini-4-neon-high", "gpt-6.3-astra", "mistral-5-0-flash", "zai-glm-5-3"]) {
    assert.ok(!full.includes(raw), `raw id ${raw} leaked in visible text`);
  }
});

await test("delegation off shows notice on top; status document works immediately without exec", async () => {
  stubs.CALLS.length = 0;
  await found("docm", { version: "3.0.0", can: ["routing"] });
  stubs.setExec(async () => { throw new Error("should not call script when mc-status exists"); });

  const cx = makeCx();
  const bridge = {
    status: {
      docm: {
        value: {
          v: 1,
          at: Date.now(),
          routing: { asOf: "2026-12-24", kinds: ROUTING_SAMPLE.kinds, models: [] },
        },
      },
    },
  };
  const tab = new ModelsTab();
  tab.src = "docm";
  tab.init(cx, { bridge }, { src: "docm" });
  const t1 = draw(tab.render(T, cx));
  assert.match(text(t1), /Gemini 4 Neon/);
  assert.ok(!text(t1).includes("All Models"), "no All Models section without ratings");
  assert.equal(stubs.CALLS.length, 0);

  // Now test delegation.on === false via script
  await found("dev-off", { version: "3.0.0", can: ["routing"] });
  stubs.setExec(async () => ({
    code: 0,
    stdout: JSON.stringify({ ...ROUTING_SAMPLE, delegation: { on: false, by: "default" } }),
    stderr: "",
  }));
  tab.src = "dev-off";
  tab.onMachine(cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Handing over work is off here\. Claude does all the work\./);
});

await test("2.22 machine shows bands in words and version 3 hint", async () => {
  await found("old22", { version: "2.22.5", can: [] });
  stubs.setExec(async () => ({
    code: 0,
    stdout: JSON.stringify({
      codex: {
        ok: true,
        mech: { model: "gpt-6-luna", effort: "medium" },
        std: { model: "gpt-6.2-sol", effort: "high" },
        hard: { model: "gpt-6.3-astra", effort: "xhigh" },
        max: { model: "gpt-6.3-astra", effort: "xhigh" },
      },
      agy: { ok: true, gemlo: "gemini-4-hydrogen-low", gemmed: "gemini-4-neon-medium", gemhi: "gemini-4-neon-high", opus: "claude-opus-5-5-high" },
      models: [],
      pi: null,
      caps: {},
      plugin: "2.22.5",
    }),
    stderr: "",
  }));
  const cx = makeCx();
  const tab = new ModelsTab();
  tab.src = "old22";
  tab.init(cx, {}, { src: "old22" });
  await flush();
  const full = text(draw(tab.render(T, cx)));
  assert.match(full, /multiclaude \(2\.22\.5\) on this machine sorts work by difficulty\./);
  for (const w of ["Small tasks", "Standard work", "Hard problems", "Hardest problems", "GPT-6 Luna", "GPT-6.2 Sol", "GPT-6.3 Astra", "Gemini 4 Hydrogen", "Gemini 4 Neon", "Claude Opus 5.5"]) {
    assert.ok(full.includes(w), `expected "${w}" in 2.22 view`);
  }
  assert.match(full, /multiclaude 3 sorts by kind of work and learns from results\./);
  for (const w of ["How Claude Chooses", "Go to Antigravity.", "whichever has the most room", "With Ultracode"]) assert.ok(full.includes(w), `missing "${w}" in 2.22 view`);
  assert.ok(!full.includes("Whose turn"));
  assert.ok(!full.includes("gpt-6-luna") && !full.includes("gemini-4-hydrogen-low"));
});

await test("failed read shows bad notice with Try Again; r re-reads keeping old data; stale answers dropped", async () => {
  await found("mA", { version: "3.0.0", can: ["routing"] });
  await found("mB", { version: "3.0.0", can: ["routing"] });

  let failFirst = true;
  let resolveA;
  stubs.setExec(async (_cmd, _args, opts) => {
    if (opts?.on === "mA") {
      if (failFirst) { failFirst = false; return { code: 1, stdout: "", stderr: "routing: failed to read" }; }
      return new Promise((r) => { resolveA = r; });
    }
    return { code: 0, stdout: JSON.stringify(ROUTING_SAMPLE), stderr: "" };
  });

  const cx = makeCx();
  const tab = new ModelsTab();
  tab.src = "mA";
  tab.init(cx, {}, { src: "mA" });
  await flush();

  const errTree = draw(tab.render(T, cx));
  assert.match(text(errTree), /failed to read/);
  assert.ok([...walk(errTree)].some((n) => call(n, "border_color") === "t.blocked"));

  // Click Try Again on mA -> stays pending, then switch to mB before mA resolves
  click(tab.render(T, cx), "models-retry", cx);
  tab.src = "mB";
  tab.onMachine(cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Gemini 4 Neon/);

  // Resolve stale mA request after moving to mB -> must be dropped!
  resolveA({ code: 0, stdout: JSON.stringify({ ...ROUTING_SAMPLE, kinds: { feature: { what: "x", order: [{ provider: "codex", model: "gpt-6-luna", name: "Stale Model", why: "" }], left: [] } }, models: [] }), stderr: "" });
  await flush();
  assert.ok(!text(draw(tab.render(T, cx))).includes("Stale Model"));

  // Switch back to mA -> stale answer was not stored, so mA reads fresh instead of showing "Stale Model"
  let resolveA2;
  stubs.setExec(async (_cmd, _args, opts) => {
    if (opts?.on === "mA") return new Promise((r) => { resolveA2 = r; });
    return { code: 0, stdout: JSON.stringify(ROUTING_SAMPLE), stderr: "" };
  });
  tab.src = "mA";
  tab.onMachine(cx);
  await Promise.resolve();
  assert.ok(!text(draw(tab.render(T, cx))).includes("Stale Model"));
  resolveA2({ code: 0, stdout: JSON.stringify(ROUTING_SAMPLE), stderr: "" });
  await flush();

  // Switch mA -> mB -> mA: mB shows cached at once, mA shows cached at once without Reading...
  tab.src = "mB";
  tab.onMachine(cx);
  assert.match(text(draw(tab.render(T, cx))), /Gemini 4 Neon/);

  // Key r triggers re-read on mB while keeping old data visible
  let resolveRefresh;
  stubs.setExec(async () => new Promise((r) => { resolveRefresh = r; }));
  assert.equal(tab.keys({ key: "r", modifiers: {} }, cx), true);
  await Promise.resolve();
  const whileLoading = text(draw(tab.render(T, cx)));
  assert.ok(!whileLoading.includes("Loading…"), "keeps old figures while refreshing");
  assert.match(whileLoading, /Gemini 4 Neon/);
  resolveRefresh({ code: 0, stdout: JSON.stringify(ROUTING_SAMPLE), stderr: "" });
  await flush();
});

done();
