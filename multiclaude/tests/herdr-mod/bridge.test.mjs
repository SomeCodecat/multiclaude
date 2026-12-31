// node bridge.test.mjs — mascots-bridge.mjs name helpers and end-to-end watch test against a fake hc.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

globalThis.__MASCOTS_BRIDGE_IMPORT__ = true;
const { docKind, docName } = await import("../../addons/herdr/mods/multiclaude/mascots-bridge.mjs");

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

await test("docKind and docName classify activity, inbox, status and reject bare prefixes", () => {
  assert.deepEqual(docKind("mc-activity-t1"), { kind: "activity", id: "t1" });
  assert.deepEqual(docKind("mc-activity-t1b"), { kind: "activity", id: "t1b" });
  assert.deepEqual(docKind("mc-inbox-t1"), { kind: "inbox", id: "t1" });
  assert.deepEqual(docKind("mc-status"), { kind: "status", id: null });

  assert.equal(docKind("mc-activity-"), null);
  assert.equal(docKind("mc-inbox-"), null);
  assert.equal(docKind("mc-status-t1"), null);
  assert.equal(docKind("mc-other-t1"), null);
  assert.equal(docKind("status"), null);
  assert.equal(docKind(""), null);
  assert.equal(docKind(null), null);
  assert.equal(docKind(123), null);

  assert.equal(docName("activity", "t1"), "mc-activity-t1");
  assert.equal(docName("inbox", "t2"), "mc-inbox-t2");
  assert.equal(docName("status"), "mc-status");
  assert.equal(docName("activity", ""), null);
  assert.equal(docName("inbox", null), null);
  assert.equal(docName("other", "t1"), null);
});

const FAKE_HC_SOURCE = `
import { createInterface } from "node:readline";
import * as fs from "node:fs";
import * as path from "node:path";

const dir = process.env.FAKE_HC_DIR;
const storeFile = path.join(dir, "store.json");
const eventsFile = path.join(dir, "events.ndjson");

const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
const readStore = () => JSON.parse(fs.readFileSync(storeFile, "utf8"));

let poll = null;
let sentLines = 0;

// Safety exit so no test failure can leave an orphan process behind.
const guard = setTimeout(() => process.exit(0), 25_000);
guard.unref();

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (method === "events.subscribe") {
    const store = readStore();
    send({ jsonrpc: "2.0", id, result: { terminals: store.terminals } });
    poll = setInterval(() => {
      try {
        if (!fs.existsSync(eventsFile)) return;
        const lines = fs.readFileSync(eventsFile, "utf8").split("\\n").filter(Boolean);
        while (sentLines < lines.length) {
          const ev = JSON.parse(lines[sentLines++]);
          send({ jsonrpc: "2.0", method: "event", params: ev });
        }
      } catch {}
    }, 25);
    return;
  }
  if (method === "doc.get") {
    const store = readStore();
    const key = (params?.on ?? "") + "|" + (params?.name ?? "");
    const entry = store.docs[key];
    if (entry && entry.error) {
      send({ jsonrpc: "2.0", id, error: entry.error });
    } else if (entry) {
      send({ jsonrpc: "2.0", id, result: { value: entry.value, version: entry.version } });
    } else {
      send({ jsonrpc: "2.0", id, result: { value: null, version: 0 } });
    }
    return;
  }
  if (method === "terminal.get") {
    const store = readStore();
    const term = store.terminals.find((t) => t.address === params?.terminal);
    if (term) send({ jsonrpc: "2.0", id, result: term });
    else send({ jsonrpc: "2.0", id, error: { message: "not found", data: { kind: "not_found" } } });
    return;
  }
  send({ jsonrpc: "2.0", id, error: { message: "unknown method: " + method } });
});

function stop() {
  if (poll) clearInterval(poll);
  process.exit(0);
}
rl.on("close", stop);
process.stdin.on("end", stop);
`;

async function waitFor(label, predicate, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const result = predicate();
      if (result) return result;
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

await test("watch e2e: follows activity, inbox and status; status never feeds skew; null removes inbox", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-bridge-test-"));
  const bridgePath = fileURLToPath(new URL("../../addons/herdr/mods/multiclaude/mascots-bridge.mjs", import.meta.url));
  const fakeHcPath = path.join(tmpDir, "fake-hc.mjs");
  const storeFile = path.join(tmpDir, "store.json");
  const eventsFile = path.join(tmpDir, "events.ndjson");
  const stateFile = path.join(tmpDir, "live", "state.json");

  const now = Date.now();
  const store = {
    terminals: [
      { address: "t1", state: "live", status: { app: "claude-code" }, foreground: { name: "claude" } },
      { address: "dev/t2", state: "live", status: { app: "claude-code" }, foreground: { name: "claude" } },
    ],
    docs: {
      "|mc-activity-t1": {
        version: 1,
        value: { v: 1, terminal: "t1", at: now, actors: [{ id: "main", kind: "main", state: "reading", since: now }] },
      },
      "|mc-inbox-t1": {
        version: 1,
        value: { v: 1, terminal: "t1", at: now, cwd: "/work/a", turn: { n: 1, state: "working", startedAt: now - 1000, endedAt: null }, prompt: "hello" },
      },
      "dev|mc-activity-t2": {
        version: 1,
        value: { v: 1, terminal: "t2", at: now, actors: [{ id: "main", kind: "main", state: "thinking", since: now }] },
      },
      "dev|mc-inbox-t2": {
        version: 1,
        value: { v: 1, terminal: "t2", at: now, cwd: "/work/b", turn: { n: 2, state: "ended", startedAt: now - 5000, endedAt: now - 1000 }, prompt: "world" },
      },
      "|mc-status": {
        version: 1,
        value: { v: 1, at: now - 60_000, wallets: { claude: { fiveHour: 15 } }, addons: ["superpowers"] },
      },
      // Simulate one failed doc.get on dev mc-status: must not stop any other fetch.
      "dev|mc-status": { error: { message: "temporary error" } },
    },
  };

  fs.writeFileSync(fakeHcPath, FAKE_HC_SOURCE);
  fs.writeFileSync(storeFile, JSON.stringify(store));
  fs.writeFileSync(eventsFile, "");

  const writeStore = () => fs.writeFileSync(storeFile, JSON.stringify(store));
  const pushEvent = (ev) => fs.appendFileSync(eventsFile, JSON.stringify(ev) + "\n");
  const readState = () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : null);

  let child = null;
  let stdout = "";
  let stderr = "";
  try {
    child = spawn(process.execPath, [bridgePath, "watch", tmpDir, "tok1"], {
      env: {
        ...process.env,
        HC_BIN: process.execPath,
        HC_ARGS: JSON.stringify([fakeHcPath]),
        FAKE_HC_DIR: tmpDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });

    // 1. Snapshot brings in activity, inbox for both terminals, and local mc-status.
    const s1 = await waitFor("snapshot", () => {
      const s = readState();
      return s?.docs?.t1 && s?.docs?.["dev/t2"] && s?.inbox?.t1 && s?.inbox?.["dev/t2"] && s?.status?.[""] ? s : null;
    });
    assert.equal(s1.v, 1);
    assert.equal(s1.docs.t1.value.terminal, "t1");
    assert.equal(s1.inbox.t1.value.prompt, "hello");
    assert.equal(s1.docs["dev/t2"].term.app, "claude-code");
    assert.equal(s1.inbox["dev/t2"].term.app, "claude-code");
    assert.equal(s1.status[""].value.wallets.claude.fiveHour, 15);
    assert.equal("term" in s1.status[""], false);
    assert.equal(s1.status.dev, undefined);
    assert.equal(stdout, "");
    assert.equal(stderr, "");

    // 2. Send a doc event for mc-status with an `at` 10 minutes old: must update status, NOT skew.
    const tenMinAgo = Date.now() - 10 * 60_000;
    store.docs["|mc-status"] = {
      version: 2,
      value: { v: 1, at: tenMinAgo, wallets: { claude: { fiveHour: 42 } }, addons: ["superpowers", "pi"] },
    };
    store.docs["dev|mc-status"] = {
      version: 1,
      value: { v: 1, at: tenMinAgo, wallets: { claude: { fiveHour: 33 } }, addons: [] },
    };
    writeStore();
    pushEvent({ type: "doc", data: { name: "mc-status", version: 2 } });
    pushEvent({ type: "doc", machine: "dev", data: { name: "mc-status", version: 1 } });

    const s2 = await waitFor("status events", () => {
      const s = readState();
      return s?.status?.[""]?.version === 2 && s?.status?.dev?.version === 1 ? s : null;
    });
    assert.equal(s2.status[""].value.wallets.claude.fiveHour, 42);
    assert.equal(s2.status.dev.value.wallets.claude.fiveHour, 33);
    assert.equal(s2.skew[""], undefined);
    assert.equal(s2.skew.dev, undefined);

    // 2b. Fresh inbox doc event DOES feed skew (unlike mc-status).
    const inboxAt = Date.now() - 4000;
    store.docs["|mc-inbox-t1"] = {
      version: 2,
      value: { v: 1, terminal: "t1", at: inboxAt, cwd: "/work/a", turn: { n: 1, state: "working", startedAt: inboxAt, endedAt: null }, prompt: "updated" },
    };
    writeStore();
    pushEvent({ type: "doc", data: { name: "mc-inbox-t1", version: 2 } });
    const s2b = await waitFor("inbox skew update", () => {
      const s = readState();
      return s?.inbox?.t1?.version === 2 ? s : null;
    });
    assert.ok(s2b.skew[""] >= 3500 && s2b.skew[""] <= 8000, `expected local skew ~4000, got ${s2b.skew[""]}`);

    // 3. Setting an inbox document to null removes it from state.json without touching activity or status.
    store.docs["|mc-inbox-t1"] = { version: 3, value: null };
    writeStore();
    pushEvent({ type: "doc", data: { name: "mc-inbox-t1", version: 3 } });

    const s3 = await waitFor("inbox null removal", () => {
      const s = readState();
      return s && !("t1" in s.inbox) ? s : null;
    });
    assert.equal(s3.inbox.t1, undefined);
    assert.ok(s3.docs.t1);
    assert.ok(s3.status[""]);

    // 4. Removed terminal drops both activity and inbox, never mc-status.
    pushEvent({ type: "removed", terminal: "dev/t2", machine: "dev" });
    const s4 = await waitFor("removed terminal", () => {
      const s = readState();
      return s && !("dev/t2" in s.docs) && !("dev/t2" in s.inbox) ? s : null;
    });
    assert.equal(s4.docs["dev/t2"], undefined);
    assert.equal(s4.inbox["dev/t2"], undefined);
    assert.equal(s4.status.dev.value.wallets.claude.fiveHour, 33);

    // 5. A later event naming a new machine asks for its mc-status once.
    store.docs["box3|mc-status"] = {
      version: 1,
      value: { v: 1, at: Date.now() - 120_000, wallets: { claude: { fiveHour: 7 } } },
    };
    writeStore();
    pushEvent({ type: "status", machine: "box3", terminal: "box3/t9", data: {} });
    const s5 = await waitFor("box3 status", () => {
      const s = readState();
      return s?.status?.box3 ? s : null;
    });
    assert.equal(s5.status.box3.value.wallets.claude.fiveHour, 7);

    // 6. Clean shutdown via `missed` event (bridge exits 0 by itself).
    const exitCode = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("bridge did not exit on missed")), 5000);
      child.once("exit", (code) => { clearTimeout(t); resolve(code); });
      pushEvent({ type: "missed" });
    });
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
    const out = JSON.parse(stdout.trim());
    assert.equal(out.ok, true);
  } catch (e) {
    const logPath = path.join(tmpDir, "bridge.log");
    const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "(no bridge.log)";
    throw new Error(`${e.message}\nstdout=${stdout}\nstderr=${stderr}\nstate=${JSON.stringify(readState())}\nlog=${logText}`);
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.once("exit", r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test("watch e2e: no mc- documents at all produces clean empty state with no output or error", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-bridge-empty-"));
  const bridgePath = fileURLToPath(new URL("../../addons/herdr/mods/multiclaude/mascots-bridge.mjs", import.meta.url));
  const fakeHcPath = path.join(tmpDir, "fake-hc.mjs");
  const storeFile = path.join(tmpDir, "store.json");
  const eventsFile = path.join(tmpDir, "events.ndjson");
  const stateFile = path.join(tmpDir, "live", "state.json");

  fs.writeFileSync(fakeHcPath, FAKE_HC_SOURCE);
  fs.writeFileSync(storeFile, JSON.stringify({
    terminals: [{ address: "t1", state: "live", status: { app: "shell" }, foreground: { name: "bash" } }],
    docs: {},
  }));
  fs.writeFileSync(eventsFile, "");

  let child = null;
  let stdout = "";
  let stderr = "";
  try {
    child = spawn(process.execPath, [bridgePath, "watch", tmpDir, "tok2"], {
      env: { ...process.env, HC_BIN: process.execPath, HC_ARGS: JSON.stringify([fakeHcPath]), FAKE_HC_DIR: tmpDir },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout.on("data", (d) => { stdout += String(d); });
    child.stderr.on("data", (d) => { stderr += String(d); });

    const s = await waitFor("empty state.json", () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : null));
    assert.deepEqual(s, { v: 1, skew: {}, docs: {}, inbox: {}, status: {} });
    assert.equal(stdout, "");
    assert.equal(stderr, "");

    const exitCode = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("bridge did not exit on missed")), 5000);
      child.once("exit", (code) => { clearTimeout(t); resolve(code); });
      fs.appendFileSync(eventsFile, JSON.stringify({ type: "missed" }) + "\n");
    });
    assert.equal(exitCode, 0);
    assert.equal(stderr, "");
  } finally {
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((r) => child.once("exit", r));
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
