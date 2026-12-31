// node chats.test.mjs — tests for ChatCards, Chats, Delegates chat integration, fold button and rail.
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import * as path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STUBS = pathToFileURL(path.join(HERE, "test-stubs.mjs")).href;
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "herdr" || spec === "gpui-kit" || spec === "gpui-base") return { url: ${JSON.stringify(STUBS)}, shortCircuit: true };
  return next(spec, ctx);
}`));

const { tree, setLayout, setFocused, RUNS, setAgents, setTerminals, OVERLAYS, ORDER } = await import(STUBS);
const { Trail } = await import("../../addons/herdr/mods/multiclaude/trail.js");
const { ChatCards, Chats, chatTitle, moodOf } = await import("../../addons/herdr/mods/multiclaude/chats.js");
const { Delegates } = await import("../../addons/herdr/mods/multiclaude/delegates.js");
const { OLD_MS } = await import("../../addons/herdr/mods/multiclaude/inbox-logic.js");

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

// ── tree helpers ──
const text = (n) => (n == null ? "" : typeof n !== "object" ? String(n) : (n.kids ?? []).map(text).join(" "));
const walk = function* (n) { if (n && typeof n === "object") { yield n; for (const k of n.kids ?? []) yield* walk(k); } };
const walkEl = function* (x) {
  const e = x?.__el ?? x;
  if (e && typeof e === "object" && "calls" in e) {
    yield e;
    for (const k of e.kids ?? []) yield* walkEl(k);
  }
};
const call = (n, name) => n.calls?.find((c) => c[0] === name);
const byId = (root, id) => [...walk(root)].find((n) => call(n, "id")?.[1] === id);
const elById = (root, id) => [...walkEl(root)].find((e) => e.calls.find((c) => c[0] === "id")?.[1] === id);
const fireClick = (el) => {
  let stopped = false;
  const cx = { stop_propagation: () => { stopped = true; }, notify: () => {} };
  el.handlers.on_click[0]({}, cx);
  return stopped;
};

const NOW = Date.now();
const MIN = 60_000;
const LIVE_TERM = { live: true, app: "claude-code", fg: "claude" };

const makeInbox = (terminal, over = {}) => ({
  term: LIVE_TERM,
  offset: 0,
  value: {
    v: 1,
    terminal,
    at: NOW - 30_000,
    session: `s-${terminal}`,
    cwd: `/home/x/dev/${terminal}`,
    model: "claude-opus-5-5",
    turn: { n: 2, state: "ended", startedAt: NOW - 60_000, endedAt: NOW - 30_000, reason: "answer", ...(over.turn ?? {}) },
    prompt: "fix the bug",
    promptFrom: "person",
    outcome: "Fixed it.",
    final: "Fixed it in full.",
    ask: null,
    ...over,
    turn: { n: 2, state: "ended", startedAt: NOW - 60_000, endedAt: NOW - 30_000, reason: "answer", ...(over.turn ?? {}) },
  },
});

const makeAct = (terminal, mainOver = {}, docOver = {}) => ({
  term: LIVE_TERM,
  offset: 0,
  value: {
    v: 1,
    terminal,
    at: NOW - 10_000,
    actors: [
      { id: "main", kind: "main", parent: null, label: terminal, model: "claude-sonnet-5", state: "reading", detail: "Read a.js", since: NOW - 5000, ended: null, ...mainOver },
    ],
    context: { usedPct: 35 },
    ...docOver,
  },
});

const makeDelegates = (state, jobs = []) => {
  const d = new Delegates();
  Object.assign(d, {
    feed: { jobs, error: "" },
    here: true,
    hovered: null,
    handle: { focus() {} },
    chats: new ChatCards(() => state),
  });
  return d;
};

const makeJob = (over = {}) => ({
  src: "win",
  id: "j1",
  delegate: "codex",
  model: "gpt-6.1-sol",
  effort: "high",
  label: "build-fix",
  status: "running",
  startedAt: NOW - 45_000,
  endedAt: null,
  step: "▸ testing",
  proof: "",
  cwd: "/x",
  pid: 1,
  tail: [],
  ...over,
});

await test("no documents → same tree for Delegates as empty chat list, no throw", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  setFocused(null);
  const dNull = makeDelegates(null);
  const dEmpty = makeDelegates({ docs: {}, inbox: {}, status: null });
  const tNull = tree(dNull.render());
  const tEmpty = tree(dEmpty.render());
  assert.deepEqual(tNull, tEmpty);
  assert.equal(byId(tNull, "chats-section"), undefined);
  assert.ok(byId(tNull, "mc-column-fold"), "fold button on Jobs header when no chats");
});

await test("waiting, working, ended and old cards render with expected tones, tags, times and Older fold", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  setFocused(null);

  const state = {
    inbox: {
      "dev/t-wait": makeInbox("t-wait", {
        cwd: "/home/x/dev/alpha",
        turn: { n: 1, state: "waiting", startedAt: NOW - 5 * MIN, endedAt: null, reason: null },
        ask: {
          kind: "question",
          since: NOW - 3 * MIN,
          questions: [{
            question: "Which DB should we use?",
            header: "DB",
            options: [
              { label: "Postgres" }, { label: "SQLite" }, { label: "MySQL" }, { label: "DuckDB" }, { label: "Extra5" },
            ],
            multiSelect: false,
          }],
        },
        prompt: "set up database",
        outcome: "",
        final: "",
      }),
      "t-work": makeInbox("t-work", {
        cwd: "/home/x/dev/beta",
        turn: { n: 3, state: "working", startedAt: NOW - 65_000, endedAt: null, reason: null },
        prompt: "run tests",
        outcome: "",
        final: "",
      }),
      "t-end": makeInbox("t-end", {
        cwd: "/home/x/dev/gamma",
        turn: { n: 4, state: "ended", startedAt: NOW - 15 * MIN, endedAt: NOW - 12 * MIN, reason: "answer" },
        prompt: "refactor parser",
        outcome: "Refactored parser cleanly.\nAll tests pass.",
      }),
      "t-old": makeInbox("t-old", {
        at: NOW - OLD_MS - 60_000,
        cwd: "/home/x/dev/ancient",
        turn: { n: 2, state: "ended", startedAt: NOW - OLD_MS - 120_000, endedAt: NOW - OLD_MS - 60_000, reason: "error" },
        prompt: "old task",
        outcome: "",
      }),
    },
    docs: {
      "dev/t-wait": makeAct("t-wait", { state: "waiting-for-you", detail: "" }, { context: { usedPct: 35 } }),
      "t-work": makeAct("t-work", { state: "running-commands", detail: "npm test" }, { context: { usedPct: 72 } }),
      "t-end": makeAct("t-end", { state: "idle", detail: "", since: NOW - 12 * MIN }, { context: { usedPct: 88 } }),
      "t-old": makeAct("t-old", { state: "error", detail: "", since: NOW - OLD_MS - 60_000 }, { at: NOW - OLD_MS - 60_000 }),
    },
  };

  const d = makeDelegates(state);
  const root = tree(d.render());

  const head = byId(root, "chats-head");
  assert.ok(head);
  assert.match(text(head), /Chats/);
  assert.match(text(head), /1 waiting/);
  assert.match(text(head), /1 working/);
  assert.equal(byId(head, "mc-column-fold"), undefined, "the fold button stays with Jobs");
  assert.equal([...walk(root)].filter((n) => call(n, "id")?.[1] === "mc-column-fold").length, 1);

  // Waiting card: border_l(2) in t.blocked, machine tag, ctx 35%, waits 3m, 4 options max
  const cWait = byId(root, "chat-dev/t-wait");
  assert.ok(cWait);
  assert.equal(call(cWait, "border_l")?.[1], 2);
  assert.equal(call(cWait, "border_color")?.[1], "t.blocked");
  assert.equal(text(byId(cWait, "chat-m-dev/t-wait")).trim(), "dev");
  assert.equal(text(byId(cWait, "chat-ctx-dev/t-wait")).trim(), "ctx 35%");
  assert.equal(call(byId(cWait, "chat-ctx-dev/t-wait"), "text_color")?.[1], "t.dim");
  assert.match(text(cWait), /waiting 3m/);
  assert.match(text(cWait), /Which DB should we use\?/);
  assert.match(text(cWait), /Postgres/);
  assert.match(text(cWait), /DuckDB/);
  assert.doesNotMatch(text(cWait), /Extra5/, "options capped at 4");

  // Working card: elapsed time, detail, ctx 72% in t.ansi3, no machine tag
  const cWork = byId(root, "chat-t-work");
  assert.ok(cWork);
  assert.equal(byId(cWork, "chat-m-t-work"), undefined);
  assert.equal(call(byId(cWork, "chat-ctx-t-work"), "text_color")?.[1], "t.ansi3");
  assert.match(text(cWork), /1m05s/);
  assert.match(text(cWork), /npm test/);

  // Ended card: 12m ago, first line of outcome only, ctx 88% in t.blocked
  const cEnd = byId(root, "chat-t-end");
  assert.ok(cEnd);
  assert.equal(call(cEnd, "chat-ctx-t-end"), undefined);
  assert.equal(call(byId(cEnd, "chat-ctx-t-end"), "text_color")?.[1], "t.blocked");
  assert.match(text(cEnd), /12m ago/);
  assert.match(text(cEnd), /Refactored parser cleanly\./);
  assert.doesNotMatch(text(cEnd), /All tests pass/, "collapsed card shows first line only");

  // Older card folded under "Older · 1", expands on click
  const olderToggle = byId(root, "sec-chats-older");
  assert.ok(olderToggle);
  assert.match(text(olderToggle), /Older · 1/);
  assert.equal(byId(root, "chat-t-old"), undefined);

  const raw = d.render();
  fireClick(elById(raw, "sec-chats-older"));
  const rootOpen = tree(d.render());
  const cOld = byId(rootOpen, "chat-t-old");
  assert.ok(cOld);
  assert.match(text(cOld), /error/);
});

await test("waiting permission shows MONO detail and ended refusal/aborted shows reason", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  const state = {
    inbox: {
      "t-perm": makeInbox("t-perm", {
        turn: { n: 1, state: "waiting", startedAt: NOW - 2 * MIN, endedAt: null, reason: null },
        ask: { kind: "permission", since: NOW - 2 * MIN, tool: "Bash", detail: "systemctl restart nginx" },
        prompt: "",
      }),
      "t-abort": makeInbox("t-abort", {
        turn: { n: 1, state: "ended", startedAt: NOW - 3 * MIN, endedAt: NOW - 2 * MIN, reason: "aborted" },
        outcome: "",
        prompt: "",
      }),
    },
    docs: {},
  };
  const cc = new ChatCards(() => state);
  const sec = tree(cc.section({ foreground: "t.foreground", muted: "t.muted", dim: "t.dim", blocked: "t.blocked", working: "t.working", ansi2: "t.ansi2", ansi3: "t.ansi3", border: "t.border", hover: "t.hover", selected: "t.selected", background: "t.background" }, NOW));
  const cPerm = byId(sec, "chat-t-perm");
  assert.match(text(cPerm), /Bash: systemctl restart nginx/);
  const monoEl = [...walk(cPerm)].find((n) => call(n, "font_family")?.[1] === "JetBrains Mono");
  assert.ok(monoEl, "permission detail uses MONO font");
  assert.equal(text(monoEl).trim(), "systemctl restart nginx");
  assert.match(text(byId(sec, "chat-t-abort")), /Interrupted/);
});

await test("activity-only cards (2.22 chats: empty texts, ask null) have no empty lines", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  const state = {
    inbox: {},
    docs: {
      "t-act-work": makeAct("t-act-work", { label: "worker", state: "searching-code", detail: "" }, { context: null }),
      "t-act-end": makeAct("t-act-end", { label: "sleeper", state: "idle", detail: "", since: NOW - 30_000 }, { context: null }),
    },
  };
  const cc = new ChatCards(() => state);
  const t = new Proxy({}, { get: (_o, k) => (typeof k === "string" ? `t.${k}` : undefined) });
  const sec = tree(cc.section(t, NOW));

  const cWork = byId(sec, "chat-t-act-work");
  assert.ok(cWork);
  assert.match(text(cWork), /Searching code/);

  const cEnd = byId(sec, "chat-t-act-end");
  assert.ok(cEnd);
  // Only line 1 (glyph, project, time) should be inside the right-hand v_flex: no empty line 2 or 3.
  const col = cEnd.kids.find((k) => k.tag === "v_flex");
  assert.equal(col.kids.length, 1, `expected only line 1, got ${col.kids.length} lines`);
});

await test("focus click, selected background, hover chevron and expand without focusing", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  setFocused({ terminal: "t-focus" });

  const state = {
    inbox: {
      "t-focus": makeInbox("t-focus", {
        prompt: "first line of prompt",
        outcome: "short outcome",
        final: "full detailed outcome\nsecond line",
      }),
    },
    docs: {},
  };

  const cc = new ChatCards(() => state);
  const t = new Proxy({}, { get: (_o, k) => (typeof k === "string" ? `t.${k}` : undefined) });

  // Selected background on focused card, chevron hidden before hover
  let raw = cc.section(t, NOW);
  let sec = tree(raw);
  assert.equal(call(byId(sec, "chat-t-focus"), "bg")?.[1], "t.selected");
  assert.equal(byId(sec, "chat-exp-t-focus"), undefined);

  // Clicking card focuses it
  RUNS.length = 0;
  fireClick(elById(raw, "chat-t-focus"));
  assert.deepEqual(RUNS, [["pane.focus", { terminal: "t-focus" }]]);

  // Hovering reveals chevron; clicking chevron expands detail and stops propagation
  elById(raw, "chat-t-focus").handlers.on_hover[0](true, { notify() {} });
  raw = cc.section(t, NOW);
  sec = tree(raw);
  assert.ok(byId(sec, "chat-exp-t-focus"));

  RUNS.length = 0;
  const stopped = fireClick(elById(raw, "chat-exp-t-focus"));
  assert.equal(stopped, true);
  assert.deepEqual(RUNS, [], "clicking chevron must not focus the chat");

  sec = tree(cc.section(t, NOW));
  const detail = byId(sec, "chat-detail-t-focus");
  assert.ok(detail);
  assert.match(text(detail), /first line of prompt/);
  assert.match(text(detail), /full detailed outcome/);

  setFocused(null);
});

await test("long texts truncate and non-person prompts are not presented with ›", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  const longProj = "very-long-project-name-that-should-truncate-nicely";
  const longPrompt = "please " + "inspect ".repeat(30);
  const state = {
    inbox: {
      "t-peer": makeInbox("t-peer", {
        cwd: `/home/x/${longProj}`,
        prompt: `<teammate-message from="worker-1">done with part A</teammate-message>`,
        promptFrom: "peer",
        outcome: "line one " + "word ".repeat(30),
      }),
      "t-auto": makeInbox("t-auto", {
        cwd: "/home/x/proj-b",
        prompt: longPrompt,
        promptFrom: "unknown",
        outcome: "ok",
      }),
    },
    docs: {},
  };
  const cc = new ChatCards(() => state);
  const t = new Proxy({}, { get: (_o, k) => (typeof k === "string" ? `t.${k}` : undefined) });
  const sec = tree(cc.section(t, NOW));

  const cPeer = byId(sec, "chat-t-peer");
  assert.ok([...walk(cPeer)].some((n) => call(n, "truncate") && text(n).includes(longProj)));
  assert.doesNotMatch(text(cPeer), /›/, "peer prompt must not use ›");
  assert.match(text(cPeer), /another chat ·/);

  const cAuto = byId(sec, "chat-t-auto");
  assert.doesNotMatch(text(cAuto), /›/, "unknown/auto prompt must not use ›");
  assert.match(text(cAuto), /automatic ·/);
  assert.ok([...walk(cAuto)].some((n) => call(n, "truncate") && text(n).includes("automatic ·")));
});

await test("fold button triggers resize, rail renders with and without cards, preserves state and shortcuts", () => {
  // Unfolded with cards: click fold button
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  const state = {
    inbox: {
      "t-w": makeInbox("t-w", {
        cwd: "/home/x/proj-w",
        turn: { n: 1, state: "waiting", startedAt: NOW - 2 * MIN, endedAt: null, reason: null },
        ask: { kind: "plan", since: NOW - 2 * MIN, plan: "Step 1\nStep 2" },
        prompt: "make a plan",
      }),
      "t-old": makeInbox("t-old", {
        at: NOW - OLD_MS - 10_000,
        cwd: "/home/x/proj-old",
        turn: { n: 1, state: "ended", startedAt: NOW - OLD_MS - 20_000, endedAt: NOW - OLD_MS - 10_000, reason: "answer" },
      }),
    },
    docs: {},
  };
  const jobs = [
    makeJob({ id: "jrun", label: "tests", model: "gpt-6.1-sol", status: "running", step: "[+5s] running pytest" }),
    makeJob({ id: "jdone", label: "old-job", status: "done", endedAt: NOW - 5000 }),
    makeJob({ id: "jsh", label: "shadow", status: "running", shadowOf: "jrun" }),
    makeJob({ id: "jbg", label: "auto-rev", status: "running", background: "shadow" }),
  ];
  const d = makeDelegates(state, jobs);
  d.chats.expanded.add("t-w");
  d.here = false;

  RUNS.length = 0;
  fireClick(elById(d.render(), "mc-column-fold"));
  assert.deepEqual(RUNS, [["layout.resize", { id: "multiclaude", px: 44 }]]);

  // Narrow (rail) with cards & running job
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 44 } }] });
  const railRaw = d.render();
  const rail = tree(railRaw);
  assert.ok(call(rail, "size_full"), "the rail fills the column, whatever its width");
  assert.ok(call(rail, "items_center"));
  assert.ok(byId(rail, "mc-column-fold"));
  assert.equal(call(byId(rail, "mc-column-fold"), "tooltip")?.[1], "Expand column");
  assert.equal(byId(rail, "chats-head"), undefined, "no text headers in rail");
  assert.equal(byId(rail, "jobs-list"), undefined, "no text job rows in rail");

  // Non-old chat in rail, old chat omitted
  const rChat = byId(rail, "rail-chat-t-w");
  assert.ok(rChat);
  assert.equal(call(rChat, "border_color")?.[1], "t.blocked");
  assert.match(call(rChat, "tooltip")?.[1], /proj-w: Plan ready for your approval/);
  assert.equal(byId(rail, "rail-chat-t-old"), undefined);

  // Running non-shadow, non-background job only
  const rJob = byId(rail, "rail-job-win:jrun");
  assert.ok(rJob);
  assert.equal(call(rJob, "tooltip")?.[1], "tests · Running pytest");
  assert.equal(byId(rail, "rail-job-win:jdone"), undefined);
  assert.equal(byId(rail, "rail-job-win:jsh"), undefined);
  assert.equal(byId(rail, "rail-job-win:jbg"), undefined);

  // Width check: no element inside rail exceeds 40 px
  for (const n of walk(rail)) {
    if (call(n, "id")?.[1] === "delegates") continue;
    const w = call(n, "w")?.[1];
    if (typeof w === "number") assert.ok(w <= 40, `rail element ${call(n, "id")?.[1] ?? n.tag} width ${w} <= 40`);
  }

  // Click chat cell focuses chat; click unfold restores column; keyboard shortcuts still wired
  RUNS.length = 0;
  fireClick(elById(railRaw, "rail-chat-t-w"));
  assert.deepEqual(RUNS, [["pane.focus", { terminal: "t-w" }]]);

  RUNS.length = 0;
  fireClick(elById(railRaw, "mc-column-fold"));
  assert.deepEqual(RUNS, [["layout.resize", { id: "multiclaude", px: 300 }]]);

  let stopped = false;
  railRaw.__el.handlers.on_key_down[0]({ key: "r" }, { stop_propagation: () => { stopped = true; }, notify: () => {}, spawn: () => {} });
  assert.equal(stopped, true, "keyboard shortcuts remain active in rail");

  let stopped1 = false;
  railRaw.__el.handlers.on_key_down[0]({ key: "1" }, { stop_propagation: () => { stopped1 = true; }, notify: () => {} });
  assert.equal(stopped1, false, "the rail leaves number keys alone");

  // Unfolding keeps state intact
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  const unfolded = tree(d.render());
  assert.ok(byId(unfolded, "chat-detail-t-w"), "expanded card state survived folding");
  assert.equal(d.here, false, "project filter survived folding");
  assert.equal(d.feed.jobs.length, 4, "jobs survived folding");

  // Rail with neither chats nor running jobs: only unfold button shows
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 44 } }] });
  const emptyRail = tree(makeDelegates(null, []).render());
  assert.ok(byId(emptyRail, "mc-column-fold"));
  assert.equal(byId(emptyRail, "rail-list"), undefined);
});

// ── the list in the left column ──
const agent = (address, over = {}) => ({ address, status: "idle", since: NOW - 60_000, title: "", pane_name: null, space_name: "space", program: { name: "Claude Code", key: "claude" }, app: "claude-code", ...over });
const listLayout = (sidebar, extra = {}) => ({ id: "root", type: "row", children: [
  { id: "sidebar", type: "column", size: { px: sidebar }, children: [{ id: "chats", type: "block", size: { px: 400 }, content: { mod: "multiclaude", props: { role: "chats" } }, ...extra }] },
  { id: "multiclaude", type: "column", size: { px: 300 } }] });
const listView = (state) => Object.assign(Object.create(Chats.prototype), { chats: new ChatCards(() => state, { all: true }), trail: new Trail(), handle: {} });

await test("chatTitle: the pane's name, else the agent's title without its mark; never the program or a path", () => {
  assert.equal(chatTitle(agent("t1", { title: "✳ Fix the login" })), "Fix the login");
  assert.equal(chatTitle(agent("t1", { title: "✳ Fix it", pane_name: "Mine" })), "Mine");
  for (const title of ["✳ Claude Code", "claude", "~/dev/x", "C:\\Users\\x", "sam@dev: ~", ""]) assert.equal(chatTitle(agent("t1", { title })), "", title);
  assert.equal(chatTitle(undefined), "");
});

await test("left list: title first, folder and machine below, agents without documents too, order for agent.next", () => {
  setLayout(listLayout(268));
  setAgents([agent("dev/t1", { title: "✳ Fix the login" }), agent("t7", { title: "Other work", status: "blocked", space_name: "homelab" }), agent("t8", { status: "done", since: null })]);
  try {
    const t = tree(listView({ inbox: { "dev/t1": makeInbox("t1") }, docs: {} }).render());
    assert.match(text(byId(t, "chat-dev/t1")), /Fix the login.*Fixed it\..*t1 · dev/s);
    assert.doesNotMatch(text(byId(t, "chat-dev/t1")), /fix the bug/, "no prompt line in the narrow list");
    assert.match(text(byId(t, "chat-t7")), /^\S* ?Other work 1m Waiting for you.*homelab/s, "the narrow list shows the bare time, its second line says what it waits for");
    assert.ok(byId(t, "chat-t8"), "an agent of unknown age still shows");
    assert.equal(ORDER[0], "t7", "waiting first");
    assert.deepEqual([...ORDER].sort(), ["dev/t1", "t7", "t8"]);
    setLayout(listLayout(44));
    const rail = tree(listView({ inbox: { "dev/t1": makeInbox("t1") }, docs: {} }).render());
    assert.ok(byId(rail, "rail-chat-dev/t1") && byId(rail, "rail-chat-t7"));
    assert.equal(byId(rail, "chats-section"), undefined);
    setAgents([]);
    setLayout(listLayout(268));
    assert.match(text(tree(listView(null).render())), /No open chats/);
  } finally { setAgents([]); setLayout(null); }
});

await test("a chat without activity data gets the mascot of its state; another program none", () => {
  const at = (min) => NOW - min * MIN;
  assert.equal(moodOf({ main: { state: "reading" }, state: "working" }, NOW), "reading");
  assert.equal(moodOf({ state: "waiting" }, NOW), "waiting-for-you");
  assert.equal(moodOf({ state: "working" }, NOW), "thinking");
  assert.equal(moodOf({ state: "ended", endedAt: at(2) }, NOW), "idle");
  assert.equal(moodOf({ state: "ended", endedAt: at(20) }, NOW), "asleep");
  assert.equal(moodOf({ state: "ended", endedAt: null, at: null }, NOW), "asleep");
  assert.equal(moodOf({ state: "working", other: true }, NOW), "");
});

await test("hovering a chat offers the catch-up beside its terminal", () => {
  setLayout(listLayout(268));
  try {
    const v = listView({ inbox: { "dev/t1": makeInbox("t1") }, docs: {} });
    v.chats.hovered = "dev/t1";
    OVERLAYS.length = 0;
    assert.ok(fireClick(elById(v.render(), "chat-sum-dev/t1")), "does not also open the chat");
    const [summary, term] = OVERLAYS[0].layout.children;
    assert.deepEqual(summary.content, { mod: "mc-summary", props: { terminal: "dev/t1" } });
    assert.deepEqual(term.content, { terminal: "dev/t1" });
  } finally { setLayout(null); }
});

await test("the jobs column leaves the chats out only while their own block shows", async () => {
  const { chatsApart, placeOf } = await import("../../addons/herdr/mods/multiclaude/column.js");
  try {
    setLayout(listLayout(268));
    assert.equal(chatsApart(), true);
    assert.deepEqual(placeOf("chats"), { px: 268, hidden: false }, "the column's width, not the block's height");
    setLayout(listLayout(268, { hidden: true }));
    assert.equal(chatsApart(), false);
    setLayout({ id: "root", type: "row", children: [{ id: "multiclaude", size: { px: 300 } }] });
    assert.equal(chatsApart(), false);
  } finally { setLayout(null); }
});

await test("back and forward through the chats, skipping closed ones", () => {
  const go = () => RUNS.at(-1)?.[1]?.terminal;
  setTerminals(["a", "b", "c"].map((address) => ({ address, state: "live" })));
  const trail = new Trail();
  for (const a of ["a", "b", "c"]) trail.visit(a);
  trail.step(-1); assert.equal(go(), "b"); trail.visit("b");
  trail.step(1); assert.equal(go(), "c"); trail.visit("c");
  setTerminals(["a", "c"].map((address) => ({ address, state: "live" })));
  trail.step(-1); assert.equal(go(), "a", "b is closed"); trail.visit("a");
  RUNS.length = 0; trail.step(-1); assert.equal(RUNS.length, 0, "nothing before the first");
  setTerminals([]);
});

await test("mascotWake takes the earlier of its value and nextCardChange, and standalone Chats renders", () => {
  setLayout({ id: "root", children: [{ id: "multiclaude", size: { px: 300 } }] });
  const state = {
    inbox: {},
    docs: {
      "t-done": makeAct("t-done", { state: "done", since: NOW - 1000, ended: NOW - 1000 }, { at: NOW - 1000 }),
    },
  };
  const view = Object.create(Chats.prototype);
  view.chats = new ChatCards(() => state);
  view.handle = {};
  view.mascotWake = NOW + 60_000;

  const t = new Proxy({}, { get: (_o, k) => (typeof k === "string" ? `t.${k}` : undefined) });
  view.chats.section(t, NOW, { view, standalone: true });
  assert.equal(view.mascotWake, NOW - 1000 + 5000);

  const rendered = tree(view.render());
  assert.ok(byId(rendered, "chats-section"));

  const emptyView = Object.create(Chats.prototype);
  emptyView.chats = new ChatCards(() => null);
  emptyView.handle = {};
  const emptyRendered = tree(emptyView.render());
  assert.equal(byId(emptyRendered, "chats-section"), undefined);
});

if (failed > 0) process.exit(1);
console.log("\nall passed");
