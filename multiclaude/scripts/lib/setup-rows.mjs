// What a working setup needs and what is missing: one row per thing a person can act on, everything else in
// one list. The Setup tab, `setup.mjs check` and `setup.mjs fix` all read this, so they cannot disagree.
//
// A row: { id, group, name, state: ready | needs-you | off, why, fix }. Not ready = exactly one `fix`:
//   run    a key press (or `setup.mjs fix <id>`) does it
//   paste  only the person can (a sign-in, an install from the network); `text` is the line
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { piModels } from '../../addons/pi/models.mjs';
import { piOn } from './addons.mjs';
import { cacheDir } from './dirs.mjs';
import { publish, readJson } from './files.mjs';
import { herdrAddon } from './herdr-addon.mjs';
import { HOME, hcBin, herdrPipe, inHerdr, isWin, isWsl, runAsync, which, wslenvMissing } from './mc.mjs';
import { agyRefusal, codexCatalog, repairCodexCatalog } from './models.mjs';
import { CCS_CONFIG, CCS_TEMPLATE, LAUNCHER, WIDGET_CMD, ccsPlan, isCcstatusline, isOurStatusLine, launcherSource } from './statusline.mjs';
import { vibeAccount, vibeCatalog } from './vibe.mjs';
import { pluginInfo } from './version.mjs';
import { winUserEnv } from './winenv.mjs';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
export const SETTINGS = path.join(HOME, '.claude', 'settings.json');
const claudeFile = (...p) => readJson(path.join(HOME, '.claude', ...p));

const INSTALL = {
  codex: isWin ? 'npm install -g @openai/codex' : 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
  agy: isWin ? 'irm https://antigravity.google/cli/install.ps1 | iex' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  vibe: 'uv tool install mistral-vibe',
};
// Optional extras. `id` = the plugin and the marketplace the template adds it from. The providers' own plugins (codex, agy)
// are none: multiclaude runs the CLIs itself, and their rescue agents spend Claude's quota.
export const ADDONS = [
  { name: 'pi', title: 'pi and shadow runs', what: 'a model of your own for small coding tasks, on trial; shadow runs compare it with the others' },
  { name: 'superpowers', id: 'superpowers@superpowers-marketplace', what: 'workflow skills: brainstorming, plans, tests first' },
  { name: 'claude-mem', id: 'claude-mem@thedotmack', what: 'memory across sessions' },
  { name: 'ccstatusline', what: 'its own session line above the wallet rows' },
  { name: 'herdr-window', title: 'Herdr window', what: 'chats, jobs and limits inside the Herdr app' },   // `addons add herdr`; only where the app is
];
export const addonOf = (name) => ADDONS.find((a) => a.name === name || a.name === `${name}-window`) ?? null;

/** A plugin under whatever marketplace the person has it from: { id, enabled, installed }. */
export function pluginState(id, settings = claudeFile('settings.json') || {}, installed = claudeFile('plugins', 'installed_plugins.json')?.plugins || {}) {
  const same = (k) => k.startsWith(id.split('@')[0] + '@');
  const on = Object.keys(settings.enabledPlugins || {}).find((k) => same(k) && settings.enabledPlugins[k] === true);
  const there = Object.keys(installed).find(same);
  return { id: on || there || id, enabled: !!on, installed: !!on || !!there };
}

// These have a row only while something is wrong; otherwise they are one of the healthy checks.
export const ONLY_WHEN_WRONG = ['codex-list', 'settings', 'node-tools', 'files', 'wslenv'];

const row = (group, id, name, state, why = '', fix = null) => ({ id, group, name, state, why, fix });
const press = (id, label) => ({ kind: 'run', label, text: `/multiclaude:setup fix ${id}` });
const paste = (label, text) => ({ kind: 'paste', label, text });
const firstLine = (r) => (r.stdout || '').split('\n')[0].trim();

async function codexRows(fine, notes) {
  if (!which('codex')) return [row('providers', 'codex', 'Codex', 'off', 'not installed', paste('install', INSTALL.codex))];
  const [v, login] = await Promise.all([runAsync('codex', ['--version'], { timeout: 15000 }), runAsync('codex', ['login', 'status'], { timeout: 20000 })]);
  const version = firstLine(v).replace(/^codex(-cli)?\s+/, '');
  if (!login.ok) return [row('providers', 'codex', 'Codex', 'needs-you', 'not signed in', paste('sign in', 'codex login'))];
  const list = await repairCodexCatalog();   // signed out it can only fail, and a failure is not tried again
  const rows = [row('providers', 'codex', 'Codex', 'ready', version)];
  if (list === 'failed') rows.push(row('providers', 'codex-list', 'Codex models', 'needs-you', `the model list is from Codex ${codexCatalog().clientVersion || 'unknown'}, ${version} is installed: newer models are hidden`, press('codex-list', 'read the list again')));
  else fine.push('Codex model list matches the installed version');
  // Codex runs its commands in a login shell; on Debian /etc/profile resets PATH and nvm loads only in
  // interactive shells, so `node` can be missing there although this script runs on it.
  if (!isWin && which('bash')) {
    const r = await runAsync('bash', ['-lc', 'command -v node; command -v git'], { timeout: 15000 });
    const found = (r.stdout || '').split('\n').map((l) => path.basename(l.trim()));
    const missing = ['node', 'git'].filter((n) => !found.includes(n));
    if (!missing.length) fine.push('node and git reachable from a login shell (what Codex runs commands in)');
    else notes.push(`${missing.join(' and ')} not found in a login shell (bash -lc) — Codex runs its commands in one; add the directory to PATH in ~/.profile (nvm is only loaded by ~/.bashrc in interactive shells), e.g. ${path.dirname(process.execPath)} — the directory of the node running setup`);
  }
  return rows;
}

async function agyRows(fine) {
  if (!which('agy')) return [row('providers', 'agy', 'AGY', 'off', 'not installed', paste('install', INSTALL.agy))];
  const models = await runAsync('agy', ['models'], { timeout: 30000 });
  if (!models.ok || !models.stdout.trim()) {
    const no = agyRefusal(models);
    return [no.auth ? row('providers', 'agy', 'AGY', 'needs-you', 'not signed in: start it once and finish the sign-in', paste('sign in', 'agy'))
      : row('providers', 'agy', 'AGY', 'needs-you', `gives no answer (${no.text})`, paste('start it once', 'agy'))];
  }
  const [v, usage] = await Promise.all([runAsync('agy', ['--version'], { timeout: 15000 }), runAsync('agy', ['-p', '/usage', '--output-format', 'json'], { timeout: 30000 })]);
  if (!usage.ok || !usage.stdout.includes('remaining_fraction')) return [row('providers', 'agy', 'AGY', 'needs-you', `${firstLine(v)} works, but does not say how full it is (needs 1.4 or newer)`, paste('update', 'agy update'))];
  fine.push('AGY reports how full it is');
  return [row('providers', 'agy', 'AGY', 'ready', firstLine(v))];
}

async function vibeRows() {
  const say = (...a) => [row('providers', 'vibe', 'Vibe', ...a)];
  if (!which('vibe')) return say('off', 'not installed', paste('install', INSTALL.vibe));
  const { signedIn } = await vibeAccount({ local: true });
  if (signedIn === false) return say('needs-you', 'not signed in', paste('sign in', 'vibe --setup'));
  if (!vibeCatalog().models.length) return say('needs-you', 'has no model list yet: start it once', paste('start it once', 'vibe'));
  return say('ready', signedIn ? 'signed in' : 'sign-in could not be checked');
}

const CLAUDE = 'claude';
async function statuslineRow(settings, notes) {
  const say = (state, why, fix) => row(CLAUDE, 'statusline', 'Status line', state, why, fix);
  const sl = settings.statusLine, cc = isCcstatusline(sl);
  if (!sl) return say('needs-you', 'not set: the wallet rows are not shown under the prompt', press('statusline', 'add it'));
  if (existsSync(path.join(cacheDir(), 'statusline.off'))) notes.push('the wallet rows are switched off (/multiclaude settings, 7): the status line shows the session line only');
  if (!cc && !isOurStatusLine(sl)) {
    notes.push(`the status line is your own and stays (${String(sl.command || '').slice(0, 60)}); for the wallet rows run  ${WIDGET_CMD} --row 1  (and --row 2, --row 3) from it`);
    return say('ready', 'your own');
  }
  if (cc) {
    const plan = existsSync(CCS_TEMPLATE) ? ccsPlan(readJson(CCS_CONFIG)) : null;
    if (!plan || plan.change) return say('needs-you', `ccstatusline is set, but ${plan ? 'its config has no wallet rows' : `${CCS_CONFIG} is missing or not its config`}`, press('statusline', 'add the rows'));
  }
  if (!existsSync(LAUNCHER)) return say('needs-you', `its launcher is missing (${LAUNCHER})`, press('statusline', 'write it'));
  // rows forced on: inside herdr, or with setting 7 off, they print nothing on purpose
  const out = (await runAsync(process.execPath, [LAUNCHER, '--row', '1'], { timeout: 15000, env: { ...process.env, MULTICLAUDE_WALLET_ROWS: 'on' } })).stdout.trim();
  if (!out || out.includes('plugin not found')) return say('needs-you', 'its launcher prints nothing', press('statusline', 'write it again'));
  const text = (t) => t.replace(/^const FALLBACK = .*$/m, '');   // the folder of the copy that wrote it
  if (text(readFileSync(LAUNCHER, 'utf8')) !== text(launcherSource()) || (!cc && !/statusline\.mjs.*--session/.test(String(sl.command)))) return say('needs-you', 'from an older setup', press('statusline', 'renew it'));
  return say('ready', cc ? 'ccstatusline with the wallet rows under it' : 'session line and wallet rows');
}

/** Check plugin files under `root` and return `{ row, fine }` (never reads ~/.claude). */
export function pluginFilesCheck(root = ROOT, broken = []) {
  let files = { state: 'unknown', changed: [], missing: [] };
  try { files = pluginInfo(root).files; } catch { /* fall back to unknown */ }
  const listFew = (arr) => (arr.length <= 5 ? arr.join(', ') : `${arr.slice(0, 5).join(', ')} (+${arr.length - 5} more)`);
  if (files.state === 'changed' || files.state === 'missing') {
    const missing = [...new Set([...files.missing, ...broken.filter((f) => !existsSync(path.join(root, f)))])];
    const notWorking = broken.filter((f) => existsSync(path.join(root, f)));
    const parts = [];
    if (missing.length) parts.push(`missing: ${listFew(missing)}`);
    if (files.changed.length) parts.push(`changed: ${listFew(files.changed)}`);
    if (notWorking.length) parts.push(`not working: ${notWorking.join(', ')}`);
    return { row: row(CLAUDE, 'files', 'Plugin files', 'needs-you', parts.join('; '), paste('install it again', '/plugin install multiclaude@multiclaude')), fine: null };
  }
  if (broken.length) return { row: row(CLAUDE, 'files', 'Plugin files', 'needs-you', `missing or not working: ${broken.join(', ')}`, paste('install it again', '/plugin install multiclaude@multiclaude')), fine: null };
  return { row: null, fine: files.state === 'ok' ? 'all plugin files are complete and unchanged' : 'all plugin files are there' };
}

async function claudeRows(fine, notes, full, root = ROOT) {
  const settings = claudeFile('settings.json') || {};
  const rows = [await statuslineRow(settings, notes)];
  const mc = pluginState('multiclaude@multiclaude', settings), off = Object.keys(settings.enabledPlugins || {}).find((k) => k.startsWith('multiclaude@') && settings.enabledPlugins[k] === false);
  if (!mc.enabled && off) rows.push(row(CLAUDE, 'settings', 'Plugin entry', 'needs-you', 'switched off in settings.json: a new Claude Code starts without the plugin', paste('switch on', `claude plugin enable ${off}`)));
  else if (mc.installed) fine.push('Claude Code knows the plugin');
  else rows.push(row(CLAUDE, 'settings', 'Plugin entry', 'needs-you', 'settings.json does not name the plugin: Claude Code will not load or update it by itself', press('settings', 'add it')));
  const runner = which('bunx') ? 'bunx' : which('npx') ? 'npx' : null;
  if (!runner) rows.push(row(CLAUDE, 'node-tools', 'Node tools', 'needs-you', 'bunx or npx is missing: part of the Claude usage cannot be read', paste('install Node.js', `${pkg()} ${isWin ? 'OpenJS.NodeJS' : /^brew/.test(pkg()) ? 'node' : 'nodejs npm'}`)));
  else fine.push(`${runner} (runs ccusage)`);
  const broken = ['hooks/hooks.json', 'hooks/register.tsx', ...['probe', 'dispatch', 'usage-snapshot', 'quota', 'show', 'accounts', 'tracker', 'scorecard', 'failures'].map((n) => `scripts/${n}.mjs`)].filter((f) => !existsSync(path.join(root, f)));
  if (full && !broken.length) {
    const node = (f, ...a) => runAsync(process.execPath, [path.join(root, 'scripts', f), ...a], { timeout: 30000 });
    const [disp, snap, cc] = await Promise.all([node('dispatch.mjs'), node('usage-snapshot.mjs'), runner ? runAsync(runner, [...(runner === 'npx' ? ['-y'] : []), 'ccusage@latest', '--version'], { timeout: 120000 }) : null]);
    if (disp.stderr.includes('usage: dispatch.mjs')) fine.push('the runner starts (dispatch.mjs)'); else broken.push('scripts/dispatch.mjs');
    if (snap.stdout.includes('multiclaude wallets')) fine.push('the wallet line is written (usage-snapshot.mjs)'); else broken.push('scripts/usage-snapshot.mjs');
    if (cc?.ok) fine.push('ccusage reachable'); else if (cc) notes.push('ccusage could not be reached (network): the Claude cost block stays empty');
  }
  const pf = pluginFilesCheck(root, broken);
  if (pf.row) rows.push(pf.row);
  else if (pf.fine) fine.push(pf.fine);
  const url = String(claudeFile('plugins', 'known_marketplaces.json')?.multiclaude?.source?.url ?? '');
  if (/^(?:git@|ssh:\/\/)github\.com/.test(url)) {
    const rewrites = (await runAsync('git', ['config', '--global', '--get-regexp', '^url\\..*\\.insteadof$'], { timeout: 10000 })).stdout || '';
    if (!/https:\/\/github\.com\/\S*\s+git@github\.com:/i.test(rewrites)) notes.push(`the multiclaude marketplace is cloned over SSH (${url}): updates fail where there is no GitHub SSH key; without one:  git config --global url."https://github.com/".insteadOf git@github.com:`);
  }
  return rows;
}
const pkg = () => (which('apt-get') ? 'sudo apt-get install -y' : which('brew') ? 'brew install' : which('dnf') ? 'sudo dnf install -y' : which('pacman') ? 'sudo pacman -S' : isWin ? 'winget install' : '<your package manager> install');

/** Can pi be switched on? null, or what is missing. */
export function piLacks() {
  if (!which('pi')) return 'the pi CLI was not found';
  return piModels().length ? null : 'pi lists no model yet';
}
function addonRows(settings, installed) {
  const rows = [];
  for (const a of ADDONS) {
    const group = 'addons', add = (label = 'add') => press(a.name, label);
    if (a.name === 'pi') {
      const lacks = piLacks(), get = which('pi') ? paste('add a model', 'pi') : paste('install', 'npm install -g @earendil-works/pi-coding-agent');
      rows.push(!piOn() ? row(group, a.name, a.title, 'off', lacks ? `${a.what} (${lacks})` : a.what, lacks ? get : add('switch on'))
        : lacks ? row(group, a.name, a.title, 'needs-you', `on, but ${lacks}`, get) : row(group, a.name, a.title, 'ready', a.what));
    } else if (a.name === 'herdr-window') {
      const h = herdrAddon(), say = (state, why, fix) => rows.push(row(group, a.name, a.title, state, why, fix));
      if (h.state === 'off') say('off', a.what, add());
      else if (h.state === 'own') say('off', `${a.what}. A multiclaude mod of your own is there: adding this one replaces it and keeps a copy`, add('replace it'));
      else if (h.state === 'old') say('needs-you', `from multiclaude ${h.version ?? '?'}, a newer one is here${h.edited.length ? '; your changes to it are kept as a copy' : ''}`, add('renew it'));
      else if (h.state !== 'none') say('ready', h.state === 'edited' ? `${a.what}, with changes of your own` : a.what);
    } else if (a.name === 'ccstatusline') rows.push(isCcstatusline(settings.statusLine) ? row(group, a.name, a.name, 'ready', a.what) : row(group, a.name, a.name, 'off', a.what, add()));
    else {
      const p = pluginState(a.id, settings, installed);
      rows.push(p.enabled ? row(group, a.name, a.name, 'ready', a.what) : row(group, a.name, a.name, 'off', p.installed ? `installed, switched off · ${a.what}` : a.what, add(p.installed ? 'switch on' : 'add')));
    }
  }
  return rows;
}

/** The add-ons in use, by name. */
export function addonsInUse(settings = claudeFile('settings.json') || {}, installed = claudeFile('plugins', 'installed_plugins.json')?.plugins || {}) {
  return ADDONS.filter((a) => (a.name === 'pi' ? piOn() : a.name === 'ccstatusline' ? isCcstatusline(settings.statusLine) : a.name === 'herdr-window' ? ['ready', 'edited', 'old'].includes(herdrAddon().state) : pluginState(a.id, settings, installed).enabled)).map((a) => a.name);
}

// Works by itself inside herdr. What can go wrong: its command line is missing or silent, or Windows does not
// forward herdr's variables to Claude Code in WSL (WSLENV).
async function herdrRows(fine, notes) {
  const rows = [], wsl = isWsl(), hc = hcBin(), says = 'publishes activity, inbox, quotas and who does what';
  const asked = (why, fix) => rows.push(row('herdr', 'herdr', 'herdr', 'needs-you', why, fix));
  if (!inHerdr()) { if (hc) rows.push(row('herdr', 'herdr', 'herdr', 'ready', `works by itself in a herdr pane: ${says}`)); }
  else if (!hc && wsl && herdrPipe()) asked('hc.exe is not on PATH here, so herdr cannot be reached. Set appendWindowsPath = true in /etc/wsl.conf', paste('open the file', 'sudo nano /etc/wsl.conf'));
  else if (!hc) asked('its command line, hc, is not on PATH here, so nothing reaches herdr', paste('look for it', isWin ? 'where.exe hc' : 'command -v hc herdr-core'));
  else {
    const r = await runAsync(process.execPath, [path.join(ROOT, 'scripts', 'herdr-activity.mjs'), 'status', '--json'], { timeout: 12_000 });
    let s = null; try { s = JSON.parse(r.stdout); } catch { /* no answer */ }
    if (s?.answers && !s.terminal) asked('HC_TERMINAL_ID is not set here, so nothing is published', paste('look for it', isWin ? 'set HC_' : 'env | grep HC_'));
    else if (s?.answers) rows.push(row('herdr', 'herdr', 'herdr', 'ready', `${says}; nothing opens by itself here`));
    else asked(`hc does not answer${s?.error ? `: ${s.error}` : ''}`, paste('try it', 'hc connect'));
  }
  if (isWin && inHerdr() && which('wsl')) {
    const missing = wslenvMissing([process.env.WSLENV, winUserEnv('WSLENV')].filter(Boolean).join(':'));
    if (missing.length) rows.push(row('herdr', 'wslenv', 'herdr in WSL', 'needs-you', 'Claude Code in WSL panes cannot tell that it runs inside herdr', press('wslenv', 'forward the variables')));
    else fine.push('herdr\'s variables reach WSL panes');
  }
  if (wsl && !inHerdr() && hc) notes.push('WSL next to a Windows herdr: if this shell runs in a herdr pane, run  /multiclaude:setup apply  in a Claude Code on Windows, restart herdr and open a new pane');
  return rows;
}

// The tab looks every few seconds: a provider that was ready is asked again only after a while.
const READY_MS = 5 * 60_000;
const keptFile = () => path.join(cacheDir(), 'setup-providers.json');
async function providerRows(fine, notes, fresh) {
  const kept = (!fresh && readJson(keptFile())) || {}, next = {};
  const all = await Promise.all(Object.entries({ codex: codexRows, agy: agyRows, vibe: vibeRows }).map(async ([name, ask]) => {
    const k = kept[name];
    if (k && Date.now() - k.at < READY_MS && which(name)) { next[name] = k; return k; }
    const got = { at: Date.now(), fine: [], notes: [] };
    got.rows = await ask(got.fine, got.notes);
    if (got.rows.every((r) => r.state === 'ready')) next[name] = got;
    return got;
  }));
  publish(keptFile(), JSON.stringify(next));
  for (const g of all) { fine.push(...g.fine); notes.push(...g.notes); }
  return all.flatMap((g) => g.rows);
}

/** `full` also starts our own scripts and ccusage once (the text check); without it no network but the CLIs' own. */
export async function setupStatus({ full = false, fresh = full, pluginRoot = ROOT } = {}) {
  const fine = [`node ${process.version}`], notes = [];
  const settings = claudeFile('settings.json') || {}, installed = claudeFile('plugins', 'installed_plugins.json')?.plugins || {};
  const [providers, claude] = await Promise.all([providerRows(fine, notes, fresh), claudeRows(fine, notes, full, pluginRoot)]);
  const rows = [...providers, ...claude, ...addonRows(settings, installed), ...await herdrRows(fine, notes)];
  return { rows, fine, notes, ready: rows.some((r) => r.group === 'providers' && r.state === 'ready') };
}
