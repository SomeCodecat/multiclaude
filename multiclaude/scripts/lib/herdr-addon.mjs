// The Herdr add-on: multiclaude's own chats, jobs and limits inside the Herdr desktop app (addons/herdr/mods).
// Installing copies three mods into Herdr's folder, adds them to a copy of the layout the person looks at, adds
// their keys where the key is free, and shows that layout. What it replaces goes to Herdr's `mod-backups` first.
// `mods/multiclaude/addon.json` records what we wrote, so an update or a removal touches nothing else.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { readJson, writeAtomic } from './files.mjs';
import { HOME, isWin, run, which } from './mc.mjs';
import { hashFile, PLUGIN_ROOT, readVersion } from './version.mjs';

const SOURCE = path.join(PLUGIN_ROOT, 'addons', 'herdr', 'mods');
export const MODS = ['multiclaude', 'mc-projects', 'mc-summary'];
export const LAYOUT = 'multiclaude';
export const KEYS = {
  'ctrl-shift-m': 'mod.open:multiclaude',
  'ctrl-shift-d': 'layout.toggle:multiclaude',
  'ctrl-shift-g': 'mod.open:mc-projects',
  'ctrl-alt-shift-left': 'multiclaude.back',
  'ctrl-alt-shift-right': 'multiclaude.forward',
};
const block = (id, role, size = {}) => ({ id, type: 'block', content: { mod: 'multiclaude', props: { role } }, ...size });
const COLUMN = {
  id: 'multiclaude', type: 'column', size: { px: 300 }, min: 44, max: 520, background: 'chrome',
  children: [block('delegates', 'delegates', { min: 90 }), block('wallets', 'wallets', { size: { px: 198 } })],
};

/** Where the Herdr app lives here: { home, bin }, or null when it was never started on this machine. */
export function herdrApp(env = process.env) {
  const home = env.HERDR_APP_HOME || path.join(HOME, '.config', 'herdr-app');
  if (!existsSync(path.join(home, 'layouts'))) return null;
  const places = [which('herdr-app'), isWin && env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'herdr-app', 'herdr-app.exe'),
    process.platform === 'darwin' && '/Applications/Herdr.app/Contents/MacOS/herdr-app'];
  return { home, bin: places.find((p) => p && existsSync(p)) ?? null };
}

const under = (app, ...p) => path.join(app.home, ...p);
const recordOf = (app) => readJson(under(app, 'mods', 'multiclaude', 'addon.json'));
const hash = (f) => { try { return hashFile(f); } catch { return null; } };

/** What we ship: "multiclaude/main.js" → its hash. */
export function shipped(source = SOURCE) {
  const out = {}, walk = (rel) => {
    for (const e of readdirSync(path.join(source, rel), { withFileTypes: true })) {
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(next); else out[next] = hash(path.join(source, next));
    }
  };
  for (const m of MODS) walk(m);
  return out;
}

/**
 * How the add-on stands: `none` (no Herdr app here) · `off` · `own` (a multiclaude mod that did not come from here) ·
 * `old` (another version, or a file is gone) · `edited` (ours, changed by the person) · `ready`.
 */
export function herdrAddon(app = herdrApp()) {
  if (!app) return { state: 'none' };
  if (!existsSync(under(app, 'mods', 'multiclaude', 'main.js'))) return { state: 'off', app };
  const rec = recordOf(app);
  if (!rec?.files) return { state: 'own', app };
  const want = shipped(), now = (rel) => hash(under(app, 'mods', rel));
  const old = Object.keys({ ...want, ...rec.files }).some((rel) => want[rel] !== rec.files[rel]) || Object.keys(want).some((rel) => now(rel) === null);
  const edited = Object.keys(rec.files).filter((rel) => now(rel) !== null && now(rel) !== rec.files[rel]);
  return { state: old ? 'old' : edited.length ? 'edited' : 'ready', app, version: rec.version ?? null, edited };
}

const hasBlocks = (n) => n?.content?.mod === 'multiclaude' || (n?.children ?? []).some(hasBlocks);
/** The layout with our chats in the place of Herdr's agents and our column beside the panes; null when it has no place for them. */
export function withBlocks(layout) {
  if (hasBlocks(layout)) return layout;
  const tree = structuredClone(layout);
  let agents = null, body = null;
  const walk = (n, up) => {
    const c = n.content ?? {};
    if (!agents && (n.id === 'agents' || c.mod === 'agents' || (c.mod === 'sheet-side' && c.props?.part === 'agents'))) agents = n;
    // The widest row that holds the panes and not the left sidebar: any row on the way there but the window itself.
    if (!body && c.tab) body = up.slice(1).find((x) => x.type === 'row') ?? null;
    for (const child of n.children ?? []) walk(child, [...up, n]);
  };
  walk(tree, []);
  if (!agents || !body) return null;
  agents.id = 'chats';
  agents.content = { mod: 'multiclaude', props: { role: 'chats' } };
  const column = structuredClone(COLUMN), margin = body.children.findIndex((n) => /margin/.test(n.id ?? '') && body.children.indexOf(n) > 0);
  // A layout with space around its boxes gets a box; one without gets a plain column, like the sidebar on the other side.
  if (body.padding || body.gap) Object.assign(column, { border: { width: 1, color: 'border' }, radius: 10 });
  body.children.splice(margin < 0 ? body.children.length : margin, 0, column);
  delete tree.preview;
  return tree;
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
const json = (v) => JSON.stringify(v, null, 2) + '\n';
const put = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeAtomic(file, text, { mode: 0o644 }); };
const layoutFile = (app, name) => under(app, 'layouts', `${name}.json`);

function show(app, name) {
  const ask = () => app.bin && run(app.bin, ['do', 'layout.switch', '--name', name], { timeout: 10_000 }).ok;
  if (ask()) return 'shown';
  // Not running: it reads this when it starts. While it runs, the file is its own.
  if (app.bin && run(app.bin, ['status'], { timeout: 10_000 }).ok) return 'ask';
  const shared = readJson(under(app, 'shared.json')) ?? {};
  put(under(app, 'shared.json'), json({ ...shared, layout: name }));
  return 'next start';
}

/** Installs or renews it → the lines to print; throws with a reason a person can act on. */
export function addHerdr(app = herdrApp()) {
  if (!app) throw new Error('Couldn’t find the Herdr app. Install it, open it once, then try again. With WSL, run this in Claude Code on Windows');
  const say = [], before = herdrAddon(app), rec = recordOf(app) ?? {}, want = shipped(), backup = under(app, 'mod-backups', `multiclaude-${stamp()}`);
  const keep = (from, to) => { cpSync(from, path.join(backup, to), { recursive: true }); return true; };
  let kept = false, fresh = 0;
  for (const m of MODS) {
    const dir = under(app, 'mods', m), ours = Object.keys(want).filter((rel) => rel.startsWith(`${m}/`));
    if (existsSync(dir) && ours.some((rel) => hash(under(app, 'mods', rel)) !== want[rel])) kept = keep(dir, m);
    // main.js last: Herdr loads the mod again with every file it sees change.
    for (const rel of ours.sort((a, b) => a.endsWith('/main.js') - b.endsWith('/main.js'))) {
      if (hash(under(app, 'mods', rel)) === want[rel]) continue;
      mkdirSync(path.dirname(under(app, 'mods', rel)), { recursive: true });
      cpSync(path.join(SOURCE, rel), under(app, 'mods', rel));
      fresh++;
    }
  }
  for (const rel of Object.keys(rec.files ?? {})) if (!(rel in want)) rmSync(under(app, 'mods', rel), { force: true });
  say.push(fresh ? `${before.state === 'off' ? '+ Added' : '~ Updated'} the window, the chat list, and the right column (${MODS.join(', ')})` : '· The window, the chat list, and the right column are up to date');

  // The layout: one that has our blocks stays as it is, else a copy of the one that is shown, else of Herdr's own.
  const shown = readJson(under(app, 'shared.json'))?.layout ?? 'main', from = rec.from ?? shown;
  let name = [shown, LAYOUT].find((n) => hasBlocks(readJson(layoutFile(app, n)))), layoutHash = rec.layout ?? null;
  if (!name) {
    const base = [shown, 'main'].find((n) => withBlocks(readJson(layoutFile(app, n)) ?? {}));
    if (!base) throw new Error('The window is installed, but none of your layouts has room for the chats and the right column. Add the blocks "chats", "delegates", and "wallets" of the mod "multiclaude" to a layout');
    if (existsSync(layoutFile(app, LAYOUT))) kept = keep(layoutFile(app, LAYOUT), `${LAYOUT}.layout.json`);
    name = LAYOUT;
    put(layoutFile(app, name), json(withBlocks(readJson(layoutFile(app, base)))));
    layoutHash = hash(layoutFile(app, name));
    say.push(`+ Added the layout "${name}", a copy of "${base}" with multiclaude in it`);
  } else say.push(`· Your layout "${name}" already has multiclaude and stays as it is`);

  const keysFile = under(app, 'keys.json'), keys = readJson(keysFile), added = { ...rec.keys };
  if (keys?.global) {
    const next = { ...keys.global }, taken = [];
    for (const [key, action] of Object.entries(KEYS)) {
      if (next[key] === undefined) next[key] = added[key] = action;
      else if (next[key] !== action) taken.push(key);
    }
    if (JSON.stringify(next) !== JSON.stringify(keys.global)) { put(keysFile, json({ ...keys, global: next })); say.push('+ Added keys: Ctrl+Shift+M opens the window, Ctrl+Shift+D hides or shows the right column'); }
    if (taken.length) say.push(`· ${taken.join(', ')} already ${taken.length === 1 ? 'does' : 'do'} something else and ${taken.length === 1 ? 'stays' : 'stay'} yours`);
  }
  put(under(app, 'mods', 'multiclaude', 'addon.json'), json({ version: readVersion(), from, layout: layoutHash, keys: added, files: want }));

  const how = show(app, name);
  say.push(how === 'shown' ? '✓ Herdr shows it now' : how === 'ask' ? `· In Herdr, press Ctrl+Shift+L and choose the layout "${name}"` : '✓ Herdr shows it the next time it starts');
  if (kept) say.push(`· Your previous version is in ${backup}`);
  if (app.bin) for (const m of MODS) { const r = run(app.bin, ['check', under(app, 'mods', m)], { timeout: 20_000 }); if (!r.ok) say.push(`✗ Herdr has trouble with ${m}: ${(r.stdout + r.stderr).trim().split('\n').pop()}`); }
  return say;
}

/** Takes it out again; the mods stay in Herdr's `mod-backups`. */
export function removeHerdr(app = herdrApp()) {
  const { state } = herdrAddon(app);
  if (state === 'none' || state === 'off') return ['· The Herdr window isn’t installed, so there’s nothing to remove'];
  if (state === 'own') throw new Error('This multiclaude mod didn’t come from the add-on, so it stays. To remove it, delete its folder in Herdr’s mods folder');
  const rec = recordOf(app), backup = under(app, 'mod-backups', `multiclaude-${stamp()}`), say = [];
  const back = existsSync(layoutFile(app, rec.from ?? 'main')) && !hasBlocks(readJson(layoutFile(app, rec.from ?? 'main'))) ? rec.from ?? 'main' : 'main';
  show(app, back);
  const mine = layoutFile(app, LAYOUT);
  if (rec.layout && existsSync(mine)) {
    if (hash(mine) !== rec.layout) cpSync(mine, path.join(backup, `${LAYOUT}.layout.json`), { recursive: true });
    rmSync(mine, { force: true });
  }
  const keys = readJson(under(app, 'keys.json'));
  if (keys?.global) {
    const left = Object.fromEntries(Object.entries(keys.global).filter(([k, v]) => !(rec.keys?.[k] === v)));
    if (Object.keys(left).length !== Object.keys(keys.global).length) put(under(app, 'keys.json'), json({ ...keys, global: left }));
  }
  for (const m of MODS) { cpSync(under(app, 'mods', m), path.join(backup, m), { recursive: true }); rmSync(under(app, 'mods', m), { recursive: true, force: true }); }
  say.push(`- Removed the Herdr window. Your layout is "${back}" again`, `· A copy is in ${backup}`);
  return say;
}
