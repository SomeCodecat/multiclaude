// The optional parts of multiclaude and whether they are on. Today one lives here: pi (with shadow runs).
//
// The flag <config>/multiclaude/pi.on governs what is SHOWN and OFFERED: without it no text of the plugin
// names pi, also where pi is installed. Calling dispatch.mjs pi or shadow.mjs always works — whoever types
// that has asked for pi. Switching off keeps every record, rule and setting.
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cacheDir, configDir } from './dirs.mjs';
import { readJsonl } from './files.mjs';

const file = (env, name) => path.join(configDir(env), name);
const mark = (p) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, `${new Date().toISOString()}\n`); };
const drop = (p) => { try { unlinkSync(p); } catch { /* not there */ } };

export const piOn = (env = process.env) => existsSync(file(env, 'pi.on'));

// The kept wallet line still says it the old way.
const settled = (env) => { mark(file(env, 'pi.asked')); drop(path.join(cacheDir(env), 'usage.txt')); };

export function setPi(on, env = process.env) {
  if (on) mark(file(env, 'pi.on')); else drop(file(env, 'pi.on'));
  settled(env);   // a choice was made: no later start changes it
}

const USED_DAYS = 90;
// The first start of 3.0: whoever used pi before keeps it. Runs once.
export function migratePi(env = process.env, { shadowsOn = false, now = Date.now() } = {}) {
  if (piOn(env)) return 'kept';
  if (existsSync(file(env, 'pi.asked'))) return 'none';
  const since = now - USED_DAYS * 86400_000;
  const used = shadowsOn || ['pi.json', 'pi-rules.md'].some((f) => existsSync(file(env, f)))
    || readJsonl(path.join(cacheDir(env), 'runs.jsonl'), (r) => r.delegate === 'pi' && Date.parse(r.ts) >= since).length > 0;
  if (used) { setPi(true, env); return 'switched-on'; }
  settled(env);
  return 'none';
}
