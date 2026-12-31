// The transcript of a job: everything its model said and did, in full and as it happened. It lives apart
// from the job (<cache>/multiclaude/transcripts/<id>.jsonl): the job file, its short steps and its answer are
// small and stay longer, a transcript with whole command outputs is big, has its own limit and can go first.
// Statistics need neither (runs.jsonl, grades.jsonl, tracker.json). scripts/watch.mjs shows one, live.
//
// One entry per line: { t: ms since the start, k: kind, … }
//   start  delegate, model, effort, label, cwd, task
//   say    text                      what the model wrote (its answer is the last one)
//   think  text
//   do     id, verb (run|read|edit|search|web|tool), text, del, add     a step begins
//   out    id, text, ok, exit, ms    how that step ended
//   note   text                      the runner's own words: more time, another provider, an error
//   warn   text                      the CLI's stderr
//   end    status, text (the proof line)
import { appendFileSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { cacheDir } from './dirs.mjs';
import { scrub } from './scrub.mjs';

const MAX_TEXT = 20_000;            // of one entry: the beginning and the end stay
const MAX_FILE = 10 * 1024 * 1024;  // of one transcript
export const transcriptsDir = (env = process.env) => path.join(cacheDir(env), 'transcripts');
export const transcriptFile = (id, env = process.env) => path.join(transcriptsDir(env), `${id}.jsonl`);

export function middleCut(s, max = MAX_TEXT) {
  if (s.length <= max) return s;
  const head = Math.round(max * 0.6), tail = max - head;
  return `${s.slice(0, head)}\n… ${s.length - max} characters left out …\n${s.slice(-tail)}`;
}

/** The writer for one job. Never throws: a run does not fail over its transcript. */
export function openTranscript(id, { start = Date.now(), env = process.env } = {}) {
  if (!id || /^(off|0)$/i.test(env.MULTICLAUDE_TRANSCRIPTS || '')) return { add() {} };
  const file = transcriptFile(id, env);
  let size = 0, full = false;
  try { mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); size = statSync(file, { throwIfNoEntry: false })?.size ?? 0; } catch { /* add() finds out */ }
  return {
    file,
    add(k, data = {}) {
      if (full && k !== 'end') return;
      const e = { t: Date.now() - start, k };
      for (const [key, v] of Object.entries(data)) if (v != null && v !== '') e[key] = typeof v === 'string' ? middleCut(scrub(v)) : v;
      let line = JSON.stringify(e) + '\n';
      if (!full && size + Buffer.byteLength(line) > MAX_FILE) { full = true; line = JSON.stringify({ t: e.t, k: 'note', text: 'This transcript is full. The job goes on.' }) + '\n' + (k === 'end' ? line : ''); }
      try { appendFileSync(file, line, { mode: 0o600 }); size += Buffer.byteLength(line); } catch { /* no transcript */ }
    },
  };
}

// ── what a tool call does, whatever the provider calls its tools ──
const VERBS = [
  ['run', /^(bash|powershell|shell|exec|run_command|command|terminal)$/],
  ['read', /^(read|read_file|view_file|view|notebookread)$/],
  ['edit', /^(edit|multiedit|write|write_file|write_to_file|(multi_)?replace_file_content|edit_file|notebookedit|search_replace|str_replace\w*|apply_patch|create_file)$/],
  ['search', /^(grep|glob|find|ls|search|grep_search|find_by_name|codebase_search|list_dir|list_directory)$/],
  ['web', /^(webfetch|websearch|web_fetch|web_search|fetch|read_url_content|search_web)$/],
];
const PATH = ['file_path', 'filePath', 'AbsolutePath', 'TargetFile', 'Path', 'path', 'SearchPath', 'DirectoryPath', 'notebook_path'];
const WHAT = ['command', 'CommandLine', 'cmd', 'pattern', 'Pattern', 'Query', 'query', 'url', 'Url'];
const OLD = ['old_string', 'oldText', 'oldString', 'old_str', 'TargetContent'];
const NEW = ['new_string', 'newText', 'newString', 'new_str', 'ReplacementContent', 'content', 'CodeContent'];
const first = (o, keys) => { for (const k of keys) if (typeof o?.[k] === 'string' && o[k].trim()) return o[k]; return ''; };

/** The one argument that says what a call is about: its command, its file, its search. */
export const argOf = (args) => first(args, WHAT) || first(args, PATH) || first(args, ['description', 'prompt']);

/** { verb, text, del?, add? } of a tool call. */
export function stepOf(tool, args = {}) {
  const name = String(tool || 'tool'), bare = name.replace(/^.*\./, '').toLowerCase();
  const verb = VERBS.find(([, re]) => re.test(bare))?.[0] ?? 'tool';
  if (verb === 'run') return { verb, text: shellText(first(args, WHAT)) || name };
  if (verb === 'search') return { verb, text: [first(args, WHAT), first(args, PATH)].filter(Boolean).join(' in ') || name };
  if (verb === 'read' || verb === 'web') return { verb, text: argOf(args) || name };
  if (verb === 'edit') return { verb, text: first(args, PATH) || name, del: first(args, OLD), add: first(args, NEW) };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  return { verb, text: [mcp ? `${mcp[1]}: ${mcp[2]}` : name, argOf(args)].filter(Boolean).join(' ') };
}

/** The command itself, without the shell a CLI wraps around it. */
export function shellText(cmd) {
  const s = Array.isArray(cmd) ? cmd.join(' ') : String(cmd || '');
  const m = /^\s*(?:"[^"]*|\S*)\b(?:pwsh|powershell|bash|zsh|sh)(?:\.exe)?"?\s+(?:-(?!Command\b|l?c\b)\S+\s+)*-(?:Command|l?c)\s+([\s\S]+)$/i.exec(s);
  if (!m) return s.trim();
  const inner = m[1].trim(), q = inner[0];
  return (q === '"' || q === "'") && inner.length > 1 && inner.endsWith(q) ? inner.slice(1, -1).replace(q === "'" ? /'"'"'/g : /\\(["\\])/g, q === "'" ? "'" : '$1').trim() : inner;
}

// ── Claude Code's own transcripts (a subagent, a Workflow's helper): the same entries ──
const flat = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x?.type === 'text' ? x.text : x?.type === 'image' ? '[picture]' : '')).filter(Boolean).join('\n') : '');
// A Workflow's helper gets its task inside a frame: first what the person had asked, then the task, indented.
function harnessTask(s) {
  if (!s.startsWith('[Workflow harness')) return s;
  const at = s.search(/task text follows:\s*\n/);
  return at < 0 ? '' : s.slice(s.indexOf('\n', at) + 1).replace(/^ {2}/gm, '').trim();
}
/** The entries of one line of a Claude Code transcript. `from` = its first timestamp. */
export function claudeEntries(rec, from = 0) {
  const t = Math.max(0, (Date.parse(rec?.timestamp) || from) - from), c = rec?.message?.content, out = [];
  if (rec?.type === 'user' && typeof c === 'string') { const text = harnessTask(c); if (text) out.push({ t, k: 'task', text }); }
  if (rec?.type === 'user' && Array.isArray(c)) for (const x of c) {
    if (x?.type === 'tool_result') out.push({ t, k: 'out', id: x.tool_use_id, text: flat(x.content), ok: x.is_error !== true });
    else if (x?.type === 'text' && x.text?.trim() && !rec.isMeta) out.push({ t, k: 'task', text: x.text });
  }
  if (rec?.type === 'assistant' && Array.isArray(c)) for (const x of c) {
    if (x?.type === 'thinking' && x.thinking?.trim()) out.push({ t, k: 'think', text: x.thinking });
    if (x?.type === 'text' && x.text?.trim()) out.push({ t, k: 'say', text: x.text });
    if (x?.type === 'tool_use' && x.name === 'StructuredOutput') out.push({ t, k: 'say', text: JSON.stringify(x.input ?? {}, null, 2) });
    else if (x?.type === 'tool_use') out.push({ t, k: 'do', id: x.id, ...stepOf(x.name, x.input) });
  }
  return out;
}
