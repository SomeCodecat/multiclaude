// What every multiclaude view shares: how to run the plugin's scripts on a machine (machines.js
// says which there are), what is read from there, and how its figures read.

import { exec, hc, spaces, agents, focused, shared, setShared, home, readTextFile, run } from "herdr";
import * as fs from "fs/promises";
import { VIBE_COLOR, familyColor } from "./vibe-logic.js";
import { failText } from "./words.js";
import { kindsFromRouting, inProject, projectName } from "./compat-logic.js";
import { LOCAL, sources, source, can, labelOf } from "./machines.js";
export { inProject, projectName, LOCAL, sources, source, can, labelOf };

// UTF-8 → base64 (the runtime's Buffer doesn't encode base64).
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(text) {
  const bytes = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const out = [];
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out.push(B64[n >> 18], B64[(n >> 12) & 63], i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=", i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return out.join("");
}

// HOME, MC (the jobs dir's parent, as dispatch.mjs has it) and PLUGIN (the newest
// multiclaude install, as the status line finds it) for node code run on this computer.
const LOCAL_ENV = String.raw`
import * as __os from "node:os";
import * as __path from "node:path";
import * as __fs from "node:fs";
{
  const home = __os.homedir();
  process.env.AGY_CLI_DISABLE_AUTO_UPDATE = "true"; // agy's own updater pops up a console; the "agy silent update" task updates it
  process.env.HOME = home;
  process.env.MC = __path.join(process.env.XDG_CACHE_HOME || __path.join(home, ".cache"), "multiclaude");
  let root = "";
  try {
    const j = JSON.parse(__fs.readFileSync(__path.join(process.env.CLAUDE_CONFIG_DIR || __path.join(home, ".claude"), "plugins", "installed_plugins.json"), "utf8"));
    root = Object.entries(j.plugins || {}).filter(([k]) => k.startsWith("multiclaude@")).flatMap(([, v]) => v)
      .filter((e) => e?.installPath && __fs.existsSync(e.installPath))
      .sort((a, b) => String(b.lastUpdated || "").localeCompare(String(a.lastUpdated || "")))[0]?.installPath || "";
  } catch {}
  process.env.PLUGIN = root;
}
`;

async function localPluginRoot() {
  const j = JSON.parse(await readTextFile(`${home()}/.claude/plugins/installed_plugins.json`));
  const hit = Object.entries(j.plugins || {}).filter(([k]) => k.startsWith("multiclaude@")).flatMap(([, v]) => v)
    .filter((e) => e?.installPath)
    .sort((a, b) => String(b.lastUpdated || "").localeCompare(String(a.lastUpdated || "")))[0];
  if (!hit) throw new Error("multiclaude isn’t installed on this machine");
  return hit.installPath;
}

// nvm's node, ~/.local/bin (claude, codex, agy) and bun aren't on a non-interactive PATH.
export const PRELUDE = [
  'NODE=$(command -v node || ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V | tail -n 1)',
  'PLUGIN=$(ls -d "$HOME"/.claude/plugins/cache/multiclaude/multiclaude/* 2>/dev/null | sort -V | tail -n 1)',
  '[ -n "$PLUGIN" ] || PLUGIN="$HOME/dev/multiclaude/multiclaude"',
  'MC="$HOME/.cache/multiclaude"',
  'export NODE PLUGIN MC PATH="$HOME/.local/bin:$HOME/.bun/bin:$(dirname "$NODE"):$PATH"',
].join("\n");

export function sh(src, script, { timeout = 30000, args = [] } = {}) {
  if (src.local) return Promise.reject(new Error("This machine has no POSIX shell"));
  return exec("sh", ["-c", `${PRELUDE}\n${script}`, "sh", ...args], { on: src.on, timeout });
}

// Preloaded into local plugin scripts: agy must not start its own updater (a console window).
const NO_AGY_UPDATE = 'data:text/javascript,process.env.AGY_CLI_DISABLE_AUTO_UPDATE="true"';

async function fileExists(p) {
  if (typeof fs.exists === "function") return fs.exists(p).catch(() => false);
  return fs.access(p).then(() => true, () => false);
}

// One of the plugin's scripts (or the first existing candidate in a list), run in
// `cwd` (default home); stdout and stderr together as the chat shows them, or apart
// for `--json` (merge: false).
// `root`: another copy of the plugin than the installed one (source.plugin.viewer).
export function plugin(src, rel, args = [], { timeout = 120000, cwd, merge = true, root: other } = {}) {
  const list = Array.isArray(rel) ? rel : [rel];
  if (src.local) return (other ? Promise.resolve(other) : localPluginRoot())
    .then(async (root) => {
      let pick = list[0];
      if (list.length > 1) {
        pick = null;
        for (const f of list) if (await fileExists(`${root}/${f}`)) { pick = f; break; }
        if (!pick) throw new Error(`plugin script not found: ${list.join(", ")}`);
      }
      return exec("node", ["--import", NO_AGY_UPDATE, `${root}/${pick}`, ...args], { cwd: cwd && cwd !== "$HOME" ? cwd : home(), timeout });
    })
    .then((r) => (merge ? { ...r, stdout: r.stdout + r.stderr } : r))
    .catch((e) => ({ code: 1, stdout: merge ? String(e?.message ?? e) : "", stderr: String(e?.message ?? e) }));
  const runLine = (other ? `PLUGIN=${quote(other)}\n` : "") + (list.length === 1
    ? `"$NODE" "$PLUGIN/${list[0]}" "$@"${merge ? " 2>&1" : ""}`
    : `S=""; for F in ${list.map(quote).join(" ")}; do [ -f "$PLUGIN/$F" ] && { S="$PLUGIN/$F"; break; }; done\n[ -n "$S" ] || { echo ${quote(`plugin script not found: ${list.join(", ")}`)}${merge ? "" : " >&2"}; exit 127; }\n"$NODE" "$S" "$@"${merge ? " 2>&1" : ""}`);
  return sh(src, `cd ${quote(cwd || "$HOME")} 2>/dev/null || cd "$HOME"\n${runLine}`, { timeout, args })
    .catch((e) => ({ code: 1, stdout: merge ? String(e?.message ?? e) : "", stderr: String(e?.message ?? e) }));
}
export async function pluginJson(src, rel, args = [], opts = {}) {
  const r = await plugin(src, rel, args, { ...opts, merge: false });
  try { return JSON.parse(r.stdout); } catch { throw new Error(failText(r.stderr?.trim() ? r.stderr : r.stdout)); }
}

// Node code with the plugin at hand ($PLUGIN, $MC in process.env); args in process.argv.slice(1).
export function node(src, code, args = [], timeout = 30000, before = "") {
  if (src.local) return exec("node", ["--input-type=module", "-e", LOCAL_ENV + code, "--", ...args], { cwd: home(), timeout });
  return sh(src, before + 'CODE="$1"; shift; cd "$HOME"; "$NODE" --input-type=module -e "$CODE" -- "$@"', { timeout, args: [code, ...args] });
}

// A cwd for the shell: "$HOME" stays a variable, anything else is quoted.
const quote = (s) => (s === "$HOME" ? '"$HOME"' : `'${String(s).replace(/'/g, "'\\''")}'`);

// ── the jobs dir and Claude subagents, read in one pass on the machine ──
// Runner jobs (<id>.json/.log/.md, however they were launched) plus Claude Code
// subagents (~/.claude/projects/*/*/subagents/*.meta.json, those of a workflow in
// subagents/workflows/<run>/). A running job whose
// process is gone is lost; so is one that has been silent for longer than its own time limit: the
// runner would have ended it, and the system gives a dead runner's process number to other programs.
const SCAN = String.raw`
import { readdirSync, statSync, readFileSync, openSync, readSync, closeSync, existsSync } from "node:fs";
import { join } from "node:path";
const [limit = "40", tail = "2", withAgents = "1"] = process.argv.slice(1);
const MC = process.env.MC, JOBS = join(MC, "jobs"), HOME = process.env.HOME, now = Date.now();
const part = (f, n, fromEnd) => { try { const size = statSync(f).size, len = Math.min(n, size), fd = openSync(f, "r"), b = Buffer.alloc(len);
  readSync(fd, b, 0, len, fromEnd ? size - len : 0); closeSync(fd); return b.toString("utf8"); } catch { return ""; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const first = (text) => text.split("\n").map((l) => l.replace(/^[\s#>*-]+|[*_\x60]/g, "").trim()).find((l) => l.length > 3 && !/^(\x60\x60\x60|---)/.test(l)) ?? "";
const brief = (text) => { const l = text.split("\n").map((l) => l.replace(/^[\s>*-]+|[*_\x60]/g, "").trim()).find((l) => l.length > 12 && !/^(#|\x60\x60\x60|---|===|\[)/.test(l)); return l ? (l.length > 420 ? l.slice(0, l.lastIndexOf(" ", 420)) + "…" : l) : ""; };
// What Claude made of each job (dispatch_grade); the newest line of a job counts.
const grades = new Map();
for (const l of part(join(MC, "grades.jsonl"), 512000, true).split("\n")) { try { const g = JSON.parse(l); if (g.job) grades.set(g.job, { grade: g.grade, note: String(g.note ?? "").slice(0, 600) }); } catch {} }
const out = { at: now, jobs: [], agents: [] };
let files = [];
try { files = readdirSync(JOBS).filter((f) => f.endsWith(".json")).map((f) => ({ f, m: statSync(join(JOBS, f)).mtimeMs })).sort((a, b) => b.m - a.m).slice(0, +limit); } catch {}
for (const { f } of files) {
  let j; try { j = JSON.parse(readFileSync(join(JOBS, f), "utf8")); } catch { continue; }
  const id = j.id ?? f.slice(0, -5), base = join(JOBS, id);
  const silent = now - (j.updatedAt ?? j.startedAt ?? now), most = 15 * 60000 + (j.pid ? Math.max(j.timeout ?? 0, 3600) * 1000 : 0);
  if (j.status === "running" && (silent > most || (j.pid && !alive(j.pid)))) { j.status = "failed"; j.lost = true; j.step = "runner stopped reporting"; }
  const live = j.status === "running" || j.status === "queued";
  // Any delegate name passes through (pi since 2.16.0); a record without one is an old agy job.
  const row = { id, delegate: typeof j.delegate === "string" && j.delegate ? j.delegate : "agy", model: j.model ?? null, effort: j.effort ?? null, label: j.label ?? id,
    status: j.status ?? "running", startedAt: j.startedAt ?? now, endedAt: j.endedAt ?? null, updatedAt: j.updatedAt ?? null, step: j.step ?? "",
    proof: j.proof ?? "", session: typeof j.session === "string" && j.session ? j.session : null, project: typeof j.project === "string" && j.project ? j.project : null, cwd: j.cwd ?? null, pid: j.pid ?? null, timeout: j.timeout ?? null, tokens: j.tokens ?? null, cost: typeof j.cost === "number" ? j.cost : null, costKind: j.costKind ?? (typeof j.cost === "number" ? "reported" : null), lost: !!j.lost,
    shadowOf: j.shadowOf ?? null, reference: j.reference === true, background: typeof j.background === "string" && j.background ? j.background : null,
    // A Vibe job: its tier and family label it, and colour it by family (vibe-logic.js).
    tier: typeof j.tier === "string" ? j.tier : null, family: typeof j.family === "string" ? j.family : null, publisher: typeof j.publisher === "string" ? j.publisher : null,
    // 3.0: the kind of work, a worktree of its own and whether its changes were taken over, a job another provider took.
    work: j.work ?? null, auto: j.auto === true, worktree: typeof j.worktree === "string" && existsSync(j.worktree) ? j.worktree : null, closed: j.closed ?? null, movedTo: j.movedTo ?? null, grade: grades.get(id) ?? null,
    brief: brief(part(join(MC, "herdr", id + ".prompt"), 4096)) || j.brief || "", narration: existsSync(base + ".narration.md") };
  if (live) {
    const lines = part(base + ".log", 16000, true).split("\n").filter(Boolean);
    row.tail = lines.slice(-(+tail + 1)).map((l) => l.replace(/^\[\+\d+s\]\s*/, ""));
    const clock = lines.filter((l) => l.includes("⏱")).pop() ?? "";
    row.warn = clock.includes("80% of the");
  } else if (row.status === "done") { const md = part(base + ".md", 4096); row.result = brief(md) || first(md); }
  out.jobs.push(row);
}
if (withAgents === "1") {
  const P = join(HOME, ".claude", "projects"), found = [];
  const dirs = (d) => { try { return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
  for (const proj of dirs(P)) for (const s of dirs(join(P, proj))) for (const d of ((own) => [own, ...dirs(join(own, "workflows")).map((w) => join(own, "workflows", w))])(join(P, proj, s, "subagents"))) {
    let names; try { names = readdirSync(d); } catch { continue; }
    for (const n of names) if (n.endsWith(".meta.json")) {
      const jl = join(d, n.replace(/\.meta\.json$/, ".jsonl"));
      try { const m = statSync(jl).mtimeMs; if (now - m < 3 * 86400000) found.push({ d, n, jl, m, s }); } catch {}
    }
  }
  found.sort((a, b) => b.m - a.m);
  const modelIn = (l) => { const m = l?.type === "assistant" ? l.message?.model || l.requestedModel : null; return typeof m === "string" && !m.startsWith("<") ? m : ""; };
  const ARG = ["command", "file_path", "pattern", "url", "query", "description", "path", "prompt"];
  // What a transcript said is kept until it changes: up to 384 KB of each would be read every 2 s otherwise.
  const { writeFileSync, mkdirSync } = await import("node:fs");
  const SEEN = join(MC, "herdr", "agents-read.json"), seen = {};
  let old = {}, fresh = false; try { old = JSON.parse(readFileSync(SEEN, "utf8")); } catch {}
  // A workflow's helpers have no "finished" of their own: the run's journal has a line per result.
  const journals = {}, answered = (d, id) => {
    if (!journals[d]) { journals[d] = new Set(); try { for (const l of readFileSync(join(d, "journal.jsonl"), "utf8").split("\n")) if (l.includes('"type":"result"')) { try { journals[d].add(JSON.parse(l).agentId); } catch {} } } catch {} }
    return journals[d].has(id);
  };
  for (const a of found.slice(0, 80)) {
    let meta = {}; try { meta = JSON.parse(readFileSync(join(a.d, a.n), "utf8")); } catch {}
    let r = old[a.jl]?.m === a.m && old[a.jl].cwd ? old[a.jl] : null;
    if (!r) {
    // 256 KB: newer Claude Code ends a transcript with prompt-snapshot lines of 60 KB and more.
    const lines = part(a.jl, 262144, true).split("\n").slice(1).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    let model = "", cwd = null, step = "", answer = "";
    for (const l of lines) {
      if (l.cwd) cwd = l.cwd;
      if (l.type !== "assistant") continue;
      model = modelIn(l) || model;
      for (const c of l.message?.content ?? []) {
        if (c.type === "tool_use") { const arg = ARG.map((k) => c.input?.[k]).find((v) => typeof v === "string" && v.trim()); step = (c.name ?? "") + (arg ? " " + arg.replace(/\s+/g, " ").slice(0, 100) : ""); }
        if (c.type === "text" && c.text?.trim()) answer = c.text;
      }
    }
    const head = part(a.jl, 131072).split("\n");
    // Only long tool results at the end, or a helper that just began: its first answer names the model.
    if (!model) for (const l of head) { try { model = modelIn(JSON.parse(l)); } catch {} if (model) break; }
    // One screenshot in a tool result fills the whole end: the folder is in the first line, too.
    if (!cwd) for (const l of head) { try { cwd = JSON.parse(l).cwd || null; } catch {} if (cwd) break; }
    let startedAt = a.m; try { startedAt = Date.parse(JSON.parse(head[0]).timestamp) || a.m; } catch {}
    r = { m: a.m, model, cwd, step, startedAt, answer: brief(answer) || first(answer) }; fresh = true;
    }
    seen[a.jl] = r;
    const { model, cwd, step, startedAt } = r;
    const workflow = /[\\/]workflows[\\/]/.test(a.d);
    if (workflow && !r.done && answered(a.d, a.n.slice(6, -10))) { r.done = true; fresh = true; }
    const finished = meta.finished === true || r.done === true, live = !finished && now - a.m < 10 * 60000;
    out.agents.push({ id: a.n.replace(/\.meta\.json$/, ""), delegate: "claude", model: model || (meta.model === "inherit" ? null : meta.model) || null, label: (meta.description || meta.agentType || "subagent").slice(0, 60),
      agentType: meta.agentType || "agent", status: finished ? "done" : live ? "running" : "cancelled", lost: !finished && !live,
      startedAt, endedAt: live ? null : a.m, step: live ? step : finished ? "answered" : "stopped reporting", cwd, session: a.s, file: a.jl,
      result: finished ? r.answer : "", mtime: a.m, workflow });
  }
  if (fresh) try { mkdirSync(join(MC, "herdr"), { recursive: true }); writeFileSync(SEEN, JSON.stringify(seen)); } catch {}
  // ≈ API $ per subagent, from the plugin's price.mjs (2.17.0+; absent before). Cached by
  // transcript mtime in $MC/herdr/agent-prices.json; a live one is re-priced at most every 30 s.
  const PRICE = join(process.env.PLUGIN || "", "scripts", "price.mjs");
  if (out.agents.length && existsSync(PRICE)) {
    const { execFileSync } = await import("node:child_process");
    const CF = join(MC, "herdr", "agent-prices.json");
    let cache = {}; try { cache = JSON.parse(readFileSync(CF, "utf8")); } catch {}
    const need = out.agents.filter((a) => { const c = cache[a.file]; return !c || (c.m !== a.mtime && now - c.at > 30000); }).map((a) => a.file);
    if (need.length) {
      try {
        const rows = JSON.parse(execFileSync(process.execPath, [PRICE, ...need], { encoding: "utf8", timeout: 15000, windowsHide: true, maxBuffer: 8 << 20 }));
        for (const r of rows) if (r?.file && !r.error) cache[r.file] = { m: out.agents.find((a) => a.file === r.file)?.mtime ?? 0, at: now, usd: r.usd ?? null };
        const keep = new Set(out.agents.map((a) => a.file));
        for (const f of Object.keys(cache)) if (!keep.has(f) && now - cache[f].at > 7 * 86400000) delete cache[f];
        mkdirSync(join(MC, "herdr"), { recursive: true }); writeFileSync(CF, JSON.stringify(cache));
      } catch {}
    }
    for (const a of out.agents) { const usd = cache[a.file]?.usd; if (typeof usd === "number" && usd > 0) { a.cost = usd; a.costKind = "list"; } }
  }
}
console.log(JSON.stringify(out));
`;

export async function scan(src, { limit = 40, tail = 2, agents = true } = {}) {
  const r = await node(src, SCAN, [String(limit), String(tail), agents ? "1" : "0"], 20000);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || `exit ${r.code}`);
  const o = JSON.parse(r.stdout);
  for (const j of [...o.jobs, ...o.agents]) j.src = src.name;
  return o;
}

// Everything from every machine that has multiclaude; one that fails doesn't hide the others.
export async function scanAll(opts, from = sources()) {
  const got = await Promise.all(from.map((src) => scan(src, opts).then((o) => ({ o }), (e) => ({ src: src.name, why: String(e?.message ?? e) }))));
  return { jobs: got.flatMap((g) => g.o?.jobs ?? []), agents: got.flatMap((g) => g.o?.agents ?? []), failed: got.filter((g) => !g.o) };
}

// Is multiclaude there, which version, what can it do? 3.0 says so itself (scripts/version.mjs);
// for an older one it is read off its files. The words are the plugin's own (version.mjs `can`).
const PROBE = String.raw`
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const P = process.env.PLUGIN || "", has = (f) => existsSync(join(P, f));
const read = (f) => { try { return readFileSync(join(P, f), "utf8"); } catch { return ""; } };
if (!P || !has("scripts/dispatch.mjs")) { console.log(JSON.stringify({ none: true })); process.exit(0); }
let v = null;
if (has("scripts/version.mjs")) try { v = JSON.parse(execFileSync(process.execPath, [join(P, "scripts/version.mjs"), "--json"], { encoding: "utf8", timeout: 8000, windowsHide: true })); } catch {}
const d = read("scripts/dispatch.mjs"), s = read("scripts/setup.mjs"), rows = has("scripts/lib/setup-rows.mjs");
const seen = { cancel: d.includes("'--cancel'"), extend: d.includes("'--extend'"), "take-drop": d.includes("'--take'"), work: d.includes("'--work'"), pi: d.includes("dispatch.mjs pi ") || d.includes("|pi|"),
  routing: has("scripts/routing.mjs"), "setup-status": rows, "setup-fix": rows, companions: !rows && s.includes("companions"), scorecard: has("scripts/scorecard.mjs"), failures: has("scripts/failures.mjs") };
// The live view and the transcripts need a copy that has them: the installed one, else the one that ran the
// newest jobs (a chat can use a copy of its own: claude --plugin-dir).
const J = join(process.env.MC || "", "jobs"), roots = [P];
try { for (const [, f] of readdirSync(J).filter((f) => f.endsWith(".json")).map((f) => [statSync(join(J, f)).mtimeMs, f]).sort((a, b) => b[0] - a[0]).slice(0, 40)) {
  try { const r = JSON.parse(readFileSync(join(J, f), "utf8")).root; if (r && !roots.includes(r)) roots.push(r); } catch {} } } catch {}
const viewer = roots.find((r) => existsSync(join(r, "scripts/watch.mjs"))) ?? null;
seen.watch = seen.delete = Boolean(viewer);
let version = v?.version ?? null;
if (!version) try { version = JSON.parse(read(".claude-plugin/plugin.json")).version; } catch {}
console.log(JSON.stringify({ plugin: { version: version || "?", contracts: v?.contracts ?? null, files: v?.files?.state ?? null, viewer,
  can: [...new Set([...(v?.can ?? []), ...Object.keys(seen).filter((k) => seen[k])])] } }));`;
export async function probeMachine(src) {
  const r = await node(src, PROBE, [], 15000, '[ -n "$NODE" ] || { echo \'{"none":true,"why":"Install Node.js on this machine"}\'; exit 0; }\n');
  if (r.code !== 0 && !r.stdout.trim()) throw new Error((r.stderr || "no answer").trim().split("\n").pop());
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

// A job's own files in one read: its record, transcript, answer and narration.
const JOB_FILES = String.raw`
import { readFileSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
const [id, lines, answer] = process.argv.slice(1);
const J = join(process.env.MC, "jobs", id);
const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const head = (f, n) => { try { const fd = openSync(f, "r"), b = Buffer.alloc(n), k = readSync(fd, b, 0, n, 0); closeSync(fd); return b.subarray(0, k).toString("utf8"); } catch { return ""; } };
let meta = null; try { meta = JSON.parse(read(J + ".json")); } catch {}
console.log(JSON.stringify({ meta, log: read(J + ".log").split("\n").slice(-(+lines + 1)).filter(Boolean),
  md: answer === "1" ? head(J + ".md", 60000).trim() : "", narration: head(J + ".narration.md", 30000).trim() }));`;

export async function jobFiles(src, id, { lines = 15, answer = true } = {}) {
  const safe = String(id).replace(/[^\w.-]/g, "");
  if (src.local) {
    const r = await node(src, JOB_FILES, [safe, String(Number(lines)), answer ? "1" : "0"]);
    try { return JSON.parse(r.stdout); } catch { return { meta: null, log: [(r.stderr || r.stdout).trim()], md: "", narration: "" }; }
  }
  const r = await sh(src, `J="$MC/jobs/${safe}"
echo "@@json"; cat "$J.json" 2>/dev/null
echo; echo "@@log"; tail -n ${Number(lines)} "$J.log" 2>/dev/null
${answer ? 'echo; echo "@@md"; head -c 60000 "$J.md" 2>/dev/null' : ""}
echo; echo "@@narration"; head -c 30000 "$J.narration.md" 2>/dev/null`);
  const parts = {};
  let cur = null;
  for (const line of r.stdout.split("\n")) {
    const m = /^@@(json|log|md|narration)$/.exec(line);
    if (m) parts[(cur = m[1])] = [];
    else if (cur) parts[cur].push(line);
  }
  let meta = null;
  try { meta = JSON.parse((parts.json ?? []).join("\n")); } catch {}
  return {
    meta,
    log: (parts.log ?? []).filter(Boolean),
    md: (parts.md ?? []).join("\n").trim(),
    narration: (parts.narration ?? []).join("\n").trim(),
  };
}

// A Claude subagent's transcript: its tool steps and its final answer.
export async function agentFiles(src, file) {
  const r = await node(src, String.raw`
import { readFileSync } from "node:fs";
const lines = readFileSync(process.argv[1], "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const log = []; let md = "";
for (const l of lines) { if (l.type !== "assistant") continue;
  for (const c of l.message?.content ?? []) {
    if (c.type === "tool_use") log.push((c.name ?? "") + " " + JSON.stringify(c.input ?? {}).slice(0, 140));
    if (c.type === "text" && c.text?.trim()) { md = c.text; log.push("\u{1f4ac} " + c.text.replace(/\s+/g, " ").slice(0, 160)); } } }
console.log(JSON.stringify({ log: log.slice(-200), md }));`, [file]);
  try { return { ...JSON.parse(r.stdout), narration: "" }; } catch { return { log: [r.stdout || r.stderr], md: "", narration: "" }; }
}

// Deletes the finished jobs' files (record, transcript, answer, narration, and the prompt / output
// Herdr kept for it). Running ones stay, and so does a job whose changes still wait in a worktree of
// its own: without its record nobody could take them over. The usage count reads tokens from these
// files, so it runs first; when it can't, nothing goes unless `anyway`. → { gone, kept }
export async function clearFinished(src, { anyway = false } = {}) {
  if (can(src, "delete")) {
    const r = await plugin(src, "scripts/dispatch.mjs", ["--delete", "finished", "--json", ...(anyway ? ["--anyway"] : [])], { timeout: 330000, merge: false, root: src.plugin?.viewer });
    try { return JSON.parse(r.stdout.trim().split("\n").pop()); } catch {}
    if (/counting the tokens/.test(r.stderr) && !anyway) throw Object.assign(new Error("uncounted"), { uncounted: true, why: failText(r) });
    throw new Error(failText(r));
  }
  const count = await plugin(src, "scripts/tracker.mjs", ["today", "--json"], { timeout: 300000, merge: false });
  if (count.code !== 0 && !anyway) throw Object.assign(new Error("uncounted"), { uncounted: true, why: failText(count) });
  const r = await node(src, String.raw`
import { readdirSync, readFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
const MC = process.env.MC, J = join(MC, "jobs"), H = join(MC, "herdr"), now = Date.now();
const list = (d) => { try { return readdirSync(d); } catch { return []; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const jobs = list(J), kept = list(H), ids = jobs.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
// "rel.1.log" belongs to the job rel.1, not to rel
const of = (id) => (g) => g.startsWith(id + ".") && !ids.some((x) => x.startsWith(id + ".") && g.startsWith(x + "."));
let n = 0, kept_ = 0;
for (const f of jobs.filter((f) => f.endsWith(".json"))) {
  let j; try { j = JSON.parse(readFileSync(join(J, f), "utf8")); } catch { continue; }
  const live = (j.status === "running" || j.status === "queued") && (j.pid ? alive(j.pid) : now - (j.updatedAt ?? 0) < 15 * 60000);
  if (live) continue;
  if (j.worktree && !j.closed && existsSync(j.worktree)) { kept_++; continue; }
  const id = f.slice(0, -5);
  for (const g of jobs.filter(of(id))) try { unlinkSync(join(J, g)); } catch {}
  for (const g of kept.filter(of(id))) try { unlinkSync(join(H, g)); } catch {}
  try { unlinkSync(join(MC, "transcripts", id + ".jsonl")); } catch {}
  n++;
}
console.log(JSON.stringify({ gone: n, kept: kept_ }));`, [], 60000);
  try { return JSON.parse(r.stdout.trim().split("\n").pop()); } catch { throw new Error(failText(r)); }
}

/** Only the full transcripts of the finished jobs; the jobs, their answers and the statistics stay. → { gone, bytes } */
export const clearTranscripts = (src) => pluginJson(src, "scripts/dispatch.mjs", ["--delete", "finished", "--transcripts", "--json"], { timeout: 60000, root: src.plugin?.viewer });

const safeId = (id) => String(id).replace(/[^\w.-]/g, "");
const runner = (src, args, timeout = 30000) => plugin(src, "scripts/dispatch.mjs", args, { timeout });
// The runner stops the delegate itself and records CANCELLED. Killing it (all an old install knows)
// leaves a record that says "running" for good where a kill is no signal, as on Windows.
export const cancelJob = (src, j) => {
  if (can(src, "cancel")) return runner(src, ["--cancel", safeId(j.id)]);
  if (!j.pid) return Promise.resolve({ code: 1, stdout: "", stderr: "This job has no process to stop" });
  return src.local ? exec("taskkill", ["/PID", String(Number(j.pid)), "/T", "/F"]) : sh(src, `kill ${Number(j.pid)}`);
};
export const extendJob = (src, id, seconds) => (can(src, "extend")
  ? runner(src, ["--extend", safeId(id), String(Math.round(seconds))])
  : node(src, String.raw`
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [id, sec] = process.argv.slice(1), J = join(process.env.MC, "jobs");
mkdirSync(J, { recursive: true }); writeFileSync(join(J, id + ".extend"), sec);`, [safeId(id), String(Math.round(seconds))]));
/** An edit job's own worktree: its changes into the checkout, or away (3.0). */
export const closeWorktree = (src, id, take) => runner(src, [take ? "--take" : "--drop", safeId(id)], 120000);
// Which files a job changed: its worktree while the changes wait there, else what its log or answer
// names. Names only when they are certain: Antigravity's log has none, and the links in its answer
// count only when they are as many as the files the runner counted.
const DID = String.raw`
import { readFileSync, existsSync } from "node:fs"; import { join } from "node:path"; import { execFileSync } from "node:child_process";
const base = join(process.env.MC, "jobs", process.argv[1]), read = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const j = JSON.parse(read(base + ".json") || "{}"), roots = [j.worktree, j.cwd, j.project].filter(Boolean).map((d) => d.replace(/\\/g, "/").replace(/\/+$/, "") + "/");
const rel = (f) => { f = f.trim().replace(/\\/g, "/"); const r = roots.find((d) => f.toLowerCase().startsWith(d.toLowerCase())); return r ? f.slice(r.length) : f; };
const counted = Number(/\bchanged=(\d+)/.exec(j.proof ?? "")?.[1] ?? 0);
let files = [];
if (j.worktree && !j.closed && existsSync(j.worktree)) { try { files = execFileSync("git", ["-C", j.worktree, "status", "--porcelain", "-uall"], { encoding: "utf8", timeout: 15000, windowsHide: true }).split("\n").filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, "")); } catch {} }
if (!files.length) for (const l of read(base + ".log").split("\n")) { const m = /± (.+)$/.exec(l) ?? /\bEditing (\S.*)$/.exec(l); if (m) files.push(...m[1].split(/, (?=\S)/).map(rel)); }
files = [...new Set(files)];
if (!files.length && counted) { const named = [...new Set([...read(base + ".md").matchAll(/\]\(file:\/\/([^)#]+)/g)].map((m) => rel(decodeURI(m[1]).replace(/^\/(?=[A-Za-z]:)/, ""))))]; if (named.length === counted) files = named; }
console.log(JSON.stringify({ n: Math.max(counted, files.length), files: files.slice(0, 40) }));
`;
/** { n, files }: how many files the job changed, and their names as far as they are certain. */
export async function jobDid(src, id) {
  const r = await node(src, DID, [safeId(id)], 20000);
  if (r.code !== 0) throw new Error(failText(r));
  return JSON.parse(r.stdout);
}

// ── dispatch from Herdr: the same runner the dispatch tool spawns ──
// The prompt travels as base64 (in chunks under Linux's 128 KiB single-argument cap), on this
// computer as a plain file. It lands in ~/.cache/multiclaude/herdr/<id>.prompt, which also gives the
// job rows their brief; the runner's own output goes to <id>.out beside it. Both kept 14 days, like
// the jobs. The runner itself is a herdr-core terminal (hc run --bg --rm), out of Herdr's screens,
// gone when it ends.
export const newJobId = () => `j${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;

export async function launch(src, o) {
  const id = newJobId();
  const label = (o.label || o.prompt.replace(/\s+/g, " ")).slice(0, 60);
  const flags = [o.delegate, "--job", id, "--label", label];
  if (o.model) flags.push("--model", o.model);
  if (o.effort) flags.push("--effort", o.effort);
  if (o.work) flags.push("--work", o.work);
  const agyOrPi = o.delegate === "agy" || o.delegate === "pi";
  if (agyOrPi && o.edit) flags.push("--edit");
  if (o.delegate === "codex" && o.sandbox) flags.push("--sandbox", o.sandbox);
  if (o.timeout) flags.push("--timeout", String(Math.round(o.timeout)));
  if (o.worktree) flags.push("--worktree");
  if (agyOrPi && o.maxTokens != null && o.maxTokens !== "" && !Number.isNaN(o.maxTokens)) flags.push("--max-tokens", String(Math.round(o.maxTokens)));
  if (o.delegate === "agy" && o.fallback) flags.push("--fallback", o.fallback);
  if (o.delegate === "pi" && o.maxSteps > 0) flags.push("--max-steps", String(Math.round(o.maxSteps)));
  if (o.delegate === "pi" && o.checkpoint != null && !Number.isNaN(o.checkpoint)) flags.push("--checkpoint", String(Math.round(o.checkpoint)));
  // Started outside a chat, a runner job with shadows on leaves a <id>.shadow-request that any
  // chat may claim; Herdr's own dispatches never want one (only where the runner knows the flag).
  if (o.noShadowRequest) flags.push("--no-shadow-request");
  if (src.local) return launchHere(o, id, label, flags);
  const b64 = base64(o.prompt), chunks = [];
  for (let i = 0; i < b64.length; i += 98304) chunks.push(b64.slice(i, i + 98304));
  // 1. The prompt onto the machine and the folder checked (a short exec).
  const prep = await sh(src, `ID="$1"; CWD="$2"; shift 2
D="$MC/herdr"; mkdir -p "$D" "$MC/jobs"; find "$D" -type f -mtime +14 -delete 2>/dev/null
P="$D/$ID.prompt"; : > "$P"
for C in "$@"; do
  printf %s "$C" | base64 -d >> "$P"
done
[ -s "$P" ] || { echo "the prompt didn't arrive on this machine"; exit 5; }
case "$CWD" in ""|"~") CWD="$HOME" ;; "~/"*) CWD="$HOME/\${CWD#"~/"}" ;; esac
cd "$CWD" 2>/dev/null || { echo "no such folder: $CWD"; exit 3; }
echo "ready $(pwd)"`, { args: [id, o.cwd || "~", ...chunks] });
  const dir = /^ready (.+)$/m.exec(prep.stdout)?.[1];
  if (!dir) throw new Error((prep.stdout + prep.stderr).trim() || `exit ${prep.code}`);
  // 2. The runner, kept by herdr-core: an exec's children end with it.
  const RUN = `${PRELUDE}\nID="$1"; shift\nexec "$NODE" "$PLUGIN/scripts/dispatch.mjs" "$@" --prompt-file "$MC/herdr/$ID.prompt" > "$MC/herdr/$ID.out" 2>&1 < /dev/null`;
  const r = await hc(["run", "--bg", "--rm", "--no-parent", "--no-notify", "--name", `mc-${id}`, "--label", `mc.job=${id}`,
    "--on", src.on, "--cwd", dir, "--", "sh", "-c", RUN, "sh", id, ...flags]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc run: exit ${r.code}`);
  // 3. Started: the runner writes its job file at once.
  const check = await sh(src, 'for i in 1 2 3 4 5 6; do [ -f "$MC/jobs/$1.json" ] && { echo ok; exit 0; }; sleep 1; done; echo "the runner did not start:"; tail -n 6 "$MC/herdr/$1.out" 2>/dev/null', { args: [id] });
  if (!/^ok/m.test(check.stdout)) throw new Error(check.stdout.trim());
  return { id, label };
}

// The same on this computer: no POSIX shell, so node opens the output file and starts the runner.
async function launchHere(o, id, label, flags) {
  const root = await localPluginRoot();
  const at = !o.cwd || o.cwd === "~" ? home() : o.cwd.replace(/^~(?=[\\/])/, home());
  if (!(await fileExists(at))) throw new Error(`no such folder: ${at}`);
  const dir = `${home()}/.cache/multiclaude/herdr`;
  // The app lets a mod start programs but not write files, so node writes it; a Windows command line holds 32k.
  const b64 = base64(o.prompt);
  for (let i = 0; i < b64.length; i += 20000) {
    const w = await node(LOCAL, `import { mkdirSync, appendFileSync } from "node:fs"; const [dir, id, part] = process.argv.slice(1);
mkdirSync(dir, { recursive: true }); appendFileSync(dir + "/" + id + ".prompt", Buffer.from(part, "base64"));`, [dir, id, b64.slice(i, i + 20000)]);
    if (w.code !== 0) throw new Error(failText(w));
  }
  const RUN = 'const [out, ...a] = process.argv.slice(1); const fd = require("node:fs").openSync(out, "w");'
    + 'require("node:child_process").spawn(process.execPath, a, { stdio: ["ignore", fd, fd], windowsHide: true }).on("exit", (c) => process.exit(c ?? 1));';
  const r = await hc(["run", "--bg", "--rm", "--no-parent", "--no-notify", "--name", `mc-${id}`, "--label", `mc.job=${id}`, "--cwd", at, "--",
    "node", "-e", RUN, "--", `${dir}/${id}.out`, "--import", NO_AGY_UPDATE, `${root}/scripts/dispatch.mjs`, ...flags, "--prompt-file", `${dir}/${id}.prompt`]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `hc run: exit ${r.code}`);
  const check = await node(LOCAL, String.raw`
import { existsSync, readFileSync } from "node:fs"; import { join } from "node:path";
const id = process.argv[1], MC = process.env.MC;
for (let i = 0; i < 30; i++) { if (existsSync(join(MC, "jobs", id + ".json"))) { console.log("ok"); process.exit(0); } await new Promise((r) => setTimeout(r, 250)); }
let out = ""; try { out = readFileSync(join(MC, "herdr", id + ".out"), "utf8"); } catch {}
console.log("the runner did not start: " + out.trim().split("\\n").slice(-4).join(" "));`, [id], 20000);
  if (!/^ok/m.test(check.stdout)) throw new Error((check.stdout || check.stderr).trim());
  return { id, label };
}

// Bands (2.22) or work kinds (3.0) → today's model ids, from the plugin's own code
// (cached 1 h for agy and pi). `caps` says what that machine's runner takes: it exits
// on an unknown flag, and older installs lack pi, --no-shadow-request or --work.
export async function bands(src) {
  const r = await node(src, String.raw`
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const P = process.env.PLUGIN, imp = (rel) => import(pathToFileURL(P + rel).href);
const M = await imp("/scripts/lib/models.mjs");
let codex = null, agy = null, models = [], pi = null, routing = null, caps = {};
try { if (typeof M.resolveCodexBands === "function") codex = M.resolveCodexBands(M.codexCatalog()); } catch {}
try { models = M.agyModels({ cache: true }); if (models.length && typeof M.resolveAgyTiers === "function") agy = M.resolveAgyTiers(models); } catch {}
try { if (existsSync(P + "/scripts/routing.mjs")) routing = JSON.parse(execFileSync(process.execPath, [P + "/scripts/routing.mjs", "--json"], { encoding: "utf8", timeout: 30000, windowsHide: true })); } catch {}
// In 3.0 pi is offered only while its add-on is on; 2.22 has no addons.mjs.
let piAllowed = true;
try { if (existsSync(P + "/scripts/lib/addons.mjs")) { const A = await imp("/scripts/lib/addons.mjs"); if (typeof A.piOn === "function") piAllowed = !!A.piOn(); } } catch {}
if (piAllowed) {
  let PM = typeof M.resolvePiBands === "function" ? M : null;
  if (!PM && existsSync(P + "/addons/pi/models.mjs")) try { PM = await imp("/addons/pi/models.mjs"); } catch {}
  try { if (PM?.resolvePiBands && PM?.piModels) pi = PM.resolvePiBands(PM.piModels({ cache: true })); } catch {}
  // pi's machine-wide run limit: MULTICLAUDE_PI_PARALLEL, else pi.json { parallel }, else 2.
  if (pi) for (const sp of ["/addons/pi/pislots.mjs", "/scripts/lib/pislots.mjs"]) {
    if (!existsSync(P + sp)) continue;
    try { const S = await imp(sp); if (typeof S.slotLimit === "function") { pi.slots = S.slotLimit(); break; } } catch {}
  }
}
try { const d = readFileSync(P + "/scripts/dispatch.mjs", "utf8");
  caps = { pi: d.includes("dispatch.mjs pi "), noShadowRequest: d.includes("'--no-shadow-request'"), maxSteps: d.includes("'--max-steps'"), work: d.includes("'--work'") }; } catch {}
console.log(JSON.stringify({ codex, agy, models, pi, routing, caps, plugin: String(P).split(/[\\/]/).pop() }));`, [], 60000);
  if (r.code !== 0 && !r.stdout.trim()) throw new Error((r.stderr || r.stdout).trim().split("\n").pop() || `exit ${r.code}`);
  const out = JSON.parse(r.stdout);
  if (out.routing) out.kinds = kindsFromRouting(out.routing);
  delete out.routing;
  return out;
}

// ── where the person is working: the focused space's machine and project ──
// null when that machine has no multiclaude (or nothing is focused): the views then show all.
export function context() {
  const f = focused();
  if (!f) return null;
  const sp = spaces().find((s) => s.id === f.space);
  if (!sp) return null;
  const project = (folder) => (folder && folder.split(/[\\/]/).filter(Boolean).length >= 3 ? folder : null);
  const at = (name, folder) => (sources().some((s) => s.name === name) ? { src: name, folder: project(folder), space: sp } : null);
  if (sp.machine) return at(sp.machine, f.cwd || sp.folder);
  // A space of this computer that runs wsl.exe: Projects remembers its folder, else its pane sits in \\wsl.localhost.
  const wsl = (shared("mc.wslSpaces") ?? {})[sp.name] ?? /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)$/i.exec(f.cwd || sp.folder || "")?.[1]?.replace(/\\/g, "/");
  return wsl ? at("wsl", wsl) : at(LOCAL.name, f.cwd || sp.folder);
}

// `inProject(j, ctx)` is re-exported from compat-logic.js above.

// ── settings, shared by every copy (the plugin's Delegates settings, Herdr's way) ──
export const DEFAULTS = { showOnStart: true, hideIdle: 0, show: "all", tail: 2, claude: true, notify: true };
export const settingsOf = () => ({ ...DEFAULTS, ...(shared("mc.settings") ?? {}) });
export const saveSettings = (patch) => setShared("mc.settings", { ...settingsOf(), ...patch });

// ── figures ──
export const isLive = (j) => j.status === "running" || j.status === "queued";
export const stripStamp = (l) => String(l ?? "").replace(/^\[\+\d+s\]\s*/, "").trim();
export const fmtDur = (sec) => sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, "0")}s`
  : `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}m`;
export const elapsed = (j, now = Date.now()) => Math.max(0, Math.round(((j.endedAt ?? now) - j.startedAt) / 1000));
export const ago = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
export const until = (at) => {
  if (!at || at <= Date.now()) return "";
  const m = Math.round((at - Date.now()) / 60000);
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}` : `${Math.floor(m / 1440)}d${Math.floor((m % 1440) / 60)}h`;
};
// A run that ended on the delegate's side, not the task's: quota, capacity (model errors), signed out.
export const infraFail = (proof) => /status=(QUOTA|CAPACITY|AUTH)\b/.test(proof ?? "");
// `[dispatch agy model=… status=SUCCESS tokens=14,196 (…) dur=7.0s …]` → `SUCCESS · 14,196 tokens · 7.0s`
// plus what the runner added since 2.20: a judge's stop, an answer salvaged after a stop, infrastructure.
export const proofShort = (proof) => {
  const st = /status=(\S+)/.exec(proof)?.[1]?.replace(/\]$/, "");
  if (!st) return proof;
  const t = /tokens=([\d,]+)/.exec(proof)?.[1];
  const d = /dur=([\d.]+s)/.exec(proof)?.[1];
  const cause = /\bcause=([\w-]+)/.exec(proof)?.[1];
  const judge = /stopped-by=judge/.test(proof) && `judge stop${cause ? " (" + cause + ")" : ""}`;
  const salv = /salvaged=(\w+)/.exec(proof)?.[1];
  const errs = /model-errors=(\d+)/.exec(proof)?.[1];
  const infra = infraFail(proof) && `infra${errs ? " · " + errs + " model errors" : ""}`;
  // The cost (cost=$… / cost≈$… in the proof) isn't repeated here: rows show the record's own (costOf).
  return [st, judge, salv && `salvaged ${salv}`, infra, t && `${t} tokens`, d].filter(Boolean).join(" · ");
};
// A job's or subagent's USD: "$0.20" as billed, "≈$0.20" at API list price, or "".
export const costOf = (j) => (typeof j?.cost === "number" && j.cost > 0
  ? (j.costKind === "list" ? "≈$" : "$") + (j.cost < 0.01 ? j.cost.toFixed(4) : j.cost.toFixed(2)) : "");
export const tok = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + "B" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n || 0)));
export const dollars = (r) => (r.usd > 0 || !r.unpriced ? "$" + (r.usd >= 100 ? r.usd.toFixed(0) : r.usd.toFixed(2)) : "–") + (r.usd > 0 && r.unpriced ? "+" : "");
// Which AGY quota pool a model draws on (as dispatch.mjs decides).
export const poolOf = (model) => (/argon/i.test(model) ? "argon" : /^(claude|gpt)/i.test(model) ? "claude" : "gemini");

// One hue per model family, shade by tier: codex/GPT green · Gemini blue
// (Pro deep, Flash light, Lite pale) · Claude orange-red (Mythos red, Fable vermilion,
// Opus deep, Sonnet mid, Haiku pale; the pane's own order in hooks/register.tsx)
// · Argon violet · pi (self-hosted trial models) in its logo's colours
// (pi.dev/logo.svg): coral is pi's one colour, all three draw its ∞ bar and swatch.
export const PI_LOGO = ["#f09082", "#4d9abf", "#f1be58"];
export const PI_COLOR = PI_LOGO[0];
export const MODEL_LEGEND = [["codex", "#10a37f"], ["gemini", "#4285f4"], ["claude", "#d97757"], ["argon", "#c678dd"], ["pi", PI_COLOR]];
export function modelColor(delegate, model, fallback) {
  if (delegate === "pi") return PI_COLOR;   // pi runs self-hosted models: the delegate decides, not the id
  if (delegate === "vibe") return familyColor(/^(?:zai-)?([a-z]+)/i.exec(String(model ?? ""))?.[1], VIBE_COLOR);   // by family: its "flash" is no Gemini
  const m = String(model ?? "").toLowerCase();
  if (/argon/.test(m)) return "#c678dd";
  if (/mythos/.test(m)) return "#e03131";
  if (/fable/.test(m)) return "#e0603a";
  if (/opus/.test(m)) return "#d97757";
  if (/sonnet/.test(m)) return "#e5a46b";
  if (/haiku/.test(m)) return "#eac7a1";
  if (/claude/.test(m) || delegate === "claude") return "#d97757";
  if (/gemini|flash/.test(m)) return /lite/.test(m) ? "#a8c7fa" : /flash/.test(m) ? "#6ea8fe" : "#4285f4";
  if (delegate === "codex" || /^(gpt|o\d|codex)/.test(m)) return /mini|nano|spark|luna/.test(m) ? "#6fcf97" : "#10a37f";
  return fallback;
}
export const WALLET_COLOR = { claude: "#d97757", codex: "#10a37f", agy: "#4285f4", gemini: "#4285f4", argon: "#c678dd", pi: PI_COLOR, vibe: VIBE_COLOR };
// Every % is USED: green, yellow from 60, red from 85.
export const usedTone = (t, v) => (v == null ? t.dim : v >= 85 ? t.blocked : v >= 60 ? t.ansi3 : t.ansi2);

// The Claude Code chat in the focused terminal. A shell is none: what is sent there would be typed into it as a
// command, and `focused().agent` still names the chat used last, which nobody is looking at then.
export function focusedChat() {
  const f = focused(), at = f?.shown ?? f?.terminal ?? f?.agent;
  return at && agents().some((a) => a.address === at && a.app === "claude-code") ? at : null;
}
export const sendToAgent = (address, text) => hc(["send", address, text]);
export const showColumn = () => run("layout.show", { id: "multiclaude" });
