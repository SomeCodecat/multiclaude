// node vibe.test.mjs — Vibe's pure rules (vibe-logic.js): captions, family colours, the wallet row.
import assert from "node:assert/strict";
import { familyColor, vibeOf, vibeCaption, vibeWallet, vibePct, vibeMoney, keepBudget, shortDate, VIBE_COLOR } from "../../addons/herdr/mods/multiclaude/vibe-logic.js";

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

const spend = (runs, tokens, usd = 0) => ({ usd, runs, tokens, approx: false });

test("three families: three captions, three distinct colours", () => {
  const jobs = [
    { delegate: "vibe", model: "mistral-large-2512", tier: "mistral-large", family: "mistral" },
    { delegate: "vibe", model: "glm-4.6-flash", tier: "glm-flash", family: "glm" },
    { delegate: "vibe", model: "deepseek-v3.2", tier: "deepseek-v3", family: "deepseek" },
  ];
  const caps = jobs.map((j) => vibeCaption(vibeOf(j)));
  assert.deepEqual(caps, ["vibe · mistral-large", "vibe · glm-flash", "vibe · deepseek-v3"]);
  const colours = jobs.map((j) => familyColor(vibeOf(j).family));
  assert.equal(new Set(colours).size, 3);
  for (const c of colours) assert.match(c, /^#[0-9a-f]{6}$/);
});

test("a family never seen still gets a caption and a stable colour", () => {
  const v = vibeOf({ delegate: "vibe", model: "zx-9", tier: "zephyrus-mini", family: "zephyrus" });
  assert.equal(vibeCaption(v), "vibe · zephyrus-mini");
  assert.match(familyColor("zephyrus"), /^#[0-9a-f]{6}$/);
  assert.equal(familyColor("zephyrus"), familyColor("Zephyrus "));   // same string, same colour
});

test("no family: the fallback colour; family from the tier's first word", () => {
  assert.equal(familyColor("", "#999"), "#999");
  assert.equal(familyColor(undefined, "#999"), "#999");
  assert.equal(vibeOf({ delegate: "vibe", tier: "glm-flash" }).family, "glm");
});

test("the actor fills in what the job file lacks", () => {
  const v = vibeOf({ delegate: "vibe", model: "x" }, { kind: "vibe", tier: "mistral-small", family: "mistral" });
  assert.equal(vibeCaption(v), "vibe · mistral-small");
});

test("not resolved yet: no caption (the row shows the model like any delegate)", () => {
  assert.equal(vibeCaption(vibeOf({ delegate: "vibe", model: "(default band)" })), null);
});

test("other delegates and unknown kinds are not vibe", () => {
  for (const d of ["codex", "agy", "pi", "claude", "brand-new-kind"]) assert.equal(vibeOf({ delegate: d, tier: "t", family: "f" }), null);
  assert.equal(vibeOf({ delegate: "codex" }, { kind: "codex" }), null);
});

test("wallet with a budget: one monthly bar, the reset as a date", () => {
  const reset = new Date(2027, 0, 1, 0, 0).getTime();
  const r = vibeWallet({ name: "Mistral\u0020Vibe", installed: true, pct: 42.4, reset, payg: false, exhausted: false, plan: "Pro", today: spend(2, 1200), d7: spend(9, 40000, 0.31) });
  assert.equal(r.kind, "vibe");
  assert.equal(r.name, "Vibe");
  assert.equal(r.color, VIBE_COLOR);
  assert.equal(r.note, undefined);
  assert.deepEqual(r.month, { pct: 42.4, at: reset, date: "1 Jan", text: "42%", used: "", of: "" });
  assert.equal(r.five, undefined);
  assert.equal(r.week, undefined);
  assert.match(r.tip, /plan Pro/);
});

test("wallet exhausted: marked ✗ and drawn full, like Codex", () => {
  const r = vibeWallet({ name: "Mistral\u0020Vibe", installed: true, pct: 100, reset: null, payg: false, exhausted: true, plan: null, today: spend(0, 0), d7: spend(3, 900) });
  assert.equal(r.name, "Vibe ✗");
  assert.equal(r.exhausted, true);
  assert.equal(r.month.pct, 100);
  assert.equal(r.month.date, "");
});

test("budget unknown: no bar, the run and token counts of today and 7d", () => {
  const r = vibeWallet({ name: "Mistral\u0020Vibe", installed: true, pct: null, today: spend(1, 2500), d7: spend(4, 1_200_000) });
  assert.equal(r.month, undefined);
  assert.equal(r.note, "budget unknown · today 1 run · 2.5k tok · 7d 4 runs · 1.2M tok");
});

test("vibe null or absent: draw nothing", () => {
  assert.equal(vibeWallet(null), null);
  assert.equal(vibeWallet(undefined), null);
});

test("shortDate", () => {
  assert.equal(shortDate(new Date(2027, 1, 14, 12).getTime()), "14 Feb");
  assert.equal(shortDate(null), "");
  assert.equal(shortDate(0), "");
});

test("the % has one decimal below 10, whole above; the money used of the budget", () => {
  assert.deepEqual([4.539734764, 0, 9.96, 42.4, 100].map(vibePct), ["4.5", "0", "10", "42", "100"]);
  assert.equal(vibePct(null), "–");
  const v = { pct: 4.539734764, reset: Date.UTC(2027, 0, 1, 12), payg: false, exhausted: false, plan: "INDIVIDUAL",
    used: 11.5763, amount: 255, currency: "EUR", installed: true, today: { runs: 7, tokens: 3355260 }, d7: { runs: 7, tokens: 3355260 } };
  assert.equal(vibeMoney(v), "€11.58 of €255");
  assert.equal(vibeMoney(v, true), "€11.58");
  assert.equal(vibeMoney({ used: 3, amount: 20, currency: "CHF" }), "CHF 3 of CHF 20");
  assert.equal(vibeMoney({ pct: 4 }), "");
  const r = vibeWallet(v);
  assert.equal(r.month.text, "4.5%");
  assert.equal(r.month.of, "€11.58 of €255");
  assert.match(r.tip, /4\.5% of the monthly budget used \(€11\.58 of €255\)/);
});

test("one failed budget read keeps the last budget for 15 min, with fresh run counts", () => {
  const K = 15 * 60000, t0 = 1_000_000_000_000;
  const good = { pct: 13.8, reset: 1800316800000, payg: false, exhausted: false, plan: "INDIVIDUAL", used: 35.1, amount: 255, currency: "EUR", today: { runs: 3 } };
  const unknown = { pct: null, installed: true, today: { runs: 4 }, name: "Mistral\u0020Vibe" };
  const kept = keepBudget(unknown, good, t0, K, t0 + 5 * 60000);
  assert.equal(kept.pct, 13.8); assert.equal(kept.used, 35.1); assert.equal(kept.today.runs, 4); assert.equal(kept.budgetAt, t0);
  // a second failure keeps counting from the real read, and gives up after 15 min
  assert.equal(keepBudget(unknown, kept, t0 + 5 * 60000, K, t0 + 10 * 60000).budgetAt, t0);
  assert.equal(keepBudget(unknown, kept, t0 + 10 * 60000, K, t0 + 16 * 60000).pct, null);
  // nothing to keep: no earlier budget, a good read, or vibe null
  assert.equal(keepBudget(unknown, { pct: null }, t0, K, t0 + 1).pct, null);
  assert.equal(keepBudget({ ...good, pct: 14 }, good, t0, K, t0 + 1).pct, 14);
  assert.equal(keepBudget(null, good, t0, K, t0 + 1), null);
});

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exitCode = failed ? 1 : 0;
