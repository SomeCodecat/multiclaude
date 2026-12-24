// The status line in settings.json: our launcher, and ccstatusline with our rows under it. What setup.mjs
// writes and what lib/setup-rows.mjs checks.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from './dirs.mjs';
import { HOME, which } from './mc.mjs';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));   // the plugin
// The plugin's install folder moves with every update (…/cache/multiclaude/
// multiclaude/<version>), so settings.json points at a launcher in our data dir
// instead. The launcher looks up the current install in installed_plugins.json
// and runs its usage-snapshot.mjs --statusline (cache only, never the network).
export const LAUNCHER = path.join(dataDir(), 'statusline.mjs');
const fwd = (p) => p.split(path.sep).join('/');          // the command runs in bash (Git Bash on Windows)
// As Claude Code's own statusLine the launcher draws the session line too (--session);
// under ccstatusline each wallet row is its own custom-command widget (--row N).
const STATUSLINE_CMD = `node "${fwd(LAUNCHER)}" --session`;
export const STATUSLINE_SETTING = { type: 'command', command: STATUSLINE_CMD, padding: 0, refreshInterval: 10 };
export const WIDGET_CMD = `node "${fwd(LAUNCHER)}"`;
export const launcherSource = () => [
  '#!/usr/bin/env node',
  '// multiclaude status line — written by `/multiclaude:setup apply`; re-run it to refresh.',
  '// Finds the current multiclaude install (plugin updates move it) and prints its',
  '// wallet rows: usage-snapshot.mjs --statusline (cached figures, never the network),',
  '// with any arguments passed on (--session for the session line, --row N for one row).',
  "import { readFileSync, existsSync } from 'node:fs';",
  "import path from 'node:path';",
  "import os from 'node:os';",
  "import { pathToFileURL } from 'node:url';",
  `const FALLBACK = ${JSON.stringify(ROOT)};`,
  "const script = (root) => path.join(root, 'scripts', 'usage-snapshot.mjs');",
  'function pluginRoot() {',
  "  const dirs = [process.env.CLAUDE_CONFIG_DIR, path.join(os.homedir(), '.claude')].filter(Boolean);",
  '  for (const dir of dirs) {',
  '    try {',
  "      const j = JSON.parse(readFileSync(path.join(dir, 'plugins', 'installed_plugins.json'), 'utf8'));",
  "      const hits = Object.entries(j.plugins || {}).filter(([k]) => k.startsWith('multiclaude@')).flatMap(([, v]) => v)",
  '        .filter((e) => e?.installPath && existsSync(script(e.installPath)))',
  "        .sort((a, b) => String(b.lastUpdated || '').localeCompare(String(a.lastUpdated || '')));",
  '      if (hits.length) return hits[0].installPath;',
  '    } catch { /* next */ }',
  '  }',
  '  return existsSync(script(FALLBACK)) ? FALLBACK : null;',
  '}',
  'const root = pluginRoot();',
  "if (!root) { console.log('multiclaude status line: plugin not found — /multiclaude:setup'); process.exit(0); }",
  "process.argv = [process.argv[0], script(root), '--statusline', ...process.argv.slice(2)];",
  'await import(pathToFileURL(script(root)).href);',
  '',
].join('\n');
export const isOurStatusLine = (sl) => /multiclaude[\\/]statusline\.mjs|usage-snapshot\.mjs/.test(String(sl?.command || ''));

// ── ccstatusline (optional extra) ───────────────────────
// `apply --ccstatusline` puts ccstatusline (sirmalloc/ccstatusline, MIT) on top — its
// configurable session line (bunx ccstatusline opens the editor) — and our wallet rows
// under it, one custom-command widget per row, from setup/ccstatusline.json. ccstatusline
// keeps its config in ~/.config/ccstatusline/settings.json on every platform.
export const CCS_TEMPLATE = path.join(ROOT, 'setup', 'ccstatusline.json');
export const CCS_CONFIG = path.join(HOME, '.config', 'ccstatusline', 'settings.json');
const CCS_CMD = which('bunx') ? 'bunx -y ccstatusline@latest' : 'npx -y ccstatusline@latest';
export const CCS_SETTING = { type: 'command', command: CCS_CMD, padding: 0, refreshInterval: 10 };
export const isCcstatusline = (sl) => /ccstatusline/.test(String(sl?.command || ''));
const isOurWidget = (w) => w?.type === 'custom-command' && isOurStatusLine({ command: w.commandPath });
// Our widget lines, with the launcher path filled in: the template's `${MULTICLAUDE_STATUSLINE}`.
export function ccsTemplate() {
  const t = JSON.parse(readFileSync(CCS_TEMPLATE, 'utf8').split('${MULTICLAUDE_STATUSLINE}').join(fwd(LAUNCHER)));
  return { all: t, widgetLines: t.lines.filter((l) => l.some(isOurWidget)) };
}
// What the user's ccstatusline config needs: nothing (has our --row widgets), or our widget
// lines added (replacing an older single --statusline widget of ours). null = not parseable.
export function ccsPlan(cfg) {
  if (!cfg || !Array.isArray(cfg.lines)) return null;
  const { widgetLines } = ccsTemplate();
  const ours = cfg.lines.flat().filter(isOurWidget);
  if (ours.length && ours.every((w) => /--row \d/.test(w.commandPath))) return { change: false, cfg };
  const next = structuredClone(cfg);
  // take our old widget out (a line that held nothing else goes with it), drop trailing empty lines
  next.lines = next.lines.map((l) => l.filter((w) => !isOurWidget(w))).filter((l, i) => l.length || !cfg.lines[i].some(isOurWidget));
  while (next.lines.length && next.lines[next.lines.length - 1].length === 0) next.lines.pop();
  next.lines.push(...structuredClone(widgetLines));
  return { change: true, cfg: next, replaced: ours.length > 0 };
}
