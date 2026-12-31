// node --no-deprecation results-tab.test.mjs
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { load, stubs, test, done, draw, text, walk, click, byId, call, makeCx, flush, found, T } from "./test-kit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCORE_SAMPLE = JSON.parse(fs.readFileSync(path.join(HERE, "./samples/score.json"), "utf8"));
const FAIL_SAMPLE = JSON.parse(fs.readFileSync(path.join(HERE, "./samples/fail.json"), "utf8"));

const { ResultsTab, scoreRows, groupFailures, verdictWord, failureClass, reviewableCount, fitReview } = await load("tab-results.js");

const tipOf = (n) => call(n, "tooltip");

await test("pure helpers: scoreRows, verdictWord, failureClass (2.22 & 3.0), reviewableCount", () => {
  const rows = scoreRows({ rows: [{ runs: 0, model: "x" }, { runs: 5, model: "a" }, { runs: 20, model: "b" }] });
  assert.deepEqual(rows.map((r) => r.model), ["b", "a"]);

  assert.deepEqual(verdictWord("VIABLE"), ["Works well", "ansi2"]);
  assert.deepEqual(verdictWord("MARGINAL"), ["Mixed results", "ansi3"]);
  assert.deepEqual(verdictWord("NOT VIABLE"), ["Works poorly", "blocked"]);
  assert.deepEqual(verdictWord("UNDECIDED"), ["Too few results", "dim"]);
  assert.equal(verdictWord(undefined), null);

  assert.equal(failureClass({ status: "FAILED", error: "provider at capacity" }), "CAPACITY");
  assert.equal(failureClass({ status: "QUOTA" }), "QUOTA");
  assert.equal(failureClass({ class: "TIMEOUT", status: "TIMEOUT" }), "TIMEOUT");
  assert.equal(reviewableCount(FAIL_SAMPLE), 3);
});

await test("draws models table, stacked bar colours, verdicts in words, failure groups and expanded jobs", async () => {
  await found("res3", { version: "3.0.0", can: ["scorecard", "failures"] });
  stubs.CALLS.length = 0;
  stubs.setExec(async (_cmd, args) => {
    const script = args[1] ?? "";
    if (script.includes("scorecard.mjs")) return { code: 0, stdout: JSON.stringify(SCORE_SAMPLE), stderr: "" };
    if (script.includes("failures.mjs")) return { code: 0, stdout: JSON.stringify(FAIL_SAMPLE), stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  });

  const cx = makeCx();
  const tab = new ResultsTab();
  tab.src = "res3";
  tab.init(cx, {}, { src: "res3" });
  assert.match(text(draw(tab.render(T, cx))), /Loading…/);
  await flush();

  const tree = draw(tab.render(T, cx));
  const full = text(tree);

  // Period chips
  assert.match(full, /7 Days/);
  assert.match(full, /30 Days/);
  assert.match(full, /All Time/);

  // Scorecard rows in plain words
  assert.match(full, /Model Performance/);
  assert.match(full, /Vibe · Mistral Flash 5 42 97%/);
  assert.match(full, /Works well/);
  assert.match(full, /Antigravity · Gemini 4 Neon · high 28 100%/);
  assert.match(full, /Too few results/);
  assert.match(full, /Ratings: green is accepted/);

  // stacked bar and segment colours + tooltip
  const bar0 = byId(tree, "res-bar-0");
  assert.equal(tipOf(bar0), "24 accepted, 10 needed fixes, 0 not used, 3 not rated");
  const segColors = bar0.kids.map((k) => call(k, "bg"));
  assert.deepEqual(segColors, ["t.ansi2", "t.ansi3", "t.border"]);

  const bar1 = byId(tree, "res-bar-1");
  assert.equal(tipOf(bar1), "19 accepted, 3 needed fixes, 0 not used, 3 not rated");
  assert.deepEqual(bar1.kids.map((k) => call(k, "bg")), ["t.ansi2", "t.ansi3", "t.border"]);

  // Failures grouped by class, most first
  assert.match(full, /Failed Jobs/);
  assert.match(full, /Limit full/);
  assert.match(full, /8 times/);
  assert.match(full, /Out of time/);
  assert.match(full, /Signed out/);
  assert.match(full, /Review Failures/);

  // No raw ids, verdicts, failure classes, section signs or AI commands visible
  for (const raw of ["mistral-5-0-flash", "gemini-4-neon-high", "VIABLE", "UNDECIDED", "QUOTA", "TIMEOUT", "§5", "dispatch_extend", "vibe --setup"]) {
    assert.ok(!full.includes(raw), `raw text ${raw} leaked in visible output`);
  }

  // Click failure group to expand job list
  click(tab.render(T, cx), "res-fail-TIMEOUT", cx);
  const openFull = text(draw(tab.render(T, cx)));
  assert.match(openFull, /\(label\)/);
});

await test("pattern button hidden under 3 non-infra failures; confirm + launch + win.go on click", async () => {
  await found("res-pat", { version: "3.0.0", can: ["scorecard", "failures"] });
  const twoNonInfra = [
    { ts: "2026-12-21T10:00:00Z", delegate: "codex", model: "gpt-6.3-astra", status: "QUOTA", class: "QUOTA", label: "q1" },
    { ts: "2026-12-21T10:00:00Z", delegate: "codex", model: "gpt-6.3-astra", status: "CAPACITY", class: "CAPACITY", label: "c1" },
    { ts: "2026-12-21T10:00:00Z", delegate: "codex", model: "gpt-6.3-astra", status: "AUTH", class: "AUTH", label: "a1" },
    { ts: "2026-12-21T10:00:00Z", delegate: "agy", model: "gemini-4-neon-high", status: "TIMEOUT", class: "TIMEOUT", label: "t1" },
    { ts: "2026-12-21T10:00:00Z", delegate: "agy", model: "gemini-4-neon-high", status: "LOOP", class: "LOOP", label: "l1" },
  ];
  let currentFailures = twoNonInfra;
  let launched = false;
  stubs.setExec(async (_cmd, args) => {
    const script = args[1] ?? "";
    if (script.includes("scorecard.mjs")) return { code: 0, stdout: JSON.stringify({ rows: [] }), stderr: "" };
    if (script.includes("failures.mjs")) {
      if (script.includes("--review-prompt") || args.includes("--review-prompt")) {
        return { code: 0, stdout: "You are reviewing why delegated runs failed", stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify(currentFailures), stderr: "" };
    }
    if (script.includes("hc run") || _cmd === "hc") {
      launched = true;
      return { code: 0, stdout: "ok", stderr: "" };
    }
    // sh prep & check for launch()
    if (script.includes("ready $(pwd)")) return { code: 0, stdout: "ready /home/u", stderr: "" };
    if (script.includes(".json")) return { code: 0, stdout: "ok", stderr: "" };
    return { code: 0, stdout: "ok", stderr: "" };
  });

  let wentTo = null;
  const cx = makeCx();
  const tab = new ResultsTab();
  tab.src = "res-pat";
  tab.init(cx, {}, { src: "res-pat", go: (to) => { wentTo = to; } });
  await flush();
  assert.ok(!text(draw(tab.render(T, cx))).includes("Review Failures"));

  // Add a 3rd non-infra failure and press r
  currentFailures = [...twoNonInfra, { ts: "2026-12-21T11:00:00Z", delegate: "codex", model: "gpt-6.2-sol", status: "FAILED", class: "FAILED", label: "f1" }];
  tab.keys({ key: "r", modifiers: {} }, cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Review Failures/);

  // First click arms confirm
  click(tab.render(T, cx), "act-res-review-res-pat", cx);
  await flush();
  assert.equal(launched, false);
  assert.match(text(draw(tab.render(T, cx))), /Start a Review Job\?/);

  // Second click runs review prompt + launch + win.go("jobs")
  click(tab.render(T, cx), "act-res-review-res-pat", cx);
  await flush();
  assert.equal(launched, true);
  assert.equal(wentTo, "jobs");
});

await test("empty failures, failed read + Try Again, period switch drops stale answers, 2.22 compat", async () => {
  await found("res22", { version: "2.22.5", can: [] });
  let resolve30d;
  stubs.setExec(async (_cmd, args) => {
    const script = args[1] ?? "";
    if (args.includes("30d")) {
      return new Promise((r) => { resolve30d = r; });
    }
    if (script.includes("scorecard.mjs")) return { code: 0, stdout: JSON.stringify({ rows: [] }), stderr: "" };
    if (script.includes("failures.mjs")) {
      // 2.22 outputs raw rows without `class`
      if (args.includes("all")) return { code: 0, stdout: JSON.stringify([{ ts: "2026-12-20T00:00:00Z", delegate: "codex", model: "gpt-6.3-astra", status: "FAILED", error: "model overloaded", label: "222 job" }]), stderr: "" };
      return { code: 0, stdout: "[]", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "boom" };
  });

  const cx = makeCx();
  const tab = new ResultsTab();
  tab.src = "res22";
  tab.init(cx, {}, { src: "res22" });

  // Switch period to 7d before 30d resolves
  click(tab.render(T, cx), "res-p-7d", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /No jobs in this period/);
  assert.match(text(draw(tab.render(T, cx))), /No failed jobs in this period/);

  // Stale 30d arrives and must be dropped
  resolve30d({ code: 0, stdout: JSON.stringify(SCORE_SAMPLE), stderr: "" });
  await flush();
  assert.ok(!text(draw(tab.render(T, cx))).includes("Mistral Flash 5"));

  // Switch to Everything (all) -> 2.22 failure without `class` turns into CAPACITY -> "Provider busy"
  click(tab.render(T, cx), "res-p-all", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Provider busy/);

  // Failed state + Try Again
  await found("res-err", { version: "3.0.0", can: ["scorecard", "failures"] });
  let failNow = true;
  stubs.setExec(async (_cmd, args) => {
    if (failNow) return { code: 1, stdout: "", stderr: "scorecard: broken log" };
    if (args[1]?.includes("scorecard.mjs")) return { code: 0, stdout: JSON.stringify({ rows: [] }), stderr: "" };
    return { code: 0, stdout: "[]", stderr: "" };
  });
  tab.src = "res-err";
  tab.onMachine(cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /broken log/);
  failNow = false;
  click(tab.render(T, cx), "res-retry", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /No failed jobs in this period/);
});

await test("a review text fits on a Windows command line: the oldest failures go first, a short one stays as it is", () => {
  const make = (n, rules) => ["You are reviewing why runs failed.", "", "## Failed runs", "", ...Array.from({ length: n }, (_, i) => `### ${i + 1}. 2026-12-2${i % 9}T10:00:00.000Z agy model → QUOTA\nprompt head:\n` + 'say "hello" to C:\\\\x\n'.repeat(60)), "", "## Current orchestrate §2 (routing + prompt rules)", "", "one rule per line\n".repeat(rules)].join("\n");
  const short = make(2, 10); assert.equal(fitReview(short), short);
  const long = fitReview(make(25, 1500)), size = long.length + (long.match(/["\\]/g)?.length ?? 0);
  assert.ok(size <= 25000, String(size)); assert.match(long, /^You are reviewing/); assert.match(long, /### 1\. 2026/); assert.doesNotMatch(long, /### 25\. 2026/); assert.match(long, /## Current orchestrate/); assert.match(long, /Shortened to fit: the newest \d+ of 25 runs/);
});
done();
