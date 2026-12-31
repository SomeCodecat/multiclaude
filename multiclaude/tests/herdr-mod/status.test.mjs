// node status.test.mjs — rules for mc-status documents (status-logic.js).
import assert from "node:assert/strict";
import { readStatus, statusFor, snapFromStatus, routingView, addonsOf, neverBack } from "../../addons/herdr/mods/multiclaude/status-logic.js";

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

test("readStatus accepts minimal v1 and rejects malformed or v: 2", () => {
  assert.equal(readStatus(null), null);
  assert.equal(readStatus(undefined), null);
  assert.equal(readStatus([]), null);
  assert.equal(readStatus("x"), null);
  assert.equal(readStatus({}), null);
  assert.equal(readStatus({ v: "1" }), null);
  assert.equal(readStatus({ v: NaN }), null);
  assert.equal(readStatus({ v: 2, at: T }), null);
  const minimal = { v: 1 };
  assert.equal(readStatus(minimal), minimal);
});

test("statusFor selects local machine (null / '') or named remote machine", () => {
  const localDoc = { v: 1, at: T, addons: ["superpowers"] };
  const devDoc = { v: 1, at: T - 1000, addons: ["pi"] };
  const state = {
    status: {
      "": { value: localDoc, version: 1, got: T, offset: 0 },
      dev: { value: devDoc, version: 2, got: T, offset: 500 },
      future: { value: { v: 2, at: T }, version: 1, got: T, offset: 0 },
    },
  };
  assert.equal(statusFor(null, null), null);
  assert.equal(statusFor({}, ""), null);
  assert.equal(statusFor(state, null), localDoc);
  assert.equal(statusFor(state, ""), localDoc);
  assert.equal(statusFor(state), localDoc);
  assert.equal(statusFor(state, "dev"), devDoc);
  assert.equal(statusFor(state, "future"), null);
  assert.equal(statusFor(state, "missing"), null);
});

test("snapFromStatus builds a walletRows-compatible snapshot with offset and non-negative ageSec", () => {
  assert.equal(snapFromStatus(null, T), null);
  assert.equal(snapFromStatus({ v: 1, at: 0, wallets: { claude: { fiveHour: 10 } } }, T), null);
  assert.equal(snapFromStatus({ v: 1, at: T }, T), null);
  assert.equal(snapFromStatus({ v: 1, at: T, wallets: null }, T), null);
  assert.equal(snapFromStatus({ v: 2, at: T, wallets: { claude: {} } }, T), null);

  const doc = {
    v: 1,
    at: T - 90_000,
    wallets: {
      ttlSec: 300,
      claude: { pool: 2, fiveHour: 25, sevenDay: 40 },
      codex: { windows: [{ label: "5h", pct: 10, reset: T + 3600_000 }], exhausted: false },
      vibe: { name: "Mistral\u0020Vibe", installed: true, pct: 4.5, today: { runs: 1, tokens: 1000, usd: 0.01, approx: false }, d7: { runs: 2, tokens: 2000, usd: 0.02, approx: false } },
    },
  };
  const snap = snapFromStatus(doc, T, 10_000);
  assert.equal(snap.at, T - 80_000);
  assert.equal(snap.ageSec, 80);
  assert.equal(snap.ttlSec, 300);
  assert.equal(snap.claude.fiveHour, 25);
  assert.equal(snap.codex.windows.length, 1);
  assert.equal(snap.vibe.pct, 4.5);

  // When offset pushes `at` past `now`, ageSec clamps to 0 (never negative).
  const futureSnap = snapFromStatus({ v: 1, at: T, wallets: { claude: { fiveHour: 1 } } }, T, 30_000);
  assert.equal(futureSnap.at, T + 30_000);
  assert.equal(futureSnap.ageSec, 0);
});

test("routingView orders known kinds first then unknown kinds by name, and skips malformed entries", () => {
  assert.equal(routingView(null), null);
  assert.equal(routingView({ v: 1 }), null);
  assert.equal(routingView({ v: 1, routing: null }), null);
  assert.equal(routingView({ v: 1, routing: { asOf: "2026-12-24", kinds: {} } }), null);
  assert.equal(routingView({ v: 1, routing: { kinds: { feature: null, hard: "bad" } } }), null);
  assert.equal(routingView({ v: 2, routing: { kinds: { feature: { what: "x", order: [], left: [] } } } }), null);

  const doc = {
    v: 1,
    routing: {
      asOf: "2026-12-24",
      kinds: {
        zeta: { what: "Zeta work", order: [{ provider: "vibe", model: "mistral-large", name: "Mistral Large", rating: 81 }], left: [] },
        ui: { what: "UI", order: [], left: [] },
        alpha: { what: "Alpha work", order: [], left: [] },
        small: { what: "Small", order: [], left: [] },
        research: { what: "Research", order: [], left: [] },
        review: { what: "Review", order: [], left: [] },
        hard: { what: "Hard", order: [], left: [] },
        badKind: "not-an-object",
        feature: {
          what: "Feature work",
          order: [
            null,
            {},
            { provider: "agy", pool: "gemini", model: "gemini-4-neon-high", name: "Neon", effort: "high", rating: 92, own: 3, passed: false, why: "" },
            { provider: "codex", pool: null, model: "gpt-5.4", name: "GPT-5.4", effort: null, rating: 88, own: null, passed: true, why: "exhausted" },
          ],
          left: [null, { why: "no provider" }, { provider: "vibe", why: "budget exhausted" }],
        },
      },
      models: [
        null,
        { provider: "agy" }, // missing id
        { id: "gemini-4-neon-high", provider: "agy", name: "Neon", good: ["ui"], watch: [], ratings: { feature: 92 }, thin: false, people: 12, current: true },
        { id: "gpt-5.4", provider: "codex", name: "GPT-5.4", good: ["hard"], watch: [], ratings: { hard: 95 }, thin: false, people: 20, current: true },
      ],
    },
  };

  const view = routingView(doc);
  assert.equal(view.asOf, "2026-12-24");
  assert.deepEqual(
    view.kinds.map((k) => k.id),
    ["feature", "hard", "review", "research", "small", "ui", "alpha", "zeta"],
  );

  const feat = view.kinds[0];
  assert.equal(feat.what, "Feature work");
  assert.equal(feat.order.length, 2);
  assert.deepEqual(feat.order[0], {
    provider: "agy",
    pool: "gemini",
    model: "gemini-4-neon-high",
    name: "Neon",
    effort: "high",
    rating: 92,
    own: 3,
    passed: false,
    why: "",
  });
  assert.deepEqual(feat.order[1], {
    provider: "codex",
    pool: null,
    model: "gpt-5.4",
    name: "GPT-5.4",
    effort: null,
    rating: 88,
    own: null,
    passed: true,
    why: "exhausted",
  });
  assert.deepEqual(feat.left, [{ provider: "vibe", why: "budget exhausted" }]);

  assert.equal(view.models instanceof Map, true);
  assert.equal(view.models.size, 2);
  assert.equal(view.models.get("gemini-4-neon-high").name, "Neon");
  assert.equal(view.models.get("gpt-5.4").provider, "codex");
});

test("addonsOf returns an array of non-empty strings", () => {
  assert.deepEqual(addonsOf(null), []);
  assert.deepEqual(addonsOf({ v: 1 }), []);
  assert.deepEqual(addonsOf({ v: 1, addons: "pi" }), []);
  assert.deepEqual(addonsOf({ v: 2, addons: ["pi"] }), []);
  assert.deepEqual(addonsOf({ v: 1, addons: ["superpowers", "", 42, null, "pi"] }), ["superpowers", "pi"]);
});

test("neverBack: within one window the higher figure stays; a new window, a live reading and other shapes pass", () => {
  const snap = (pct, reset, source) => ({ at: 1, codex: { source, windows: [{ label: "5h", pct, reset }] } }), of = (x) => x.codex.windows[0].pct;
  assert.equal(of(neverBack(snap(24, T), snap(6, T + 700))), 24);
  assert.equal(of(neverBack(snap(24, T), snap(30, T))), 30);
  assert.equal(of(neverBack(snap(24, T), snap(1, T + 5 * 3600e3))), 1);
  assert.equal(of(neverBack(snap(24, T), snap(6, T, "live"))), 6);
  assert.equal(neverBack(null, null), null); assert.deepEqual(neverBack(snap(24, T), { codex: null }), { codex: null });
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
