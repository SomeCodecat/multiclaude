// Writes one agent's catch-up summary into the cache folder, independent of the dialog
// (closing it never loses a summary in progress). Node, built-ins only.
//
//   node run.mjs <cacheDir> <address> <where> '<wallet json>' <turn>
//
// While it runs: <cacheDir>/<key>.busy = { pid, started, step, wallet }.
// When done:     <cacheDir>/<key>.json = { ok, text | error, at, wallet, turn, address }.
// Also prints that JSON as one line. <key> is the address with / turned into _.
//
// The history comes from `hc read` (never from the agent itself). The model:
// claude = this computer's `claude -p` on its normal login, lean (no MCP, no settings,
// plugins or hooks, nothing saved); codex / agy = multiclaude's dispatch.mjs on the
// wallet's machine through `hc exec -i`. Prompts go on stdin (no length limit, no shell).

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

// `node run.mjs --alive <pid>` prints 1 when that process still runs, else 0.
if (process.argv[2] === "--alive") {
  let up = 0;
  try { process.kill(Number(process.argv[3]), 0); up = 1; } catch (e) { up = e.code === "EPERM" ? 1 : 0; }
  console.log(up);
  process.exit(0);
}

const [dir, address, where, walletJson, turnArg] = process.argv.slice(2);
const HISTORY_LINES = "4000";
const MAX_CHARS = 60_000;    // the end of the history, ~15k tokens
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 300);

const key = String(address ?? "").replace(/[^\w.-]/g, "_");
const busyFile = path.join(dir, `${key}.busy`);
const doneFile = path.join(dir, `${key}.json`);
const started = Date.now();
let wallet = null;

function writeAtomic(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, JSON.stringify(value)); fs.rmSync(tmp, { force: true }); }
}
const NO_MODEL = "This provider has no small model ready. Choose another model below.";
const step = (s) => { try { writeAtomic(busyFile, { pid: process.pid, started, step: s, wallet: wallet?.id ?? null }); } catch {} };
function finish(result) {
  const out = { ...result, at: Date.now(), wallet: wallet?.id ?? null, turn: turnArg === "" ? null : Number(turnArg), address, secs: Math.round((Date.now() - started) / 1000) };
  try { writeAtomic(doneFile, out); } catch {}
  try { fs.rmSync(busyFile, { force: true }); } catch {}
  console.log(JSON.stringify(out));
  process.exit(result.ok ? 0 : 1);
}

function run(cmd, args, input, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => { child.kill(); stderr += `\ntimed out after ${Math.round(timeoutMs / 1000)} s`; }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(e.message) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.stdin.end(input ?? "");
  });
}

// The screen without colors, the prompt box and status bar, and runs of blank lines.
function clean(text) {
  const lines = String(text ?? "").replace(/\r/g, "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split("\n");
  let end = lines.length;
  for (let i = lines.length - 1, rules = 0; i >= 0 && i > lines.length - 40; i--) {
    if (/^─{20,}/.test(lines[i])) { rules++; end = i; if (rules >= 2) break; }
  }
  const body = lines.slice(0, end).map((l) => l.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return body.length > MAX_CHARS ? "[…earlier history cut…]\n" + body.slice(-MAX_CHARS) : body;
}

const PROMPT = (history) => [
  `Someone wants to catch up on one of their coding agents ("${where}") without disturbing it. Below is its terminal history (Claude Code):`,
  'their messages start with "❯" (lines wrapped in <hc from=...> are notes from other agents), the agent\'s with "●", tool calls are collapsed.',
  "",
  "Write a catch-up they can read in 30 seconds and that can also seed a fresh chat continuing this work. Markdown, these sections, skip any that would be empty:",
  "## Goal — one or two sentences.",
  "## Done — bullets, concrete: what changed and where (files, branches, commits, PRs, hosts).",
  "## Now — the current state, including anything still running.",
  "## Waiting on You — decisions or answers it needs, stated precisely.",
  "## Next — the agreed or obvious next steps.",
  "## Watch out — caveats and rules the person gave (what not to do).",
  "At most 300 words. Only what the history shows; never guess. Keep names, paths and ids exact. No preamble.",
  "",
  "<history>",
  history,
  "</history>",
].join("\n");

const PRELUDE = [
  'NODE=$(command -v node || ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1)',
  'PLUGIN=$(ls -d "$HOME"/.claude/plugins/cache/multiclaude/multiclaude/* 2>/dev/null | sort -V | tail -n 1)',
  'export NODE PLUGIN PATH="$HOME/.local/bin:$HOME/.bun/bin:$(dirname "$NODE"):$PATH"',
  'cd "$HOME"',
].join("\n");

async function bandModel(w) {
  const code = String.raw`
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const P = process.env.PLUGIN, kind = process.argv[1];
if (existsSync(P + "/scripts/routing.mjs")) {
  const routing = JSON.parse(execFileSync(process.execPath, [P + "/scripts/routing.mjs", "pick", "small", "--only", kind], { encoding: "utf8", timeout: 30000 }));
  console.log(JSON.stringify({ routing }));
} else {
  const M = await import(pathToFileURL(P + "/scripts/lib/models.mjs").href);
  let codex = null, agy = null;
  try { if (typeof M.resolveCodexBands === "function") codex = M.resolveCodexBands(M.codexCatalog()); } catch {}
  try { const m = M.agyModels({ cache: true }); agy = m.length && typeof M.resolveAgyTiers === "function" ? M.resolveAgyTiers(m) : null; } catch {}
  console.log(JSON.stringify({ codex, agy }));
}`;
  const r = await run("hc", ["exec", "--on", w.on, "sh", "-c", `${PRELUDE}\n"$NODE" --input-type=module -e "$1" -- "$2"`, "sh", code, w.kind], "", 60_000);
  if (r.code !== 0 && !r.stdout.trim()) throw new Error(oneLine(r.stderr) || `model lookup failed (exit ${r.code})`);
  let j = {};
  try { j = JSON.parse(r.stdout.trim().split("\n").pop() || "{}"); } catch { throw new Error(oneLine(r.stderr || r.stdout) || "invalid model lookup output"); }
  if (j.routing) {
    const pick = j.routing.order?.[0];
    if (!pick?.model) throw new Error(j.routing.left?.[0]?.why ? `${w.kind}: ${j.routing.left[0].why}` : NO_MODEL);
    return { model: pick.model, effort: w.kind === "codex" ? "low" : null };
  }
  if (w.kind === "codex") {
    const b = j.codex?.[w.band];
    if (!b?.model) throw new Error(NO_MODEL);
    return { model: b.model, effort: "low" };
  }
  const a = j.agy;
  const direct = typeof a?.[w.band] === "string" ? a[w.band] : a?.[w.band]?.id;
  const named = a?.names?.[w.band];
  const model = direct || (named ? named.toLowerCase().replace(/[()]/g, "").trim().replace(/\s+/g, "-") : null);
  if (!model) throw new Error(NO_MODEL);
  return { model, effort: null };
}

async function ask(w, prompt) {
  if (w.kind === "claude") {
    const r = await run("claude", ["-p", "--model", w.model, "--no-session-persistence", "--strict-mcp-config",
      "--setting-sources", "", "--output-format", "json"], prompt, 170_000);
    let j = null;
    try { j = JSON.parse(r.stdout); } catch {}
    if (!j) throw new Error(oneLine(r.stderr || r.stdout) || `claude exit ${r.code}`);
    if (j.is_error) throw new Error(oneLine(j.result) || "claude failed");
    return String(j.result ?? "").trim();
  }
  const { model, effort } = await bandModel(w);
  // Background work, not a job of a chat; and no second copy of the whole chat in a transcript.
  const script = `${PRELUDE}\nMULTICLAUDE_TRANSCRIPTS=off "$NODE" "$PLUGIN/scripts/dispatch.mjs" "$1" --model "$2" ${effort ? '--effort "$3"' : ""} --background chat-summary --label "Chat Summary" --no-preamble --quiet --timeout 160`;
  const r = await run("hc", ["exec", "--on", w.on, "-i", "sh", "-c", script, "sh", w.kind, model, effort ?? ""], prompt, 200_000);
  if (r.code !== 0) throw new Error(oneLine(r.stderr.split("\n").filter((l) => /status=|error|denied/i.test(l)).pop() || r.stderr || r.stdout) || `${w.kind} exit ${r.code}`);
  return r.stdout.trim();
}

try {
  fs.mkdirSync(dir, { recursive: true });
  wallet = JSON.parse(walletJson);
  step("Reading the chat");
  const r = await run("hc", ["read", address, "--lines", HISTORY_LINES], "", 60_000);
  if (r.code !== 0) throw new Error(oneLine(r.stderr || r.stdout) || `hc read: exit ${r.code}`);
  const history = clean(r.stdout);
  if (history.length < 200) throw new Error("This chat is almost empty. Try again after Claude replies.");
  step("Writing the summary");
  finish({ ok: true, text: await ask(wallet, PROMPT(history)) });
} catch (e) {
  finish({ ok: false, error: oneLine(e?.message ?? e) });
}
