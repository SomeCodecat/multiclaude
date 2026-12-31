// node wallets-tab.test.mjs — WalletsTab pure summary/config wording, all 5 sections, actions, states, 2.22/3.0, and stale-drop.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load, stubs, test, done, draw, text, walk, call, click as press, makeCx, flush, found, byId, T } from "./test-kit.mjs";

const { walletRows, walletSummary, autoSwitchText, lastSwitchText, accountNames } = await load("wallets-data.js");
const { WalletsTab } = await load("tab-wallets.js");

const SAMPLE_ACC = JSON.parse(readFileSync(new URL("./samples/acc.json", import.meta.url), "utf8"));
const SAMPLE_USAGE = JSON.parse(readFileSync(new URL("./samples/usage.json", import.meta.url), "utf8"));

const NOW = 1_798_197_500_000; let clicks = 0; Date.now = () => NOW + 400 * clicks;   // the tab reads the clock itself; the sample's days must not run out
const click = (...a) => { clicks++; return press(...a); };   // a person's clicks lie apart
const MIN = 60_000, H = 3600_000, D = 24 * H;
const spend = (runs, tokens, usd = 0) => ({ usd, runs, tokens, approx: usd > 0 });

const sampleState = (now = NOW) => ({
  at: now - 30_000,
  error: null,
  snap: {
    at: now - 30_000,
    ageSec: 30,
    ttlSec: 300,
    claude: { pool: 2, fiveHour: 2, sevenDay: 40.5, fiveHourReset: now + 3 * H, sevenDayReset: now + 4 * D },
    codex: { windows: [{ label: "5h", pct: 20, reset: now + 2 * H }, { label: "wk", pct: 88, reset: now + 3 * D }], exhausted: false, until: null, resets: { count: 1, expiresAt: new Date(2027, 0, 15).getTime() } },
    agy: {
      gemini: { fiveHour: 10, weekly: 24, fiveHourReset: now + H, weeklyReset: now + 4 * D, exhausted: false },
      claude: { fiveHour: 100, weekly: 60, fiveHourReset: now + H, weeklyReset: now + 4 * D, exhausted: true, until: new Date(now + D).setHours(6, 15, 0, 0) },
    },
    vibe: { name: "Mistral\u0020Vibe", installed: true, pct: 78, used: 11.58, amount: 255, currency: "EUR", reset: new Date(2027, 0, 1).getTime(), payg: false, exhausted: false, plan: "Pro", today: spend(1, 500), d7: spend(4, 5000) },
    pi: { installed: true, unlimited: true, today: spend(0, 0), d7: spend(0, 0) },
  },
  acc: SAMPLE_ACC,
  cli: { codex: true, agy: true, pi: true, vibe: true },
  why: { codex: null, agy: null },
});

function makeTab(st, { src = "win", usage = SAMPLE_USAGE, usageBusy = false, usageError = null, bridge = null } = {}) {
  const tab = Object.create(WalletsTab.prototype);
  const goes = [];
  Object.assign(tab, {
    src,
    win: { src, go: (id, params, cx) => goes.push([id, params, cx]) },
    reader: { state: () => st, busy: {}, maybePoll: () => false, poll: () => {}, refresh: async () => ({ ok: true, text: "just now" }) },
    bridge,
    usage,
    usageBusy,
    usageError,
    usageReq: 0,
    mascotText: null,
    docsBy: 0,
    goes,
  });
  return tab;
}

// ── 1. Pure wording functions ──
await test("walletSummary: plenty of room vs nearly full & used up", () => {
  const ok = {
    at: NOW,
    snap: {
      at: NOW,
      claude: { fiveHour: 10, sevenDay: 20 },
      codex: { windows: [{ label: "5h", pct: 15 }, { label: "wk", pct: 30 }], exhausted: false },
    },
    acc: null,
    cli: { codex: true },
  };
  const lines = (rows, st) => walletSummary(rows, st, NOW).map((l) => l.filter(Boolean).join(" | "));
  assert.deepEqual(lines(walletRows(ok, NOW), ok), ["Every limit has room."]);
  assert.deepEqual(lines([{ kind: "agy", name: "Antigravity · Gemini", five: { pct: 99 }, week: { pct: 90 } }, { kind: "vibe", name: "Vibe", month: { pct: 70 } }], ok), ["warn | Almost full | Antigravity Gemini (5 hours, week)"]);
  assert.deepEqual(lines([{ kind: "vibe", name: "Vibe", month: { pct: 70 } }], ok), ["Filling up | Vibe (month)"]);

  const st = sampleState(NOW);
  assert.deepEqual(lines(walletRows(st, NOW), st), ["bad | Full | Antigravity Claude until tomorrow 06:15", "warn | Almost full | Codex (week)"]);
});

await test("a model's own week in the summary: on the account in use, only while a chat uses that model", () => {
  const say = (pct, inUse, active = true) => walletSummary([{ kind: "account", active, name: "maria", scoped: [{ name: "Fable", pct, at: null, inUse }] }, { kind: "codex", name: "Codex", week: { pct: 5 } }], {}, NOW).map((l) => l.slice(1).join(" ").trim()).join("\n");
  assert.equal(say(91, true), "Almost full Fable on maria (week)"); assert.equal(say(100, true), "Full Fable on maria"); assert.equal(say(70, true), "Filling up Fable on maria (week)");
  for (const [pct, inUse, active] of [[91, false, true], [91, true, false], [10, true, true]]) assert.equal(say(pct, inUse, active), "Every limit has room.");
  assert.match(autoSwitchText({ enabled: true }, ["Fable"]), /It also counts Fable’s weekly limit while a chat uses Fable\.$/); assert.doesNotMatch(autoSwitchText({ enabled: true }), /also counts/);
});

await test("autoSwitchText: explains balance, consume-first, and best in plain words", () => {
  const bal = autoSwitchText({ enabled: true, strategy: "balance", threshold: 90, weeklyThreshold: null, balanceGap: 10 });
  assert.match(bal, /evenly over each week.*10 points.*90%/);
  const off = autoSwitchText({ enabled: false, strategy: "balance", threshold: 90, weeklyThreshold: 80, balanceGap: 15 });
  assert.match(off, /^You switch accounts yourself\. When on, .*15 points.*90%.*80%/);
  const cf = autoSwitchText({ enabled: true, strategy: "consume-first", threshold: 85, weeklyThreshold: null });
  assert.match(cf, /whose week resets first.*85%/);
  const best = autoSwitchText({ enabled: true, strategy: "best", threshold: 90, weeklyThreshold: 95 });
  assert.match(best, /most room/);
});

await test("lastSwitchText: formats switch with display names, age, and plain reason", () => {
  const names = new Map([["1", "maria"], ["2", "sam"]]);
  const msg = lastSwitchText({ from: "1", to: "2", reason: "auto: #1 7d 92%/90% at its line -> #2 7d 10%/90%", at: NOW - 2 * H }, names, NOW);
  assert.equal(msg, "Switched from maria to sam 2\u00a0h ago because the weekly limit was almost full.");
  assert.match(lastSwitchText(SAMPLE_ACC.lastSwitch, accountNames(SAMPLE_ACC.accounts), SAMPLE_ACC.lastSwitch.at + 3 * H),
    /Switched from person1 to person2 3\sh ago because weekly use was uneven/);
});

// ── 2. Full render with real-looking data, no raw ids/emails/abbreviations ──
await test("WalletsTab: renders all 5 sections cleanly with no raw model ids, emails, proof lines, or abbreviations", async () => {
  await found("win", { can: [] });
  const cx = makeCx();
  const st = sampleState();
  const tab = makeTab(st);
  const tree = draw(tab.render(T, cx));
  const out = text(tree);

  // 1. Summary + Refresh
  assert.match(out, /Full Antigravity Claude until tomorrow 06:15 Almost full Codex \(week\)/);
  assert.match(out, /Refresh/);
  // 2. Claude accounts + scoped model + auto-switch + last switch
  assert.match(out, /Claude.*2 accounts/);
  assert.match(out, /person1/);
  assert.match(out, /person2/);
  assert.match(out, /Fable 9% this week/);
  assert.match(out, /Use Account/);
  assert.match(out, /In use/);
  assert.match(out, /Switch accounts automatically/);
  assert.match(out, /Switched from person1 to person2/);
  // 3. Other Providers
  assert.match(out, /Other Providers/);
  assert.match(out, /Codex/);
  assert.match(out, /1 unused limit reset \(until 15 Jan\)/);
  const pools = [...walk(tree)].filter((n) => /^tab-pool-/.test(call(n, "id") ?? ""));
  assert.deepEqual(pools.map((n) => call(n, "tooltip")), ["Antigravity · Gemini", "Antigravity · Claude"], "the family is a logo, in words on hover");
  assert.match(JSON.stringify(pools[0]), /logos\/gemini\.svg/); assert.match(JSON.stringify(pools[1]), /logos\/claude\.svg/);
  assert.match(out, /Full, resets/);
  assert.match(out, /Vibe.*78% of the month/); assert.doesNotMatch(out, /Mistral\sVibe/);
  assert.match(out, /€11\.58 of €255/);
  assert.match(out, /pi.*No limit/);
  // 5. Usage
  assert.match(out, /Usage/);
  assert.match(out, /Today.*7 Days.*30 Days.*All Time/);
  assert.match(out, /By provider/);
  assert.match(out, /By model/);
  assert.match(out, /Claude · Fable 5\.2/);
  assert.match(out, /Gemini 4 Neon/);
  assert.match(out, /GPT-6\.3 Astra/);
  assert.match(out, /and 2 more/);
  assert.match(out, /≈ \$ shows what these tokens would cost at list price\. It’s not a bill\./);

  // No raw ids, emails, proof lines, or abbreviations in visible text
  assert.doesNotMatch(out, /claude-fable-5-2|gemini-4-neon-high|gpt-6\.3-astra|mistral-5-0-flash/);
  assert.doesNotMatch(out, /person1@example\.com|person2@example\.com/);
  assert.doesNotMatch(out, /\[dispatch|status=|Quota readout|Who does what|in \/ out split/i);
  assert.doesNotMatch(out, /\b(5h|wk|mo|agy)\b/);

  // Tooltips hold token splits (Read / From cache / Written) and full email
  const provClaude = byId(tree, "u-prov-claude");
  assert.match(call(provClaude, "tooltip"), /Input .* · Cached .* · Output /);
  const accRow0 = byId(tree, "tab-acc-0");
  assert.match(call(accRow0, "tooltip"), /person1@example\.com/);
});

// ── 3. Buttons & confirm flows ──
await test("WalletsTab: Refresh fails when figures are not newer, succeeds when newer; r triggers refresh", async () => {
  await found("win", { can: [] });
  const cx = makeCx();
  const st = sampleState();
  let nextAt = st.snap.at; // first returns same timestamp -> not newer
  const tab = makeTab(st);
  tab.reader = {
    state: () => st,
    busy: {},
    poll: () => {},
    async refresh(name) {
      if (nextAt <= st.snap.at) return { ok: false, text: "No newer limits yet. Try again in a minute." };
      st.snap.at = nextAt;
      return { ok: true, text: "just now" };
    },
  };

  click(tab.render(T, cx), "act-tab-refresh-win", cx);
  await flush();
  assert.equal(stubs.TOASTS.at(-1).level, "warning");
  assert.match(stubs.TOASTS.at(-1).body, /No newer limits/);

  nextAt = NOW + 60_000;
  tab.keys({ key: "r" }, cx);
  await flush();
  assert.equal(stubs.TOASTS.at(-1).level, "success");
  assert.match(stubs.TOASTS.at(-1).body, /just now/);
});

await test("WalletsTab: Use Account asks 'Switch Every Chat?' before calling accounts.mjs switch", async () => {
  await found("dev", { can: [] });
  stubs.CALLS.length = 0;
  stubs.setExec(async (_cmd, args) => {
    const joined = args.join(" ");
    if (joined.includes("switch")) return { code: 0, stdout: "ok", stderr: "" };
    return { code: 0, stdout: JSON.stringify({ accounts: [{ slot: "1", active: true }] }), stderr: "" };
  });
  const cx = makeCx();
  const tab = makeTab(sampleState(), { src: "dev" });
  const el1 = tab.render(T, cx);
  click(el1, "act-tab-sw-dev-1", cx);
  await flush();
  assert.equal(stubs.CALLS.length, 0, "question comes first");
  const el2 = tab.render(T, cx);
  assert.match(text(draw(el2)), /Switch Every Chat\?/);
  click(el2, "act-tab-sw-dev-1", cx);
  await flush();
  assert.ok(stubs.CALLS.some(([, args]) => args.join(" ").includes("switch") && args.join(" ").includes("1")));
});

await test("WalletsTab: Switch accounts automatically toggle calls actions.setAuto", async () => {
  await found("dev", { can: [] });
  stubs.CALLS.length = 0;
  stubs.setExec(async () => ({ code: 0, stdout: "ok", stderr: "" }));
  const cx = makeCx();
  const tab = makeTab(sampleState(), { src: "dev" });
  click(tab.render(T, cx), "auto-switch-toggle", cx);
  await flush();
  assert.ok(stubs.CALLS.some(([, args]) => args.join(" ").includes("config") && args.join(" ").includes("set") && args.join(" ").includes("auto.enabled") && args.join(" ").includes("false")));
});

await test("WalletsTab: Not Set Up lists missing providers and 'Set up' goes to setup tab", () => {
  const cx = makeCx();
  const st = sampleState();
  delete st.snap.codex;
  st.cli.codex = false;
  st.snap.agy = null;
  st.cli.agy = false;
  const tab = makeTab(st);
  const el = tab.render(T, cx);
  const out = text(draw(el));
  assert.match(out, /Not Set Up.*Codex, Antigravity.*Set Up/);
  click(el, "go-setup", cx);
  assert.equal(tab.goes.at(-1)[0], "setup");
});

// ── 4. Three states (reading, failed including 2.22 big log, empty) + 2.22 vs 3.0 + stale drop ──
await test("WalletsTab: three states of limits and usage; 2.22 big log failure keeps limits working", async () => {
  const cx = makeCx();
  // Reading
  const loadingTab = makeTab(null, { usage: null, usageBusy: true });
  const loadingText = text(draw(loadingTab.render(T, cx)));
  assert.match(loadingText, /Loading limits/);
  assert.match(loadingText, /Counting tokens… The first count reads your whole history, so it takes longer\./);

  // Limits failed + usage empty
  const failedTab = makeTab({ at: NOW, snap: null, error: "ssh: connection closed" }, { usage: { ...SAMPLE_USAGE, wallets: [], models: [], totals: { total: 0 } } });
  const failedText = text(draw(failedTab.render(T, cx)));
  assert.match(failedText, /ssh: connection closed.*Try Again/);
  assert.match(failedText, /No usage in this period/);

  // 2.22 large chat log tracker failure keeps limits and accounts intact, plus Retry works
  stubs.setExec(async () => ({ code: 1, stdout: "", stderr: "RangeError: ERR_STRING_TOO_LONG: Cannot create a string longer than 0x1fffffe8 characters" }));
  await found("dev", { version: "2.22.5", can: [] });
  const v222Tab = makeTab(sampleState(), { src: "dev", usage: null });
  v222Tab.loadUsage(cx);
  await flush();
  const v222El = v222Tab.render(T, cx);
  const v222Text = text(draw(v222El));
  assert.match(v222Text, /too large for this version of multiclaude to count/);
  assert.match(v222Text, /Codex/);
  assert.match(v222Text, /Switch accounts automatically/);
  assert.ok(byId(draw(v222El), "usage-retry"), "Try Again button shown");

  // Retry succeeds
  stubs.setExec(async () => ({ code: 0, stdout: JSON.stringify(SAMPLE_USAGE), stderr: "" }));
  click(v222El, "usage-retry", cx);
  await flush();
  assert.match(text(draw(v222Tab.render(T, cx))), /Claude · Fable 5\.2/);
});

await test("WalletsTab: 2.22 vs 3.0 document/script pi gating and single Claude login", async () => {
  await found("dev", { version: "3.0.0", can: ["setup-status", "work"] });
  const docBridge = {
    status: {
      dev: { value: { v: 1, at: NOW - 5_000, wallets: { ...sampleState().snap, pi: undefined } }, offset: 0 },
    },
  };
  const sc30 = { ...sampleState(), snap: null, cli: { codex: true, agy: true, pi: false, vibe: true }, acc: { accounts: [SAMPLE_ACC.accounts[0]], config: null, inUse: [] } };
  const t30 = makeTab(sc30, { src: "dev", bridge: docBridge });
  t30.currentState = function (name) {
    return WalletsTab.prototype.currentState.call(this, name, NOW);
  };
  const out30 = text(draw(t30.render(T, makeCx())));
  assert.doesNotMatch(out30, /\bNo limit\b/, "3.0 doc without pi object omits pi");
  assert.doesNotMatch(out30, /Switch accounts automatically/, "single login shows one line, no auto-switch");
});

await test("WalletsTab: period chips, key p, shared mc.usageView, and discarding stale tracker answers", async () => {
  await found("win", { can: [] });
  await found("dev", { can: [] });
  const cx = makeCx();
  stubs.setShared("mc.usageView", { period: "7d" });

  let resolveOld;
  let resolveNew;
  let callN = 0;
  stubs.setExec(async (_cmd, args) => {
    callN++;
    if (callN === 1) return await new Promise((r) => { resolveOld = r; });
    return await new Promise((r) => { resolveNew = r; });
  });

  const tab = makeTab(sampleState(), { src: "dev", usage: null });
  tab.loadUsage(cx);
  await Promise.resolve();
  // Switch period via key p before first tracker returns
  assert.equal(tab.keys({ key: "p" }, cx), true);
  await Promise.resolve();
  assert.equal(stubs.shared("mc.usageView").period, "30d");

  // Resolve the old "7d" call with distinctive data — must be dropped!
  resolveOld({ code: 0, stdout: JSON.stringify({ ...SAMPLE_USAGE, models: [{ wallet: "claude", model: "claude-opus-4-1", total: 999, in: 1, out: 1, usd: 1 }] }), stderr: "" });
  await flush();
  assert.equal(tab.usage, null, "old period answer discarded");

  // Resolve the current "30d" call
  resolveNew({ code: 0, stdout: JSON.stringify(SAMPLE_USAGE), stderr: "" });
  await flush();
  assert.equal(tab.usage.period, "30d");
  assert.match(text(draw(tab.render(T, cx))), /Claude · Fable 5\.2/);

  // Machine switch also discards an in-flight usage response
  let resolveDev;
  stubs.setExec(async () => await new Promise((r) => { resolveDev = r; }));
  tab.loadUsage(cx);
  await Promise.resolve();
  tab.src = "box2";
  await found("box2", { can: [] });
  tab.onMachine(cx);
  resolveDev({ code: 0, stdout: JSON.stringify({ ...SAMPLE_USAGE, models: [{ wallet: "claude", model: "claude-opus-4-1", total: 10, in: 1, out: 1, usd: 1 }] }), stderr: "" });
  await flush();
  assert.equal(tab.usage, null, "old machine answer discarded");
});

await test("WalletsTab: a count that breaks off shows what was counted before, and why it stopped", async () => {
  await found("dev", { can: [] });
  stubs.setExec(async (_cmd, args) => args.join(" ").includes("--no-scan")
    ? { code: 0, stdout: JSON.stringify({ ...SAMPLE_USAGE, scannedAt: Date.now() - 2 * 86400e3 }), stderr: "" }
    : { code: 1, stdout: "", stderr: "node:buffer:1004\n  return ops.slice(this, start, end);\n\nError: Cannot create a string longer than 0x1fffffe8 characters\n    at Buffer.toString\n  code: 'ERR_STRING_TOO_LONG'\n\nNode.js v26.12.1" });
  const cx = makeCx(), tab = makeTab(sampleState(), { src: "dev" });
  tab.loadUsage(cx); await flush();
  const out = text(draw(tab.render(T, cx)));
  assert.match(out, /Last counted 2 days ago\. One chat log is too large/); assert.match(out, /By provider/); assert.doesNotMatch(out, /Node\.js v/);
});
done();
