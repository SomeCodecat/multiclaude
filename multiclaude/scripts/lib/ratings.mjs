// Grades: how good a finished run was, in fixed words, kept for good beside the shadow records.
import path from 'node:path';
import { dataDir } from './dirs.mjs';
import { appendCapped, readJsonl } from './files.mjs';
import { clean } from './scrub.mjs';
import { GRADES, causeOf, kindOf } from './words.mjs';

export const shadowDir = (env = process.env) => env.MULTICLAUDE_SHADOW_DIR || path.join(dataDir(env), 'shadow');
// Every judgement of a pi run, kept for good: the orchestrator's grade (dispatch_grade / scorecard.mjs grade;
// grades.jsonl in the cache dir is only the scorecard's working copy), a verdict the pairs review gave
// (`VERDICT <pair> <grade> — why` lines in its answer), a rating typed by hand (shadow.mjs rate).
export const ratingsFile = (env = process.env) => path.join(shadowDir(env), 'ratings.jsonl');
const fig = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
export function writeRating(r, env = process.env) {
  if (!r || !GRADES.includes(r.grade) || !(r.job || r.pair)) return null;
  const rec = {
    v: 1, ts: r.ts || new Date().toISOString(), job: r.job || null, pair: String(r.pair || r.job), delegate: r.delegate || null, model: r.model || null,
    rules: r.rules || null, grade: r.grade, by: clean(r.by, 80) || 'orchestrator', note: clean(r.note, 2000), gates: clean(r.gates, 2000),
    vs: r.vs || null, kind: kindOf(r.kind) || clean(r.kind, 40), ...(r.work ? { work: clean(r.work, 20) } : {}), cause: causeOf(r.cause), label: clean(r.label, 120), task: r.task || null, status: r.status || null,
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
