// node --no-deprecation setup-tab.test.mjs
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { load, stubs, test, done, draw, text, walk, click, byId, call, makeCx, flush, found, T } from "./test-kit.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SETUP_SAMPLE = JSON.parse(fs.readFileSync(path.join(HERE, "./samples/setup.json"), "utf8"));

const { SetupTab, parseSmokeOutput, parseSetupText, setupWhyWords } = await load("tab-setup.js");
const M = await load("machines.js");

await test("parseSmokeOutput parses 2.22 and 3.0 smoke lines and never marks unparseable output as ok", () => {
  const out3 = "[multiclaude probe @ 2026]\n  orchestrate: ON\n  health: codex=HEALTHY · agy=DEGRADED — auth expired · vibe=QUOTA EXHAUSTED until 2026-12-26 00:00 UTC — not called · pi=skipped\n";
  const r3 = parseSmokeOutput(out3);
  assert.deepEqual(r3.map((x) => [x.provider, x.status, x.tone]), [
    ["codex", "ok", "good"],
    ["agy", "bad", "bad"],
    ["vibe", "quota", "warn"],
    ["pi", "skipped", "quiet"],
  ]);
  assert.equal(r3[1].text, "No answer (auth expired)");

  const out22 = "  health: codex=HEALTHY · agy=DEGRADED — timed out — route around it this session\n";
  const r22 = parseSmokeOutput(out22);
  assert.equal(r22[1].text, "No answer (timed out)");

  assert.deepEqual(parseSmokeOutput("nothing useful here"), []);
  const weird = parseSmokeOutput("  health: codex=MAYBE_SOMETHING_ELSE\n");
  assert.equal(weird[0].status, "unknown");
  assert.equal(weird[0].tone, "bad");
});

await test("parseSetupText extracts 2.22 issues and fix lines and setupWhyWords strips paths", () => {
  const txt = [
    "▌ Codex — edit/implementation tasks",
    "  ✓ codex installed (0.179.0)",
    "  ✗ codex not logged in",
    "      fix: codex login",
    "▌ Status line (wallet headroom under the prompt)",
    "  ✗ the status-line launcher /home/x/.local/share/multiclaude/statusline.mjs is missing",
    "      fix: setup apply",
  ].join("\n");
  const parsed = parseSetupText(txt);
  assert.equal(parsed.issues.length, 2);
  assert.equal(parsed.issues[0].fix, "codex login");
  assert.equal(parsed.issues[1].group, "claude");
  assert.equal(parsed.fine.length, 1);

  assert.equal(setupWhyWords("its launcher is missing (C:/Users/me\\AppData\\Roaming\\multiclaude\\statusline.mjs)"), "Its launcher is missing");
  assert.ok(!setupWhyWords("missing or not working: scripts/dispatch.mjs").includes("dispatch.mjs"));
});

await test("a 2.22 fix line becomes the button, a chat command or a terminal command", async () => {
  const { fixOf } = await load("tab-setup.js");
  assert.deepEqual(fixOf("setup apply   (rewrites the launcher)"), { button: true, note: "" });
  assert.deepEqual(fixOf("setup apply   (rewrites the launcher), then check node is on PATH"), { button: true, note: "Then check node is on PATH" });
  assert.deepEqual(fixOf("setup apply   (adds it; keeps everything you have)   or   setup apply --ccstatusline"), { button: true, note: "" });
  assert.equal(fixOf("setup apply --ccstatusline   (adds them; keeps your other widgets)").cmd, "/multiclaude:setup apply --ccstatusline");
  assert.deepEqual(fixOf("check network, then: bunx ccusage@latest --version"), { where: "Run this in a terminal on", note: "Check network, then:", cmd: "bunx ccusage@latest --version" });
  assert.deepEqual(fixOf("codex login"), { where: "Run this in a terminal on", note: "", cmd: "codex login" });
});
await test("3.0 SetupTab: Machines list, Show toggle, On <label> rows, run fix, paste box, add-on confirm, smoke, full report", async () => {
  stubs.setMachines([]);
  stubs.setShared("mc.machines", {});
  stubs.setShared("mc.machinesHidden", []);
  M.forget();

  await found("win", { version: "3.0.0", can: ["setup-status"] });
  await found("dev3", { version: "3.0.0", can: ["setup-status", "routing"], contracts: { status: 2 } });
  stubs.setMachines([
    { name: "dev3", layout: "ready" },
    { name: "box-off", layout: "unavailable" },
    { name: "plain", layout: "ready" },
  ]);
  stubs.setShared("mc.machines", {
    ...(stubs.shared("mc.machines") ?? {}),
    "box-off": { state: "offline", at: Date.now(), why: "ssh timeout", plugin: { version: "3.0.0", can: [] } },
    plain: { state: "none", at: Date.now(), why: "no multiclaude", plugin: null },
  });
  M.forget();

  let statusCalls = 0;
  let fixedId = null;
  let addonCall = null;
  let smokeText = "  health: codex=HEALTHY · agy=HEALTHY\n";
  stubs.setExec(async (_cmd, args) => {
    const script = args[1] ?? "";
    if (script.includes("setup.mjs") && args.includes("status")) {
      statusCalls++;
      return { code: 0, stdout: JSON.stringify(SETUP_SAMPLE), stderr: "" };
    }
    if (script.includes("setup.mjs") && args.includes("fix")) {
      fixedId = args[args.indexOf("fix") + 1];
      return { code: 0, stdout: "status line written", stderr: "" };
    }
    if (script.includes("setup.mjs") && args.includes("addons")) {
      addonCall = args.slice(args.indexOf("addons"));
      return { code: 0, stdout: "done", stderr: "" };
    }
    if (script.includes("probe.mjs") && args.includes("--smoke")) {
      return { code: 0, stdout: smokeText, stderr: "" };
    }
    if (script.includes("setup.mjs")) {
      return { code: 0, stdout: "[multiclaude setup]\n  ✓ everything ok\n", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  });

  const cx = makeCx();
  const tab = new SetupTab();
  tab.src = "dev3";
  tab.init(cx, {}, { src: "dev3" });
  assert.match(text(draw(tab.render(T, cx))), /Loading…/);
  await flush();

  const tree = draw(tab.render(T, cx));
  const full = text(tree);

  // Machines section
  assert.match(full, /Machines/);
  assert.match(full, /This PC/);
  assert.match(full, /multiclaude isn’t installed/);
  assert.match(full, /Can’t reach this machine/);
  assert.match(full, /newer than this window/);
  assert.match(full, /Your Herdr machines\. This window checks each one for multiclaude\./);
  assert.equal(byId(tree, "setup-show-win"), null, "This PC has no Show toggle");
  assert.ok(byId(tree, "setup-show-dev3"), "remote machine has Show toggle");

  // Toggle Show on plain
  click(tab.render(T, cx), "setup-show-plain", cx);
  assert.ok(M.allMachines().find((m) => m.name === "plain").off);

  // On dev3 summary and rows
  assert.match(full, /On dev3/);
  assert.match(full, /1 item needs your attention\./);
  assert.match(full, /Providers/);
  assert.match(full, /Claude Code/);
  assert.match(full, /Add-ons/);
  assert.match(full, /Herdr/);
  assert.match(full, /Antigravity/);
  assert.match(full, /Run this in a terminal on dev3:/);
  assert.match(full, /npm install -g @earendil-works\/pi-coding-agent/);
  assert.ok(!full.includes("AppData\\Roaming"), "raw path not visible");

  // Run fix action on statusline, then re-read
  const beforeCalls = statusCalls;
  click(tab.render(T, cx), "act-fix-dev3-statusline", cx);
  await flush();
  assert.equal(fixedId, "statusline");
  assert.ok(statusCalls > beforeCalls, "re-reads after fix");

  // Add-on toggle: removing claude-mem asks confirm first
  click(tab.render(T, cx), "setup-addon-claude-mem", cx);
  await flush();
  assert.equal(addonCall, null);
  assert.match(text(draw(tab.render(T, cx))), /Remove claude-mem\?/);
  click(tab.render(T, cx), "setup-addon-claude-mem", cx);
  await flush();
  assert.deepEqual(addonCall, ["addons", "remove", "claude-mem"]);

  // Smoke test: question first, then runs probe --smoke
  click(tab.render(T, cx), "act-smoke-dev3", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Send 1 Task to Each\?/);
  click(tab.render(T, cx), "act-smoke-dev3", cx);
  await flush();
  const afterSmoke = text(draw(tab.render(T, cx)));
  assert.match(afterSmoke, /Codex\s+Answered/);
  assert.match(afterSmoke, /Antigravity\s+Answered/);

  // Unparseable smoke output is not shown as success
  smokeText = "totally broken output";
  click(tab.render(T, cx), "act-smoke-dev3", cx);
  await flush();
  click(tab.render(T, cx), "act-smoke-dev3", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Couldn’t read the results. Try again./);

  // Folded Full Report opens and loads report()
  assert.ok(!text(draw(tab.render(T, cx))).includes("everything ok"));
  click(tab.render(T, cx), "setup-full-toggle", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /everything ok/);
});

await test("2.22 SetupTab: text check, Repair button with confirm, companions toggles, stale answers dropped", async () => {
  await found("old22", { version: "2.22.5", can: [] });
  await found("other", { version: "3.0.0", can: ["setup-status"] });

  const text22 = [
    "▌ Codex — edit/implementation tasks",
    "  ✓ codex installed",
    "  ✗ codex not logged in",
    "      fix: codex login",
    "▌ Status line",
    "  ✗ no statusLine",
    "      fix: setup apply",
  ].join("\n");
  const comp22 = {
    cli: true,
    companions: [{ name: "superpowers", installed: false, enabled: false, state: "absent", what: "workflow skills" }],
  };

  let applied = false;
  let resolveOther;
  stubs.setExec(async (_cmd, args, opts) => {
    if (opts?.on === "other") return new Promise((r) => { resolveOther = r; });
    if (args.includes("companions")) return { code: 0, stdout: JSON.stringify(comp22), stderr: "" };
    if (args.includes("apply")) { applied = true; return { code: 0, stdout: "settings.json updated", stderr: "" }; }
    return { code: 1, stdout: text22, stderr: "" };
  });

  const cx = makeCx();
  const tab = new SetupTab();
  tab.src = "old22";
  tab.init(cx, {}, { src: "old22" });
  await flush();

  const full = text(draw(tab.render(T, cx)));
  assert.match(full, /2 items need your attention\./);
  assert.match(full, /Repair Settings/);
  assert.match(full, /codex login/);
  assert.match(full, /workflow skills/);

  // Tooltip on Repair button describes apply
  const repBtn = byId(draw(tab.render(T, cx)), "act-apply-old22");
  assert.match(call(repBtn, "tooltip"), /backup/);

  // Confirm before Repair
  click(tab.render(T, cx), "act-apply-old22", cx);
  await flush();
  assert.equal(applied, false);
  assert.match(text(draw(tab.render(T, cx))), /Change Claude Code’s Settings\?/);
  click(tab.render(T, cx), "act-apply-old22", cx);
  await flush();
  assert.equal(applied, true);

  // Switch to "other" (pending) then back to "old22" -> "other" answer dropped, "old22" shows at once
  tab.src = "other";
  tab.onMachine(cx);
  assert.match(text(draw(tab.render(T, cx))), /Loading…/);
  await Promise.resolve();
  tab.src = "old22";
  tab.onMachine(cx);
  assert.match(text(draw(tab.render(T, cx))), /Repair Settings/);

  resolveOther({ code: 0, stdout: JSON.stringify({ rows: [{ id: "codex", group: "providers", name: "Codex", state: "ready", why: "stale", fix: null }] }), stderr: "" });
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /Repair Settings/);
});

await test("SetupTab failed read shows notice and Try Again, key r re-reads", async () => {
  await found("serr", { version: "3.0.0", can: ["setup-status"] });
  let fail = true;
  stubs.setExec(async () => (fail ? { code: 1, stdout: "", stderr: "setup: unreachable" } : { code: 0, stdout: JSON.stringify(SETUP_SAMPLE), stderr: "" }));
  const cx = makeCx();
  const tab = new SetupTab();
  tab.src = "serr";
  tab.init(cx, {}, { src: "serr" });
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /unreachable/);
  fail = false;
  click(tab.render(T, cx), "setup-retry", cx);
  await flush();
  assert.match(text(draw(tab.render(T, cx))), /1 item needs your attention\./);

  assert.equal(tab.keys({ key: "r", modifiers: {} }, cx), true);
  await flush();
});

await test("2.22 SetupTab: an add-on counts as added when the plugin's own list says so, on the machine it was pressed on", async () => {
  await found("a22", { version: "2.22.5", can: [] }); await found("b22", { version: "2.22.5", can: [] });
  const on = { a22: false, b22: false }, asked = []; let finish;
  stubs.setExec(async (_cmd, args, opts) => {
    asked.push([opts?.on, args.includes("add") ? "add" : args.includes("--json") ? "list" : "check"]);
    if (args.includes("add")) return new Promise((r) => { finish = () => { on[opts.on] = true; r({ code: 1, stdout: "  ✗ codex not logged in\n════════════\n  3 still need YOU\n════════════", stderr: "" }); }; });
    if (args.includes("companions")) return { code: 0, stdout: JSON.stringify({ companions: [{ name: "ccstatusline", installed: on[opts.on], enabled: on[opts.on], what: "a line" }] }), stderr: "" };
    return { code: 1, stdout: "▌ Codex\n  ✗ codex not logged in\n      fix: codex login", stderr: "" };
  });
  const cx = makeCx(), tab = new SetupTab(); tab.src = "a22"; tab.init(cx, {}, { src: "a22" }); await flush();
  assert.doesNotMatch(text(draw(tab.render(T, cx))), /Repair Settings/, "nothing there that it could repair");
  click(tab.render(T, cx), "setup-addon-ccstatusline", cx); await flush();
  tab.src = "b22"; tab.onMachine(cx); await flush(); finish(); await flush(); await flush();
  assert.equal(tab.cache.slot("a22").data.companions[0].enabled, true, "the switch moves before everything is refresh");
  const before = asked.length; tab.src = "a22"; tab.onMachine(cx); await flush();
  assert.ok(asked.slice(before).some(([m]) => m === "a22"), "refresh when it is looked at next");
  assert.equal((await load("actions.js")).phaseOf("addon-a22-ccstatusline")?.phase, "ok");
});
done();
