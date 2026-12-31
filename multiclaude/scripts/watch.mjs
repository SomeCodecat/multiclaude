#!/usr/bin/env node
// Watch a job, or one of Claude's own helpers, while it works: what it says, the commands it runs and what
// they print, the files it changes. Reads files only; the job does not notice.
//
//   watch.mjs <job id>                 a job of Codex, Antigravity, Vibe or pi
//   watch.mjs <…/agent-….jsonl>        a Claude subagent or a Workflow's helper
//        [--no-follow]                 print what there is and end
//        [--no-title]                  without the two lines at the top: the window around it says who and what
//
// In a terminal it stays open until a key is pressed after the end; piped, it ends with the job.
// A job another provider took over is followed there. A job from before 3.0, or one whose transcript was
// deleted, shows its short steps and its answer.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { cacheDir } from './lib/dirs.mjs';
import { flushed, isMain, mtimeMs, readJson, readText, safeId, sleep } from './lib/files.mjs';
import { claudeEntries, stepOf, transcriptFile } from './lib/transcript.mjs';

const POLL_MS = 300, STAY_MS = 30 * 60_000, SILENT_MS = 10 * 60_000, MOVE_MS = 120_000;
const NAMES = { codex: 'Codex', agy: 'Antigravity', vibe: 'Vibe', pi: 'pi', claude: 'Claude' };

// ── reading ──
/** Whole new lines of a growing file since the last call. */
export function tail(file) {
  let at = 0, rest = Buffer.alloc(0);
  return () => {
    let fd; try { fd = openSync(file, 'r'); } catch { return []; }
    try {
      const size = statSync(file).size;
      if (size < at) { at = 0; rest = Buffer.alloc(0); }
      const b = Buffer.alloc(size - at), n = readSync(fd, b, 0, b.length, at);
      at += n; rest = Buffer.concat([rest, b.subarray(0, n)]);
    } catch { return []; } finally { closeSync(fd); }
    const end = rest.lastIndexOf(10);
    if (end < 0) return [];
    const text = rest.subarray(0, end).toString('utf8');
    rest = rest.subarray(end + 1);
    return text.split('\n').filter(Boolean);
  };
}
/** "5 min 49 s" */
const took = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : m ? `${m} min ${s % 60} s` : `${s} s`; };
const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };

// The short steps a job had before it had a transcript: "[+12s] $ npm test  (exit 1)".
export function stepEntries(line) {
  const m = /^\[\+(\d+)s\] (.*)$/.exec(line);
  if (!m || /^· /.test(m[2])) return [];
  const t = +m[1] * 1000, s = m[2];
  if (s.startsWith('$ ')) return [{ t, k: 'do', verb: 'run', text: s.slice(2) }];
  if (s.startsWith('± ')) return [{ t, k: 'do', verb: 'edit', text: s.slice(2) }];
  if (s.startsWith('⚙ ')) { const [, tool, arg] = /^⚙ (\S+) ?(.*)$/.exec(s) ?? ['', 'tool', '']; return [{ t, k: 'do', ...stepOf(tool, { command: arg, path: arg }) }]; }
  if (s.startsWith('💬 ')) return [{ t, k: 'say', text: s.slice(3) }];
  if (s.startsWith('⚠ ')) return [{ t, k: 'warn', text: s.slice(2) }];
  return s.startsWith('▸') ? [] : [{ t, k: 'note', text: s }];
}

/** A job: { head, read() → entries, state() → { over, ok, say, next } }. */
export function jobSource(id, env = process.env) {
  const J = path.join(cacheDir(env), 'jobs', id), meta = () => readJson(`${J}.json`);
  let full = existsSync(transcriptFile(id, env)), lines = tail(full ? transcriptFile(id, env) : `${J}.log`);
  let j = meta(), answered = false;
  if (!j && !full) return null;
  j ??= {};
  const started = full ? parse((readText(transcriptFile(id, env)) || '').split('\n')[0]) : null;
  return {
    head: { title: j.label || started?.label || id, by: j.delegate || started?.delegate, model: j.model || started?.model, effort: j.effort || started?.effort, cwd: j.project || j.cwd || started?.cwd, task: started?.task, startedAt: j.startedAt,
      note: full ? '' : j.status === 'running' ? '' : 'The full transcript is gone or was never kept. These are the job’s short steps and its answer.' },
    read() {
      if (!full && existsSync(transcriptFile(id, env))) { full = true; lines = tail(transcriptFile(id, env)); }   // asked for in the moment it began
      const out = lines().flatMap((l) => (full ? [parse(l)].filter((e) => e?.k && e.k !== 'start') : stepEntries(l)));
      if (full || answered || !this.state().over) return out;
      answered = true;
      const a = readText(`${J}.md`)?.trim();
      // its last short step is the beginning of the answer
      return a ? [...out.filter((e) => e.k !== 'say' || !a.replace(/\s+/g, ' ').startsWith(e.text.replace(/…$/, ''))), { t: (j.endedAt ?? 0) - (j.startedAt ?? 0), k: 'say', text: a }] : out;
    },
    state() {
      j = meta() ?? j;
      const live = j.status === 'running' || j.status === 'queued';
      if (live && j.pid) { try { process.kill(j.pid, 0); } catch (e) { if (e.code !== 'EPERM') return { over: true, ok: false, say: 'Stopped: its process is gone' }; } }
      if (live) return { over: false, since: j.startedAt };
      const word = /\bstatus=([A-Z_]+)/.exec(j.proof || '')?.[1];
      // Refused, and the next provider is being chosen. A refusal of the last seconds may not say so yet.
      if (/^(QUOTA|CAPACITY|AUTH)$/.test(word) && !j.movedTo && (j.moving ? Date.now() - j.moving < MOVE_MS : j.moving !== 0 && Date.now() - (j.endedAt ?? 0) < 5000)) return { over: false, moving: true, since: j.startedAt };
      const facts = [j.endedAt && j.startedAt && `after ${took(j.endedAt - j.startedAt)}`].filter(Boolean).join(' ');
      const more = [/\btokens=([\d,.]+)/.exec(j.proof || '')?.[1]?.replace(/$/, ' tokens'), /\bcost(?:≈|=)\$[\d.]+/.exec(j.proof || '')?.[0].replace(/^cost/, '').replace('≈$', '≈ $').replace(/^=/, '')].filter(Boolean);
      const say = j.status === 'done' ? 'Finished' : j.status === 'cancelled' ? 'Stopped by hand' : ENDS[word] || 'Failed';
      return { over: true, ok: j.status === 'done', say: [`${say} ${facts}`.trim(), ...more].join(' · '), next: j.movedTo && existsSync(path.join(path.dirname(J), `${j.movedTo}.json`)) ? j.movedTo : null };
    },
  };
}
const ENDS = { QUOTA: 'The provider had no quota left', CAPACITY: 'The provider was overloaded', AUTH: 'The provider is signed out', TIMEOUT: 'Ran out of time', BUDGET: 'Used up its token limit',
  DENIED: 'Wanted a command it may not run', LOOP: 'Went in circles and was stopped', EMPTY: 'Ended without an answer', NO_RESULT: 'Ended without an answer', TOO_COMPLEX: 'The task was too large for one run', PATCH_FAILED: 'Its change did not fit the files' };

/** One of Claude's own helpers. A Workflow's journal says when it is done; another one ends with its last reply. */
export function claudeSource(file) {
  if (!existsSync(file)) return null;
  const lines = tail(file), info = readJson(file.replace(/\.jsonl$/, '.meta.json'), {}), id = path.basename(file, '.jsonl').replace(/^agent-/, '');
  const journal = path.join(path.dirname(file), 'journal.jsonl'), workflow = /[\\/]workflows[\\/]/.test(file);
  const head0 = (readText(file) || '').split('\n').slice(0, 400).map(parse).filter(Boolean);
  const from = Date.parse(head0.find((r) => r.timestamp)?.timestamp) || Date.now();
  const model = head0.find((r) => r.type === 'assistant' && r.message?.model)?.message.model || info.model;
  let last = null, tasks = 0;
  return {
    head: { title: info.description || info.agentType || 'Claude subagent', by: 'claude', model: model === 'inherit' ? '' : model, cwd: head0.find((r) => r.cwd)?.cwd, startedAt: from },
    read: () => lines().flatMap((l) => {
      const r = parse(l); if (!r) return [];
      if (r.type === 'assistant' || r.type === 'user') last = r;
      return claudeEntries(r, from).filter((e) => e.k !== 'task' || tasks++ < 3);
    }),
    state() {
      const at = mtimeMs(file), after = `after ${took(at - from)}`;
      if (workflow ? (readText(journal) || '').split('\n').some((l) => l.includes('"type":"result"') && parse(l)?.agentId === id)
        : info.finished === true || (last?.type === 'assistant' && last.message?.stop_reason === 'end_turn' && Date.now() - at > 5000)) return { over: true, ok: true, say: `Finished ${after}` };
      if (Date.now() - at > SILENT_MS) return { over: true, ok: false, say: `Stopped reporting ${after}` };
      return { over: false, since: from };
    },
  };
}

// ── drawing ──
const colour = (on) => { const c = (n) => (s) => (on && s ? `\x1b[${n}m${s}\x1b[0m` : s); return { dim: c(2), bold: c(1), red: c(31), green: c(32), yellow: c(33), cyan: c(36) }; };
// A tool's output may hold terminal commands (colours, cursor moves, a new window title): none gets through.
export const plain = (s) => String(s ?? '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[P^_X][^\x1b]*(?:\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b./g, '').replace(/\r\n/g, '\n').replace(/[^\n]*\r(?=[^\n])/g, '').replace(/\t/g, '  ').replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };
// Columns on the screen are not characters: Chinese, Japanese, Korean and emoji take two, an accent of its own none.
const NARROW = /^[\x00-\u02ff\u2010-\u2027\u2190-\u21ff\u2500-\u259f]*$/, WIDE = /^[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f200}-\u{1f2ff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}|\ufe0f/u;
const signs = new Intl.Segmenter();
/** How many characters of this line fit into so many columns; a sign is never cut in two. */
export function fits(s, width) {
  if (NARROW.test(s)) return Math.min(s.length, width);
  let used = 0;
  for (const { segment, index } of signs.segment(s)) {
    used += WIDE.test(segment) ? 2 : /^[\p{M}\u200b-\u200f]/u.test(segment) ? 0 : 1;
    if (used > width) return index;
  }
  return s.length;
}
function wrap(line, width) {
  const out = []; let s = line; const pad = /^\s*/.exec(line)[0].slice(0, 12);
  for (let most; (most = fits(s, width)) < s.length;) {
    let cut = s.lastIndexOf(' ', most); if (cut <= pad.length + most / 3) cut = most;
    out.push(s.slice(0, cut)); s = pad + s.slice(cut).trimStart();
  }
  return [...out, s];
}
/** The first and the last lines of a long text. */
function ends(lines, a, b) {
  return lines.length <= a + b + 1 ? lines : [...lines.slice(0, a), `… ${lines.length - a - b} more lines …`, ...(b ? lines.slice(-b) : [])];
}
const VERB = { run: '$', read: 'Read', edit: 'Edit', search: 'Search', web: 'Web', tool: 'Tool' };

/** Lines on the screen for one entry. `open` remembers what a result belongs to. */
export function draw(e, { width = 100, color = false, open = new Map(), cwd = '' } = {}) {
  const c = colour(color), room = Math.max(30, width - 9), out = [];
  // Markdown reads badly in a terminal: links keep their text, code and bold their words.
  const words = (s) => s.replace(/\[([^\]\n]+)\]\((?:file|https?):[^)\s]+\)/g, '$1').replace(/`([^`\n]+)`/g, '$1').replace(/\*\*([^*\n]+)\*\*/g, '$1');
  const body = (text, paint = (s) => s, [a, b] = [Infinity, 0]) => ends(plain(text).trimEnd().split('\n'), a, b).flatMap((l) => wrap(l, room)).map(paint);
  const put = (lines, first = '') => lines.forEach((l, i) => out.push(`${c.dim((i ? '' : first).padStart(6))}  ${l}`));
  const short = (s) => { const p = plain(s); const base = cwd && cwd.replace(/[\\/]+$/, ''); return base && p.toLowerCase().startsWith(base.toLowerCase()) && /[\\/]/.test(p[base.length] ?? '') ? p.slice(base.length + 1) : p; };
  const at = clock(e.t ?? 0);
  switch (e.k) {
    case 'task': out.push(''); put(body(e.text, c.dim, [8, 0]), 'Task'); break;
    case 'say': out.push(''); put(body(words(e.text), (l) => (/^#+ /.test(l) ? c.bold(l.replace(/^#+ /, '')) : l)), at); out.push(''); break;
    case 'think': put(body(e.text, c.dim, [6, 0]), at); break;
    case 'do': {
      if (e.id != null) open.set(e.id, e.verb);
      const text = e.verb === 'run' ? body(e.text, (l) => l, [6, 0]) : wrap(short(e.text).replace(/\s*\n\s*/g, ' '), room - VERB[e.verb].length - 1).slice(0, 3);
      put(text.map((l, i) => (i ? `  ${l}` : `${c.cyan(VERB[e.verb] ?? 'Tool')} ${l}`)), at);
      if (e.del) put(body(e.del, (l) => c.red(`- ${l}`), [12, 0]));
      if (e.add) put(body(e.add, (l) => c.green(`+ ${l}`), [16, 0]));
      break;
    }
    case 'out': {
      const verb = open.get(e.id), text = plain(e.text).trim(); open.delete(e.id);
      if (e.ok === false) put([...(e.exit ? [c.red(`Exit code ${e.exit}`)] : []), ...(text ? body(text, c.red, [6, 10]) : e.exit ? [] : [c.red('Failed')])]);
      else if (verb === 'read') { if (text) put([c.dim(/^\d+ lines?\b/.test(text) ? text.split('\n')[0].replace(/^1 lines/, '1 line') : `${text.split('\n').length} line${text.includes('\n') ? 's' : ''}`)]); }
      else if (verb === 'edit') { /* the change itself is on the screen */ }
      else if (text) put(body(text, c.dim, verb === 'run' ? [4, 8] : [6, 0]));
      break;
    }
    case 'note': put(body(e.text.replace(/^[⏱⏳!↪✗⏸]\s*/u, ''), /^✗/.test(e.text) ? c.red : c.yellow, [4, 0]), at); break;
    default: break;   // warn: the CLI's own chatter; end: the last line says it
  }
  return out;
}

export function header(h, { width = 100, color = false, title = true } = {}) {
  const c = colour(color), by = NAMES[h.by] ?? h.by ?? '';
  const who = [by, h.model, h.effort].filter(Boolean).map(plain).join(' · ');
  return [...(title ? [c.bold(plain(h.title).replace(/\n/g, ' ')), c.dim([who, h.cwd && plain(h.cwd)].filter(Boolean).join('   ')), c.dim('─'.repeat(Math.max(10, width - 1)))] : []),
    ...(h.note ? wrap(h.note, width - 1).map((l) => c.yellow(l)) : []), ...(h.task ? draw({ k: 'task', text: h.task }, { width, color }) : [])];
}

// ── the screen ──
async function main(argv) {
  const target = argv.find((a) => !a.startsWith('--')), follow = !argv.includes('--no-follow'), title = !argv.includes('--no-title');
  if (!target || argv.includes('--help')) { process.stderr.write('usage: watch.mjs <job id | transcript of a Claude helper> [--no-follow] [--no-title]\n'); return 2; }
  const find = (x) => (/\.jsonl$/.test(x) ? claudeSource(path.resolve(x)) : jobSource(safeId(x)));
  let src = find(target);
  // Asked for in the moment it starts: give its files a few seconds.
  for (let i = 0; !src && follow && i < 20; i++) { await sleep(500); src = find(target); }
  if (!src) { process.stderr.write(`There is no job ${target} on this machine. Its files may have been deleted.\n`); return 1; }
  const tty = process.stdout.isTTY === true, color = tty && !process.env.NO_COLOR, c = colour(color);
  let quit = false, wake = () => {};
  if (tty) { process.stdout.write('\x1b[?25l'); process.on('exit', () => process.stdout.write('\x1b[?25h')); for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0)); }
  if (tty && process.stdin.isTTY) { process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', (d) => { if (over || /^[q\x03\x1b]$/.test(d.toString())) { quit = true; wake(); } }); }
  let over = false, status = '', step = '', spin = 0;
  const open = new Map();
  const width = () => Math.min(process.stdout.columns || 100, 160);
  const wipe = () => { if (status) { process.stdout.write('\r\x1b[2K'); status = ''; } };
  let blank = false;   // never two empty lines in a row
  const print = (lines) => {
    const out = lines.filter((l) => { const skip = blank && !l; blank = !l; return !skip; });
    if (out.length) { wipe(); process.stdout.write(out.join('\n') + '\n'); }
  };
  // Everything shown so far, to draw it again when the terminal gets another width.
  const shown = [], show = (f) => { shown.push(f); print(f()); };
  let resized = null;
  if (tty) process.stdout.on('resize', () => {
    clearTimeout(resized);
    resized = setTimeout(() => {
      status = ''; blank = false; open.clear();
      process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
      for (const f of shown) print(f());
      if (over) process.stdout.write(c.dim('Press any key to close.'));
    }, 80);
  });
  const top = src.head; show(() => header(top, { width: width(), color, title }));
  for (;;) {
    const st = src.state(), got = src.read();   // the state first: what is written before the end is read after it
    const cwd = src.head.cwd || '';
    if (got.length) show(() => got.flatMap((e) => draw(e, { width: width(), color, open, cwd })));
    for (const e of got) step = e.k === 'do' ? `${VERB[e.verb] ?? ''} ${plain(e.text).split('\n')[0]}` : e.k === 'say' || e.k === 'think' || e.k === 'out' ? '' : step;
    if (st.over) {
      show(() => ['', (st.ok ? c.green : st.next ? c.yellow : c.red)(st.say)]);
      const next = st.next && find(st.next);
      if (next && follow) { src = next; step = ''; const head = { ...src.head, task: '' }; show(() => { open.clear(); return ['', c.yellow('Another provider took over:'), '', ...header(head, { width: width(), color })]; }); continue; }
      break;
    }
    if (!follow || quit) break;
    if (tty) {
      let s = `${'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[spin++ % 10]} ${clock(Date.now() - (st.since ?? Date.now()))}  ${st.moving ? 'Refused. Looking for another provider' : step || 'Thinking'}`;
      s = s.slice(0, fits(s, width() - 1));
      if (s !== status) { wipe(); process.stdout.write(c.dim(s)); status = s; }
    }
    await new Promise((r) => { wake = r; setTimeout(r, POLL_MS); });
  }
  wipe();
  if (tty && process.stdin.isTTY && follow && !quit) {
    over = true; process.stdout.write(c.dim('Press any key to close.'));
    await new Promise((r) => { wake = r; setTimeout(r, STAY_MS).unref?.(); });
  }
  await flushed();
  return 0;
}
if (isMain(import.meta.url)) process.exit(await main(process.argv.slice(2)));
