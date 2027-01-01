#!/usr/bin/env node
// multiclaude probe — the session check of the orchestrate skill (§0) in one block: is delegation on here,
// which providers are ready, who does which kind of work now, and the ids behind a model someone names.
//   --card    a short status card for a person (the bare /multiclaude:orchestrate shows it)
//   --smoke   sends each provider one tiny prompt through dispatch.mjs (costs a little of its quota)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { which, run, stamp } from './lib/mc.mjs';
import { PROVIDER_NAME } from './lib/routing.mjs';
import { EFFORT_ORDER, codexCatalog, codexCurrent, repairCodexCatalog, agyModels, agyCurrent, agyDownText } from './lib/models.mjs';
import { piOn } from './lib/addons.mjs';
import { summarize } from './scorecard.mjs';
import { vibeAccount, resolveVibeTiers, vibeDownText } from './lib/vibe.mjs';
import { delegation, delegationText } from './lib/delegation.mjs';
import { cacheDir } from './lib/dirs.mjs';
import { pluginState } from './lib/setup-rows.mjs';
import { readJson } from './lib/files.mjs';
import { pad, untilUtc as untilTxt } from './lib/format.mjs';
import { codexState, codexWallet, settleFacts, vibeUsage, vibeSummary } from './lib/wallets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const smoke = process.argv.slice(2).includes('--smoke');
const card = process.argv.slice(2).includes('--card');
const out = [];
const p = (s) => out.push(s);
const done = () => { console.log((card ? cardLines() : out).join('\n')); process.exit(0); };

// The card: plain lines for a person, built from what the sections below found.
const seen = { codex: null, agy: null, vibe: null, pi: null };
let snapshot = settleFacts(readJson(path.join(cacheDir(), 'usage.json')) || undefined);
function walletLine() {
  try {
    const f = snapshot;
    const pct = (n) => (typeof n === 'number' ? `${Math.round(n)}%` : '?');
    const parts = [];
    if (f.codex) parts.push(f.codex.exhausted ? 'Codex out of quota' : `Codex ${(f.codex.windows || []).map((w) => `${w.label} ${pct(w.pct)}`).join(' · ') || '?'}`);
    if (f.claude) parts.push(`Claude 5h ${pct(f.claude.fiveHour)} · wk ${pct(f.claude.sevenDay)}${f.claude.pool > 1 ? ` (${f.claude.pool} accounts)` : ''}`);
    if (f.agy) parts.push(`AGY ${Object.entries(f.agy).map(([k, v]) => (v.exhausted ? `${k} out` : `${k} 5h ${pct(v.fiveHour)} · wk ${pct(v.weekly)}`)).join(', ')}`);
    return parts.length ? parts.join('  |  ') : null;
  } catch { return null; }
}
function cardLines() {
  const l = ['multiclaude — who does the work in this chat'];
  l.push(`  Codex   ${seen.codex || 'not checked'}`);
  l.push(`  AGY     ${seen.agy || 'not checked'}`);
  if (seen.vibe) l.push(`  Vibe    ${seen.vibe}`);
  if (seen.pi) l.push(`  pi      ${seen.pi}`);
  const w = walletLine();
  if (w) l.push(`  Used    ${w}`);
  l.push('  More    /multiclaude (who does what, jobs, wallets, setup, help)');
  return l;
}

p(`[multiclaude probe @ ${stamp()}]`);

// ── is delegation on here ──
const switched = delegation();
if (!switched.on) {
  if (card) { console.log(`multiclaude — ${delegationText(switched)}`); process.exit(0); }
  p(`  orchestrate: OFF — ${switched.by === 'CLAUDE.md' ? 'project opted out via CLAUDE.md' : 'switched off for this project (/multiclaude models, o)'}; tell the user once and work normally.`);
  done();
}
p('  orchestrate: ON');

// ── which providers are ready ──
const codexOk = !!which('codex');
const agyOk = !!which('agy');
let codexOut = null;
if (codexOk) {
  try {
    const c = await codexWallet({ maxAgeMs: 45_000 }), st = codexState(c);
    if (st.out) codexOut = st;
    if (c.ok) snapshot = { ...snapshot, codex: { windows: c.windows, exhausted: st.out } };   // the card's line says the same
  } catch { /* no data */ }
}
p(codexOk ? (codexOut ? `  codex: present — QUOTA EXHAUSTED (${codexOut.why}${untilTxt(codexOut.until)}) — its jobs go to the others until then (§5)` : '  codex: present')
  : '  codex: MISSING — install: curl -fsSL https://chatgpt.com/codex/install.sh | sh   then: codex login');
p(agyOk ? '  agy:   present'
  : '  agy:   MISSING — install: curl -fsSL https://antigravity.google/cli/install.sh | bash   then authenticate');
const vibeOk = !!which('vibe');
const vibeTiers = resolveVibeTiers();
const va = vibeOk ? await vibeAccount({ local: true }) : {};
const last = snapshot?.vibe;
const cached = va.signedIn && last?.pct != null && (!last.reset || last.reset > Date.now()) ? last : null;
const vu = await vibeUsage({ cached: va.budget ?? cached });
const vibeState = !vibeOk ? 'MISSING — optional: uv tool install mistral-vibe, then vibe --setup'
  : va.signedIn === false ? vibeDownText
    : !vibeTiers.length ? 'no catalog — run vibe --setup and start vibe once'
      : vu?.exhausted ? 'QUOTA EXHAUSTED — its jobs go to the others until then (§5)'
        : `present${va.signedIn ? ' · signed in' : ' · sign-in unknown'}`;
p(`  vibe:  ${vibeState}${vu ? ' · ' + vibeSummary(vu) : ''}`);
const roles = vibeTiers.filter((m) => m.role).map((m) => `${m.role} ${m.tier}`);
const more = vibeTiers.length - roles.length;
seen.vibe = [vibeState, ...(vibeOk ? roles : []), vibeOk && more && `+${more} more`, vu && vibeSummary(vu)].filter(Boolean).join(' · ');
// pi is an add-on (a self-hosted model through the pi harness): shown only when it is on and installed.
const piOk = piOn() && !!which('pi');
if (piOk) p('  pi:    present — TRIAL delegate (self-hosted model, small coding tasks only, every run watched and graded). Before the first pi job read ${CLAUDE_PLUGIN_ROOT}/addons/pi/orchestrate.md (§10)');

const isOn = (id) => (pluginState(id).enabled ? 'enabled' : 'off');
const sp = isOn('superpowers@superpowers-marketplace'), cm = isOn('claude-mem@thedotmack');
p(`  companions (optional): superpowers=${sp} · claude-mem=${cm}`);

// ── who does what ──
if (codexOk && (await repairCodexCatalog()) === 'failed') p('  codex models: the list is from another Codex version and could not be renewed (`codex debug models`) — newer models may be missing');
const agyRows = agyOk ? agyModels({ cache: false }) : [];   // also writes the list routing.mjs reads
if (agyOk && !agyRows.length) p(`  agy models: ${agyDownText()} (this session)`);
const routing = run(process.execPath, [path.join(HERE, 'routing.mjs'), '--json'], { timeout: 30_000 });
let kinds = {};
try { kinds = JSON.parse(routing.stdout).kinds; } catch { p('  who does what: could not be worked out — dispatch by `work` anyway'); }
const rows = Object.entries(kinds);
if (rows.length) p('  who does what now (the plugin chooses; first = next job, the others take over):');
for (const [kind, k] of rows) p(`    ${pad(kind, 9)}${k.order.map((o) => `${o.name} (${o.provider})`).join(' · ') || 'nobody has room'}`);

const leftOut = [...new Set(rows.flatMap(([, k]) => (k.left ?? []).map((l) => `${PROVIDER_NAME[l.provider] ?? l.provider}: ${l.why}`)))];
if (leftOut.length) p(`  left out for now: ${leftOut.join(' · ')}`);

// Only for a job someone wants on a certain model.
const ids = { codex: codexOk ? codexCurrent(codexCatalog()).map((m) => [m.slug, m.efforts]) : [], agy: agyCurrent(agyRows).map((f) => [f.id, f.efforts]) };
if (ids.codex.length + ids.agy.length + (vibeOk ? vibeTiers.length : 0)) p('  models by id, for a job the person wants on a certain one (delegate + model + effort):');
for (const [who, list] of Object.entries(ids)) for (const [id, efforts = []] of list) p(`    ${pad(who, 7)}${id}${efforts.length ? ` @ ${EFFORT_ORDER.filter((x) => efforts.includes(x)).join('|')}` : ''}`);
if (vibeOk) for (const m of vibeTiers) {
  p(`    vibe   ${m.tier} = ${m.id} @ ${m.effort || '—'}   // ${m.familyName} · ${m.publisher || '—'} · levels ${m.efforts.join('|') || '—'} · ${m.description || '—'}${m.role ? `   (${m.role}${m.role === 'legacy' ? ', an older generation: only when the person names it' : ''})` : ''}`);
}

// ── pi bands (pi's default model at three efforts: three ids, or one id at three levels — never hardcoded) ──
let pb = { ok: false };
if (piOk) {
  const { piModels, resolvePiBands } = await import('../addons/pi/models.mjs');
  const rows = piModels({ cache: false });
  pb = resolvePiBands(rows);
  if (!pb.ok) {
    p("  pi bands: 'pi --list-models' returned nothing — not logged in or offline; treat pi as unavailable this session");
  } else {
    if (pb.efforts) p('  pi bands — dispatch({ delegate: "pi", model: <id>, effort: <level>, edit: true })   (one id: the band is the effort)');
    else p('  pi bands — dispatch({ delegate: "pi", model: <id>, edit: true })   (no effort: it is part of the id)');
    p('    read-only pi has no shell (no git, no tests): paste the diff a review needs. If this chat\'s dispatch tool refuses "pi", run');
    p('    dispatch.mjs pi --model <id> … --job auto in a backgrounded Bash call (§10).');
    const same = pb.lo === pb.med && pb.med === pb.hi;
    if (pb.efforts) {
      p(`    lo  = ${pb.lo} @ ${pb.efforts.lo}   (mechanical edits, renames, small clearly-specced fixes)`);
      p(`    med = ${pb.med} @ ${pb.efforts.med}   (one-file features and bug fixes with a test to run — the default)`);
      p(`    hi  = ${pb.hi} @ ${pb.efforts.hi}   (the same model at its highest effort; slower)`);
    } else if (same) p(`    lo = med = hi = ${pb.med}   (one model, no effort variants)`);
    else {
      p(`    lo  = ${pb.lo}   (mechanical edits, renames, small clearly-specced fixes)`);
      p(`    med = ${pb.med}   (one-file features and bug fixes with a test to run — the default)`);
      p(`    hi  = ${pb.hi}   (the same model at its highest effort; slower)`);
    }
    if (pb.others.length) p(`    other ids (unbanded): ${pb.others.join(', ')}`);
    try {
      const sc = summarize({ delegate: 'pi' });
      for (const x of sc.rows) p(`    scorecard ${x.model}: ${x.runs} run(s) · ${x.pass} pass / ${x.rework} rework / ${x.fail} fail → ${x.verdict} (${x.why})`);
      if (!sc.rows.length) p('    scorecard: no runs yet');
      if (sc.ungraded.length) p(`    ungraded pi runs: ${sc.ungraded.slice(-6).map((u) => u.job).join(', ')} — grade them (dispatch_grade)`);
    } catch { /* no scorecard data */ }
  }
}

// The names the ratings know a provider's models by, the most used first.
const names = (who) => [...new Set(rows.flatMap(([, k]) => k.order.filter((o) => o.provider === who).map((o) => o.name)))].join(', ');
const ready = (who) => (names(who) ? `ready · ${names(who)}` : `no work now: ${rows.flatMap(([, k]) => k.left).find((l) => l.provider === who)?.why ?? 'not in the list'}`);
seen.codex = !codexOk ? 'not installed — /multiclaude setup shows how'
  : codexOut ? `out of quota${untilTxt(codexOut.until)} — the others take its work`
    : ids.codex.length ? ready('codex') : 'installed, but its model list could not be read';
seen.agy = !agyOk ? 'not installed — /multiclaude setup shows how' : !agyRows.length ? agyDownText() : ready('agy');
if (piOk) seen.pi = pb.ok ? `trial · ${pb.med}` : 'installed, but it lists no model';
if (card) done();

// ── do they answer (--smoke) ──
// Installed is not signed in, and signed in is not working: the round trip takes the path of a real job.
if (smoke) {
  const healthy = (r) => (r.ok && /\bOK\b/.test(r.stdout) ? 'HEALTHY' : `DEGRADED — ${(r.stderr || '').trim().split('\n').pop() || 'no output'}`);
  const ask = (who, ...more) => healthy(run(process.execPath, [path.join(HERE, 'dispatch.mjs'), who, '--work', 'small', '--effort', 'low', ...more, '--timeout', '120', '--no-auto-extend', '--background', 'smoke', '--label', 'health check', '--quiet', '--', 'reply with exactly: OK'], { timeout: 145_000 }));
  const said = [`codex=${codexOut ? `QUOTA EXHAUSTED${untilTxt(codexOut.until)} — not called` : ids.codex.length ? ask('codex', '--sandbox', 'read-only') : 'skipped'}`, `agy=${agyRows.length ? ask('agy') : 'skipped'}`];
  if (vibeOk && vibeTiers.length && va.signedIn !== false && !vu?.exhausted) said.push(`vibe=${ask('vibe')}`);
  if (piOk && pb.ok) said.push(`pi=${ask('pi', '--model', pb.lo)}`);
  p(`  health: ${said.join(' · ')}`);
} else p('  health: not asked — --smoke sends each provider one tiny prompt');

done();
