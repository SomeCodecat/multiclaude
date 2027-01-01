// File helpers shared by every script: read without throwing, write whole or not at all, append
// with a size limit, and a lock that works between processes on every platform (a directory).
import { appendFileSync, chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const word = new Int32Array(new SharedArrayBuffer(4));   // to wait without a promise
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Is the module with this `import.meta.url` the script that was started? Also when it was started through a symlinked folder. */
export function isMain(url) {
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url)); } catch { return false; }
}
export const mtimeMs = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };
export const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
export function readJson(p, dflt = null) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return dflt; }
}
/** The parsed lines of a .jsonl file; a missing file is empty, a broken line is left out. */
export function readJsonl(p, keep = () => true) {
  const out = [];
  for (const l of (readText(p) || '').split('\n')) {
    if (!l.trim()) continue;
    let r; try { r = JSON.parse(l); } catch { continue; }
    if (r && keep(r)) out.push(r);
  }
  return out;
}

/** Write through a temp file beside the target, so a reader never sees half a file. Follows a
 *  symlinked target. `keepMode`: an existing file keeps its mode, else `mode` is set. Throws. */
export function writeAtomic(p, text, { mode = 0o600, keepMode = false } = {}) {
  let target = p;
  try { target = realpathSync(p); } catch { /* new file */ }
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  if (keepMode) try { mode = statSync(target).mode & 0o777; } catch { /* new file */ }
  const tmp = `${target}.mc-${process.pid}-${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, text, { mode });
    if (process.platform !== 'win32') chmodSync(tmp, mode);   // the umask may have cut it
    replace(tmp, target, text, mode);
  } catch (e) { try { rmSync(tmp, { force: true }); } catch { /* ignore */ } throw e; }
}

// Windows refuses the rename while another process reads the target: tried again for a moment, then
// written in place.
function replace(tmp, target, text, mode) {
  for (let i = 0; ; i++) {
    try { renameSync(tmp, target); return; } catch (e) {
      if (!/^(EPERM|EACCES|EBUSY)$/.test(e.code) || i >= 5) {
        if (process.platform !== 'win32') throw e;
        rmSync(tmp, { force: true });
        writeFileSync(target, text, { mode });
        return;
      }
      Atomics.wait(word, 0, 0, 20);
    }
  }
}
/** writeAtomic() for a cache or a flag: true when it was written, never throws. */
export const publish = (p, text, opts) => { try { writeAtomic(p, text, opts); return true; } catch { return false; } };

/** One line at the end of a log. Over `maxBytes` the newest half of the lines stays. Throws. */
export function appendCapped(p, line, { maxBytes = Infinity, mode = 0o600 } = {}) {
  mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  if ((statSync(p, { throwIfNoEntry: false })?.size ?? 0) > maxBytes) {
    const l = readFileSync(p, 'utf8').split('\n').filter(Boolean);
    writeAtomic(p, l.slice(Math.floor(l.length / 2)).join('\n') + '\n', { mode });
  }
  appendFileSync(p, line.replace(/\n+$/, '') + '\n', { mode });
}

/** A job id as it is used in file names. */
export const safeId = (id) => String(id ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_');

/** Take the lock directory `dir`. Returns the function that gives it back, or null while another
 *  process holds it (after waiting `waitMs`). One older than `staleMs` belongs to a dead process. */
export function dirLock(dir, { staleMs = 60_000, waitMs = 0 } = {}) {
  const until = Date.now() + waitMs;
  let odd = 0;
  for (;;) {
    try { mkdirSync(dir, { mode: 0o700 }); return () => { try { rmdirSync(dir); } catch { /* gone */ } }; }
    catch (e) {
      if (e.code === 'ENOENT') { mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 }); continue; }
      if (e.code !== 'EEXIST') {
        // Windows says EPERM while another process is just deleting the folder. That passes at once; no rights does not.
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || ++odd > 80) throw e;
        Atomics.wait(word, 0, 0, 25);
        continue;
      }
      odd = 0;
    }
    if (Date.now() - (mtimeMs(dir) || Date.now()) > staleMs) {
      // Two processes may find it stale: only the one that takes `<dir>.takeover` removes it.
      const tk = dir + '.takeover';
      try {
        mkdirSync(tk);
        try { if (Date.now() - (mtimeMs(dir) || Date.now()) > staleMs) rmdirSync(dir); } finally { rmdirSync(tk); }
        continue;
      } catch { if (Date.now() - (mtimeMs(tk) || Date.now()) > 5000) try { rmdirSync(tk); } catch { /* gone */ } }
    }
    if (Date.now() >= until) return null;
    Atomics.wait(word, 0, 0, 25);
  }
}

/** Resolves when everything written to stdout is out: a pipe takes 64 KB at a time and process.exit() drops the rest. */
export const flushed = () => new Promise((done) => process.stdout.write('', () => done()));
