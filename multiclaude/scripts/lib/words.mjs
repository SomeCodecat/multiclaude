// The fixed words of a grade. No Node in here: the hooks module imports it too.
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
