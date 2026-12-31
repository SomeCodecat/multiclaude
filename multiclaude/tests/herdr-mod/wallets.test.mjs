// node wallets.test.mjs — mc-status wallets, snapshot marks, pi gating, the Limits pane, and the 44 px rail.
import assert from "node:assert/strict";
import { load, stubs, test, done, draw, text, walk, call, live, click, makeCx, flush, found, byId, T } from "./test-kit.mjs";

const { mergeState, docUsable, snapFromStatus, statusFor } = await load("status-logic.js");
const { walletRows, accountNames } = await load("wallets-data.js");
const { WalletsPanel } = await load("wallets.js");

const NOW = Date.now();
const MIN = 60_000, H = 3600_000, D = 24 * H;
const spend = (runs, tokens, usd = 0) => ({ usd, runs, tokens, approx: usd > 0 });
const account = (slot, active, pct, { email, alias = null, dead = false, disabled = false, scopedPct = 40 } = {}) => ({
  slot,
  active,
  email: email ?? `user${slot}@example.test`,
  alias,
  dead,
  disabled,
  usage: {
    fiveHour: { pct, resetsAt: NOW + 2 * H },
    sevenDay: { pct: pct + 15, resetsAt: NOW + 4 * D },
    scoped: [{ name: "Fable", pct: scopedPct, resetsAt: NOW + 3 * D }],
  },
});

const baseWallets = () => ({
  ttlSec: 300,
  claude: { pool: 2, fiveHour: 12, sevenDay: 34, fiveHourReset: NOW + 2 * H, sevenDayReset: NOW + 4 * D, active: "1", auto: true },
  codex: { windows: [{ label: "5h", pct: 77, reset: NOW + 2 * H }, { label: "wk", pct: 14, reset: NOW + 5 * D }], exhausted: false, until: null },
  agy: {
    gemini: { fiveHour: 10, weekly: 24, fiveHourReset: NOW + H, weeklyReset: NOW + 4 * D, exhausted: false },
    claude: { fiveHour: 100, weekly: 60, fiveHourReset: NOW + H, weeklyReset: NOW + 4 * D, exhausted: true, until: NOW + 130 * MIN },
  },
  vibe: { name: "Mistral\u0020Vibe", installed: true, pct: 42, used: 11.58, amount: 255, currency: "EUR", reset: new Date(2027, 0, 1).getTime(), payg: false, exhausted: false, plan: "Pro", today: spend(1, 500), d7: spend(4, 5000) },
});

const scriptBase = (at = NOW - 20_000) => ({
  at,
  error: null,
  snap: { at, ageSec: 20, ...baseWallets() },
  acc: {
    accounts: [account("1", true, 12, { email: "maria@one.test" }), account("2", false, 8, { email: "sam@two.test" })],
    config: { auto: { enabled: true, threshold: 90, strategy: "least", margin: 5 } },
    inUse: ["Fable"],
  },
  cli: { codex: true, agy: true, pi: true, vibe: true },
  why: { codex: null, agy: null },
});

const makePanel = (st, { src = "win", bridge = null, now = NOW } = {}) => {
  const p = Object.create(WalletsPanel.prototype);
  Object.assign(p, { reader: { state: () => st, busy: {}, poll: () => {} }, src, bridge, hovered: null, handle: {}, follow: () => false });
  p.currentState = (name) => mergeState(st, docSnapForTest(name, bridge, now), now);
  return p;
};

const docSnapForTest = (name, bridge, now) => {
  const key = name === "win" ? "" : name;
  const doc = statusFor(bridge, key);
  if (!doc) return null;
  return snapFromStatus(doc, now, bridge?.status?.[key]?.offset ?? 0);
};

const renderPanel = (st, opts) => draw(makePanel(st, opts).render(makeCx()));

// ── 1. Document vs script selection (mergeState) ──
await test("mergeState: document only returns doc snapshot before script answers", () => {
  const doc = { v: 1, at: NOW - 10_000, wallets: baseWallets() };
  const docSnap = snapFromStatus(doc, NOW, 0);
  const st = mergeState(null, docSnap, NOW);
  assert.equal(st.fromDoc, true);
  assert.equal(st.snap.claude.fiveHour, 12);
  assert.equal(st.acc, null);
});

await test("mergeState: script only keeps script state untouched", () => {
  const sc = scriptBase();
  const st = mergeState(sc, null, NOW);
  assert.equal(st.snap, sc.snap);
  assert.ok(!st.fromDoc);
});

await test("mergeState: both present — newer at wins in both directions", () => {
  const olderDoc = snapFromStatus({ v: 1, at: NOW - 120_000, wallets: { ...baseWallets(), claude: { fiveHour: 10, sevenDay: 20 } } }, NOW, 0);
  const newerRefresh = scriptBase(NOW - 10_000);
  newerRefresh.snap.claude.fiveHour = 99;
  const s1 = mergeState(newerRefresh, olderDoc, NOW);
  assert.equal(s1.fromDoc, false);
  assert.equal(s1.snap.claude.fiveHour, 99);

  const newerDoc = snapFromStatus({ v: 1, at: NOW - 2_000, wallets: { ...baseWallets(), claude: { fiveHour: 55, sevenDay: 60 } } }, NOW, 0);
  const s2 = mergeState(newerRefresh, newerDoc, NOW);
  assert.equal(s2.fromDoc, true);
  assert.equal(s2.snap.claude.fiveHour, 55);
  assert.equal(s2.acc.accounts.length, 2, "keeps script accounts");
});

await test("mergeState: at: 0 and old document (> 30 min) fall back to script", () => {
  assert.equal(snapFromStatus({ v: 1, at: 0, wallets: baseWallets() }, NOW, 0), null);
  const oldDoc = snapFromStatus({ v: 1, at: NOW - 31 * MIN, wallets: { ...baseWallets(), claude: { fiveHour: 88, sevenDay: 88 } } }, NOW, 0);
  assert.equal(docUsable(oldDoc, NOW), false);
  const sc = scriptBase(NOW - 5_000);
  const st = mergeState(sc, oldDoc, NOW);
  assert.equal(st.snap.claude.fiveHour, 12);
  assert.ok(!st.fromDoc);
});

await test("mergeState: document gone switches back to script", () => {
  const sc = scriptBase(NOW - 5_000);
  const doc = snapFromStatus({ v: 1, at: NOW - 1_000, wallets: { ...baseWallets(), claude: { fiveHour: 71, sevenDay: 72 } } }, NOW, 0);
  assert.equal(mergeState(sc, doc, NOW).snap.claude.fiveHour, 71);
  assert.equal(mergeState(sc, null, NOW).snap.claude.fiveHour, 12);
});

await test("machine keys: '' maps to win, 'dev' maps to dev, 'wsl' has no doc unless keyed 'wsl'", () => {
  const bridge = {
    status: {
      "": { value: { v: 1, at: NOW - 5_000, wallets: { ...baseWallets(), claude: { fiveHour: 21, sevenDay: 22 } } }, offset: 1000 },
      dev: { value: { v: 1, at: NOW - 5_000, wallets: { ...baseWallets(), claude: { fiveHour: 33, sevenDay: 44 } } }, offset: 0 },
    },
  };
  assert.match(text(renderPanel(null, { bridge, src: "win", now: NOW })), /21%/);
  assert.match(text(renderPanel(null, { bridge, src: "dev", now: NOW })), /33%/);
  assert.match(text(renderPanel(null, { bridge, src: "wsl", now: NOW })), /Loading limits/);
  assert.ok(statusFor(bridge, "wsl") === null);
});

// ── 2. Snapshot marks & plain words ──
await test("agyStale keeps row dim and tooltip 'Last known limits, … old'", () => {
  const sc = scriptBase(NOW - 40 * MIN);
  sc.snap.at = NOW - 40 * MIN;
  sc.snap.agyStale = "agy /usage timed out";
  const p = renderPanel(sc);
  const agyRow = [...walk(p)].find((n) => /^wr-/.test(call(n, "id") ?? "") && [...walk(n)].some((x) => call(x, "tooltip") === "Antigravity · Gemini"));
  assert.ok(agyRow);
  assert.doesNotMatch(text(agyRow), /~/);
  assert.match(call(agyRow, "tooltip"), /Last known limits, 40 min old.*agy \/usage timed out/);
});

await test("vibe.stale keeps row dim with 'Last known limits, … old' and plain-words error", () => {
  for (const [err, expected] of [
    [{ kind: "timeout", ms: 15000 }, /timed out after 15s/],
    [{ kind: "http", code: 502, detail: "billing/budget" }, /HTTP 502/],
    [{ kind: "credentials", detail: "expired" }, /could not get credentials/],
  ]) {
    const sc = scriptBase();
    sc.snap.vibe = { ...baseWallets().vibe, stale: true, budgetAt: NOW - 40 * MIN, budgetError: err };
    const p = renderPanel(sc);
    const vibeRow = [...walk(p)].find((n) => /^wr-/.test(call(n, "id") ?? "") && /Vibe/.test(text(n)));
    assert.ok(vibeRow);
    assert.doesNotMatch(text(vibeRow), /~/);
    const tip = call(vibeRow, "tooltip");
    assert.match(tip, /Last known limits, 40 min old/);
    assert.match(tip, expected);
  }
});

await test("vibe.signedIn === false shows 'Signed out' instead of 'Budget unknown'", () => {
  const sc = scriptBase();
  sc.snap.vibe = { name: "Mistral\u0020Vibe", installed: true, pct: null, signedIn: false, today: spend(0, 0), d7: spend(1, 200) };
  const p = renderPanel(sc);
  assert.match(text(p), /Signed out/);
  assert.doesNotMatch(text(p), /Budget unknown/);
});

await test("codex.resets shows in tooltip; exhausted until shows 'Used up, back in …' in t.blocked", () => {
  const sc = scriptBase();
  const exp = new Date(2027, 0, 15).getTime();
  sc.snap.codex.resets = { count: 1, expiresAt: exp };
  sc.snap.codex.exhausted = true;
  sc.snap.codex.until = NOW + 130 * MIN;
  const rows = walletRows(sc, NOW);
  const codexRow = rows.find((r) => r.kind === "codex");
  assert.match(codexRow.usedUp, /Full, resets in 2\s?h 10\s?min/);
  assert.match(codexRow.tip, /1 unused limit reset \(until 15 Jan\)/);
  const agyClaude = rows.find((r) => r.name === "Antigravity · Claude");
  assert.match(agyClaude.usedUp, /Full, resets in 2\s?h 10\s?min/);

  const p = renderPanel(sc);
  assert.match(text(p), /Full, resets in 2\s?h 10\s?min/);
  const fullEl = [...walk(p)].find((n) => /^wfull-/.test(call(n, "id") ?? ""));
  assert.equal(call(fullEl, "text_color"), "t.blocked");
});

// ── 3. pi rule (document vs script) ──
await test("pi: document path shows pi only with snap.pi object; script path keeps cli.pi", () => {
  const wNoPi = baseWallets();
  const bridgeOff = { status: { "": { value: { v: 1, at: NOW - 5_000, wallets: wNoPi }, offset: 0 } } };
  const scCliPi = { ...scriptBase(), snap: null, cli: { codex: true, agy: false, pi: true, vibe: true } };
  assert.doesNotMatch(text(renderPanel(scCliPi, { bridge: bridgeOff })), /\bNo limit\b/);

  const bridgeOn = { status: { "": { value: { v: 1, at: NOW - 5_000, wallets: { ...wNoPi, pi: { installed: true, unlimited: true, today: spend(0, 0), d7: spend(0, 0) } } }, offset: 0 } } };
  assert.match(text(renderPanel(scCliPi, { bridge: bridgeOn })), /\bpi\b.*No limit/);

  const sc222 = scriptBase();
  delete sc222.snap.pi;
  sc222.cli.pi = true;
  assert.match(text(renderPanel(sc222)), /\bpi\b.*No limit/);
});

// ── 4. Pane layout, accounts, scoped models, keys & click ──
await test("pane: Limits header, machine label only when >1 machine, duplicate account names, no emails in visible text", async () => {
  await found("win", { can: [] });
  stubs.setMachines([]);
  const sc = scriptBase();
  sc.acc.accounts = [
    account("1", true, 12, { email: "maria@one.test", scopedPct: 91 }),
    account("2", false, 8, { email: "maria@two.test", scopedPct: 20 }),
    account("3", false, 15, { email: "dead@three.test", dead: true }),
  ];
  const oneMachine = renderPanel(sc);
  const oneText = text(oneMachine);
  assert.match(oneText, /^Limits\b/);
  assert.doesNotMatch(oneText, /This PC/);
  assert.match(oneText, /5 hours/);
  assert.match(oneText, /Week/);
  assert.match(oneText, /42% of the month/);
  assert.match(oneText, /maria \(2\)/);
  assert.match(oneText, /Fable 91%/);
  assert.doesNotMatch(oneText, /maria@|dead@|5h|wk|mo\b|AGY/, "no raw emails or abbreviations visible");

  // One line between two providers, none inside one: Claude with its accounts and Fable rows, Antigravity's two wallets.
  const order = [...walk(oneMachine)].map((n) => call(n, "id") ?? "").filter((id) => /^(wd|wr|ws)-/.test(id)).map((id) => (id.startsWith("wd") ? "|" : id.startsWith("ws") ? "model" : walletRows(sc, NOW)[Number(id.slice(3))].kind)).join(" ");
  assert.equal(order, "claude account model account model account model | codex | agy agy | vibe | pi");

  // Full email is in the tooltip; Fable's own week is a row under its account
  const accRow = byId(oneMachine, "wr-1");
  assert.match(call(accRow, "tooltip"), /maria@one\.test/);
  assert.match(oneText, /maria.*?Fable 91%.*?maria \(2\).*?Fable 20%/s, "each account's own Fable week, right below it");
  assert.match(call(byId(oneMachine, "ws-1-0"), "tooltip"), /A chat uses it now, so automatic switching counts it/);
  assert.match(call(byId(oneMachine, "wsw-1-0"), "tooltip"), /^Fable’s week: 91% used, /);

  // >1 machine shows machine label
  await found("dev", { can: [] });
  const twoMachines = renderPanel(sc, { src: "dev" });
  assert.match(text(twoMachines), /Limits · dev/);
  stubs.setMachines([]);
});

await test("pane: hover on usable account offers 'Use Account', asks 'Switch Every Chat?', then switches", async () => {
  await found("dev", { can: [] });
  stubs.CALLS.length = 0;
  stubs.setExec(async (cmd, args) => {
    const joined = args.join(" ");
    if (joined.includes("accounts.mjs") && joined.includes("switch")) return { code: 0, stdout: "ok", stderr: "" };
    return { code: 0, stdout: JSON.stringify({ accounts: [{ slot: "2", active: true }] }), stderr: "" };
  });
  const cx = makeCx();
  const sc = scriptBase();
  const p = makePanel(sc, { src: "dev" });
  const el1 = p.render(cx);
  const row2 = live(el1, "wr-2");
  row2.handlers.on_hover[0](true, cx);
  const el2 = p.render(cx);
  assert.match(text(draw(el2)), /Use Account/);

  click(el2, "act-panel-sw-dev-2", cx);
  await flush();
  assert.equal(stubs.CALLS.length, 0, "first press only asks");
  const el3 = p.render(cx);
  assert.match(text(draw(el3)), /Switch Every Chat\?/);

  click(el3, "act-panel-sw-dev-2", cx);
  await flush();
  assert.ok(stubs.CALLS.some(([, args]) => args.join(" ").includes("switch") && args.join(" ").includes("2")));
});

await test("pane: click opens Wallets window, r reads again, o opens window", () => {
  stubs.OVERLAYS.length = 0;
  const cx = makeCx();
  let polled = 0;
  let opened = 0;
  const p = makePanel(scriptBase());
  p.reader.poll = () => { polled++; };
  const origOpen = p.openWindow.bind(p);
  p.openWindow = () => { opened++; origOpen(); };
  const root = live(p.render(cx), "wallets");
  root.handlers.on_key_down[0]({ key: "r" }, cx);
  assert.equal(polled, 1);
  root.handlers.on_key_down[0]({ key: "o" }, cx);
  assert.equal(opened, 1);
  assert.equal(stubs.OVERLAYS.at(-1).props.tab, "wallets");
  assert.equal(stubs.OVERLAYS.at(-1).props.params.src, "win");

  click(p.render(cx), "wallets", cx);
  assert.equal(opened, 2);
});

// ── 5. Documents wait & 44 px rail ──
await test("a new view reads the documents before it runs a script, but not for ever", () => {
  const polls = [];
  const p = Object.assign(Object.create(WalletsPanel.prototype), {
    src: "win",
    bridge: { status: {} },
    mascotText: undefined,
    docsBy: NOW + 3000,
    reader: { maybePoll: (name, _cx, usable) => { polls.push([name, usable]); return true; } },
  });
  assert.equal(p.maybePoll({}, NOW), false);
  assert.deepEqual(polls, []);
  assert.equal(p.maybePoll({}, NOW + 3000), true, "no documents after the wait: the script");
  p.mascotText = null;
  assert.equal(p.maybePoll({}, NOW), true, "read, and there is none: at once");
  assert.deepEqual(polls, [["win", false], ["win", false]]);
});

await test("narrow() rail: short names <= 36 px at 9 px, highest % or 'full' in t.blocked, no %, <= 40 px", () => {
  stubs.setLayout({ id: "root", children: [{ id: "body", children: [{ id: "multiclaude", size: { px: 44 } }] }] });
  try {
    const sc = scriptBase();
    sc.snap.pi = { installed: true, unlimited: true, today: spend(0, 0), d7: spend(0, 0) };
    sc.snap.vibe.pct = 4.5;
    sc.snap.agy.unknown = { fiveHour: null, weekly: null, exhausted: false };
    const rail = renderPanel(sc);
    const fullText = text(rail);
    assert.doesNotMatch(fullText, /Limits|5 hours|Week|Fable|maria|sam/, "no header text, no accounts, no scoped rows");
    assert.doesNotMatch(fullText, /%/, "no % sign in rail cells");
    const cells = [...walk(rail)].filter((n) => /^wr-\d+$/.test(call(n, "id") ?? ""));
    // claude (34), codex (77), agy gemini (24), agy claude (full), agy unknown (–), vibe (4.5), pi (∞) = 7 cells
    assert.equal(cells.length, 7);
    assert.equal(text(cells[0]).trim(), "Claude 34");
    assert.equal(text(cells[1]).trim(), "Codex 77");
    assert.equal(text(cells[2]).trim(), "AG Gem 24");
    assert.equal(text(cells[3]).trim(), "AG Cla Full");
    assert.equal(text(cells[4]).trim(), "AG Unk –");
    assert.equal(text(cells[5]).trim(), "Vibe 4.5");
    assert.equal(text(cells[6]).trim(), "pi ∞");

    assert.match(call(cells[0], "tooltip"), /Claude: 5 hours 12%.*\. Week 34%/);
    assert.match(call(cells[3], "tooltip"), /Antigravity · Claude.*Full, resets in/);

    for (const n of walk(rail)) {
      const w = call(n, "w");
      if (typeof w === "number") assert.ok(w <= 40, `width ${w} > 40`);
      const mw = call(n, "max_w");
      if (typeof mw === "number") assert.ok(mw <= 40, `max_w ${mw} > 40`);
    }
  } finally {
    stubs.setLayout(null);
  }
});

await test("accountNames: deduplicates identical local-parts with (2)", () => {
  const m = accountNames([
    { slot: "1", alias: "", email: "maria@a.test" },
    { slot: "2", alias: "", email: "maria@b.test" },
    { slot: "3", alias: "work", email: "maria@c.test" },
  ]);
  assert.equal(m.get("1"), "maria");
  assert.equal(m.get("2"), "maria (2)");
  assert.equal(m.get("3"), "work");
});

done();
