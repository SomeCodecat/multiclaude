// Job views under Node. Every scan, file read and action stays inside the test doubles.
import assert from "node:assert/strict";
import { register } from "node:module";
import { load, stubs, test, done, T, draw, text, byId, call, live, click, makeCx, flush, tick, found, walk } from "./test-kit.mjs";

// Supply a focused project, and keep the mascot engine away from the real filesystem.
const stub = JSON.stringify(new URL("./test-stubs.mjs", import.meta.url).href);
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(s, c, next) {
  const mock = (code) => ({ url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true });
  if (s === "herdr") return mock('export * from ${stub}; import {shared} from ${stub}; export const spaces = () => shared("test.spaces") ?? [];');
  if (s === "fs/promises" && c.parentURL.endsWith("/mascots.js")) return mock("export const mkdir = () => new Promise(() => {});");
  return next(s, c);
}`));
// test-stubs only provides TextView.new. Record the Markdown passed to the native factory.
stubs.TextView.markdown = (id, md) => stubs.TextView.new().id(id).child(md);
const data = await load("jobs-data.js"), nav = await load("nav.js");
const { actions, phaseOf } = await load("actions.js");
const { Delegates } = await load("delegates.js");
const { JobsTab, deletable } = await load("tab-jobs.js");
const { JobPage } = await load("page-job.js");
const { cameTo, chatOf, advice } = await load("job-card.js");
const { facts, priceOf } = await load("job-row.js");
const NOW = Date.now();
const project = "/home/person/project";
const job = (id, extra = {}) => ({
  id, src: "win", label: "Review the parser", model: "gemini-4-hydrogen-high", delegate: "agy",
  startedAt: NOW - 360000, status: "running", project, cwd: project, step: "[+3s] ⚙ read_file main.js", ...extra,
});
const running = job("j-secret");
const finished = job("j-finished", { status: "done", label: "Update the docs", proof: "[dispatch agy status=SUCCESS]",
  result: "All checks passed.", endedAt: NOW, tokens: 331900, cost: 1.42, costKind: "list" });
const failed = job("j-failed", { status: "failed", endedAt: NOW, proof: "[dispatch agy status=QUOTA]", label: "Review billing" });
const helper = job("agent-child", { delegate: "claude", file: "log", model: "claude-sonnet-5-6", label: "Check headings" });
const shadow = job("j-shadow", { shadowOf: running.id, label: "Shadow review" });
const auto = job("j-other", { background: "shadow-judge", label: "Judge" });
const remote = job("j-remote", { src: "dev", label: "Fix login", model: "gpt-6.3-astra", delegate: "codex" });
const win = { go(...args) { this.to = args; }, back(cx) { this.returned = cx; } };
const json = (o) => ({ stdout: JSON.stringify(o), stderr: "", code: 0 });
const bad = { stdout: "", stderr: "Error: Connection lost", code: 1 };
const scan = (jobs = [], agents = []) => json({ jobs, agents });
const stubFiles = (meta, md = "", log = []) => json({ meta, md, log });
const isScan = (args) => args.some((s) => s.includes("withAgents"));
const layout = (px, hidden = false) => stubs.setLayout({ id: "multiclaude", size: { px }, hidden });
const pane = (jobs) => Object.assign(new Delegates(), { feed: { jobs }, handle: {}, here: true,
  chats: { section: () => null, railCells: () => [] } });
const render = (v, cx) => v instanceof Delegates ? v.render(cx) : v.render(T, cx);
const visible = (v, cx = makeCx()) => text(draw(render(v, cx)));
const hit = async (v, id, cx) => { click(render(v, cx), id, cx); await flush(); assert.ifError(cx.error); };
const plain = (s) => assert.doesNotMatch(s, /j-secret|j-finished|j-failed|\[dispatch|QUOTA|SUCCESS|gemini-4-|claude-sonnet|\/home\/person/);
const startPage = (j, cx) => { const p = new JobPage(); p.init(cx, { job: j }, win); return p; };
const calls = [];
for (const name of ["stop", "moreTime", "takeOver", "throwAway"]) {
  actions[name] = async (job) => { calls.push([name, job.id]); return { ok: true }; };
}

await test("group sorts without mutation, uses the project, keeps helpers and separates other live work", () => {
  const rows = [finished, running, failed, remote, auto, shadow, { ...helper, startedAt: NOW }, { ...finished, src: "dev" }];
  const ctx = { folder: project, src: "win" };
  const g = data.group(rows, { ctx, here: true, now: NOW });
  assert.deepEqual(g.running.map(data.jobKey), ["win:agent-child", "win:j-secret"]);
  assert.deepEqual(g.waiting, [remote]);
  assert.deepEqual(g.look, [failed]);
  assert.deepEqual(g.finished, [finished]);
  assert.equal(rows[0], finished);
  const all = data.group(rows, { ctx, here: false, looked: ["win:j-failed"], now: NOW });
  assert.equal(all.running.length, 3);
  assert.equal(all.finished.length, 3);
  assert.equal(all.look.length, 0);
  assert.equal(data.group([failed], { now: NOW + 2 * 86400000 }).finished.length, 1);
});

await test("marking seen is machine-specific, moves repeats to the front and keeps 300", () => {
  data.markLooked(Array.from({ length: 305 }, (_, i) => job(String(i))));
  data.markLooked([job("50"), job("50"), job("50", { src: "dev" })]);
  assert.equal(data.lookedIds().length, 300);
  assert.deepEqual(data.lookedIds().slice(0, 3), ["win:50", "dev:50", "win:0"]);
  stubs.setShared("mc.looked", []);
});

await found("win", { can: ["take-drop"] });
await test("one scan for both views, initially reading, idle at 12 seconds, live at 2, helper wakes once", async () => {
  let now = NOW, scans = 0, rows = [];
  const real = Date.now;
  Date.now = () => now;
  const cx = makeCx(), other = makeCx();
  stubs.setExec((_cmd, args) => { scans++; assert.deepEqual(args.slice(-3), [String(data.LIMIT), "2", "1"]); return scan(rows); });
  const tab = new JobsTab(), d = new Delegates();
  try {
    tab.init(cx, {}, win);
    d.init(other);
    assert.match(visible(tab), /Loading…/);
    assert.match(visible(d), /Loading…/);
    await flush();
    assert.equal(scans, 1);
    assert.match(visible(tab), /No jobs yet/);
    assert.match(visible(d), /No jobs yet Jobs appear here when Claude hands over work/);
    const before = other.notified;
    now += 11000; tick(other); tick(cx); await flush();
    assert.ok(other.notified > before);
    assert.equal(scans, 1);
    rows = [running];
    now += 1000; tick(cx); tick(other); await flush();
    assert.equal(scans, 2);
    now += 1000; tick(cx); await flush(); assert.equal(scans, 2);
    now += 1000; tick(other); await flush(); assert.equal(scans, 3);
    data.helpersChanged(cx, [running.id, "missing"]);
    data.helpersChanged(other, ["missing"]);
    await flush(); assert.equal(scans, 4);
    assert.ifError(cx.error); assert.ifError(other.error);
  } finally { Date.now = real; d.close(); tab.close(); }
});

await test("changed sources discard a late scan, failed reads retry and previous jobs stay while reading", async () => {
  let finish;
  const cx = makeCx();
  stubs.setExec(() => new Promise((resolve) => { finish = resolve; }));
  data.refresh(cx); await flush();
  assert.equal(data.feed.jobs[0].id, running.id);
  await found("dev", { version: "2.22.5", can: [] });
  stubs.setExec((_cmd, _args, opts) => opts.on ? scan([remote]) : bad);
  finish(scan([failed])); await flush();
  const d = pane([]); d.feed = data.feed;
  const tab = new JobsTab(); tab.init(cx, {}, win);
  for (const v of [tab, d]) {
    assert.match(visible(v), /Connection lost/);
    assert.match(visible(v), /Fix login/);
    assert.doesNotMatch(visible(v), /Review billing/);
  }
  await hit(d, "jobs-retry", cx);
  stubs.setExec(() => scan());
  await hit(tab, "history-retry", cx);
  assert.match(visible(tab), /No jobs yet/);
  assert.doesNotMatch(visible(d), /Connection lost/);
});

await test("pane headings, project preference, limit, offline dot, links and navigation", async () => {
  await found("away", {}, "offline");
  layout(346);
  stubs.setFocused({ space: "s", agent: "a" });
  stubs.setShared("test.spaces", [{ id: "s", folder: project }]);
  const cx = makeCx(), history = Array.from({ length: 13 }, (_, i) => ({ ...finished, id: "f" + i, label: "Past " + i }));
  const d = pane([running, failed, remote, shadow, auto, ...history]);
  const root = draw(d.render());
  assert.match(text(root), /Jobs This Project All Running .*Running in Other Projects .*on dev.*Needs Review Mark as Seen .*Finished .*Show All Jobs/);
  assert.doesNotMatch(text(root), /away|Shadow review|Judge|Past 12/);
  plain(text(root));
  assert.equal(call(byId(root, "jobs-offline"), "tooltip"), "Can’t reach away. Jobs there don’t show here.");
  const ids = [...walk(root)].map((n) => call(n, "id")).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length);
  const w = {}; nav.windowOpened(w);
  for (const [id, tab] of [["jobs-all", "jobs"], ["jobs-more", "jobs"], ["jobs-offline", "setup"]]) {
    await hit(d, id, cx);
    const request = nav.takeRequest(w);
    assert.equal(request.tab, tab);
  }
  assert.ok(!byId(root, "jobs-new"), "no form to hand out a task"); assert.equal(d.keys({ key: "n" }, cx), false);
  for (const [key, tab] of [["o", "jobs"]]) {
    assert.equal(d.keys({ key }, cx), true);
    assert.equal((nav.takeRequest(w)).tab, tab);
  }
  await hit(d, "jobs-scope-1", cx);
  assert.equal(localStorage.getItem("mc.jobs.scope"), "all");
  assert.doesNotMatch(visible(d), /Running in Other Projects/);
  await hit(d, "jobs-scope-0", cx);
  layout(44);
  assert.equal(text(byId(draw(d.render()), "rail-look")), "1");
  await hit(d, "rail-look", cx);
  assert.deepEqual(nav.takeRequest(w), { tab: "jobs", params: { filter: "look" } });
  await hit(d, "rail-job-dev:j-remote", cx);
  assert.deepEqual(nav.takeRequest(w), { tab: "jobs", params: { open: "dev:j-remote" } });
  nav.windowClosed(w);
  layout(200);
  await hit(d, "jobs-seen", cx);
  assert.doesNotMatch(visible(d), /Needs Review/);
  stubs.setShared("mc.looked", []);
});

await test("pi's copies hang under the job they repeat: a job, a Claude helper, one that moved on; alone only while they run", async () => {
  const pi = (id, shadowOf, extra = {}) => job(id, { delegate: "pi", model: "local/qwen3-coder-high", shadowOf, label: "shadow · Whatever", timeout: 1200, ...extra });
  const moved = job("j-old", { status: "failed", movedTo: "j-new", endedAt: NOW, label: "Fix the search" }), next = job("j-new", { label: "Fix the search" });
  const list = [running, finished, helper, moved, next, pi("c1", running.id), pi("c2", "child"), pi("c3", "j-old"),
    pi("c4", finished.id, { status: "timeout", endedAt: NOW, proof: "[dispatch pi status=TIMEOUT]" }), pi("c5", "nobody"), pi("c6", "nobody", { status: "done", endedAt: NOW })];
  const { of, alone } = data.copiesOf(list);
  assert.deepEqual([...of].map(([k, v]) => [k, v.map((j) => j.id).join()]).sort(), [["win:agent-child", "c2"], ["win:j-finished", "c4"], ["win:j-new", "c3"], ["win:j-secret", "c1"]]);
  assert.deepEqual([...alone].map((j) => j.id).sort(), ["c5", "c6"]);
  assert.equal(data.copiesOf([{ ...running, src: "dev" }, pi("c1", running.id)]).of.size, 0, "the same id on another machine is another job");

  const d = pane(list), cx = makeCx(), ids = [...walk(draw(d.render()))].map((n) => call(n, "id")).filter((id) => /^(job|copy)-/.test(id ?? ""));
  for (const [copy, of] of [["c1", "j-secret"], ["c2", "agent-child"], ["c3", "j-new"], ["c4", "j-finished"]]) assert.equal(ids[ids.indexOf(`copy-win:${copy}`) - 1], `job-win:${of}`, copy);
  assert.ok(ids.includes("job-win:c5"), "it runs and its job isn't listed: a row of its own"); assert.ok(!ids.some((id) => id.endsWith("c6")));
  const at = (id) => byId(draw(d.render()), id);
  assert.match(text(at("copy-win:c1")), /pi is copying this 6 \/ 20\smin/); assert.match(text(at("copy-win:c4")), /pi tried this too Out of time/);
  assert.match(text(at("job-win:c5")), /Copy of Whatever/);
  assert.match(call(at("copy-win:c1"), "tooltip"), /^Copy of Whatever\n.*\npi · .*\n[^]*Only for comparison/);
  plain(visible(d));
  live(d.render(), "copy-win:c1").handlers.on_hover[0](true, cx);
  assert.match(text(at("copy-win:c1")), /\+5\smin Stop/); assert.equal(call(at("copy-win:c1"), "h"), 24);
  await hit(d, "copy-win:c4", cx);
  assert.match(visible(d), /repeats this job for comparison\. Claude doesn’t use the result\./); assert.doesNotMatch(visible(d), /Ask Claude|hasn’t rated/);

  const long = [...Array.from({ length: 20 }, (_, i) => ({ ...finished, id: "f" + i, endedAt: NOW + 1000 + i })), finished, pi("c7", finished.id)];
  assert.equal(data.group(long, { now: NOW }).finished[0].id, finished.id, "still being copied: never cut off a long list");
});

await test("fixed row, effort, price, changes badge, hover actions and no controls on helpers", async () => {
  const d = pane([running, helper, { ...finished, worktree: "/separate" }]), cx = makeCx();
  const id = "job-win:j-secret";
  const first = byId(draw(d.render()), id);
  const end = byId(draw(d.render()), "job-win:j-finished");
  assert.match(text(first), /Review the parser .*Antigravity · Gemini 4 Hydrogen · high Reading files/);
  assert.match(text(end), /Changes to apply/);
  assert.match(text(end), /high ≈ \$1\.42 /, "the price stands under the time");
  assert.deepEqual([priceOf({ cost: 0.0029, costKind: "list" }), priceOf({ cost: 2, costKind: "reported" }), priceOf(running)], ["< $0.01", "$2.00", ""]);
  assert.match(call(end, "tooltip"), /Antigravity · Gemini 4 Hydrogen · high\nproject on This PC\ntook 6 min\n331.9k tokens\n≈ \$1.42 at list price/);
  assert.match(facts({ ...finished, costKind: "reported" }, NOW, true), /\$1.42 billed/);
  assert.equal(call(first, "h"), call(end, "h"));
  live(d.render(), id).handlers.on_hover[0](true, cx);
  assert.equal(call(first, "h"), call(byId(draw(d.render()), id), "h"));
  assert.match(visible(d), /\+5 min Stop/);
  await hit(d, "row-extend-win:j-secret", cx);
  await hit(d, "row-stop-win:j-secret", cx);
  assert.match(visible(d), /Stop Job\?/);
  assert.deepEqual(calls, [["moreTime", running.id]]);
  await hit(d, "row-stop-win:j-secret", cx);
  assert.deepEqual(calls.pop(), ["stop", running.id]);
  d.hovered = data.jobKey(helper);
  assert.doesNotMatch(visible(d), /\+5 min|Stop/);
});

await test("one column reaction per scan, idle hiding, warnings and exceptions respect settings", () => {
  const mine = { ...running, id: "j-react" }, d = pane([]);
  const update = (jobs) => { d.feed.jobs = jobs; d.update(); d.update(); };
  stubs.RUNS.length = stubs.TOASTS.length = 0;
  layout(300, true); update([]); update([auto, shadow]);
  assert.equal(stubs.RUNS.length, 0);
  update([auto, shadow, mine]);
  assert.equal(stubs.RUNS[0][0], "layout.show");
  layout(300);
  update([auto, shadow, { ...mine, warn: true }]);
  update([auto, shadow, { ...mine, warn: true }]);
  assert.equal(stubs.TOASTS.length, 1);
  assert.equal(stubs.TOASTS[0].title, "Review the parser"); assert.equal(stubs.TOASTS[0].body, "Antigravity · Gemini 4 Hydrogen · high: almost out of time (project on This PC)");
  update([{ ...finished, id: mine.id }, { ...auto, status: "done" }, { ...shadow, status: "failed", proof: "status=OUTSIDE" }]);
  assert.equal(stubs.TOASTS.length, 3);
  assert.match(stubs.TOASTS[1].body, /^Antigravity · Gemini 4 Hydrogen · high: done \(project on This PC\)$/);
  assert.match(stubs.TOASTS[2].body, /outside its folder/);
  const real = Date.now;
  try {
    stubs.setShared("mc.settings", { notify: false, hideIdle: 5, showOnStart: false });
    Date.now = () => real() + 6000;
    d.over = true; update([shadow]); assert.equal(stubs.RUNS.length, 1);
    d.over = false; update([shadow]); assert.equal(stubs.RUNS[1][0], "layout.hide");
    layout(300, true); update([{ ...mine, warn: true }]); update([{ ...mine, status: "done" }]);
    assert.equal(stubs.RUNS.length, 2); assert.equal(stubs.TOASTS.length, 3);
  } finally { Date.now = real; stubs.setShared("mc.settings", {}); layout(346); }
  // Stopped with the button: the press has said so, no second notice.
  stubs.setShared("mc.settings", {}); update([running]); const n = stubs.TOASTS.length;
  assert.ok(phaseOf("stop-win:j-secret")); update([{ ...running, status: "cancelled" }]); assert.equal(stubs.TOASTS.length, n);
});

// Machine chips and deletion use the whole scan, even while the search narrows the table.
await test("history filters and counts, search fields, focus, row widths and in-window navigation", async () => {
  const cx = makeCx(), tab = new JobsTab();
  tab.init(cx, { filter: "look" }, win);
  tab.feed = { jobs: [remote, running, failed, finished, auto, shadow] };
  assert.match(visible(tab), /All 6 Running 2 Needs Review 1 Done 1 Failed & Stopped 1 Background 2/);
  assert.match(visible(tab), /Review billing/); plain(visible(tab));
  tab.show({ filter: "running" });
  assert.match(visible(tab), /Fix login/);
  await hit(tab, "filter-background", cx); assert.match(visible(tab), /Judge.*Shadow review/);
  await hit(tab, "filter-done", cx); assert.match(visible(tab), /331.9k ≈ \$1.42/);
  await hit(tab, "filter-stopped", cx); assert.match(visible(tab), /Review billing/);
  await hit(tab, "filter-all", cx); assert.match(visible(tab), /Judge/); assert.match(visible(tab), /Copy of Shadow review/);
  const row = byId(draw(render(tab)), "history-win:j-secret");
  assert.deepEqual(row.kids.map((n) => call(n, "w")), [18, undefined, 250, 76, 54, 54, 80]);
  tab.input.fire("focus"); assert.ok(tab.typing()); tab.input.fire("blur"); assert.ok(!tab.typing());
  for (const word of ["PARSER", "Gemini 4", "person/project", "This PC"]) {
    tab.input.set_value(word); assert.match(visible(tab), /Review the parser/);
  }
  tab.input.set_value("missing"); assert.match(visible(tab), /No matching jobs/);
  tab.show({ filter: "done" });
  tab.feed.jobs = Array.from({ length: 205 }, (_, i) => ({ ...finished, startedAt: NOW + i, endedAt: NOW + i, id: "n" + i }));
  const root = draw(render(tab));
  assert.ok(byId(root, "history-win:n204")); assert.equal(byId(root, "history-win:n4"), null);
  assert.doesNotMatch(text(root), /All Machines/);
});

await test("delete confirms for one machine, skips helpers and open changes, uncounted can keep or confirm again", async () => {
  const cx = makeCx(), tab = new JobsTab(), cleared = [];
  tab.init(cx, {}, win);
  const rows = [remote, { ...finished, src: "dev" }, { ...failed, src: "dev" }, { ...helper, src: "dev", status: "done" },
    { ...finished, src: "dev", id: "pending", worktree: "/tree" }, finished];
  tab.feed = { jobs: rows };
  assert.equal(deletable(rows, "dev"), 2);
  assert.equal(deletable(rows, "win"), 1);
  actions.clear = async (...args) => { cleared.push(args); return args[1]?.anyway ? { ok: true } : { ok: false, uncounted: true }; };
  const all = live(render(tab), "act-clear-null-0");
  assert.ok(!all.handlers.on_click); assert.match(call(all, "tooltip"), /Choose a machine/);
  await hit(tab, "machine-dev", cx);
  assert.match(visible(tab), /Delete Finished Jobs on dev/);
  tab.input.set_value("login");
  const clear = "act-clear-dev-2";
  await hit(tab, clear, cx);
  assert.match(visible(tab), /Delete 2 Jobs & Their Answers\?/); assert.equal(cleared.length, 0);
  await hit(tab, clear, cx);
  assert.match(visible(tab), /Counting the tokens failed.*Delete Anyway Keep Jobs/);
  await hit(tab, "jobs-keep", cx); assert.doesNotMatch(visible(tab), /Delete Anyway/);
  await hit(tab, clear, cx); await hit(tab, clear, cx);
  await hit(tab, "act-clear-anyway-dev-2", cx); assert.equal(cleared.length, 2);
  await hit(tab, "act-clear-anyway-dev-2", cx);
  assert.deepEqual(cleared, [["dev"], ["dev"], ["dev", { anyway: true }]]);
  await hit(tab, "all-machines", cx); assert.doesNotMatch(visible(tab), /Delete Anyway/);
});

await test("a full batch reads the older files before asking to delete, including retry on failure", async () => {
  const cx = makeCx(), tab = new JobsTab();
  tab.init(cx, {}, win);
  const rows = Array.from({ length: data.LIMIT + 5 }, (_, i) => ({ ...finished, id: "history" + i }));
  tab.feed = { jobs: rows.slice(0, data.LIMIT) };
  stubs.setExec(() => bad);
  await hit(tab, `count-clear-win-${data.LIMIT}`, cx);
  assert.match(visible(tab), /Connection lost Try Again/);
  let cleared = false;
  actions.clear = async () => { cleared = true; return { ok: true }; };
  stubs.setExec((_cmd, args) => args.at(-1) === "0" ? scan(rows) : scan());
  await hit(tab, "count-retry", cx);
  assert.match(visible(tab), new RegExp(`Delete ${data.LIMIT + 5} Jobs & Their Answers\\?`));
  assert.equal(cleared, false);
  await hit(tab, `act-clear-win-${data.LIMIT + 5}`, cx);
  assert.equal(cleared, true);
});

await test("a delayed uncounted result cannot offer to delete on another machine", async () => {
  const tab = new JobsTab(), cx = makeCx();
  tab.init(cx, {}, win);
  tab.feed = { jobs: [finished, { ...failed, src: "dev" }] };
  let resolve;
  actions.clear = () => new Promise((r) => { resolve = r; });
  await hit(tab, "machine-dev", cx);
  await hit(tab, "act-clear-dev-1", cx); await hit(tab, "act-clear-dev-1", cx);
  await hit(tab, "machine-win", cx);
  resolve({ ok: false, uncounted: true }); await flush();
  assert.doesNotMatch(visible(tab), /Delete Anyway/);
});

// ── what a press on a job shows ──
const did = (o) => json({ n: 0, files: [], ...o });
const good = { grade: "pass", note: "Found that the fill was invisible, which round one had missed." };

await test("a press unfolds the job in place: verdict, reason, files; a second press folds it; never a window", async () => {
  const j = { ...finished, grade: good, closed: "taken over" }, d = pane([j, failed]), cx = makeCx(), windows = stubs.OVERLAYS.length;
  stubs.setExec((_c, args) => { assert.equal(args.at(-1), j.id); return did({ n: 10, files: ["src/a.js", "src/b.js"] }); });
  await hit(d, "job-win:j-finished", cx);
  const s = visible(d, cx); plain(s);
  assert.match(s, /Claude used the result as is Found that the fill was invisible, which round one had missed\. 10 files changed, applied to your project a\.js, b\.js and 8 more Took 6 min · 331\.9k tokens · ≈ \$1\.42 View Answer/);
  assert.doesNotMatch(s, /Steps|Technical|transcript/i);
  await hit(d, "job-win:j-failed", cx); assert.doesNotMatch(visible(d, cx), /Claude used the result/, "one open at a time");
  assert.match(visible(d, cx), /limit was full.*A provider with room will take the task/);
  stubs.setShared("mc.looked", []); d.card.key = null; await hit(d, "job-win:j-failed", cx); assert.match(visible(d, cx), /Needs Review/, "stays where it was pressed");
  await hit(d, "job-win:j-failed", cx); assert.doesNotMatch(visible(d, cx), /A provider with room|Needs Review/);
  assert.equal(stubs.OVERLAYS.length, windows);
  assert.ok(data.lookedIds().includes("win:j-failed"), "looked at");
});

await test("how it ended in a person's words", () => {
  const at = (x, all) => { const r = cameTo({ ...finished, ...x }, all, NOW); return [r.say, r.tone, r.note]; };
  assert.deepEqual(at({ grade: { grade: "rework", note: "No scrolling." } }), ["Claude fixed the result, then used it", "warn", "No scrolling."]);
  assert.deepEqual(at({ grade: { grade: "fail", note: "Made up a file." } }), ["Claude couldn’t use the result", "bad", "Made up a file."]);
  assert.match(at({})[0], /hasn’t rated it yet/); assert.equal(at({})[2], "All checks passed.");
  assert.deepEqual(at({ delegate: "claude" }).slice(0, 2), ["Finished", "quiet"]);
  const next = { ...finished, id: "j-2", delegate: "codex", model: "gpt-6.3-astra", grade: good };
  assert.match(at({ status: "failed", movedTo: "j-2", proof: "status=QUOTA" }, [next])[2], /^Codex · GPT-6\.3 Astra took over: Claude used the result as is/);
  assert.match(cameTo({ ...running, timeout: 600 }, [], NOW).note, /^Running for 6\s?min\. The time limit is 10\s?min\.$/);
  assert.match(advice({ ...failed, proof: "status=TIMEOUT" }), /smaller/);
  assert.equal(data.group([{ ...failed, grade: { grade: "fail" } }], { now: NOW }).look.length, 0, "Claude has dealt with it");
});

await test("the way to the chat: by its session, else the only Claude chat in that folder", async () => {
  const j = { ...finished, session: "s-1" }, card = (address, machine, session) => ({ address, machine, session });
  assert.equal(chatOf(j, NOW, [card("dev/t9", "dev", "s-1"), card("t3", null, "s-2"), card("t4", null, "s-1")]), "t4", "same session on the same machine");
  assert.equal(chatOf({ ...j, src: "dev" }, NOW, [card("dev/t9", "dev", "s-1")]), "dev/t9");
  stubs.setShared("test.spaces", [{ id: "sp", machine: null, folder: project + "/" }, { id: "x", machine: "dev", folder: project }]);
  const a = (address, space, app = "claude-code") => ({ address, space, app, title: "", program: {} });
  try {
    stubs.setAgents([a("t7", "sp"), a("t8", "sp", "codex"), a("dev/t1", "x")]); assert.equal(chatOf({ ...j, session: null }, NOW), "t7");
    stubs.setAgents([a("t7", "sp"), a("t6", "sp")]); assert.equal(chatOf({ ...j, session: null }, NOW), null, "two chats there: no guess");
  } finally { stubs.setAgents([]); stubs.setShared("test.spaces", []); }
});

await test("changes that wait can be taken over or discarded from the row, asked once more, only where the plugin can", async () => {
  const cx = makeCx(), j = { ...finished, id: "wt", worktree: "/secret-tree", grade: good }, d = pane([j]);
  stubs.setExec((_c, args) => isScan(args) ? scan([j]) : did({ n: 2, files: ["a.js", "b.js"] })); calls.length = 0;
  await hit(d, "job-win:wt", cx);
  assert.match(visible(d, cx), /2 files changed, not in your project yet a\.js, b\.js/); assert.doesNotMatch(visible(d, cx), /secret-tree/);
  await hit(d, "act-take-win:wt", cx); assert.match(visible(d, cx), /Apply to Your Project\?/); assert.equal(calls.length, 0);
  await hit(d, "act-take-win:wt", cx); assert.deepEqual(calls, [["takeOver", "wt"]]);
  await hit(d, "act-drop-win:wt", cx); assert.match(visible(d, cx), /Discard for Good\?/); await hit(d, "act-drop-win:wt", cx); assert.deepEqual(calls[1], ["throwAway", "wt"]);
  const old = pane([{ ...j, src: "dev" }]); await hit(old, "job-dev:wt", cx); assert.doesNotMatch(visible(old, cx), /Apply Changes|Discard Changes/);
});

await test("a running job has its two buttons in the card, a Claude helper none; a late file list is dropped", async () => {
  const cx = makeCx(), j = job("card-live", { timeout: 600 }), d = pane([j, helper]); let resolve;
  stubs.setExec((_c, args) => isScan(args) ? scan([j]) : new Promise((r) => { resolve = r; })); calls.length = 0;
  await hit(d, "job-win:card-live", cx); assert.match(visible(d, cx), /The time limit is 10 min\. Add 5 Minutes Stop/); assert.doesNotMatch(visible(d, cx), /View Answer/);
  await hit(d, "act-extend-win:card-live", cx); await hit(d, "act-stop-win:card-live", cx); assert.match(visible(d, cx), /Stop This Job\?/); await hit(d, "act-stop-win:card-live", cx);
  assert.deepEqual(calls.map(([n]) => n), ["moreTime", "stop"]);
  await hit(d, "job-win:agent-child", cx); resolve(did({ n: 3, files: ["late.js"] })); await flush();
  assert.doesNotMatch(visible(d, cx), /late\.js|Add 5 Minutes|Stop/);
});

await test("the Jobs tab opens the job it was asked for on top, unfolded, and unfolds others in place", async () => {
  const cx = makeCx(), tab = new JobsTab(), list = [finished, { ...failed, endedAt: NOW - 1000 }];
  data.feed.jobs = list; stubs.setExec((_c, args) => isScan(args) ? scan(list) : did({ n: 1, files: ["x.md"] }));
  tab.init(cx, { open: "win:j-failed" }, win); await flush();
  const s = visible(tab, cx); assert.ok(s.indexOf("Review billing") < s.indexOf("Update the docs")); assert.match(s, /A provider with room/);
  await hit(tab, "history-win:j-finished", cx); assert.match(visible(tab, cx), /1 file changed x\.md/);
  tab.input.set_value("billing"); assert.doesNotMatch(visible(tab, cx), /Update the docs/);
});

await test("the answer page: reading, the answer with a cap, a failed read and again, nothing after closing", async () => {
  const cx = makeCx(); let resolve;
  stubs.setExec(() => new Promise((r) => { resolve = r; }));
  const p = startPage(finished, cx); await flush(); assert.match(visible(p), /Loading…/);
  resolve(stubFiles(finished, "A".repeat(20035))); await flush(); assert.match(visible(p), /A{20000}\n\n… and 35 more characters/); plain(visible(p));
  await hit(p, "job-back", cx); assert.ok(win.returned);
  stubs.setExec(() => bad); const q = startPage(finished, cx); await flush(); assert.match(visible(q), /Try Again/);
  stubs.setExec(() => stubFiles(finished)); await hit(q, "job-retry", cx); assert.match(visible(q), /This job saved no answer/);
  stubs.setExec(() => json({ log: [], md: "Checked headings" })); const h = startPage({ ...helper, status: "done" }, cx); await flush(); assert.match(visible(h), /Checked headings/);
  stubs.setExec(() => new Promise((r) => { resolve = r; })); const z = startPage(finished, cx); await flush(); z.close(); resolve(stubFiles(finished, "Late answer")); await flush(); assert.doesNotMatch(visible(z), /Late answer/);
});

await test("one way to name a model: no view writes a raw id, an @effort or its own provider name", async () => {
  const fs = await import("node:fs"), dir = new URL("../../addons/herdr/mods/multiclaude/", import.meta.url);
  for (const f of fs.readdirSync(dir).filter((f) => /\.js$/.test(f) && !["words.js", "ui.js", "lib.js"].includes(f))) {
    const src = fs.readFileSync(new URL(f, dir), "utf8").replace(/^\s*\/\/.*$/gm, "");
    for (const [what, re] of [["a raw model id", /child\(\s*(?:j|job|r|m|row)\.model\s*\)/], ["an @effort", /@\$\{/], ["a raw provider", /\$\{(?:j|job)\.(?:delegate|model)\}/]]) {
      const hit = re.exec(src);
      assert.equal(hit, null, `${f} writes ${what}: ${hit?.[0]}`);
    }
  }
});

await test("the reading belongs to no view: one that closes meanwhile does not keep the others waiting", async () => {
  const cx = makeCx(); data.refresh(cx); assert.deepEqual(cx.owners, [null, undefined], "the reading is nobody's, the redraw is the view's"); await flush();
});
await test("the Jobs tab draws a long list in pieces: the app breaks off a drawing that takes too long", async () => {
  const cx = makeCx(), v = new JobsTab(); data.feed.jobs = Array.from({ length: 130 }, (_, i) => job("many" + i, { status: "done", proof: "[dispatch agy model=x status=SUCCESS tokens=1]", endedAt: NOW - i * 1000 })); data.feed.version++;
  v.init(cx, {}, { src: "win", go() {}, back() {} });
  const rows = () => [...walk(draw(render(v, cx)))].filter((n) => /^(tab-)?(job|history)-?.*many\d+$/.test(call(n, "id") ?? "")).length;
  assert.equal(rows(), 40); assert.match(visible(v, cx), /Show 40 More of 90/);
  click(render(v, cx), "jobs-more-rows", cx); assert.equal(rows(), 80); click(render(v, cx), "jobs-more-rows", cx); click(render(v, cx), "jobs-more-rows", cx); assert.equal(rows(), 130); assert.doesNotMatch(visible(v, cx), /more of/);
  v.filter = "done"; assert.equal(rows(), 40, "another filter starts at the top again");
});
await test("reading the jobs: a dead job whose process number another program has now is lost, not running", async () => {
  const [{ mkdtempSync, mkdirSync, writeFileSync, rmSync }, { spawnSync }, os, path] = await Promise.all([import("node:fs"), import("node:child_process"), import("node:os"), import("node:path")]);
  const dir = mkdtempSync(path.join(os.tmpdir(), "mc-scan-")), jobs = path.join(dir, "multiclaude", "jobs"), at = (min) => Date.now() - min * 60000;
  mkdirSync(jobs, { recursive: true });
  const put = (id, over) => writeFileSync(path.join(jobs, id + ".json"), JSON.stringify({ id, delegate: "vibe", status: "running", timeout: 3600, pid: process.pid, ...over }));   // this test's own number: it is taken
  put("old", { startedAt: at(15000), updatedAt: at(14999) }); put("now", { startedAt: at(9), updatedAt: at(1) }); put("quiet", { startedAt: at(55), updatedAt: at(50) });
  stubs.setExec(async (cmd, args) => { const r = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, XDG_CACHE_HOME: dir, HOME: dir, USERPROFILE: dir } }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; });
  const got = Object.fromEntries((await (await load("lib.js")).scan({ name: "win", local: true })).jobs.map((j) => [j.id, j.lost ? "lost" : j.status]));
  rmSync(dir, { recursive: true, force: true }); stubs.setExec(async () => ({ code: 1, stdout: "", stderr: "" }));
  assert.deepEqual(got, { old: "lost", now: "running", quiet: "running" });
});
await test("reading the helpers: those of a workflow are there too, finished by the run's journal, and a second reading says the same", async () => {
  const [{ mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync }, { spawnSync }, os, path] = await Promise.all([import("node:fs"), import("node:child_process"), import("node:os"), import("node:path")]);
  const dir = mkdtempSync(path.join(os.tmpdir(), "mc-helpers-")), own = path.join(dir, ".claude", "projects", "p", "s1", "subagents"), run = path.join(own, "workflows", "wf_1");
  mkdirSync(run, { recursive: true }); mkdirSync(path.join(dir, "multiclaude", "jobs"), { recursive: true });
  const put = (d, id, meta, min) => {
    const f = path.join(d, "agent-" + id + ".jsonl"), at = new Date(Date.now() - min * 60000);
    writeFileSync(path.join(d, "agent-" + id + ".meta.json"), JSON.stringify({ agentType: "x", description: id, ...meta }));
    writeFileSync(f, [{ type: "user", timestamp: at.toISOString(), cwd: "/w" }, { type: "assistant", cwd: "/w", message: { model: "claude-opus-5-6", content: [{ type: "text", text: "Answer of " + id }] } }].map((l) => JSON.stringify(l)).join("\n") + "\n");
    utimesSync(f, at, at);
  };
  put(own, "plain", { finished: true }, 60); put(run, "ended", {}, 50); put(run, "died", {}, 40); put(run, "works", {}, 1);
  const shot = path.join(run, "agent-works.jsonl"); writeFileSync(shot, JSON.stringify({ type: "user", cwd: "/w", timestamp: new Date().toISOString() }) + "\n" + JSON.stringify({ type: "assistant", message: { model: "claude-opus-5-6", content: [] } }) + "\n" + JSON.stringify({ type: "user", cwd: "/w", message: { content: "x".repeat(400000) } }) + "\n");
  writeFileSync(path.join(run, "journal.jsonl"), [{ type: "launched" }, { type: "started", agentId: "ended" }, { type: "result", agentId: "ended", result: "ok" }, { type: "started", agentId: "died" }, { type: "failed", agentId: "died" }].map((l) => JSON.stringify(l)).join("\n") + "\n");
  stubs.setExec(async (cmd, args) => { const r = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, XDG_CACHE_HOME: dir, CLAUDE_CONFIG_DIR: path.join(dir, ".claude"), HOME: dir, USERPROFILE: dir } }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; });
  const read = async () => Object.fromEntries((await (await load("lib.js")).scan({ name: "win", local: true }, { agents: true })).agents.map((j) => [j.label, [j.lost ? "lost" : j.status, j.workflow, j.result, j.model, j.cwd]]));
  const want = { plain: ["done", false, "Answer of plain", "claude-opus-5-6", "/w"], ended: ["done", true, "Answer of ended", "claude-opus-5-6", "/w"], died: ["lost", true, "", "claude-opus-5-6", "/w"], works: ["running", true, "", "claude-opus-5-6", "/w"] };
  try { assert.deepEqual(await read(), want); assert.deepEqual(await read(), want); }
  finally { rmSync(dir, { recursive: true, force: true }); stubs.setExec(async () => ({ code: 1, stdout: "", stderr: "" })); }
});
await test("a limit used up halfway: the row names project and machine, says what happened, and needs no look once another one did the task", async () => {
  await found("dev", { version: "2.22.5", can: [] });
  const cut = job("j-cut", { src: "dev", status: "failed", session: "s1", label: "review part 1", project: "/tmp/claude-1000/s/1/scratchpad/xreview", cwd: "/home/person/shop",
    startedAt: NOW - 9 * 60000, endedAt: NOW - 5 * 60000, tokens: 157133, proof: "[dispatch agy status=QUOTA tokens=157,133 dur=254.1s reroute=§5]" });
  const again = { ...cut, id: "j-again", delegate: "codex", model: "gpt-6.3-astra", status: "done", startedAt: NOW - 4 * 60000, endedAt: NOW, proof: "[dispatch codex status=SUCCESS]" };
  const all = (jobs) => { const d = pane(data.noteRetries(jobs.map((j) => ({ ...j })))); d.here = false; return visible(d); };
  const alone = all([cut]);
  assert.match(alone, /Needs Review Mark as Seen ✗ review part 1 5\smin ago Antigravity · Gemini 4 Hydrogen · high shop on dev Antigravity’s limit ran out after 4\smin, before the job was done/);
  assert.doesNotMatch(alone, /xreview|didn’t start/);
  assert.match(all([{ ...cut, proof: "[dispatch agy status=QUOTA tokens=0 dur=0.0s preflight pool=gemini]", tokens: 0 }]), /limit was full, so it didn’t start the task/);
  assert.match(all([{ ...cut, proof: "[dispatch agy status=QUOTA tokens=0 dur=0.0s preflight pool=gemini room=no used=82 running=5]", tokens: 0 }]), /had no room beside its running jobs, so it didn’t start the task/);
  const both = all([cut, again]);
  assert.doesNotMatch(both, /Needs Review/); assert.match(both, /before the job was done\. Codex finished it\./);
  assert.match(all([cut, { ...again, status: "running", endedAt: null, proof: "" }]), /Codex is working on it now\./);
  for (const other of [{ session: "s2" }, { label: "review part 2" }, { src: "win" }, { startedAt: NOW - 20 * 60000 }, { status: "failed", proof: "[dispatch codex status=QUOTA]" }])
    assert.match(all([cut, { ...again, ...other }]), /Needs Review/, JSON.stringify(other) + " is no second try");
});
await test("a job's project: the folder it works in, not a script's temp folder, not a worktree", async () => {
  const { projectName } = await load("lib.js"), name = (project, cwd) => projectName({ project, cwd });
  assert.equal(name("/tmp/claude-1000/s/1/scratchpad/x", "/home/person/shop"), "shop");
  assert.equal(name("C:\\Users\\Person\\AppData\\Local\\Temp\\claude\\x", "C:\\dev\\shop\\"), "shop");
  assert.equal(name("/home/person/shop", "/tmp/x"), "shop"); assert.equal(name("/tmp/a", "/tmp/b"), "a"); assert.equal(name("/home/person/tmp/a", "/x/b"), "a");
  assert.equal(name(null, "/home/person/shop/.claude/worktrees/mc-1/apps"), "shop");
  assert.equal(name("/home/person", null), "Home folder"); assert.equal(name("c:/Users/Person", null), "Home folder"); assert.equal(name(null, null), "");
});
done();
