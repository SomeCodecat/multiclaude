// The live view: where its button shows, how the viewer is started here and on another machine, and that
// it ends with its dialog. And deleting: jobs with their transcripts, or the transcripts alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, stubs, test, done, draw, walk, text, byId, call, click, live, makeCx, flush, found, T } from "./test-kit.mjs";

const { watch, watchSpec, canWatch, watchNeeds, WatchBar } = await load("watch.js");
const { jobRow } = await load("job-row.js");
const { JobCard } = await load("job-card.js");
const { JobsTab } = await load("tab-jobs.js");
const lib = await load("lib.js");

const NOW = Date.now();
const job = { id: "j1", src: "win", delegate: "codex", model: "gpt-6-luna", label: "Fix the login", status: "running", startedAt: NOW - 60000, cost: 0.2, costKind: "list" };
const helper = { ...job, id: "agent-x", delegate: "claude", model: "claude-haiku-5-5", file: "/h/agent-x.jsonl", label: "Check headings" };
const old = { ...job, id: "j0", status: "done", endedAt: NOW, proof: "[dispatch codex status=SUCCESS]" };
const started = (address) => ({ code: 0, stdout: JSON.stringify({ address }), stderr: "" });
const viewer = { can: ["watch", "delete"], viewer: "C:\\mc\\3.0" };
const row = (j, over = true) => jobRow(T, j, NOW, { mascots: null, hovered: over, onHover() {}, card: new JobCard(), cx: makeCx() });

await test("a machine whose multiclaude has no live view: a grey eye that says what helps, never a button", async () => {
  await found("win", { can: [], version: "2.22.7" });
  assert.equal(canWatch(job), false);
  assert.match(watchNeeds(job), /^To watch this job, update multiclaude on .+ to 3\.0$/);
  const tree = draw(row(job));
  assert.equal(byId(tree, "row-watch-win:j1"), null);
  assert.ok(byId(tree, "row-nowatch-win:j1"));
  assert.equal(byId(draw(row(old)), "row-nowatch-win:j0"), null, "a finished job needs no eye");
});

await test("under the mouse a running job and a helper show the eye, first in the row's menu; a finished one is watched from its card", async () => {
  await found("win", viewer);
  assert.ok(byId(draw(row(job)), "row-watch-win:j1"));
  assert.ok(byId(draw(row(helper)), "row-watch-win:agent-x"), "a helper too");
  assert.equal(byId(draw(row(job, false)), "row-watch-win:j1"), null, "the time stands there while the mouse is elsewhere");
  assert.match(text(draw(row(job, false))), /1 min/);
  const ids = [...walk(draw(row(job)))].map((n) => call(n, "id")).filter((x) => /^row-/.test(x ?? ""));
  assert.deepEqual(ids, ["row-watch-win:j1", "row-extend-win:j1", "row-stop-win:j1"], "left of both buttons");
  assert.equal(watchNeeds(job), null);
  assert.match(text(draw(row({ ...job, timeout: 900 }, false))), /1 \/ 15.min/, "time and limit");
  assert.equal(byId(draw(row(old)), "row-watch-win:j0"), null);
  assert.equal(canWatch({ ...helper, file: null }), false);
  stubs.setExec(async () => ({ code: 0, stdout: "{}", stderr: "" }));
  for (const [j, label] of [[job, "Watch"], [old, "View Steps"], [helper, "Watch"]]) {
    const card = new JobCard(), cx = makeCx(); card.open(j, cx); await flush();
    assert.match(text(byId(draw(card.render(T, j, NOW, cx)), `act-watch-win:${j.id}`)), new RegExp(`^${label}$`));
  }
});

await test("here node starts the viewer itself, on another machine its shell does; the dialog holds bar and terminal", async () => {
  await found("win", viewer); await found("dev", { can: ["watch"], viewer: "/home/u/mc" });
  const args = []; stubs.setExec(async (cmd, a) => { args.push([cmd, ...a]); return started(a.includes("--on") ? "dev/t9" : "t9"); });
  assert.deepEqual([await watch(job), await watch({ ...helper, src: "dev" })], [{ ok: true }, { ok: true }]);
  assert.deepEqual(args[0].slice(args[0].indexOf("--") + 1), ["node", "C:/mc/3.0/scripts/watch.mjs", "j1", "--no-title"]);
  assert.deepEqual([args[1][args[1].indexOf("--on") + 1], ...args[1].slice(-2)], ["dev", "/home/u/mc", "/h/agent-x.jsonl"]);
  for (const a of args) assert.ok(["--bg", "--rm", "--no-parent", "--no-notify"].every((x) => a.includes(x)));
  const [here, there] = stubs.OVERLAYS.splice(0).map((o) => o.layout.children);
  assert.deepEqual([here[0].content.props.role, here[0].content.props.terminal, here[1].content.terminal, there[1].content.terminal], ["watch", "t9", "t9", "dev/t9"]);
});

await test("a viewer that does not start opens nothing and says why; the window closes only after a start", async () => {
  await found("win", viewer);
  let left = 0;
  stubs.setExec(async () => ({ code: 1, stdout: "", stderr: "node: not found" }));
  const r = await watchSpec(job, () => left++).run();
  assert.equal(r.ok, false); assert.ok(r.text); assert.deepEqual([left, stubs.OVERLAYS.length], [0, 0]);
  stubs.setExec(async () => started("t9"));
  await watchSpec(job, () => left++).run();
  assert.equal(left, 1); stubs.OVERLAYS.length = 0;
});

await test("the bar says who, where, how long and how much, and closing it ends the terminal", async () => {
  await found("win", viewer);
  const calls = []; stubs.setExec(async (cmd, a) => { calls.push([cmd, ...a].join(" ")); return { code: 1, stdout: "", stderr: "" }; });
  const bar = new WatchBar(), cx = makeCx();
  bar.init(cx, { job, terminal: "t9" });
  const seen = text(draw(bar.render(cx)));
  for (const x of [/Fix the login/, /Codex/, /1 min/, /≈ \$0\.20/, /Add 5 Minutes/, /Stop/]) assert.match(seen, x);
  const h = new WatchBar(); h.init(cx, { job: helper, terminal: "t8" });
  assert.doesNotMatch(text(draw(h.render(cx))), /Stop/);
  await bar.close();
  assert.ok(calls.includes("hc kill t9"));
});

await test("transcripts can go alone, where they exist, after a question", async () => {
  await found("win", viewer);
  const calls = []; stubs.setExec(async (cmd, a) => { calls.push(a); return { code: 0, stdout: JSON.stringify(a.includes("--delete") ? { gone: 3, kept: 0, running: 0, bytes: 4.2e6 } : { jobs: [old], agents: [] }), stderr: "" }; });
  const tab = new JobsTab(), cx = makeCx(); tab.init(cx, {}, {}); tab.feed = { jobs: [old] }; await flush();
  click(tab.render(T, cx), "act-transcripts-win", cx); await flush();
  assert.equal(calls.filter((a) => a.includes("--delete")).length, 0);
  assert.match(text(draw(tab.render(T, cx))), /Delete All Transcripts\?/);
  click(tab.render(T, cx), "act-transcripts-win", cx); await flush();
  const a = calls.find((x) => x.includes("--delete"));
  assert.deepEqual(a.slice(-5), ["C:\\mc\\3.0/scripts/dispatch.mjs", "--delete", "finished", "--transcripts", "--json"]);
  assert.match(stubs.TOASTS.at(-1).body, /Deleted 3 transcripts on This PC and freed 4\.2\u00a0MB/);
  await found("win", { can: [] });
  assert.equal(byId(draw(tab.render(T, cx)), "act-transcripts-win"), null);
});

await test("finished jobs are deleted by multiclaude itself where it can, and an uncounted usage still stops it", async () => {
  await found("win", viewer);
  stubs.setExec(async () => ({ code: 0, stdout: '{"gone":2,"kept":1,"running":0,"bytes":9}\n', stderr: "" }));
  assert.deepEqual(await lib.clearFinished(lib.source("win")), { gone: 2, kept: 1, running: 0, bytes: 9 });
  stubs.setExec(async () => ({ code: 1, stdout: "", stderr: "dispatch: nothing was deleted, because counting the tokens of these jobs failed: x" }));
  await assert.rejects(lib.clearFinished(lib.source("win")), (e) => e.uncounted === true);
});

await test("the machine is asked for a copy that has the live view: the installed one, else the one that ran the last jobs", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mc-probe-")), write = (f, s = "") => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), s); };
  try {
    write("old/scripts/dispatch.mjs"); write("old/.claude-plugin/plugin.json", '{"version":"2.22.4"}'); write("new/scripts/watch.mjs");
    write("cache/jobs/a.json", JSON.stringify({ id: "a", root: path.join(dir, "gone") })); write("cache/jobs/b.json", JSON.stringify({ id: "b", root: path.join(dir, "new") })); write("cache/jobs/c.json", "{broken");
    // The code the window sends, without the part that finds the installed copy.
    stubs.setExec(async (_cmd, a) => { const code = a[a.indexOf("-e") + 1], r = spawnSync(process.execPath, ["--input-type=module", "-e", code.slice(code.indexOf("import { readFileSync, existsSync, readdirSync"))], { env: { ...process.env, PLUGIN: path.join(dir, "old"), MC: path.join(dir, "cache") }, encoding: "utf8" }); return { code: r.status, stdout: r.stdout, stderr: r.stderr }; });
    const ask = async () => (await lib.probeMachine(lib.source("win"))).plugin;
    const p = await ask();
    assert.deepEqual([p.version, p.viewer, p.can.includes("watch"), p.can.includes("delete")], ["2.22.4", path.join(dir, "new"), true, true]);
    rmSync(path.join(dir, "new"), { recursive: true });
    const q = await ask();
    assert.deepEqual([q.viewer, q.can.includes("watch")], [null, false]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

await test("a question goes away with the mouse or after four seconds, and a double click is not its answer", async () => {
  const { actionButton, phaseOf } = await load("actions.js");
  let ran = 0; const cx = makeCx(), spec = { key: "ask", label: "Stop", confirm: "Stop This Job?", run: async () => { ran++; return { ok: true }; } };
  const b = () => actionButton(T, spec), hover = (over) => live(b(), "act-ask").handlers.on_hover[0](over, cx);
  const later = async (ms, f) => { const now = Date.now; Date.now = () => now() + ms; try { return await f(); } finally { Date.now = now; } };
  const twice = live(b(), "act-ask").handlers.on_click[0]; twice({}, cx); twice({}, cx); await flush();
  assert.deepEqual([ran, text(draw(b()))], [0, "Stop This Job?"]);
  hover(true); assert.equal(phaseOf("ask").phase, "armed");
  hover(false); assert.deepEqual([phaseOf("ask"), text(draw(b()))], [null, "Stop"]);
  click(b(), "act-ask", cx);
  await later(4000, () => assert.equal(text(draw(b())), "Stop"));
  click(b(), "act-ask", cx);
  click(b(), "act-ask", cx); await flush();
  assert.equal(ran, 1);
});

done();
