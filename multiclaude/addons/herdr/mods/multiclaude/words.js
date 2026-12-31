// How the mod says things: a job's state, its model and its provider in plain words. The raw
// text (proof line, model id, folder) belongs in tooltips and in the job's "Technical details".
// No imports from "herdr": tested as plain functions (words.test.mjs).

export const PROVIDER = { codex: "Codex", agy: "Antigravity", vibe: "Vibe", pi: "pi", claude: "Claude" };
export const providerName = (d) => PROVIDER[d] ?? (d ? d[0].toUpperCase() + d.slice(1) : "");

// One way to name who did a job, everywhere: provider · model · effort (`who`). The records disagree:
// Antigravity's ids end in the effort and newer records repeat it as a field, Codex and Vibe have only
// the field, a Claude helper may have no model yet. Nothing outside this block looks at the raw id.
const EFFORT = /-(minimal|low|medium|high|xhigh|max|ultra|none)$/;
const EFFORT_NAME = /\s*\((minimal|low|medium|high|xhigh|max|ultra|none)\)$/i;   // a catalog name: "Gemini Neon (High)"
const HOST = /^(zai|moonshotai|openai|google|anthropic|mistralai)-(?=[a-z])/;       // a publisher in front of the model
const SPELL = { gpt: "GPT", glm: "GLM", deepseek: "DeepSeek" };
const cap = (w) => (w ? SPELL[w.toLowerCase()] ?? w[0].toUpperCase() + w.slice(1) : w);

/** "gemini-4-hydrogen-high" → "Gemini 4 Hydrogen", "claude-sonnet-5-6" → "Claude Sonnet 5.6", "zai-glm-5-3" → "GLM 5.3"; "" when no model is known. */
export function modelName(id) {
  const raw = String(id ?? "").split("/").pop().replace(/\[.*?\]$/, "").replace(EFFORT_NAME, "").trim();
  if (!raw || /^[(<]/.test(raw)) return "";      // "(default band)", "<synthetic>"
  if (/\s/.test(raw)) return raw;                // a name already
  const parts = raw.replace(EFFORT, "").replace(/-(20\d{6}|latest|preview)$/, "").replace(/(-v?\d.*-[a-z]+)-\d{4}$/, "$1").replace(HOST, "").split("-");
  const out = [];
  for (const p of parts) {
    if (/^\d+$/.test(p) && /^v?\d+$/.test(out[out.length - 1] ?? "")) out[out.length - 1] += p === "0" ? "" : `.${p}`;   // 5-6 → 5.6, 5-0 → 5
    else out.push(p);
  }
  // The job files say mistral-5-0-flash, the rating table mistral-flash-5: one name, the version last.
  if (out[0] === "mistral" && /^\d/.test(out[1] ?? "") && out.length > 2) out.push(out.splice(1, 1)[0]);
  if (/^gpt$/i.test(out[0]) && out[1]) return [`GPT-${out[1]}`, ...out.slice(2).map(cap)].join(" ");
  return out.map(cap).join(" ");
}

/** The effort a job ran with: its own field, or the end of its model id or name. */
export const effortOf = (j) => {
  const m = String(j?.model ?? "").replace(/\[.*?\]$/, "");
  return (j?.effort || EFFORT.exec(m)?.[1] || EFFORT_NAME.exec(m)?.[1] || "").toLowerCase() || null;
};

/**
 * Who did (or would do) a job: { provider, model, effort, text }, text = "Antigravity · Gemini 4 Hydrogen · high".
 * Takes a job, or { provider | delegate, model, effort } of the routing table. Claude has only Claude models, so its
 * name is not said twice: "Claude · Opus 5.6"; an unknown model is left out: "Claude", never "Claude · claude".
 */
export function who(j) {
  const d = j?.delegate ?? j?.provider ?? "", provider = providerName(d);
  let model = modelName(j?.model);
  if (d === "claude") model = model.replace(/^Claude\b\s*/i, "");
  if (model.toLowerCase() === provider.toLowerCase()) model = "";
  const effort = effortOf(j);
  return { provider, model, effort, text: [provider, model, effort].filter(Boolean).join(" · ") };
}

const secs = (s) => (s < 60 ? `${Math.max(0, Math.round(s))}s` : s < 3600 ? `${Math.round(s / 60)}\u00a0min` : `${Math.floor(s / 3600)}\u00a0h ${Math.round((s % 3600) / 60)}\u00a0min`);
export const duration = secs;
/** How long a running job has been at it, and its limit: "6 / 15 min". Without a limit (Claude's helpers) only the first. */
export function runTime(sec, limit) {
  if (!(limit > 0)) return duration(sec);
  if (sec >= 60 && sec < 7200 && limit >= 60 && limit < 7200) return `${Math.floor(sec / 60)} / ${Math.round(limit / 60)}\u00a0min`;
  return `${duration(sec)} / ${duration(limit)}`;
}
/** From here on the limit is worth a look. */
export const nearLimit = (sec, limit) => limit > 0 && sec >= limit * 0.8;

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function since(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}\u00a0min ago`;
  if (m < 1440) return `${Math.floor(m / 60)}\u00a0h ago`;
  const d = Math.floor(m / 1440);
  return d === 1 ? "yesterday" : `${d}\u00a0days ago`;
}
/** "in 40 min", "in 5 h", "in 3 days"; "" for no or a past time. */
export function within(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= now) return "";
  const m = Math.max(1, Math.round((at - now) / 60000));
  if (m < 60) return `in ${m}\u00a0min`;
  if (m < 1440) return m % 60 && m < 600 ? `in ${Math.floor(m / 60)}\u00a0h ${m % 60}\u00a0min` : `in ${Math.round(m / 60)}\u00a0h`;
  const d = Math.round(m / 1440);
  return `in ${d}\u00a0day${d === 1 ? "" : "s"}`;
}
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── a step of a running job ──
const TOOL = [
  [/^(run_command|bash|powershell|shell|exec|local_shell)\b/i, "Running a command"],
  [/^(read_file|read|view|open|cat)\b/i, "Reading files"],
  [/^(edit_file|write_file|edit|write|multiedit|apply_patch|patch|file_change|replace)\b/i, "Editing files"],
  [/^(grep|glob|search|find|ls|list|codebase_search|search_replace)\b/i, "Searching code"],
  [/^(web_?search|web_?fetch|fetch|browser)\b/i, "Browsing the web"],
  [/^(task|agents?|subagent)\b/i, "Waiting for a subagent"],
  [/^(todo|plan|update_plan)/i, "Planning"],
];
/** The runner's progress line as a person would say it. */
export function stepWords(line) {
  const l = String(line ?? "").replace(/^\[\+\d+s\]\s*/, "").trim();
  if (!l) return "Working";
  if (/^▸/.test(l) || /^dispatch: running/.test(l)) return "Starting";
  if (/^⏳/.test(l)) return "Waiting for a free slot";
  if (/^⏱/.test(l)) return /extended/.test(l) ? "Time limit extended" : "Almost out of time";
  if (/^⏸/.test(l)) return "Working";
  if (/^! /.test(l)) return "Working";
  const s = l.replace(/^[⚙✎💬🔧•┊→\s]+/u, "");
  // "file_system.read_file Reading x": Vibe names the tool's family first.
  const hit = TOOL.find(([re]) => re.test(s) || (/^[a-z_]+\.[a-z_]+\b/.test(s) && re.test(s.replace(/^[a-z_]+\./, ""))));
  // A tool nobody knows: what it says about itself, not its name in code.
  const code = !hit && /^⚙/u.test(l) && /^[a-z]+(?:[_.][a-z]+)+(?=\s|$)/.exec(s)?.[0];
  if (code) return s.slice(code.length).trim() || "Working";
  if (!hit) return s.length > 90 ? `${s.slice(0, 89)}…` : s;
  const rest = s.replace(/^\S+\s*/, "").replace(/\s+/g, " ").trim();
  return rest && hit[1] === "Running a command" ? `Running: ${rest.length > 70 ? rest.slice(0, 69) + "…" : rest}` : hit[1];
}

// ── how a job ended ──
export const statusOf = (j) => /\bstatus=([A-Z_]+)/.exec(j?.proof ?? "")?.[1] ?? null;
const ENDS = {
  // Refused before the start, or used up in the middle: the second one has cost something.
  QUOTA: ["Limit full", (p, j) => (/\broom=no\b/.test(j.proof ?? "") ? `${p} had no room beside its running jobs, so it didn’t start the task`
    : j.tokens > 0 && !/\bpreflight\b/.test(j.proof ?? "") ? `${p}’s limit ran out${j.endedAt > j.startedAt ? ` after ${duration(Math.round((j.endedAt - j.startedAt) / 1000))}` : ""}, before the job was done`
    : `${p}’s limit was full, so it didn’t start the task`), "refused"],
  CAPACITY: ["Provider busy", (p) => `${p} was overloaded and didn’t answer`, "refused"],
  AUTH: ["Signed out", (p) => `${p} is signed out on this machine`, "refused"],
  TIMEOUT: ["Out of time", () => "The job reached its time limit", "bad"],
  BUDGET: ["Out of tokens", () => "The job reached its token limit", "bad"],
  LOOP: ["Stuck in a loop", () => "The job kept repeating one step, so multiclaude stopped it", "bad"],
  DENIED: ["Command blocked", () => "The job needed a command that read-only jobs can’t run", "bad"],
  EMPTY: ["No answer", () => "The job ended without an answer", "bad"],
  NO_RESULT: ["No answer", () => "The job ended without an answer", "bad"],
  TOO_COMPLEX: ["Task too big", () => "The task was too big for one job", "bad"],
  PATCH_FAILED: ["Changes didn’t fit", () => "The job couldn’t apply its changes to the files", "bad"],
  OUTSIDE: ["Left its folder", () => "The job tried to write outside its folder, so multiclaude stopped it", "bad"],
  FAILED: ["Failed", () => "The job ended with an error", "bad"],
};
/**
 * { state, word, say, tone }: state running | waiting | done | stopped | failed | refused | lost;
 * `word` for a badge, `say` one sentence, tone good | busy | quiet | bad.
 */
export function outcome(j) {
  const p = providerName(j.delegate);
  if (j.status === "running") return j.warn
    ? { state: "running", word: "Running", say: "Almost out of time. Add 5\u00a0minutes or let it finish.", tone: "warn" }
    : { state: "running", word: "Running", say: stepWords(j.step), tone: "busy" };
  if (j.status === "queued") return { state: "waiting", word: "Waiting", say: "Waiting for its turn", tone: "quiet" };
  if (j.movedTo) return { state: "refused", word: "Moved", say: `${p} had no room, so another provider took the task`, tone: "quiet", moved: true };
  if (j.lost) return { state: "lost", word: "Lost", say: j.delegate === "claude" ? "The subagent stopped without a result" : "The job stopped without a result", tone: j.delegate === "claude" ? "quiet" : "bad" };
  const st = statusOf(j);
  if (j.status === "done" && (!st || st === "SUCCESS")) return { state: "done", word: "Done", say: j.result || "Finished", tone: "good" };
  if (j.status === "cancelled" || st === "CANCELLED") return { state: "stopped", word: "Stopped", say: "Stopped before it finished", tone: "quiet" };
  const e = ENDS[st] ?? (j.status === "timeout" ? ENDS.TIMEOUT : ENDS.FAILED);
  const error = /\berror="([^"]+)"/.exec(j.proof ?? "")?.[1];
  const say = st === "FAILED" || !ENDS[st] ? (error ?? e[1](p, j)) : e[1](p, j), state = e[2] === "refused" ? "refused" : "failed";
  // The same task again, started later by the same chat (jobs-data.js `noteRetries`): nothing is left to look at.
  if (j.retry) return { state, word: e[0], tone: "quiet", moved: true,
    say: `${say}. ${j.retry.delegate === j.delegate ? "A second try" : providerName(j.retry.delegate)} ${j.retry.live ? "is working on it now" : "finished it"}.` };
  return { state, word: e[0], say, tone: "bad" };
}
/** What Claude made of the result when it checked it (its grade of the job), or null. */
const VERDICT = { pass: ["Accepted", "Claude used the result as is", "good"], rework: ["Needed fixes", "Claude fixed the result, then used it", "warn"], fail: ["Not used", "Claude couldn’t use the result", "bad"] };
export function verdictOf(j) {
  const [word, say, tone] = VERDICT[j?.grade?.grade] ?? [];
  return word ? { word, say, tone, note: j.grade.note ?? "" } : null;
}
/** It ended badly, less than two days ago, nobody has looked at it, Claude neither, and nothing took over. */
export function needsLook(j, looked = [], now = Date.now()) {
  if (j.shadowOf || j.background || j.delegate === "claude" || j.grade) return false;
  const o = outcome(j);
  if (!["failed", "refused", "lost"].includes(o.state) || o.moved) return false;
  return now - (j.endedAt ?? j.updatedAt ?? j.startedAt) < 2 * 86400000 && !looked.includes(`${j.src}:${j.id}`);
}
/** What a finished job left in a worktree of its own: "open" (changes wait there), "taken", "dropped" or null. */
export const changesOf = (j) => (!j?.worktree || j.status === "running" || j.status === "queued" ? null : j.closed ? (/^taken/.test(j.closed) ? "taken" : "dropped") : "open");

/** The last useful line of a failed command, without paths and stack noise. */
export function failText(r) {
  const text = typeof r === "string" ? r : r instanceof Error ? r.message : `${r?.stderr ?? ""}\n${r?.stdout ?? ""}`;
  const lines = String(text).replace(/\x1b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
  const hit = lines.find((l) => /^(\w*Error|error|dispatch|setup|accounts|routing):/i.test(l)) ?? lines.filter((l) => !/^(at |Node\.js v|\^|node:|file:)/.test(l)).pop() ?? lines.pop();
  if (!hit) return "multiclaude didn’t answer. Try again.";
  if (/ERR_STRING_TOO_LONG|longer than 0x1/.test(text)) return "One chat log is too large for this version of multiclaude to count";
  return hit.replace(/^\w*Error:\s*/, "").replace(/^[✗✓!·]\s*/, "").slice(0, 200);
}
