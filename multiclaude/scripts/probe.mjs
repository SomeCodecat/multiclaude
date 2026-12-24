#!/usr/bin/env node
// multiclaude probe — does all of orchestrate §0 (session setup) MECHANICALLY and
// emits one block the orchestrator reads, instead of the model running a handful
// of availability/tier/health commands and interpreting them itself.
//
//   0.1 opt-out      — 'orchestrate: off' in the project CLAUDE.md
//   0.2 availability — codex / agy / vibe / pi CLIs (+ the optional companion plugins)
//   0.3 bands        — Codex bands (mech/std/hard/max) resolved by ROLE off the
//                      live catalog; AGY tiers resolved by family + version +
//                      effort off `agy models`. Bare ids only — a display name
//                      (or a whole `id<TAB>name` row) passed to `agy --model`
//                      makes agy print its picker and exit 0 WITHOUT running.
//   0.2 health       — round-trip each CLI through dispatch.mjs; ONLY with
//                      --smoke (costs a little external quota, so off by default)
//
// --card prints a short status card for a person instead (the bare
// /multiclaude:orchestrate command shows it): which delegates are ready, the
// models behind the bands today, how full the wallets are. The block above is
// written for the model.
//
// Cross-platform. Re-run per session; cache in context.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { which, run, stamp } from './lib/mc.mjs';
import { codexCatalog, repairCodexCatalog, resolveCodexBands, agyModels, agyDownText, resolveAgyTiers } from './lib/models.mjs';
import { piOn } from './lib/addons.mjs';
import { summarize } from './scorecard.mjs';
import { vibeAccount, resolveVibeTiers, vibeDownText } from './lib/vibe.mjs';
import { cacheDir } from './lib/dirs.mjs';
import { pluginState } from './lib/setup-rows.mjs';
import { readJson } from './lib/files.mjs';
import { untilUtc as untilTxt } from './lib/format.mjs';
import { codexState, codexWallet, settleFacts, vibeUsage, vibeSummary } from './lib/wallets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const smoke = process.argv.slice(2).includes('--smoke');
const card = process.argv.slice(2).includes('--card');
const out = [];
const p = (s) => out.push(s);
const done = () => { console.log((card ? cardLines() : out).join('\n')); process.exit(0); };

// The card: plain lines for a person, built from what the sections below found.
const seen = { codex: null, agy: null, vibe: null, pi: null };
const bare = (id) => String(id || '').replace(/-(low|medium|high|xhigh|max|ultra)$/, '');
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
  l.push('  More    /multiclaude (jobs, wallets, settings, setup, help)');
  return l;
}

p(`[multiclaude probe @ ${stamp()}]`);

// ── 0.1 per-project opt-out ──
let optout = false;
const candidates = [path.join(process.cwd(), 'CLAUDE.md')];
if (process.env.CLAUDE_PROJECT_DIR) candidates.push(path.join(process.env.CLAUDE_PROJECT_DIR, 'CLAUDE.md'));
for (const f of candidates) {
  try { if (/^\s*orchestrate:\s*off(\s|$)/im.test(readFileSync(f, 'utf8'))) optout = true; } catch { /* ignore */ }
}
if (optout) {
  if (card) { console.log('multiclaude — orchestration is switched off for this project (CLAUDE.md: "orchestrate: off").'); process.exit(0); }
  p('  orchestrate: OFF — project opted out via CLAUDE.md; tell the user once, work normally (skip §1–§10).');
  done();
}
p('  orchestrate: ON');

// ── 0.2 availability (CLIs + plugins) ──
const codexOk = !!which('codex');
const agyOk = !!which('agy');
// A present Codex whose plan is shut fails every run in ~2 s with QUOTA — the
// orchestrator must not pick it at all (dispatch.mjs refuses it too).
let codexOut = null;
if (codexOk) {
  try {
    const c = await codexWallet({ maxAgeMs: 45_000 }), st = codexState(c);
    if (st.out) codexOut = st;
    if (c.ok) snapshot = { ...snapshot, codex: { windows: c.windows, exhausted: st.out } };   // the card's line says the same
  } catch { /* no data */ }
}
p(codexOk ? (codexOut ? `  codex: present — QUOTA EXHAUSTED (${codexOut.why}${untilTxt(codexOut.until)}) — do NOT dispatch Codex; route suitable work to Vibe or AGY (§5)` : '  codex: present')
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
      : vu?.exhausted ? 'QUOTA EXHAUSTED — route elsewhere (§5)'
        : `present${va.signedIn ? ' · signed in' : ' · sign-in unknown'}`;
p(`  vibe:  ${vibeState}${vu ? ' · ' + vibeSummary(vu) : ''}`);
const roles = vibeTiers.filter((m) => m.role).map((m) => `${m.role} ${m.tier}`);
const more = vibeTiers.length - roles.length;
seen.vibe = [vibeState, ...(vibeOk ? roles : []), vibeOk && more && `+${more} more`, vu && vibeSummary(vu)].filter(Boolean).join(' · ');
// pi is an add-on (a self-hosted model through the pi harness): shown only when it is on and installed.
const piOk = piOn() && !!which('pi');
if (piOk) p('  pi:    present — TRIAL delegate (self-hosted model; coding tasks only, every run judged and graded: orchestrate §10)');

const isOn = (id) => (pluginState(id).enabled ? 'enabled' : 'off');
const sp = isOn('superpowers@superpowers-marketplace'), cm = isOn('claude-mem@thedotmack');
p(`  companions (optional): superpowers=${sp} · claude-mem=${cm}`);

// ── 0.3 Codex bands (by ROLE off the live catalog — never hardcoded) ──
let cb = { ok: false };
if (codexOk) {
  const list = await repairCodexCatalog();   // a list another Codex version wrote hides newer models
  cb = resolveCodexBands(codexCatalog());
  if (list === 'failed') p('  codex models: the list is from another Codex version and could not be renewed (`codex debug models`) — newer models may be missing');
  if (!cb.ok) {
    p(`  codex bands: ${cb.msg} — dispatch with no --model (CLI default) this session`);
  } else {
    p('  codex bands — dispatch: node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" codex --model <id> --effort <e>');
    const row = (k, lab, note) => { const b = cb[k]; p(`    ${lab} = ${b ? `${b.model} @ ${b.effort}   // ${b.why}` : '— none'}${note ? '   ' + note : ''}`); };
    row('mech', 'mech', '(boilerplate, renames, config/doc edits, small clearly-specced fixes)');
    row('std', 'std ', '(features, ordinary bug fixes, refactors, tests — the default)');
    row('hard', 'hard', '(complex refactors, tricky bugs, architecture, security-sensitive)');
    row('max', 'max ', '(escalation ONLY: a hard-band task that failed a §3 gate)');
    if (cb.hardFallback && cb.hard && cb.hardFallback.model !== cb.hard.model) p(`    hard-fallback = ${cb.hardFallback.model} @ ${cb.hardFallback.effort}   (if the hard model is rejected: account gating / old CLI)`);
    if (cb.unbanded.length) p(`    unbanded: ${cb.unbanded.map((m) => `${m.slug} ("${m.why}")`).join('; ')} — no role in the catalog text; leave unused`);
    if (cb.stale.length) p(`    stale (skip): ${cb.stale.join(', ')}`);
    const v = (run('codex', ['--version'], { timeout: 15000 }).stdout || '').match(/\d+\.\d+\.\d+/);
    if (v && cb.clientVersion && v[0] !== cb.clientVersion) p(`    note: codex CLI ${v[0]} vs catalog client ${cb.clientVersion} — run \`codex update\` if a band model is rejected`);
  }
}

// ── 0.3 AGY tiers (family + version + effort aware — never hardcoded) ──
let tiers = { ok: false };
if (agyOk) {
  const rows = agyModels({ cache: false });
  if (rows.length) {
    tiers = resolveAgyTiers(rows);
    p('  agy tiers — dispatch: node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" agy --model <id> [--edit]');
    p('  (bare ID verbatim; the name after // is for attribution only)');
    const row = (label, key, fallback, note) => {
      const id = tiers[key];
      if (!id) return p(`    ${label} = — none${fallback ? ' (step down to ' + fallback + ')' : ''}`);
      p(`    ${label} = ${id}${tiers.names[key] && tiers.names[key] !== id ? '   // ' + tiers.names[key] : ''}${note ? '   ' + note : ''}`);
    };
    row('opus   ', 'opus', 'sonnet', '(hardest reasoning — would use own Opus)');
    row('sonnet ', 'sonnet', 'gem-hi', '(heavy reasoning — would use own Sonnet)');
    const poolNote = (id) => (/argon/i.test(id) ? 'own argon bucket on paid plans' : 'gemini pool');
    const effs = (list) => (list && list.length ? `its ids come as ${list.join('|')}; ` : '');
    if (tiers.gemtop) row('gem-top', 'gemtop', 'gem-hi', `(another family of the newest Gemini generation that goes higher than gem-hi; ${effs(tiers.gemtopEfforts)}${poolNote(tiers.gemtop)})`);
    else p(`    gem-top = — none (${tiers.flash ? 'no generation above gem-hi' : 'gem-hi is already the newest Gemini generation'}; use gem-hi)`);
    for (const a of tiers.gemalt || []) p(`    gem-alt = ${a.id}${a.name && a.name !== a.id ? '   // ' + a.name : ''}   (another family of the newest Gemini generation; ${effs(a.efforts)}${poolNote(a.id)})`);
    row('gem-hi ', 'gemhi', 'gem-med', `(hard review / research / architecture${tiers.gemhiTop ? `; the same family one effort up is ${tiers.gemhiTop} — for the hardest task only` : ''})`);
    row('gem-med', 'gemmed', 'gem-lo', '(review, research, analysis, docs — the default)');
    row('gem-lo ', 'gemlo', '', '(mechanical scans, summaries)');
    if (tiers.prohi) row('pro-hi ', 'prohi', '', '');
  } else {
    p(`  agy tiers: ${agyDownText()} (this session)`);
  }
}

if (vibeOk && vibeTiers.length) {
  p('  vibe tiers — dispatch: node "${CLAUDE_PLUGIN_ROOT}/scripts/dispatch.mjs" vibe [--model <tier or id>] [--effort <level>]');
  for (const m of vibeTiers) {
    const hint = m.role === 'default' ? '   (default)' : m.role === 'everyday' ? '   (everyday · mechanical work)'
      : m.role === 'legacy' ? '   (legacy · an older generation than its family\'s newest: do NOT route to it unless the person names it)' : '';
    p(`    ${m.tier} = ${m.id} @ ${m.effort || '—'}   // ${m.familyName} · ${m.publisher || '—'} · levels ${m.efforts.join('|') || '—'} · ${m.description || '—'}${hint}`);
  }
  p('    Mistral Vibe · one monthly wallet · grade each model separately for now · edits are unsandboxed.');
  const pending = summarize({ delegate: 'vibe' }).ungraded;
  if (pending.length) p(`    ungraded vibe runs: ${pending.slice(-6).map((u) => u.job).join(', ')} — grade them (dispatch_grade)`);
}

// ── 0.3 pi bands (pi's default model at three efforts: three ids, or one id at three levels — never hardcoded) ──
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
    p('    dispatch.mjs pi --model <id> … --job auto in a backgrounded Bash call (orchestrate §10).');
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

seen.codex = !codexOk ? 'not installed — /multiclaude setup shows how'
  : codexOut ? `out of quota${untilTxt(codexOut.until)} — use Vibe or AGY where suitable`
    : cb.ok ? `ready · everyday ${cb.std ? cb.std.model : '?'}${cb.hard && (!cb.std || cb.hard.model !== cb.std.model) ? ` · hard tasks ${cb.hard.model}` : ''}` : 'installed, but its model list could not be read';
seen.agy = !agyOk ? 'not installed — /multiclaude setup shows how'
  : !tiers.ok ? agyDownText()
    : `ready · Gemini ${bare(tiers.gemmed || tiers.gemhi) || '—'}${(tiers.gemalt || []).length ? ` (also ${tiers.gemalt.map((a) => bare(a.id).replace(/^gemini-[\d.]+-/, '')).join(', ')})` : ''} · Claude ${[tiers.opus, tiers.sonnet].filter(Boolean).map(bare).join(', ') || '—'}`;
if (piOk) seen.pi = pb.ok ? `trial · ${pb.med}` : 'installed, but it lists no model';
if (card) done();

// ── 0.2 health smoke test (opt-in: --smoke) ──
// install ≠ authenticated ≠ working: a CLI can pass the availability check and
// still hang on a real call. The round-trip goes through dispatch.mjs so it
// exercises the exact path a real dispatch takes (model validation, JSON
// envelope, proof line). Spends a little external quota, so only when asked.
if (smoke) {
  const dispatch = path.join(HERE, 'dispatch.mjs');
  const healthy = (r) => (r.ok && /\bOK\b/.test(r.stdout) ? 'HEALTHY' : `DEGRADED — ${(r.stderr || '').trim().split('\n').pop() || 'no output'} — route around it this session`);
  let sc = 'skipped', sa = 'skipped';
  if (codexOut) sc = `QUOTA EXHAUSTED${untilTxt(codexOut.until)} — not called`;
  else if (codexOk && cb.ok && cb.mech) {
    sc = healthy(run(process.execPath, [dispatch, 'codex', '--model', cb.mech.model, '--effort', 'low', '--sandbox', 'read-only', '--timeout', '120', '--quiet', '--', 'reply with exactly: OK'], { timeout: 130000 }));
  }
  const tier = tiers.gemlo || tiers.gemmed || tiers.gemhi || tiers.sonnet || tiers.opus;
  if (agyOk && tier) {
    sa = healthy(run(process.execPath, [dispatch, 'agy', '--model', tier, '--timeout', '120', '--quiet', '--', 'reply with exactly: OK'], { timeout: 130000 }));
  }
  let sv = '';
  if (vibeOk && vibeTiers.length && va.signedIn !== false && !vu?.exhausted) sv = ` · vibe=${healthy(run(process.execPath, [dispatch, 'vibe', '--timeout', '120', '--no-auto-extend', '--quiet', '--', 'reply with exactly: OK'], { timeout: 145000 }))}`;
  let spi = '';
  if (piOk && pb.ok) spi = ` · pi=${healthy(run(process.execPath, [dispatch, 'pi', '--model', pb.lo, ...(pb.efforts ? ['--effort', pb.efforts.lo] : []), '--timeout', '120', '--quiet', '--', 'reply with exactly: OK'], { timeout: 130000 }))}`;
  p(`  health: codex=${sc} · agy=${sa}${sv}${spi}`);
} else {
  p('  health: not run — pass --smoke to round-trip each CLI through dispatch.mjs (catches auth/backend breakage; costs a little external quota)');
}

done();
