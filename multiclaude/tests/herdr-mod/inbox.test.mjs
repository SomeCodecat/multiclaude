// node inbox.test.mjs — rules for inbox cards (inbox-logic.js).
import assert from "node:assert/strict";
import { readInbox, readAsk, askLine, chatCards, isOld, nextCardChange, OLD_MS } from "../../addons/herdr/mods/multiclaude/inbox-logic.js";
import { DONE_MS, SLEEP_MS } from "../../addons/herdr/mods/multiclaude/mascots-logic.js";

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
const live = { live: true, app: "claude-code", fg: "claude" };

const inboxDoc = (over = {}) => ({
  v: 1,
  terminal: "t1",
  at: T,
  session: "s1",
  cwd: "/home/x/dev/proj",
  model: "claude-opus-5-5",
  turn: { n: 2, state: "ended", startedAt: T - 10_000, endedAt: T - 1000, reason: "answer", ...(over.turn ?? {}) },
  prompt: "fix the bug",
  promptFrom: "person",
  outcome: "Fixed it.",
  final: "Fixed it in full.",
  ask: null,
  ...over,
  turn: { n: 2, state: "ended", startedAt: T - 10_000, endedAt: T - 1000, reason: "answer", ...(over.turn ?? {}) },
});

const actDoc = (mainOver = {}, docOver = {}) => ({
  v: 1,
  terminal: "t1",
  at: T,
  actors: [
    { id: "main", kind: "main", parent: null, label: "act-proj", model: "claude-sonnet-5", state: "reading", detail: "Read a.js", since: T - 2000, ended: null, ...mainOver },
  ],
  context: { usedPct: 37 },
  ...docOver,
});

test("readInbox rejects deleted, malformed and newer documents", () => {
  assert.equal(readInbox(null), null);
  assert.equal(readInbox(undefined), null);
  assert.equal(readInbox([]), null);
  assert.equal(readInbox("inbox"), null);
  assert.equal(readInbox({ v: 1 }), null);
  assert.equal(readInbox({ v: 1, turn: null }), null);
  assert.equal(readInbox({ v: 1, turn: [] }), null);
  assert.equal(readInbox({ v: "1", turn: {} }), null);
  assert.equal(readInbox({ v: NaN, turn: {} }), null);
  assert.equal(readInbox({ v: 2, turn: {} }), null);
  const d = { v: 1, turn: { n: 0, state: "ended" } };
  assert.equal(readInbox(d), d);
});

test("readAsk normalises question, permission, plan, unknown and malformed", () => {
  assert.equal(readAsk(null), null);
  assert.equal(readAsk(undefined), null);
  assert.equal(readAsk([]), null);
  assert.equal(readAsk({}), null);
  assert.equal(readAsk({ kind: "" }), null);
  assert.equal(readAsk({ kind: 42 }), null);
  assert.equal(readAsk({ kind: "question", since: T, questions: "bad" }), null);

  assert.deepEqual(
    readAsk({
      kind: "question",
      since: T,
      questions: [
        null,
        {
          question: "Which DB?",
          header: "Storage",
          options: [null, { label: "Postgres", description: "SQL" }, { label: 123 }],
          multiSelect: true,
        },
        { question: "Proceed?" },
      ],
    }, 5000),
    {
      kind: "question",
      since: T + 5000,
      questions: [
        {
          question: "Which DB?",
          header: "Storage",
          options: [{ label: "Postgres", description: "SQL" }, { label: "", description: "" }],
          multiSelect: true,
        },
        { question: "Proceed?", header: "", options: [], multiSelect: false },
      ],
    },
  );

  assert.deepEqual(
    readAsk({ kind: "permission", since: T, tool: "Bash", detail: "systemctl restart nginx" }, -1000),
    { kind: "permission", since: T - 1000, tool: "Bash", detail: "systemctl restart nginx" },
  );
  assert.deepEqual(
    readAsk({ kind: "permission", tool: 9, detail: null }),
    { kind: "permission", since: null, tool: "", detail: "" },
  );

  assert.deepEqual(
    readAsk({ kind: "plan", since: T, plan: "1. Do X" }, 200),
    { kind: "plan", since: T + 200, plan: "1. Do X" },
  );
  assert.deepEqual(
    readAsk({ kind: "plan", since: T, plan: "" }),
    { kind: "plan", since: T, plan: "" },
  );

  assert.deepEqual(
    readAsk({ kind: "elicitation", since: T, extra: 1 }, 300),
    { kind: "other", since: T + 300 },
  );
});

test("askLine formats one-line captions", () => {
  assert.equal(askLine(null), "");
  assert.equal(askLine({ kind: "question", questions: [{ question: "Line 1\n  line 2" }] }), "Line 1 line 2");
  assert.equal(askLine({ kind: "question", questions: [] }), "Waiting for you");
  assert.equal(askLine({ kind: "permission", tool: "Bash", detail: "systemctl restart nginx" }), "Bash: systemctl restart nginx");
  assert.equal(askLine({ kind: "permission", tool: "Edit", detail: "" }), "Edit");
  assert.equal(askLine({ kind: "permission", tool: "", detail: "some detail" }), "some detail");
  assert.equal(askLine({ kind: "permission", tool: "", detail: "" }), "Waiting for you");
  assert.equal(askLine({ kind: "plan", plan: "steps" }), "Plan ready for your approval");
  assert.equal(askLine({ kind: "other" }), "Waiting for you");
});

test("chatCards handles null/missing state, dead terminals and v: 2 documents", () => {
  assert.deepEqual(chatCards(null, T), []);
  assert.deepEqual(chatCards({}, T), []);
  const state = {
    inbox: {
      t1: { value: inboxDoc(), offset: 0, term: { ...live, live: false } },
      t2: { value: inboxDoc(), offset: 0, term: { live: true, app: "claude-code", fg: "bash" } },
      t3: { value: inboxDoc({ v: 2 }), offset: 0, term: live },
      t4: { value: null, offset: 0, term: live },
    },
    docs: {
      t5: { value: actDoc(), offset: 0, term: { live: true, app: "codex", fg: "codex" } },
      t6: { value: actDoc({}, { v: 2 }), offset: 0, term: live },
    },
  };
  assert.deepEqual(chatCards(state, T), []);
});

test("chatCards combines inbox and activity with offsets, Windows/POSIX cwd, and time rules", () => {
  const state = {
    inbox: {
      "dev/t1": {
        value: inboxDoc({
          at: T - 3000,
          cwd: "C:\\Users\\Sam\\Dev\\herdr-mod-stage\\",
          turn: { n: 4, state: "working", startedAt: T - 8000, endedAt: null, reason: null },
          extraField: "ignored",
        }),
        offset: 2000,
        term: { live: true, app: "claude-code", fg: "pwsh.exe" },
      },
      t2: {
        value: inboxDoc({
          at: T,
          cwd: "/home/x/dev/repo/",
          model: null,
          turn: { n: 0, state: "unknown-state", startedAt: null, endedAt: null, reason: 42 },
          prompt: "",
          promptFrom: null,
          outcome: 123,
          final: undefined,
        }),
        offset: 0,
        term: live,
      },
      t3: {
        value: inboxDoc({
          at: T,
          cwd: "C:\\",
          turn: { n: 1, state: "working", startedAt: T - 2000, endedAt: null, reason: null },
          ask: { kind: "permission", since: T - 500, tool: "Bash", detail: "rm -rf /tmp/x" },
        }),
        offset: 500,
        term: live,
      },
    },
    docs: {
      "dev/t1": {
        value: actDoc({ state: "done", since: T - 4000, detail: "Done step" }, { at: T - 1000, context: { usedPct: 68 } }),
        offset: 2000,
        term: { live: true, app: "claude-code", fg: "pwsh.exe" },
      },
      t3: {
        value: actDoc({ label: "fallback-label", state: "waiting-for-you", detail: "Bash" }, { at: T - 500 }),
        offset: 500,
        term: live,
      },
    },
  };

  const cards = chatCards(state, T);
  assert.equal(cards.length, 3);

  // Order: t3 (waiting because ask is present), dev/t1 (working), t2 (ended because unknown state)
  assert.deepEqual(cards.map((c) => c.address), ["t3", "dev/t1", "t2"]);

  const c3 = cards[0];
  assert.equal(c3.machine, null);
  assert.equal(c3.terminal, "t3");
  assert.equal(c3.project, "fallback-label");   // C:\ falls back to main actor label
  assert.equal(c3.state, "waiting");            // ask overrides turn.state "working"
  assert.deepEqual(c3.ask, { kind: "permission", since: T, tool: "Bash", detail: "rm -rf /tmp/x" });
  assert.equal(c3.at, T + 500);                 // newest of inbox (T+500) and act (T)
  assert.equal(c3.fresh, false);

  const c1 = cards[1];
  assert.equal(c1.machine, "dev");
  assert.equal(c1.terminal, "t1");
  assert.equal(c1.project, "herdr-mod-stage");  // Windows path with trailing backslash
  assert.equal(c1.startedAt, T - 8000 + 2000);
  assert.equal(c1.endedAt, null);
  assert.equal(c1.reason, "");
  assert.equal(c1.contextPct, 68);
  // done started at (T - 4000) + 2000 = T - 2000; still within DONE_MS (5000)
  assert.deepEqual(c1.main, { state: "done", detail: "Done step" });
  assert.equal(c1.until, T - 2000 + DONE_MS);
  assert.equal(c1.at, T - 1000 + 2000);         // activity is newer than inbox
  assert.equal("extraField" in c1, false);

  const c2 = cards[2];
  assert.equal(c2.project, "repo");             // POSIX path with trailing slash
  assert.equal(c2.model, "");
  assert.equal(c2.state, "ended");              // unknown state → ended
  assert.equal(c2.reason, "");
  assert.equal(c2.outcome, "");
  assert.equal(c2.final, "");
  assert.equal(c2.fresh, true);                 // n === 0 and no prompt
  assert.equal(c2.main, null);
  assert.equal(c2.contextPct, null);
});

test("chatCards falls back to terminal id when cwd and main label are empty", () => {
  const state = {
    inbox: {
      "box/t9": { value: inboxDoc({ cwd: "/" }), offset: 0, term: live },
    },
  };
  const [card] = chatCards(state, T);
  assert.equal(card.project, "t9");
  assert.equal(card.machine, "box");
  assert.equal(card.terminal, "t9");
});

test("chatCards creates cards from activity-only terminals with derived state", () => {
  const state = {
    docs: {
      tWait: { value: actDoc({ state: "waiting-for-you", label: "w" }), offset: 0, term: live },
      tWork: { value: actDoc({ state: "testing", label: "work" }), offset: 0, term: live },
      tDone: { value: actDoc({ state: "done", since: T - 6000, label: "d" }), offset: 0, term: live },
      tIdle: { value: actDoc({ state: "idle", since: T - SLEEP_MS - 1, label: "slp" }), offset: 0, term: live },
      tGreet: { value: actDoc({ state: "greeting", label: "g" }), offset: 0, term: live },
      tErr: { value: actDoc({ state: "error", label: "e" }), offset: 0, term: live },
    },
  };
  const cards = chatCards(state, T);
  const byId = new Map(cards.map((c) => [c.address, c]));
  assert.equal(byId.get("tWait").state, "waiting");
  assert.equal(byId.get("tWork").state, "working");
  assert.equal(byId.get("tDone").state, "ended");
  assert.equal(byId.get("tDone").main.state, "idle");       // done expired → idle
  assert.equal(byId.get("tIdle").state, "ended");
  assert.equal(byId.get("tIdle").main.state, "asleep");     // idle expired → asleep
  assert.equal(byId.get("tGreet").state, "ended");
  assert.equal(byId.get("tErr").state, "ended");

  for (const c of cards) {
    assert.equal(c.prompt, "");
    assert.equal(c.outcome, "");
    assert.equal(c.final, "");
    assert.equal(c.ask, null);
    assert.equal(c.fresh, true);
  }
});

test("chatCards ordering: waiting (longest first), working (newest start first), ended (most recent first)", () => {
  const state = {
    inbox: {
      wShort: { value: inboxDoc({ turn: { n: 1, state: "waiting", startedAt: T - 20_000, endedAt: null }, ask: { kind: "plan", since: T - 5_000, plan: "p" } }), offset: 0, term: live },
      wLong:  { value: inboxDoc({ turn: { n: 1, state: "waiting", startedAt: T - 20_000, endedAt: null }, ask: { kind: "plan", since: T - 30_000, plan: "p" } }), offset: 0, term: live },
      rOld:   { value: inboxDoc({ turn: { n: 1, state: "working", startedAt: T - 40_000, endedAt: null } }), offset: 0, term: live },
      rNew:   { value: inboxDoc({ turn: { n: 1, state: "working", startedAt: T - 2_000, endedAt: null } }), offset: 0, term: live },
      eOld:   { value: inboxDoc({ at: T - 50_000, turn: { n: 1, state: "ended", startedAt: T - 60_000, endedAt: T - 50_000 } }), offset: 0, term: live },
      eMid:   { value: inboxDoc({ at: T - 15_000, turn: { n: 0, state: "ended", startedAt: null, endedAt: null } }), offset: 0, term: live },
      eNew:   { value: inboxDoc({ at: T - 3_000, turn: { n: 2, state: "ended", startedAt: T - 10_000, endedAt: T - 3_000 } }), offset: 0, term: live },
    },
  };
  const cards = chatCards(state, T);
  assert.deepEqual(
    cards.map((c) => c.address),
    ["wLong", "wShort", "rNew", "rOld", "eNew", "eMid", "eOld"],
  );
});

test("isOld flags only ended cards inactive longer than threshold", () => {
  assert.equal(isOld(null, T), false);
  assert.equal(isOld({ state: "waiting", at: T - OLD_MS - 10_000, endedAt: null }, T), false);
  assert.equal(isOld({ state: "working", at: T - OLD_MS - 10_000, endedAt: null }, T), false);
  assert.equal(isOld({ state: "ended", at: T - OLD_MS, endedAt: T - OLD_MS }, T), false);
  assert.equal(isOld({ state: "ended", at: T - OLD_MS - 1, endedAt: T - OLD_MS - 1 }, T), true);
  assert.equal(isOld({ state: "ended", at: T - 5_000, endedAt: T - OLD_MS - 1000 }, T), false); // recent activity
  assert.equal(isOld({ state: "ended", at: T - 10_000, endedAt: null }, T, 5_000), true);
  assert.equal(isOld({ state: "ended", at: null, endedAt: null }, T), false);
});

test("chatCards lets an ended chat fall asleep whatever it showed last", () => {
  const card = (state, now) => chatCards({ docs: { t1: { value: actDoc({ state, since: T }), offset: 0, term: live } } }, now)[0];
  for (const state of ["greeting", "typing", "error"]) {
    const soon = card(state, T + 1000);
    assert.equal(soon.state, "ended", state);
    assert.equal(soon.main.state, state);
    assert.equal(soon.until, T + SLEEP_MS, state);
    const later = card(state, T + SLEEP_MS);
    assert.equal(later.main.state, "asleep", state);
    assert.equal(later.until, null, state);
  }
  const busy = card("reading", T + SLEEP_MS * 3);
  assert.equal(busy.state, "working");
  assert.notEqual(busy.main.state, "asleep");
});

test("nextCardChange picks the earliest until or null", () => {
  assert.equal(nextCardChange(null), null);
  assert.equal(nextCardChange([]), null);
  assert.equal(nextCardChange([{ until: null }]), null);
  assert.equal(nextCardChange([{ until: T + 5000 }, { until: null }, { until: T + 1200 }, { until: T + 9000 }]), T + 1200);
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
