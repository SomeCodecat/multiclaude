// node --test tests/helpers.test.mjs — the helpers every script shares (lib/files, dirs, format).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appendCapped, dirLock, readJson, readJsonl, writeAtomic } from '../scripts/lib/files.mjs';
import { cacheDir, configDir, dataDir } from '../scripts/lib/dirs.mjs';
import { clip, duration, median, pad, parsePeriod, percent, tokens, usd } from '../scripts/lib/format.mjs';

const unix = process.platform !== 'win32';
const tmp = (t) => { const d = mkdtempSync(path.join(os.tmpdir(), 'mc-help-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('numbers read the same everywhere', () => {
  assert.deepEqual([0, 0.0042, 0.42, 125.4, null].map((n) => usd(n)), ['$0.00', '$0.0042', '$0.42', '$125', '–']);
  assert.equal(usd(0.42, { approx: true }), '≈$0.42');
  assert.deepEqual([950, 1234, 3_400_000, 1.2e9, undefined].map(tokens), ['950', '1.2k', '3.4M', '1.20B', '–']);
  assert.deepEqual([0, 9.5, 9, 9.97, 63.4, 100, null].map(percent), ['0%', '9.5%', '9%', '10%', '63%', '100%', '–']);
  assert.deepEqual([45, 720, 7500, 273_600, -3].map(duration), ['45s', '12m', '2h05m', '3d04h', '0s']);
  assert.deepEqual([median([3, 1, 2]), median([1, 2, 3, 4]), median([])], [2, 2.5, null]);
  assert.deepEqual([pad('ab', 4), pad('abcdef', 4), clip('a  b\nc', 9)], ['ab  ', 'abc…', 'a b c']);
});

test('one period syntax', () => {
  const now = new Date(2026, 0, 14, 12).getTime(), H = 3600_000;
  assert.deepEqual(['24h', '7d', undefined, '3H'].map((p) => parsePeriod(p, now).ms), [24 * H, 168 * H, 168 * H, 3 * H]);
  assert.equal(parsePeriod('all', now).sinceMs, 0);
  assert.equal(parsePeriod('today', now).sinceMs, new Date(2026, 0, 14).getTime());
  for (const bad of ['x', '0d', '7', '7w', '-3d', '']) assert.equal(parsePeriod(bad, now), null, bad);
});

test('readJsonl leaves broken lines out; missing files are empty', (t) => {
  const f = path.join(tmp(t), 'a.jsonl');
  assert.deepEqual([readJsonl(f), readJson(f, 5)], [[], 5]);
  writeFileSync(f, '{"a":1}\n{"a":\nnull\n{"a":2}\n');
  assert.deepEqual(readJsonl(f).map((r) => r.a), [1, 2]);
  assert.deepEqual(readJsonl(f, (r) => r.a > 1).map((r) => r.a), [2]);
});

test('writeAtomic leaves no temp file, keeps a symlink and, when asked, the mode', { skip: !unix }, (t) => {
  const d = tmp(t), real = path.join(d, 'real'), link = path.join(d, 'link');
  writeFileSync(real, 'old', { mode: 0o644 }); symlinkSync(real, link);
  writeAtomic(link, 'new', { keepMode: true });
  assert.equal(readFileSync(real, 'utf8'), 'new');
  assert.ok(lstatSync(link).isSymbolicLink());
  assert.equal(statSync(real).mode & 0o777, 0o644);
  writeAtomic(real, 'secret');
  assert.equal(statSync(real).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(d).sort(), ['link', 'real']);
});

test('appendCapped keeps whole lines, the newest half', (t) => {
  const f = path.join(tmp(t), 'deep', 'log');
  for (let i = 0; i < 10; i++) appendCapped(f, `line ${i}`, { maxBytes: 60 });
  const l = readFileSync(f, 'utf8').trim().split('\n');
  assert.equal(l.at(-1), 'line 9');
  assert.ok(l.length < 10 && l.every((x) => /^line \d$/.test(x)), l.join('|'));
});

test('dirLock: processes that take and give back the same lock all day never crash (EPERM on Windows)', async (t) => {
  const d = path.join(mkdtempSync(path.join(os.tmpdir(), 'mc-lock-')), 'x.lock'), lib = new URL('../scripts/lib/files.mjs', import.meta.url).href;
  t.after(() => rmSync(path.dirname(d), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const js = `const { dirLock } = await import(${JSON.stringify(lib)}); for (let i = 0; i < 700; i++) dirLock(${JSON.stringify(d)}, { waitMs: 20_000 })();`;
  const codes = await Promise.all([1, 2, 3, 4].map(() => new Promise((r) => spawn(process.execPath, ['--input-type=module', '-e', js], { stdio: 'ignore' }).on('close', r))));
  assert.deepEqual(codes, [0, 0, 0, 0]);
});

test('dirLock: held means null, given back means free, a dead one is taken over', (t) => {
  const d = path.join(tmp(t), 'x', 'my.lock');
  const free = dirLock(d);
  assert.equal(typeof free, 'function');
  assert.equal(dirLock(d), null);
  const t0 = Date.now(); assert.equal(dirLock(d, { waitMs: 120 }), null); assert.ok(Date.now() - t0 >= 110);
  free();
  dirLock(d)();
  mkdirSync(d); utimesSync(d, 1, 1);
  assert.equal(typeof dirLock(d, { staleMs: 1000 }), 'function');
});

test('folders follow the XDG variables', { skip: !unix }, () => {
  const env = { HOME: '/h' };
  assert.deepEqual([cacheDir(env), configDir(env), dataDir(env)], ['/h/.cache/multiclaude', '/h/.config/multiclaude', '/h/.local/share/multiclaude']);
  assert.equal(configDir({ HOME: '/h', XDG_CONFIG_HOME: '/c' }), '/c/multiclaude');
});

test('every report takes every period', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-period-'));
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, XDG_CACHE_HOME: path.join(dir, 'c'), XDG_DATA_HOME: path.join(dir, 'd'), XDG_CONFIG_HOME: path.join(dir, 'f'), APPDATA: path.join(dir, 'a'), CODEX_HOME: path.join(dir, 'codex'), CLAUDE_CONFIG_DIR: '', MULTICLAUDE_PRICES: 'off', MULTICLAUDE_SHADOW_DIR: '', MULTICLAUDE_ACCOUNTS_DIR: '' };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
  try {
    for (const s of ['failures', 'scorecard', 'shadow', 'tracker']) for (const p of ['today', '24h', '7d', '30d', '3d', 'all']) {
      const r = spawnSync(process.execPath, [path.join(root, `${s}.mjs`), p, '--json'], { env, encoding: 'utf8' });
      assert.equal(r.status, 0, `${s} ${p}: ${r.stderr}`);
      JSON.parse(r.stdout);
    }
    for (const s of ['failures', 'scorecard', 'shadow', 'tracker'])
      assert.equal(spawnSync(process.execPath, [path.join(root, `${s}.mjs`), '7x'], { env, encoding: 'utf8' }).status, 2, s);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a large failure log arrives whole over a pipe', (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mc-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'multiclaude'), { recursive: true });
  const row = JSON.stringify({ ts: new Date().toISOString(), delegate: 'codex', model: 'm', status: 'TIMEOUT', label: 'x'.repeat(400), prompt: 'p'.repeat(2000), answerTail: 'a'.repeat(800) });
  writeFileSync(path.join(dir, 'multiclaude', 'failures.jsonl'), Array(400).fill(row).join('\n') + '\n');
  const env = { ...process.env, XDG_CACHE_HOME: dir, LOCALAPPDATA: dir };
  const r = spawnSync('sh', ['-c', `"${process.execPath}" "${fileURLToPath(new URL('../scripts/failures.mjs', import.meta.url))}" all --json | { sleep 0.3; cat; }`], { env, encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(JSON.parse(r.stdout).length, 400);
});

test('a script started through a linked folder still runs, and an imported one does not', (t) => {
  const link = path.join(tmp(t), 'link'), scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts');
  symlinkSync(scripts, link, 'junction');
  t.after(() => rmSync(link, { force: true }));   // the link alone, before its folder goes
  const run = (...a) => spawnSync(process.execPath, a, { encoding: 'utf8', env: { ...process.env, MULTICLAUDE_HERDR: '1', HC_TERMINAL_ID: 't1' } }).stdout.trim();
  assert.equal(run(path.join(link, 'herdr-activity.mjs'), '--documents'), run(path.join(scripts, 'herdr-activity.mjs'), '--documents'));
  assert.match(run(path.join(link, 'herdr-activity.mjs'), '--documents'), /activity/);
  assert.notEqual(run(path.join(link, 'scorecard.mjs'), '--json'), '');
  assert.equal(run('--input-type=module', '-e', `await import(${JSON.stringify(new URL('../scripts/scorecard.mjs', import.meta.url).href)})`), '');
});
