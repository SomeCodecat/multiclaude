#!/usr/bin/env node
// multiclaude:setup — idempotent, re-runnable setup. Pure Node, cross-platform,
// no python3 / no shell. Two modes:
//
//   check   (default)  verify everything orchestrate + usage need; CHANGE NOTHING;
//                      print the exact fix for anything missing.
//   apply              ADD what multiclaude needs to ~/.claude/settings.json,
//                      never change what is already there:
//                        • add-only: a key you already set is KEPT (reported as
//                          "kept yours"), never overwritten; a marketplace entry
//                          or statusLine is kept whole, never mixed with ours
//                        • timestamped backup before every write
//                        • the multiclaude status line (wallet headroom), via a
//                          stable launcher that follows plugin updates — added
//                          only if you have no statusLine yet
//                        • warm the ccusage cache
//                      then run the same verification and report.
//
//   setup.mjs                            check only — the onboarding report
//   setup.mjs apply --dry-run            show exactly what WOULD be added / kept
//   setup.mjs apply                      add the multiclaude plugin wiring + status line
//   setup.mjs apply --no-statusline      … without the status line
//   setup.mjs apply --ccstatusline       … with ccstatusline on top (its configurable
//                                        session line; our wallet rows under it)
//   setup.mjs apply --companions         + enable the optional companion plugins
//                                        (superpowers, claude-mem, codex, agy) and
//                                        their marketplaces; nothing here needs them
//   setup.mjs apply --preferences        + setup/preferences.json (env,
//                                        theme, effort …) — only keys you lack
//   setup.mjs apply --full               --companions + --preferences
//   setup.mjs status --json [--fresh]    what is ready and what is not, as data (the Setup tab)
//   setup.mjs fix <id> | fix all         do what a press on that row does
//   setup.mjs addons                     the add-ons and their state (`companions` is the older word)
//   setup.mjs addons add|remove <name>   one of them
//   setup.mjs apply --set k=v            explicitly SET a dotted key (the only way
//                                        apply overwrites a value of yours)
// Never touched: permissions, model, any key not in the selected template.
import { readFileSync, copyFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setPi } from './lib/addons.mjs';
import { readJson, readText, writeAtomic } from './lib/files.mjs';
import { HOME, isWin, which, run, dateStamp, inHerdr, wslenvMissing } from './lib/mc.mjs';
import { repairCodexCatalog } from './lib/models.mjs';
import { ADDONS, ONLY_WHEN_WRONG, SETTINGS, addonOf, piLacks, pluginState, setupStatus } from './lib/setup-rows.mjs';
import { CCS_CONFIG, CCS_SETTING, CCS_TEMPLATE, LAUNCHER, STATUSLINE_SETTING, WIDGET_CMD, ccsPlan, ccsTemplate, isCcstatusline, isOurStatusLine, launcherSource } from './lib/statusline.mjs';
import { setWinUserEnv, winUserEnv } from './lib/winenv.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);                       // the plugin root

// ── args ────────────────────────────────────────────────
let MODE = 'check', COMPANIONS = false, PREFS = false, DRYRUN = false, STATUSLINE = true, CCSTATUSLINE = false;
let ACTION = '', NAME = '', QUIET = false, FRESH = false;   // addons add|remove <name> · fix <id> · apply --quiet (no check after)
let TEMPLATE = path.join(ROOT, 'setup', 'settings.json');
const PREFERENCES = path.join(ROOT, 'setup', 'preferences.json');
const SETS = [];
const argv = process.argv.slice(2);
function usageAndExit() {
  const src = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 38);
  console.log(src.map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === 'check' || a === 'apply') MODE = a;
  else if (a === 'status') MODE = a;
  else if (a === 'addons' || a === 'companions') MODE = 'addons';
  else if (a === 'fix') { MODE = a; NAME = argv[++i] || 'all'; }
  else if (MODE === 'addons' && (a === 'add' || a === 'remove') && !ACTION) { ACTION = a; NAME = argv[++i] || ''; }
  else if (a === '--json') { /* status is always JSON */ }
  else if (a === '--quiet') QUIET = true;
  else if (a === '--fresh') FRESH = true;
  else if (a === '--full') { COMPANIONS = true; PREFS = true; }
  else if (a === '--companions') COMPANIONS = true;
  else if (a === '--preferences') PREFS = true;
  else if (a === '--dry-run' || a === '-n') DRYRUN = true;
  else if (a === '--no-statusline') STATUSLINE = false;
  else if (a === '--ccstatusline') { CCSTATUSLINE = true; STATUSLINE = true; }
  else if (a === '--template') TEMPLATE = argv[++i] || TEMPLATE;
  else if (a === '--set') { if (argv[i + 1]) SETS.push(argv[++i]); else { console.error('setup: --set needs KEY=VALUE'); process.exit(2); } }
  else if (a === '--ttl') { if (argv[i + 1]) SETS.push(`env.MULTICLAUDE_USAGE_TTL=${argv[++i]}`); else { console.error('setup: --ttl needs seconds'); process.exit(2); } }
  else if (a === '--model') { if (argv[i + 1]) SETS.push(`model=${argv[++i]}`); else { console.error('setup: --model needs a name'); process.exit(2); } }
  else if (a === '-h' || a === '--help') usageAndExit();
  else { console.error(`setup: unknown argument '${a}' (try --help)`); process.exit(2); }
}

// ── report helpers ──────────────────────────────────────
let problems = 0;
const pass = (m) => console.log(`  ✓ ${m}`);
const fail = (m, fix) => { console.log(`  ✗ ${m}\n      fix: ${fix}`); problems++; };
const note = (m) => console.log(`  · ${m}`);

const RULE = '═'.repeat(56);
if ((MODE === 'check' || MODE === 'apply') && !QUIET) {
  console.log(RULE);
  console.log(`  multiclaude setup (${MODE}) · ${dateStamp()}`);
  console.log(RULE);
}

// ── deep-merge engine (replaces the python heredoc) ─────
function loadJson(p, dflt) {
  if (!existsSync(p)) return dflt;
  try { return JSON.parse(readFileSync(p, 'utf8')); }
  catch (e) { console.log(`  ✗ cannot parse ${p}: ${e.message}`); process.exit(1); }
}
// A timestamped copy beside the file; two in one second keep both.
function backup(file) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
  let b = `${file}.multiclaude-${stamp}.bak`;
  for (let n = 2; existsSync(b); n++) b = `${file}.multiclaude-${stamp}-${n}.bak`;
  copyFileSync(file, b);
  return b;
}
const writeJson = (file, v) => writeAtomic(file, JSON.stringify(v, null, 2) + '\n', { keepMode: true });
// Writes the person's settings.json, the old one kept beside it. Returns the note about the copy.
function writeSettings(next) {
  const bak = existsSync(SETTINGS) ? ` (backup: ${backup(SETTINGS)})` : '';
  writeJson(SETTINGS, next);
  return bak;
}
// The status-line launcher, when it is missing or an older one. True = written (or, on a dry run, due).
function writeLauncher() {
  const src = launcherSource();
  if (readText(LAUNCHER) === src) return false;
  if (!DRYRUN) writeAtomic(LAUNCHER, src, { mode: 0o644 });
  return true;
}
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// ADD-ONLY merge: a key the user already has is kept, never overwritten. Objects
// recurse, except whole-value settings (a marketplace entry, statusLine), which
// are kept or added whole so ours never mixes into yours.
const WHOLE = (keyPath) => keyPath === 'statusLine' || /^extraKnownMarketplaces\.[^.]+$/.test(keyPath);
function fill(dst, src, report, prefix = '') {
  for (const [k, v] of Object.entries(src)) {
    const kp = prefix ? `${prefix}.${k}` : k;
    if (!(k in dst)) { dst[k] = structuredClone(v); report.added.push(kp); }
    else if (isObj(v) && isObj(dst[k]) && !WHOLE(kp)) fill(dst[k], v, report, kp);
    else if (!eq(dst[k], v)) report.kept.push(`${kp} (yours: ${JSON.stringify(dst[k])})`);
  }
  return dst;
}
function setVal(d, dotted, raw) {
  let val; try { val = JSON.parse(raw); } catch { val = raw; }   // not JSON → string
  const ks = dotted.split('.');
  for (const k of ks.slice(0, -1)) { if (!isObj(d[k])) d[k] = {}; d = d[k]; }
  d[ks[ks.length - 1]] = val;
}
// structural equality (key order independent) for the "what changed" diff
function eq(a, b) {
  if (a === b) return true;
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => eq(a[k], b[k]));
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]));
  return false;
}

// ── fix <id> | fix all: what a press on a row of the Setup tab does ──
const self = (...a) => { const r = run(process.execPath, [fileURLToPath(import.meta.url), ...a], { timeout: 180000 }); process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || ''); return r.ok || r.code === 1 && a[0] === 'apply'; };
if (MODE === 'status') {
  console.log(JSON.stringify(await setupStatus({ fresh: FRESH })));
  process.exit(0);
}
if (MODE === 'fix') {
  const { rows } = await setupStatus({ fresh: true });
  const open = NAME === 'all' ? rows.filter((r) => r.state === 'needs-you' && r.fix.kind === 'run') : rows.filter((r) => r.id === NAME);
  if (!open.length && ONLY_WHEN_WRONG.includes(NAME)) { console.log('  ✓ that is fine already'); process.exit(0); }
  if (!open.length && NAME !== 'all') { console.error(`setup: nothing is called '${NAME}' — one of all, ${rows.map((r) => r.id).join(', ')}`); process.exit(2); }
  if (!open.length) console.log('  · nothing here needs a fix');
  let good = true, applied = false;
  for (const r of open) {
    if (r.state === 'ready') { console.log(`  ✓ ${r.name} is fine already`); continue; }
    if (r.fix.kind === 'paste') { console.log(`  ${r.name}: ${r.why}. Run this yourself:  ${r.fix.text}`); good = false; continue; }
    if (r.id === 'codex-list') { const ok = await repairCodexCatalog({ again: true }) !== 'failed'; console.log(`  ${ok ? '✓' : '✗'} Codex model list ${ok ? 'read again' : 'could not be read: is `codex debug models` working?'}`); good &&= ok; continue; }
    if (['statusline', 'settings', 'wslenv'].includes(r.id)) {
      if (applied) continue;
      applied = true;
      good &&= self('apply', '--quiet', ...(isCcstatusline(loadJson(SETTINGS, {}).statusLine) ? ['--ccstatusline'] : []));
      continue;
    }
    good &&= self('addons', 'add', r.id);
  }
  process.exit(good ? 0 : 1);
}

// ── addons: the optional extras, one at a time ──────────
// Plugins go through the claude CLI, which owns installed_plugins.json and the enabledPlugins entry; without a
// claude on PATH the settings.json entry is added (add-only) or set to false, with a backup. ccstatusline is a
// status line, not a plugin: remove = our own status line back, its config file stays with the person.
if (MODE === 'addons') {
  if (!ACTION) {
    const st = await setupStatus();
    const list = st.rows.filter((r) => ADDONS.some((a) => a.name === r.id));
    console.log('▌ Add-ons (optional — nothing in multiclaude needs them)');
    for (const r of list) console.log(`  ${r.state === 'ready' ? '✓' : '·'} ${r.id.padEnd(14)} ${r.state.padEnd(10)} ${r.why}`);
    console.log('    /multiclaude:setup addons add <name>  ·  /multiclaude:setup addons remove <name>');
    process.exit(0);
  }
  const c = addonOf(NAME);
  if (!c) { console.error(`setup: unknown add-on '${NAME}' — one of ${ADDONS.map((x) => x.name).join(', ')}`); process.exit(2); }
  const add = ACTION === 'add', cur = loadJson(SETTINGS, {});
  if (c.name === 'pi') {
    const lacks = add && piLacks();
    if (lacks) { console.log(`  ✗ pi cannot be switched on: ${lacks}`); process.exit(1); }
    setPi(add);
    console.log(`  ${add ? '+' : '-'} ${c.title}: ${add ? 'on' : 'off (records, rules and settings are kept)'}`);
    process.exit(0);
  }
  if (c.name === 'herdr-mascots') {
    const r = run(process.execPath, [path.join(HERE, 'herdr-activity.mjs'), add ? 'enable' : 'disable'], { timeout: 30000 });
    process.stdout.write(r.stdout || ''); process.stderr.write(r.stderr || '');
    process.exit(r.ok ? 0 : 1);
  }
  if (c.name === 'ccstatusline') {
    if (add) process.exit(self('apply', '--quiet', '--ccstatusline') ? 0 : 1);
    if (!isCcstatusline(cur.statusLine)) { console.log('  · ccstatusline is not the status line — nothing to remove'); process.exit(0); }
    writeLauncher();
    const bak = writeSettings({ ...cur, statusLine: structuredClone(STATUSLINE_SETTING) });
    console.log(`  ~ statusLine → multiclaude's own (session line + wallet rows)${bak}`);
    console.log(`  · ${CCS_CONFIG} is kept (ccstatusline's own config) — remove it yourself if you are done with it`);
    process.exit(0);
  }
  const cli = which('claude'), p = pluginState(c.id, cur);
  const claude = (...a) => { const r = run(cli, a, { timeout: 180000 }); return { ok: r.ok, last: ((r.stdout || '') + (r.stderr || '')).trim().split('\n').pop() }; };
  if (add) {
    if (p.enabled) { console.log(`  ✓ ${c.name} is already enabled`); process.exit(0); }
    const mk = p.id.split('@')[1], source = loadJson(TEMPLATE, {}).extraKnownMarketplaces?.[mk];
    if (cli) {
      const known = readJson(path.join(HOME, '.claude', 'plugins', 'known_marketplaces.json')) || {};
      if (!known[mk] && !cur.extraKnownMarketplaces?.[mk]) {
        const ref = source?.source?.repo || source?.source?.url;
        if (!ref) { console.log(`  ✗ no marketplace source for ${mk} in the template`); process.exit(1); }
        const r = claude('plugin', 'marketplace', 'add', ref);
        console.log(`  ${r.ok ? '+' : '✗'} marketplace ${mk}: ${r.last || (r.ok ? 'added' : 'failed')}`);
        if (!r.ok) process.exit(1);
      }
      const r = claude('plugin', p.installed ? 'enable' : 'install', p.id);
      console.log(`  ${r.ok ? '+' : '✗'} ${p.installed ? 'enabled' : 'installed'} ${p.id}${r.last ? ': ' + r.last : ''}`);
      if (r.ok) console.log('  · restart Claude Code to load it');
      process.exit(r.ok ? 0 : 1);
    }
    const next = fill(structuredClone(cur), { enabledPlugins: { [p.id]: true }, ...(source ? { extraKnownMarketplaces: { [mk]: source } } : {}) }, { added: [], kept: [] });
    next.enabledPlugins[p.id] = true;
    console.log(`  + enabledPlugins.${p.id}${writeSettings(next)}; Claude Code installs it on its next launch (no claude CLI on PATH)`);
    process.exit(0);
  }
  if (!p.installed) { console.log(`  · ${c.name} is not installed — nothing to remove`); process.exit(0); }
  if (cli) {
    const r = claude('plugin', 'uninstall', p.id);
    console.log(`  ${r.ok ? '- uninstalled' : '✗ uninstall failed'} ${p.id}${r.last ? ': ' + r.last : ''}`);
    if (r.ok) console.log('  · the running session keeps it until Claude Code restarts');
    process.exit(r.ok ? 0 : 1);
  }
  const bak = writeSettings({ ...cur, enabledPlugins: { ...(cur.enabledPlugins || {}), [p.id]: false } });
  console.log(`  ~ enabledPlugins.${p.id} = false (switched off; no claude CLI on PATH to uninstall it)${bak}`);
  process.exit(0);
}

// ── APPLY: converge local config (idempotent) ───────────
if (MODE === 'apply') {
  console.log(`\n▌ Apply${DRYRUN ? ' (dry-run — no writes)' : ''}`);
  if (!existsSync(TEMPLATE)) {
    fail('desired-state template not found', `expected at ${TEMPLATE}`);
  } else {
    const cur = loadJson(SETTINGS, {});
    const tmpl = loadJson(TEMPLATE, {});
    // default scope = multiclaude's own wiring; --companions adds the other plugins
    const own = (o, keep) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => keep(k)));
    const isOurs = (k) => k === 'multiclaude' || k === 'multiclaude@multiclaude';
    const desired = {
      enabledPlugins: own(tmpl.enabledPlugins, (k) => COMPANIONS || isOurs(k)),
      extraKnownMarketplaces: own(tmpl.extraKnownMarketplaces, (k) => COMPANIONS || isOurs(k)),
    };
    // A multiclaude marketplace under ANY name or source (e.g. a local folder) counts as ours.
    const haveOurs = Object.entries(cur.extraKnownMarketplaces || {}).some(([k, m]) => k === 'multiclaude' || /multiclaude/.test(JSON.stringify(m?.source ?? '')));
    if (haveOurs) delete desired.extraKnownMarketplaces.multiclaude;
    if (pluginState('multiclaude@multiclaude', cur).installed) delete desired.enabledPlugins['multiclaude@multiclaude'];
    if (STATUSLINE) desired.statusLine = CCSTATUSLINE ? CCS_SETTING : STATUSLINE_SETTING;
    const report = { added: [], kept: [], set: [] };
    const next = fill(structuredClone(cur), desired, report);
    // --ccstatusline swaps OUR statusLine for ccstatusline (it is ours to replace); any other stays.
    // A statusLine of OURS is ours to refresh: an older launcher command gets today's, --ccstatusline swaps it for ccstatusline.
    if (STATUSLINE && cur.statusLine && isOurStatusLine(cur.statusLine) && !eq(cur.statusLine, desired.statusLine)) {
      next.statusLine = structuredClone(desired.statusLine);
      report.kept = report.kept.filter((k) => !k.startsWith('statusLine '));
      report.set.push(CCSTATUSLINE ? 'statusLine → ccstatusline' : 'statusLine (ours, refreshed)');
    }
    if (PREFS) fill(next, loadJson(PREFERENCES, {}), report);
    for (const s of SETS) { const i = s.indexOf('='); if (i > 0) { setVal(next, s.slice(0, i), s.slice(i + 1)); report.set.push(s.slice(0, i)); } }

    for (const k of report.added) console.log(`  + ${DRYRUN ? 'would add' : 'added'}  ${k}`);
    for (const k of report.set) console.log(`  ~ ${DRYRUN ? 'would set' : 'set'}  ${k}${k.startsWith('statusLine') ? '' : '   (--set)'}`);
    if (!CCSTATUSLINE && isCcstatusline(cur.statusLine)) {
      report.kept = report.kept.filter((k) => !k.startsWith('statusLine '));
      note('statusLine is ccstatusline — kept (/multiclaude:setup apply --ccstatusline keeps our wallet rows in its config)');
    }
    for (const k of report.kept) console.log(`  = kept yours  ${k}`);
    if (STATUSLINE && cur.statusLine && !isOurStatusLine(cur.statusLine) && !isCcstatusline(cur.statusLine)) {
      note(`your own statusLine is kept${CCSTATUSLINE ? ' (not swapped for ccstatusline)' : ''}; to show the wallet rows too, run  ${WIDGET_CMD} --row 1  (and --row 2, --row 3) from it, one line each`);
    }
    if (CCSTATUSLINE && (!cur.statusLine || isOurStatusLine(cur.statusLine) || isCcstatusline(cur.statusLine))) {
      // ccstatusline's own config: ours from the template when there is none; otherwise our widget rows added.
      if (!existsSync(CCS_TEMPLATE)) fail('setup/ccstatusline.json not found', 'reinstall the multiclaude plugin');
      else if (!existsSync(CCS_CONFIG)) {
        if (DRYRUN) console.log(`  + would write  ${CCS_CONFIG}  (ccstatusline: session line + wallet rows)`);
        else {
          writeAtomic(CCS_CONFIG, JSON.stringify(ccsTemplate().all, null, 2) + '\n', { mode: 0o644 });
          console.log(`  + wrote  ${CCS_CONFIG}  (ccstatusline: session line + wallet rows)`);
        }
      } else {
        const plan = ccsPlan(loadJson(CCS_CONFIG, null));
        if (!plan) fail(`${CCS_CONFIG} is not a ccstatusline config`, `move it away, then /multiclaude:setup apply --ccstatusline`);
        else if (!plan.change) note(`${CCS_CONFIG} already has the wallet rows — kept`);
        else if (DRYRUN) console.log(`  + would ${plan.replaced ? 'replace the wallet widget in' : 'add the wallet rows to'}  ${CCS_CONFIG}`);
        else {
          const b = backup(CCS_CONFIG);
          writeJson(CCS_CONFIG, plan.cfg);
          console.log(`  + ${plan.replaced ? 'replaced the wallet widget in' : 'added the wallet rows to'}  ${CCS_CONFIG}  (backup: ${b})`);
        }
      }
    }
    if (STATUSLINE && writeLauncher()) console.log(`  + ${DRYRUN ? 'would write' : 'wrote'}  ${LAUNCHER}  (status-line launcher)`);
    if (eq(cur, next)) {
      pass('settings.json already has everything selected — no change');
    } else if (!DRYRUN) {
      pass(`settings.json updated${writeSettings(next)}`);
    }
  }
  // herdr on Windows + WSL: herdr's variables reach a `wsl.exe … claude` pane only when WSLENV
  // names them. Add-only to the USER WSLENV (Windows, inside herdr, WSL installed); the old value
  // is printed so it can be put back. New panes see it once herdr has been restarted.
  if (isWin && inHerdr() && which('wsl')) {
    const userWslenv = winUserEnv('WSLENV');
    if (userWslenv === null) note('could not read the user WSLENV (PowerShell) — add HC_TERMINAL_SOCKET/u:HC_TERMINAL_ID/u:HC_SCOPE/u to it yourself');
    else {
      const missing = wslenvMissing(userWslenv);
      if (!missing.length) note('WSLENV already forwards herdr\'s variables to WSL — kept');
      else {
        const nextVal = [userWslenv, ...missing].filter(Boolean).join(':');
        if (DRYRUN) console.log(`  + would add  ${missing.join(':')}  to the user WSLENV (herdr → WSL)`);
        else if (setWinUserEnv('WSLENV', nextVal)) console.log(`  + user WSLENV: added ${missing.join(':')}  (was: ${userWslenv || 'empty'}) — restart herdr so new panes get it`);
        else fail('could not set the user WSLENV', `setx WSLENV "${nextVal}"   (then restart herdr)`);
      }
    }
  }
  if (DRYRUN) console.log('\n  (dry-run: nothing written — drop --dry-run to apply)');
}

if (QUIET) process.exit(problems ? 1 : 0);   // `fix` and the add-ons: the row says how it stands

// ── the check, as text: the same rows the Setup tab draws ──
const st = await setupStatus({ full: true });
const TITLES = { providers: 'Providers (one is enough)', claude: 'Claude Code', addons: 'Add-ons (optional, nothing here is needed)', herdr: 'herdr' };
for (const [group, title] of Object.entries(TITLES)) {
  // pi is named only where add-ons are chosen: the tab and `addons`
  const rows = st.rows.filter((r) => r.group === group && !(r.id === 'pi' && r.state === 'off'));
  if (!rows.length) continue;
  console.log(`\n▌ ${title}`);
  for (const r of rows) {
    console.log(`  ${r.state === 'ready' ? '✓' : r.state === 'off' ? '·' : '✗'} ${r.name.padEnd(20)}${r.state === 'ready' ? '' : r.state === 'off' ? 'off: ' : ''}${r.why}`);
    if (r.fix && (group !== 'addons' || r.state === 'needs-you')) console.log(`      ${r.fix.kind === 'run' ? 'fix' : r.fix.label}: ${r.fix.text}`);
  }
  if (group === 'addons') console.log('    add or remove one: /multiclaude setup, or  /multiclaude:setup addons add <name>');
}
console.log(`\n▌ Everything else is fine (${st.fine.length} checks)`);
for (const f of st.fine) console.log(`  ✓ ${f}`);
if (st.notes.length) console.log('\n▌ Good to know');
for (const n of st.notes) console.log(`  · ${n}`);
const left = st.rows.filter((r) => r.state === 'needs-you');
const done = st.ready && !left.length && !problems;
console.log('\n' + RULE);
if (done) console.log('  ✓ ready: /multiclaude:orchestrate hands work out, /multiclaude shows it.');
else {
  if (!st.ready) console.log('  No provider is ready yet: Codex, AGY or Vibe, one is enough.');
  if (left.length) console.log(`  ${left.length} to do: ${left.map((r) => r.name).join(', ')}.`);
  if (left.some((r) => r.fix.kind === 'run')) console.log('  /multiclaude:setup fix all   (what needs no sign-in)\n  /multiclaude:setup apply --dry-run   (what would be added)');
}
console.log(RULE);
process.exit(done ? 0 : 1);
