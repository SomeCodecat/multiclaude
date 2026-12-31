// Plugin version, contract versions, UI-callable capabilities, and file integrity check.
// Pure Node, no network, no child process — runs in a few milliseconds.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeAtomic } from './files.mjs';

export const PLUGIN_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
export const MANIFEST_FILE = 'checksums.json';

// Document / file schema versions a reader (such as the herdr mod) may rely on.
export const CONTRACTS = Object.freeze({
  activity: 1,   // mc-activity-<terminal> (hooks/herdr.ts)
  inbox: 1,      // mc-inbox-<terminal> (hooks/herdr.ts)
  status: 1,     // mc-status (scripts/herdr-activity.mjs)
  jobs: 1,       // <cache>/multiclaude/jobs/<id>.json (scripts/dispatch.mjs)
  transcripts: 1, // <cache>/multiclaude/transcripts/<id>.jsonl (scripts/lib/transcript.mjs)
});

// Fixed list of abilities a UI may call, one word per ability.
// Every word names a real script command/flag (verified by tests/version.test.mjs).
export const CAN = Object.freeze([
  'accounts',      // scripts/accounts.mjs list --json
  'addons',        // scripts/setup.mjs addons [add|remove <name>]
  'cancel',        // scripts/dispatch.mjs --cancel <job>
  'delegation',    // scripts/routing.mjs delegation [status|on|off] --json
  'delete',        // scripts/dispatch.mjs --delete <job>|finished [--transcripts] --json
  'extend',        // scripts/dispatch.mjs --extend <job> <seconds>
  'failures',      // scripts/failures.mjs --json
  'grade',         // scripts/scorecard.mjs grade <job> <pass|rework|fail>
  'herdr',         // scripts/herdr-activity.mjs status --json
  'price',         // scripts/price.mjs --usage <json>
  'routing',       // scripts/routing.mjs --json
  'scorecard',     // scripts/scorecard.mjs --json
  'setup-fix',     // scripts/setup.mjs fix <id>
  'setup-status',  // scripts/setup.mjs status --json
  'take-drop',     // scripts/dispatch.mjs --take|--drop <job>
  'usage',         // scripts/tracker.mjs --json
  'version',       // scripts/version.mjs --json
  'wallets',       // scripts/usage-snapshot.mjs --json --force
  'watch',         // scripts/watch.mjs <job> | <transcript of a Claude helper>
  'work',          // scripts/dispatch.mjs <delegate> --work <kind>
]);

// Runtime directories and files hashed into checksums.json (never tests/, never checksums.json itself).
export const RUNTIME_DIRS = Object.freeze(['addons', 'agents', 'data', 'hooks', 'scripts', 'setup', 'skills', 'types']);
export const RUNTIME_FILES = Object.freeze(['.claude-plugin/plugin.json']);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** SHA-256 hex digest of a file; text files normalize CRLF to LF so Windows git checkouts match. */
export function hashFile(filePath) {
  const buf = readFileSync(filePath);
  const data = buf.includes(0) ? buf : Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  return createHash('sha256').update(data).digest('hex');
}

/** True when `root` lies inside a git checkout (`.git` dir or worktree file in `root` or any parent). */
export function inGitCheckout(root = PLUGIN_ROOT) {
  let dir = path.resolve(root);
  for (;;) {
    if (existsSync(path.join(dir, '.git'))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

export function readVersion(root = PLUGIN_ROOT) {
  const pkg = readJson(path.join(root, '.claude-plugin', 'plugin.json'));
  return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null;
}

function walkFiles(base, rel, out) {
  let entries;
  try { entries = readdirSync(path.join(base, ...rel), { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.endsWith('.tmp')) continue;
    const next = [...rel, e.name];
    if (e.isDirectory()) walkFiles(base, next, out);
    else if (e.isFile()) out.push(next.join('/'));
  }
}

/** Sorted map of runtime relative path (using `/`) → sha256 hex digest. */
export function collectManifestFiles(root = PLUGIN_ROOT) {
  const rels = [];
  for (const f of RUNTIME_FILES) if (existsSync(path.join(root, ...f.split('/')))) rels.push(f);
  for (const d of RUNTIME_DIRS) walkFiles(root, [d], rels);
  rels.sort(cmp);
  const files = {};
  for (const rel of rels) files[rel] = hashFile(path.join(root, ...rel.split('/')));
  return files;
}

/** Write `<root>/checksums.json` for the current plugin version and runtime files. */
export function writeManifest(root = PLUGIN_ROOT) {
  const version = readVersion(root);
  if (!version) throw new Error('plugin.json has no version');
  const files = collectManifestFiles(root);
  const target = path.join(root, MANIFEST_FILE);
  writeAtomic(target, JSON.stringify({ version, files }, null, 2) + '\n', { mode: 0o644 });
  return { version, files, count: Object.keys(files).length, path: target };
}

/** Verify installed runtime files against `<root>/checksums.json`. */
export function checkFiles(root = PLUGIN_ROOT, version = readVersion(root)) {
  if (inGitCheckout(root)) return { state: 'development', changed: [], missing: [] };
  const manifest = readJson(path.join(root, MANIFEST_FILE));
  if (!manifest || typeof manifest !== 'object' || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files) || !version || manifest.version !== version) {
    return { state: 'unknown', changed: [], missing: [] };
  }
  const changed = [], missing = [];
  for (const [rel, expected] of Object.entries(manifest.files).sort(([a], [b]) => cmp(a, b))) {
    const full = path.join(root, ...rel.split('/'));
    try {
      if (hashFile(full) !== expected) changed.push(rel);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') missing.push(rel);
      else changed.push(rel);
    }
  }
  const state = missing.length ? 'missing' : changed.length ? 'changed' : 'ok';
  return { state, changed, missing };
}

/** Full version + contracts + capabilities + file integrity document (`v: 1`). */
export function pluginInfo(root = PLUGIN_ROOT) {
  const version = readVersion(root);
  return {
    v: 1,
    version,
    contracts: { ...CONTRACTS },
    can: [...CAN],
    files: checkFiles(root, version),
  };
}

/** Short plain-text view of `pluginInfo()`. */
export function formatVersion(info) {
  const lines = [
    `multiclaude ${info.version || 'unknown'} · files: ${info.files.state}`,
    `contracts: ${Object.entries(info.contracts).map(([k, v]) => `${k}=${v}`).join(' ')}`,
    `can: ${info.can.join(', ')}`,
  ];
  if (info.files.missing.length) lines.push(`missing: ${info.files.missing.join(', ')}`);
  if (info.files.changed.length) lines.push(`changed: ${info.files.changed.join(', ')}`);
  return lines.join('\n');
}
