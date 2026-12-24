#!/usr/bin/env node
// Who does what: the ratings, the choice right now and why, and the project's delegation switch.
//   routing.mjs [--json]                                  every kind of work: its models, who is left out
//   routing.mjs pick <feature|hard|review|research|small|ui> [--edit] [--sensitive] [--review-of <job>]
//               [--not <provider>[:why]]… [--full <pool>[:<until ms>]]… [--pending <id>:<provider>:<kind>,…] [--cwd <where it works>]       the choice for one job, as JSON
//   routing.mjs pick <kind> --only <provider>             the best model of one provider, whatever its quota
//   routing.mjs delegation [status|on|off] [--cwd D] [--session ID] [--json]
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { cacheDir } from './lib/dirs.mjs';
import { delegation, delegationText, setDelegation } from './lib/delegation.mjs';
import { mtimeMs, readJson, readJsonl } from './lib/files.mjs';
import { pad } from './lib/format.mjs';
import { which } from './lib/mc.mjs';
import { agyCurrent, agyModels, agySignedOut, codexCatalog, codexCurrent } from './lib/models.mjs';
import { readRatings } from './lib/ratings.mjs';
import { PROVIDERS, PROVIDER_NAME, WORK, choose, entryOf, modelTable, walletsOf } from './lib/routing.mjs';
import { resolveVibeTiers } from './lib/vibe.mjs';
import { settleFacts } from './lib/wallets.mjs';

const args = process.argv.slice(2), json = args.includes('--json');
const all = (name) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const one = (name) => all(name)[0];
const usage = (why) => { process.stderr.write(`routing: ${why}\n`); process.exit(2); };
const CACHE = cacheDir(), JOBS = path.join(CACHE, 'jobs');
const HOUR = 3_600_000;

// The models of today, without older generations. The lists are the cached ones, however old (the wallet refresh
// renews AGY's): this runs before every job, and a slow CLI must not hold up the others.
function currentModels(have) {
  const out = [];
  if (have.codex) for (const m of codexCurrent(codexCatalog())) out.push({ provider: 'codex', pool: 'codex', id: m.slug, efforts: m.efforts, stem: m.slug.replace(/-\d+(\.\d+)*/, '') });
  if (have.agy && !agySignedOut()) for (const f of agyCurrent(agyModels({ ttlSec: Infinity, timeout: 3_000 }))) out.push({ provider: 'agy', ...f });
  if (have.vibe) for (const m of resolveVibeTiers()) if (m.role !== 'legacy') out.push({ provider: 'vibe', pool: 'vibe', id: m.id, efforts: m.efforts, stem: m.tier });
  return out;
}
const runLines = () => readJsonl(path.join(CACHE, 'runs.jsonl'));
// Automatic jobs that have not written their run line yet.
function running() {
  let files = [];
  try { files = readdirSync(JOBS).filter((f) => f.endsWith('.json')).map((f) => path.join(JOBS, f)); } catch { return []; }
  return files.filter((f) => Date.now() - mtimeMs(f) < 2 * HOUR).map((f) => readJson(f)).filter((j) => j?.auto && j.status === 'running')
    .map((j) => ({ job: j.id, delegate: j.delegate, work: j.work, auto: true, ts: new Date(j.startedAt || Date.now()).toISOString() }));
}
const writerOf = (job) => readJson(path.join(JOBS, `${job.replace(/[^A-Za-z0-9_.-]+/g, '_')}.json`))?.delegate || runLines().findLast((r) => r.job === job)?.delegate;

function state(skip = []) {
  const have = Object.fromEntries(PROVIDERS.map((p) => [p, !!which(p)]));
  const down = Object.fromEntries(PROVIDERS.filter((p) => !have[p]).map((p) => [p, 'not installed']));
  for (const p of skip) have[p] = false;   // nobody asks for its models
  const pending = (one('--pending') || '').split(',').filter(Boolean).map((x) => { const [job, delegate, work] = x.split(':'); return { job, delegate, work, auto: true, ts: new Date().toISOString() }; });
  const live = running(), logged = runLines();
  const seen = new Set([...live, ...logged].map((r) => r.job));
  // grades.jsonl is the scorecard's working copy; ratings.jsonl keeps them for good.
  const grades = [...readJsonl(path.join(CACHE, 'grades.jsonl')).map((g) => ({ ...g, ts: g.gradedAt || g.ts })), ...readRatings()];
  const facts = settleFacts(readJson(path.join(CACHE, 'usage.json')) || {});
  if (facts.vibe?.signedIn === false) down.vibe ??= 'signed out';
  const models = currentModels(have);
  if (agySignedOut()) down.agy ??= 'signed out';
  const wallets = walletsOf(facts);
  for (const x of all('--full')) { const [pool, until] = x.split(':'); wallets[pool] = [...(wallets[pool] || []), { used: 100, reset: +until || null, len: 86_400_000 }]; }
  return { models, down, wallets, runs: [...logged, ...live, ...pending.filter((r) => !seen.has(r.job))], grades };
}

if (args[0] === 'delegation') {
  const verb = args[1]?.startsWith('--') || !args[1] ? 'status' : args[1], where = { cwd: one('--cwd'), session: one('--session') };
  if (!['status', 'on', 'off'].includes(verb)) usage('delegation status | on | off');
  const d = verb === 'status' ? delegation(where) : setDelegation(verb === 'on', where);
  process.stdout.write((json ? JSON.stringify(d) : delegationText(d)) + '\n');
} else if (args[0] === 'pick') {
  if (!WORK.includes(args[1])) usage(`pick needs a kind of work: ${WORK.join(', ')}`);
  const exclude = Object.fromEntries(all('--not').map((x) => { const i = x.indexOf(':'); return i < 0 ? [x, 'left out by the call'] : [x.slice(0, i), x.slice(i + 1)]; }));
  const wrote = one('--review-of') && writerOf(one('--review-of'));
  if (wrote) exclude[wrote] = 'it wrote the code';
  const only = one('--only'), s = state(PROVIDERS.filter((p) => (only ? p !== only : p in exclude)));
  let r = choose({ kind: args[1], ...s, exclude, sensitive: args.includes('--sensitive'), edit: args.includes('--edit') });
  // One provider asked for by name: its best model, also when it is full or its last jobs failed.
  if (only && !r.order.length) r = choose({ kind: args[1], models: s.models, down: s.down });
  // Off for this chat's project, or for the folder the job works in.
  const here = delegation(), there = one('--cwd') && here.on ? delegation({ cwd: one('--cwd') }) : here;
  process.stdout.write(JSON.stringify({ ...r, delegation: there }) + '\n');
} else if (!args.length || args[0] === '--json') {
  const s = state(), table = modelTable(), live = s.models.map((m) => entryOf(m.id)?.id);
  const kinds = Object.fromEntries(WORK.map((kind) => [kind, { what: table.kinds[kind], ...choose({ kind, ...s }) }]));
  const out = { asOf: table.asOf, delegation: delegation(), kinds, models: table.models.map(({ match, ...m }) => ({ ...m, current: live.includes(m.id) })) };
  process.stdout.write((json ? JSON.stringify(out) : text(out)) + '\n');
} else usage('usage: routing.mjs [--json] | pick <kind> … | delegation [status|on|off]');

function text({ asOf, delegation: d, kinds }) {
  const left = new Map();
  for (const [kind, k] of Object.entries(kinds)) for (const l of k.left) left.set(`${PROVIDER_NAME[l.provider]}: ${l.why}`, [...(left.get(`${PROVIDER_NAME[l.provider]}: ${l.why}`) || []), kind]);
  return [`Who does what · user ratings of ${asOf}, moved by your own grades · first = next job`,
    ...Object.entries(kinds).map(([kind, k]) => `  ${pad(kind, 10)}${k.order.map((o) => `${o.name} ${o.rating}`).join(' · ') || 'nobody has room'}`),
    ...(left.size ? ['Left out', ...[...left].map(([why, on]) => `  ${why}${on.length < WORK.length ? ` (${on.join(', ')})` : ''}`)] : []),
    delegationText(d)].join('\n');
}
