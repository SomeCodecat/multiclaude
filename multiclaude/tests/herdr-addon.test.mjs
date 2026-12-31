// node --test tests/herdr-addon.test.mjs — putting the add-on into a Herdr app folder and taking it out again.
// Always a made-up folder and no app program: nothing here may reach the Herdr of the person who runs the tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addHerdr, herdrAddon, herdrApp, KEYS, MODS, removeHerdr, shipped, withBlocks } from '../scripts/lib/herdr-addon.mjs';

const block = (id, content) => ({ id, type: 'block', content });
/** Herdr's own layout, as small as it can be: sidebar beside a work column whose middle row holds the panes. */
const main = () => ({ preview: { any: 1 }, id: 'root', type: 'row', children: [
  { id: 'sidebar', type: 'column', children: [block('spaces', { mod: 'sheet-side', props: { part: 'spaces' } }), block('agents', { mod: 'sheet-side', props: { part: 'agents' } })] },
  { id: 'work', type: 'column', children: [block('tabs', { mod: 'sheet-tabs' }), { id: 'work-body', type: 'row', children: [
    block('sheet-left-margin', { mod: 'x' }), { id: 'sheet', type: 'row', children: [block('main', { tab: true })] }, block('sheet-right-margin', { mod: 'x' })] }] }] });
function home(t, { layout = main(), shown, keys = { 'ctrl-n': 'space.new' } } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-herdr-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const put = (f, v) => { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v)); };
  const read = (f) => JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
  put('layouts/main.json', layout); put('keys.json', { global: keys, terminal: {} }); put('shared.json', shown ? { layout: shown, other: 1 } : { other: 1 });
  return { dir, put, read, app: { home: dir, bin: null }, has: (f) => existsSync(path.join(dir, f)) };
}
const find = (n, id) => (n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean));

test('no Herdr app: no add-on, and a reason instead of a crash', () => {
  assert.equal(herdrApp({ HERDR_APP_HOME: path.join(os.tmpdir(), 'mc-nothing-here') }), null);
  assert.equal(herdrAddon(null).state, 'none');
  assert.throws(() => addHerdr(null), /Couldn’t find the Herdr app/);
});

test('add: mods, layout and keys are there; add again changes nothing; remove leaves what was there before', (t) => {
  const h = home(t), before = { keys: h.read('keys.json'), main: h.read('layouts/main.json') };
  assert.equal(herdrAddon(h.app).state, 'off');
  assert.match(addHerdr(h.app).join('\n'), /next time it starts/);
  assert.equal(herdrAddon(h.app).state, 'ready');
  for (const m of MODS) assert.ok(h.has(`mods/${m}/main.js`), m);
  assert.ok(!h.has('mod-backups'), 'nothing was replaced, so there is nothing to keep');
  const own = h.read('layouts/multiclaude.json');
  assert.equal(find(own, 'agents'), undefined);
  assert.equal(find(own, 'chats').content.mod, 'multiclaude');
  assert.deepEqual(find(own, 'work-body').children.map((n) => n.id), ['sheet-left-margin', 'sheet', 'multiclaude', 'sheet-right-margin']);
  assert.equal(own.preview, undefined);
  assert.deepEqual(h.read('layouts/main.json'), before.main, "Herdr's own layout is not touched");
  assert.deepEqual(h.read('shared.json'), { layout: 'multiclaude', other: 1 });
  assert.deepEqual(h.read('keys.json').global, { 'ctrl-n': 'space.new', ...KEYS });
  assert.match(addHerdr(h.app)[0], /up to date/);
  assert.deepEqual(h.read('layouts/multiclaude.json'), own);
  assert.match(removeHerdr(h.app)[0], /Removed the Herdr window\. Your layout is "main" again/);
  assert.equal(herdrAddon(h.app).state, 'off');
  assert.deepEqual(h.read('keys.json'), before.keys);
  assert.ok(!h.has('layouts/multiclaude.json'));
  assert.equal(h.read('shared.json').layout, 'main');
  assert.deepEqual(readdirSync(path.join(h.dir, 'mods')), []);
  assert.match(removeHerdr(h.app)[0], /nothing to remove/);
});

test("a person's own things win: a taken key, a layout with our blocks in it, a changed file", (t) => {
  const mine = withBlocks(main()); mine.mine = true;
  const h = home(t, { shown: 'my-own', keys: { 'ctrl-shift-m': 'mod.open:music' } });
  h.put('layouts/my-own.json', mine);
  const say = addHerdr(h.app).join('\n');
  assert.match(say, /Your layout "my-own" .* stays as it is/);
  assert.match(say, /ctrl-shift-m already does something else/);
  assert.equal(h.read('keys.json').global['ctrl-shift-m'], 'mod.open:music');
  assert.deepEqual(h.read('layouts/my-own.json'), mine);
  assert.ok(!h.has('layouts/multiclaude.json'));
  h.put('mods/multiclaude/words.js', '// changed by hand');
  assert.equal(herdrAddon(h.app).state, 'edited');
  addHerdr(h.app);
  assert.equal(herdrAddon(h.app).state, 'ready');
  const [kept] = readdirSync(path.join(h.dir, 'mod-backups'));
  assert.equal(readFileSync(path.join(h.dir, 'mod-backups', kept, 'multiclaude', 'words.js'), 'utf8'), '// changed by hand');
  removeHerdr(h.app);
  assert.equal(h.read('keys.json').global['ctrl-shift-m'], 'mod.open:music');
  assert.deepEqual(h.read('layouts/my-own.json'), mine);
});

test('a multiclaude mod that did not come from here: replaced on add with a copy kept, never removed', (t) => {
  const h = home(t);
  h.put('mods/multiclaude/main.js', '// my own');
  assert.equal(herdrAddon(h.app).state, 'own');
  assert.throws(() => removeHerdr(h.app), /didn’t come from the add-on/);
  assert.match(addHerdr(h.app).join('\n'), /Your previous version is in/);
  const [kept] = readdirSync(path.join(h.dir, 'mod-backups'));
  assert.equal(readFileSync(path.join(h.dir, 'mod-backups', kept, 'multiclaude', 'main.js'), 'utf8'), '// my own');
});

test('an older add-on is renewed, and a file we no longer ship goes', (t) => {
  const h = home(t); addHerdr(h.app);
  const rec = h.read('mods/multiclaude/addon.json');
  h.put('mods/multiclaude/gone.js', 'old'); rec.version = '3.0.9'; rec.files['multiclaude/gone.js'] = 'x'; h.put('mods/multiclaude/addon.json', rec);
  assert.deepEqual([herdrAddon(h.app).state, herdrAddon(h.app).version], ['old', '3.0.9']);
  addHerdr(h.app);
  assert.equal(herdrAddon(h.app).state, 'ready');
  assert.ok(!h.has('mods/multiclaude/gone.js'));
});

test('a layout without a place for the blocks says what to do; the mods are in place', (t) => {
  const h = home(t, { layout: { id: 'root', type: 'row', children: [block('main', { tab: true })] } });
  assert.throws(() => addHerdr(h.app), /none of your layouts has room/);
  assert.ok(h.has('mods/multiclaude/main.js'));
});

test('what is shipped carries no private name and no mascot art', () => {
  const files = Object.keys(shipped());
  assert.ok(files.includes('multiclaude/logos/NOTICE.txt'));
  assert.deepEqual(files.filter((f) => /\.(gif|png)$|test|samples/.test(f)), []);
  assert.deepEqual(MODS.filter((m) => !files.includes(`${m}/mod.json`)), []);
});
