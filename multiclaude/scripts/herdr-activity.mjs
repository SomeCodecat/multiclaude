#!/usr/bin/env node
// herdr-activity — hands multiclaude's documents to herdr-core (`hc connect`, JSON-RPC doc.get / doc.set). The
// contract with whatever draws them is docs/herdr.md. The hooks module builds the first two, this script the third.
//
//   herdr-activity.mjs --documents        which ones this chat keeps: `activity inbox status` inside herdr (no
//                                         inbox with MULTICLAUDE_INBOX=0|off), an empty line anywhere else
//   herdr-activity.mjs set                stdin = the activity document (`null` deletes it) → mc-activity-<HC_TERMINAL_ID>
//   herdr-activity.mjs set --doc inbox    the same for mc-inbox-<HC_TERMINAL_ID>, scrubbed of credentials
//   herdr-activity.mjs set --doc status   mc-status, one for the machine: the wallet figures, who does what, the
//                                         add-ons in use, collected here; older figures never replace newer ones
//   herdr-activity.mjs status [--json]    is this herdr, is there an hc, does it answer
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './lib/files.mjs';
import { hcBin, inHerdr, isWsl, runAsync } from './lib/mc.mjs';
import { scrub } from './lib/scrub.mjs';
import { CONTRACTS, pluginInfo } from './lib/version.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const terminal = () => {
  const id = process.env.HC_TERMINAL_ID || '';
  return /^[\w.-]+$/.test(id) ? id : '';
};

// One `hc connect` session: send each request as a JSON-RPC line, read the reply by id.
function hcSession() {
  const bin = hcBin();
  if (!bin) throw new Error('hc (herdr-core) not found on PATH');
  const child = spawn(bin, ['connect'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const waiting = new Map();
  let buf = '', nextId = 1, dead = null;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('{')) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id);
      if (w) { waiting.delete(m.id); w(m); }
    }
  });
  const fail = (why) => { dead = why; for (const w of waiting.values()) w({ error: { message: why } }); waiting.clear(); };
  child.on('error', (e) => fail(e.message));
  child.stdin.on('error', () => { /* it is gone: 'close' says so */ });
  let says = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { says = (says + d).slice(-500); });
  child.on('close', () => fail(dead || says.trim().split('\n').pop() || 'hc connect closed'));
  const call = (method, params) => new Promise((resolve) => {
    if (dead) return resolve({ error: { message: dead } });
    const id = nextId++;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { call, abort: (why) => { fail(why); child.kill('SIGKILL'); }, close: () => { try { child.stdin.end(); } catch { /* gone */ } setTimeout(() => child.kill(), 500).unref(); } };
}

// `next(current)` says what to write over the document as it is now; undefined = leave it.
async function setDoc(name, next) {
  const hc = hcSession();
  const timer = setTimeout(() => hc.abort('hc did not answer in 8 s'), 8000);
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const got = await hc.call('doc.get', { name });
      if (got.error) throw new Error(got.error.message || 'doc.get failed');
      const value = next(got.result?.value ?? null);
      if (value === undefined || (value === null && got.result?.value == null)) return got.result?.version ?? 0;
      const put = await hc.call('doc.set', { name, value, version: got.result?.version ?? 0 });
      if (!put.error) return put.result?.version;
      if (put.error.data?.kind !== 'conflict' && !/version/i.test(put.error.message || '')) throw new Error(put.error.message || 'doc.set failed');
    }
    throw new Error('doc.set kept losing the version race');
  } finally { clearTimeout(timer); hc.close(); }
}

// `at` is when the wallet figures were read, so of two machines behind one herdr-core (Windows and WSL) the
// newer figures win; 0 = no figures yet.
export async function collectStatus({ pluginCheck = pluginInfo } = {}) {
  const json = async (script, ...a) => { try { return JSON.parse((await runAsync(process.execPath, [path.join(HERE, script), ...a, '--json'], { timeout: 30_000 })).stdout); } catch { return null; } };
  const [snap, routing] = await Promise.all([json('usage-snapshot.mjs'), json('routing.mjs')]);
  const { addonsInUse } = await import('./lib/setup-rows.mjs');
  const { ageSec, ...wallets } = snap || {};
  const { delegation, ...table } = routing || {};   // delegation is a project's, not the machine's
  let plugin = null;
  try {
    const info = pluginCheck();
    if (info && typeof info.version === 'string' && info.contracts && Array.isArray(info.can) && info.files?.state) {
      plugin = { version: info.version, contracts: info.contracts, can: info.can, files: info.files.state };
    }
  } catch { plugin = null; }
  return { v: CONTRACTS.status, at: wallets.at || 0, wallets, routing: routing && table, addons: addonsInUse(), plugin };
}
const newer = (doc) => (now) => (now && (now.at > doc.at || JSON.stringify(now) === JSON.stringify(doc)) ? undefined : doc);

const readStdin = () => new Promise((resolve) => {
  let s = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => { s += d; });
  process.stdin.on('end', () => resolve(s));
});

const args = process.argv.slice(2);
const cmd = args[0] || '';
const documents = () => (!inHerdr() || !terminal() ? [] : ['activity', ...(/^(?:0|off|false|no)$/i.test(process.env.MULTICLAUDE_INBOX || '') ? [] : ['inbox']), 'status']);
// Every string of the document, at any depth, scrubbed (a prompt or an answer can quote a key).
const scrubDeep = (v) => (typeof v === 'string' ? scrub(v)
  : Array.isArray(v) ? v.map(scrubDeep)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x)]))
  : v);

if (isMain(import.meta.url)) {
  if (cmd === '--documents') {
    console.log(documents().join(' '));
  } else if (cmd === 'status') {
    const s = { inHerdr: inHerdr(), terminal: terminal() || null, documents: documents(), hc: hcBin(), wsl: isWsl(), answers: false, error: null };
    if (s.hc && s.inHerdr) try { await setDoc('mc-status', () => undefined); s.answers = true; } catch (e) { s.error = e.message; }
    if (args.includes('--json')) console.log(JSON.stringify(s));
    else console.log(`${s.inHerdr ? `inside herdr (${s.terminal || 'no terminal id'})` : 'not inside herdr'} · hc ${!s.hc ? 'missing' : s.answers ? 'answers' : s.inHerdr ? `does not answer: ${s.error}` : 'found'} · publishes ${s.documents.join(', ') || 'nothing'}`);
  } else if (cmd === 'set') {
    const id = terminal();
    if (!id || !inHerdr()) { console.error('herdr-activity: not inside herdr'); process.exit(2); }
    const kind = args.includes('--doc') ? args[args.indexOf('--doc') + 1] : 'activity';
    if (!['activity', 'inbox', 'status'].includes(kind)) { console.error(`herdr-activity: unknown document ${kind} (activity | inbox | status)`); process.exit(2); }
    try {
      if (kind === 'status') console.log(String(await setDoc('mc-status', newer(await collectStatus())) ?? ''));
      else {
        let value;
        try { value = JSON.parse((await readStdin()) || 'null'); } catch { console.error('herdr-activity: stdin is not JSON'); process.exit(2); }
        if (kind === 'inbox') value = scrubDeep(value);
        if (value && typeof value === 'object' && !Array.isArray(value)) value.terminal = id;   // the module does not know its terminal id
        console.log(String(await setDoc(`mc-${kind}-${id}`, () => value) ?? ''));
      }
    } catch (e) { console.error(`herdr-activity: ${e.message}`); process.exit(1); }
  } else {
    console.error('usage: herdr-activity.mjs --documents | status [--json] | set [--doc activity|inbox|status]  (stdin: JSON, not for status)');
    process.exit(2);
  }
}
