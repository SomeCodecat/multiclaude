// Grades: how good a finished run was, in fixed words, kept for good beside the shadow records.
import path from 'node:path';
import { dataDir } from './dirs.mjs';
import { appendCapped, readJsonl } from './files.mjs';
import { clean } from './scrub.mjs';

export const shadowDir = (env = process.env) => env.MULTICLAUDE_SHADOW_DIR || path.join(dataDir(env), 'shadow');
// Every judgement of a pi run, kept for good: the orchestrator's grade (dispatch_grade / scorecard.mjs grade;
// grades.jsonl in the cache dir is only the scorecard's working copy), a verdict the pairs review gave
// (`VERDICT <pair> <grade> — why` lines in its answer), a rating typed by hand (shadow.mjs rate).
export const ratingsFile = (env = process.env) => path.join(shadowDir(env), 'ratings.jsonl');
export const GRADES = ['pass', 'rework', 'fail'];
// Why a pi run fell short and what kind of task it was, in fixed words: free-text notes do not add up,
// these do — "where pi lacks" per cause and per task kind (shadow.mjs summary), later the topics of skills.
export const CAUSES = {
  none: 'nothing went wrong (a pass)',
  loop: 'went round in circles: re-read, re-ran, ran out of steps or time',
  misread: 'misread the task, or worked in the wrong place',
  knowledge: 'lacked knowledge of the repository, a tool or the domain (conventions, commands, APIs)',
  broke: 'the change is wrong or breaks something',
  unfinished: 'left part of the task undone',
  'false-claim': 'the report claims what the steps do not show',
  'gave-up': 'stopped, refused or asked instead of doing the task',
  tooling: 'misused its tools (failed edits, wrong arguments, tool errors)',
  infra: 'the provider or gateway failed, not the model',
  env: 'the shadow lacked a file, tool, login or access the real agent had, not the model',
};
// Causes that are not the model's: such a rework / fail counts for nobody — not in the grades, the causes
// or the task kinds of "where pi falls short" (shadow.mjs summary; scorecard.mjs treats a grade alike).
export const NOT_MODEL = new Set(['infra', 'env']);
export const notModel = (g) => !!g && g.grade !== 'pass' && NOT_MODEL.has(causeOf(g.cause));
export const KINDS = ['review', 'bugfix', 'feature', 'refactor', 'tests', 'docs', 'ops', 'research', 'other'];
const word = (x) => String(x ?? '').trim().toLowerCase();
export const causeOf = (x) => (Object.hasOwn(CAUSES, word(x)) ? word(x) : null);
export const kindOf = (x) => (KINDS.includes(word(x)) ? word(x) : null);
const fig = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
export function writeRating(r, env = process.env) {
  if (!r || !GRADES.includes(r.grade) || !(r.job || r.pair)) return null;
  const rec = {
    v: 1, ts: r.ts || new Date().toISOString(), job: r.job || null, pair: String(r.pair || r.job), delegate: r.delegate || null, model: r.model || null,
    rules: r.rules || null, grade: r.grade, by: clean(r.by, 80) || 'orchestrator', note: clean(r.note, 2000), gates: clean(r.gates, 2000),
    vs: r.vs || null, kind: kindOf(r.kind) || clean(r.kind, 40), cause: causeOf(r.cause), label: clean(r.label, 120), task: r.task || null, status: r.status || null,
    tokens: fig(r.tokens), dur: fig(r.dur), steps: fig(r.steps), cost: fig(r.cost),
  };
  try { appendCapped(ratingsFile(env), JSON.stringify(rec)); return rec; } catch { return null; }   // never fail a run over it
}
export const readRatings = (env = process.env) => readJsonl(ratingsFile(env), (r) => GRADES.includes(r.grade));
// `VERDICT <pair id> <pass|rework|fail> [cause] [kind] — why` lines of a review answer → [{ pair, grade, cause, kind, note }]
// (the last line per pair). The cause and kind words are read only before the separator, in either order.
export function parseVerdicts(text) {
  const out = new Map();
  for (const m of String(text || '').matchAll(/^[ \t>*_`-]*VERDICT[*_`]*[ \t]+(?:(\*{1,3}|_{1,3}|`+)([A-Za-z0-9_.:-]*[A-Za-z0-9_])\1|([A-Za-z0-9_.:-]*[A-Za-z0-9_]))[ \t]*[:—–-]?[ \t]*[*_`]*(pass|rework|fail)(?![A-Za-z])[*_`]*(.*)$/gim)) {
    const pair = m[2] ?? m[3];
    let rest = m[5], cause = null, kind = null;
    for (let t; (t = /^[\s`*,|/]+([A-Za-z][A-Za-z-]*)`?/.exec(rest));) {
      if (!cause && causeOf(t[1])) cause = causeOf(t[1]);
      else if (!kind && kindOf(t[1])) kind = kindOf(t[1]);
      else break;
      rest = rest.slice(t[0].length);
    }
    out.set(pair, { pair, grade: m[4].toLowerCase(), cause, kind, note: rest.replace(/^[\s:—–-]+/, '').replace(/[`*_\s]+$/, '') });
  }
  return [...out.values()];
}
