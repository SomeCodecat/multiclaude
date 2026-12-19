// Mistral Vibe: the catalog and its GrowthBook filter are separate caches keyed by
// the same principal. Never merge accounts, or ask Node to handle Vibe's login.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { HOME, isWin, which } from './mc.mjs';
import { EFFORT_ORDER } from './models.mjs';

const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const level = (s) => s === 'none' ? 'off' : s;   // catalog wire value → --thinking
const order = ['off', 'minimal', ...EFFORT_ORDER];
export function findVibeModel(rows, id) {
  if (!id) return null;
  const aliases = rows.filter((m) => Array.isArray(m.aliases) && m.aliases.includes(id));
  return rows.find((m) => m.id === id) || (aliases.length === 1 ? aliases[0] : null)
    || rows.find((m) => m.tier === id) || null;
}
export function vibeCatalog(home = process.env.VIBE_HOME || path.join(HOME, '.vibe')) {
  const entries = Object.entries(read(path.join(home, 'model_catalog_cache.json')) || {})
    .filter(([, v]) => Array.isArray(v?.payload?.models))
    .sort((a, b) => b[1].stored_at_timestamp - a[1].stored_at_timestamp);
  if (!entries.length) return { models: [] };
  const [key, { payload }] = entries[0];
  const feature = read(path.join(home, 'experiment_eval_cache.json'))?.[key]?.payload?.features?.vibe_cli_model_catalog_filter;
  // core/config/_catalog_filter.py. Only an unconditional variant is knowable
  // offline. Otherwise let the CLI correct a stale / hidden id with "Available: …".
  const filter = (!feature?.rules?.length && feature?.defaultValue) || {};
  // Skip models locked behind a higher plan (Vibe can list them for upgrade).
  const rows = payload.models.filter((m) => typeof m?.id === 'string' && m.id && m.requires == null
    && m.capabilities?.function_calling !== false && (m.provider == null || m.provider === 'mistral'));
  const resolve = (name) => findVibeModel(rows, name)?.id;
  const ids = (list) => Array.isArray(list) ? list.map(resolve).filter(Boolean) : [];
  const hidden = ids(filter.hide), first = ids(filter.order);
  const rec = rows.find((m) => m.recommended)?.id;
  const kept = rows.filter((m) => !hidden.includes(m.id));
  const settings = new Map(Object.entries(filter.settings || {}).map(([name, v]) => [resolve(name), v]));
  const ordered = first.map((id) => kept.find((m) => m.id === id)).filter(Boolean);
  const models = [...new Set([...ordered, ...kept])].map((m) => {
    const levels = settings.get(m.id)?.thinking_levels ?? m.parameters?.reasoning;
    return { id: m.id, aliases: Array.isArray(m.aliases) ? m.aliases : [], publisher: m.publisher, recommended: m.id === rec,
      label: m.label, description: m.description,
      efforts: Array.isArray(levels) ? levels.filter((l) => typeof l === 'string' && l.trim()).map(level) : [] };
  });
  const def = resolve(filter.default);
  return { models, defaultModel: models.find((m) => m.id === def)?.id };
}

// Nearest level, preferring the lower one on a tie. A model's own level
// outside the common scale can still be selected verbatim.
export function vibeEffort(row, want) {
  const levels = row.efforts, target = level(want);
  if (levels.includes(target)) return target;
  if (!order.includes(target)) return undefined;
  const dist = (l) => Math.abs(order.indexOf(l) - order.indexOf(target));
  return order.filter((l) => levels.includes(l)).sort((a, b) => dist(a) - dist(b))[0] ?? levels[0] ?? null;
}

// One tier per usable id. A publisher that isn't the product's first word
// is a hosting prefix. Keep version tokens only to disambiguate siblings.
// A model of an older generation than a sibling of its family is `legacy`:
// the catalog can still flag it recommended, but it is never the default.
export function resolveVibeTiers({ models, defaultModel } = vibeCatalog()) {
  const counts = new Map(), newest = new Map();
  const rows = models.map((m) => {
    const name = String(m.label || '').trim().split(/\s+/)[0];
    const parts = [], versions = [];
    for (const token of m.id.split('-')) {
      if (/^(?:v?\d+|latest|preview)$/i.test(token)) versions.push(token);
      else if (token) parts.push(token);
    }
    if (parts[0] === m.publisher && name && name.toLowerCase() !== m.publisher) parts.shift();
    const base = parts.join('-') || m.id;
    counts.set(base, (counts.get(base) || 0) + 1);
    const gen = +(/^v?(\d+)$/i.exec(versions[0] || '')?.[1] ?? NaN), fam = base.split('-')[0];
    if (gen > (newest.get(fam) ?? -1)) newest.set(fam, gen);
    return { m, name, base, versions, gen, fam };
  });
  const old = new Set(rows.filter((r) => r.gen < newest.get(r.fam)).map((r) => r.m));
  const cli = findVibeModel(models, defaultModel);
  const main = [models.find((m) => m.recommended), cli, ...models].find((m) => m && !old.has(m)) || models[0];
  const everyday = cli && !old.has(cli) ? cli : null;
  const families = new Map();
  // Start with the flagship so its family is first. Map preserves catalog
  // order both between the remaining families and within each family.
  for (const { m, name, base, versions } of [...rows.filter((r) => r.m === main), ...rows.filter((r) => r.m !== main)]) {
    const tier = counts.get(base) > 1 ? [base, ...versions].join('-') : base;
    const family = tier.split('-')[0];
    const effort = m.efforts.includes('medium') ? 'medium'
      : order.findLast((l) => order.indexOf(l) <= order.indexOf('high') && m.efforts.includes(l)) ?? m.efforts[0] ?? null;
    const role = m === main ? 'default' : m === everyday ? 'everyday' : old.has(m) ? 'legacy' : null;
    if (!families.has(family)) families.set(family, []);
    families.get(family).push({ ...m, tier, family, familyName: name || family, effort, role });
  }
  return [...families.values()].flat();
}

// Reports keep their keys and prices tied to real ids. Resolve older entries
// by id only, so a new alias or tier cannot claim a retired model's history.
export function vibeLabels() {
  let tiers;
  return ({ model, tier, family }) => {
    if (!tier) {
      tiers ??= new Map(resolveVibeTiers().map((m) => [m.id, m.tier]));
      tier = tiers.get(model) || model;
    }
    return { tier, family: family || tier?.split('-')[0] };
  };
}

// The interpreter of vibe's own environment. POSIX: the launcher script's
// shebang. Windows: `vibe.exe` is a launcher stub that lives apart from the
// environment (uv puts it in ~/.local/bin, the env under %APPDATA%\uv\tools),
// so: a python.exe beside it (a plain venv), else the interpreter path the
// stub carries in its tail (uv's trampoline, pip's launcher shebang), else the
// tool folders uv / pipx use.
export function vibePython(launcher, { win = isWin, env = process.env, home = HOME, exists = existsSync } = {}) {
  if (!win) {
    try { return /^#!\s*(\/[^\r\n]+\/python[\d.]*)\s*$/m.exec(readFileSync(launcher, 'utf8').split('\n', 1)[0])?.[1] || null; }
    catch { return null; }
  }
  const P = path.win32, found = [P.join(P.dirname(launcher), 'python.exe')];
  try {
    const tail = readFileSync(launcher).subarray(-16384).toString('utf8');
    const hits = tail.match(/[A-Za-z]:[\\/][^\0-\x1f"<>|*?]*?python[\w.]*\.exe/gi);
    if (hits) found.push(hits[hits.length - 1]);
  } catch { /* unreadable stub: the folders below */ }
  const venv = (...dir) => dir.every(Boolean) && found.push(P.join(...dir, 'mistral-vibe', 'Scripts', 'python.exe'));
  venv(env.UV_TOOL_DIR);
  venv(env.APPDATA, 'uv', 'tools');
  venv(env.PIPX_HOME, 'venvs');
  venv(home, 'pipx', 'venvs');
  venv(env.LOCALAPPDATA, 'pipx', 'pipx', 'venvs');
  return found.find((f) => exists(f)) || null;
}

// Only Vibe's own interpreter gets to resolve or refresh its credentials. -I
// keeps modules in the project out of the import path. The probe checks the
// cached login only. No private API, no network or new response shape → unknown.
export async function vibeAccount({ local = false } = {}) {
  if (process.env.MULTICLAUDE_VIBE_BUDGET === 'off') return {};
  try {
    let data;
    if (process.env.MULTICLAUDE_VIBE_BUDGET_FAKE) data = read(process.env.MULTICLAUDE_VIBE_BUDGET_FAKE);
    else {
      const bin = which('vibe');
      if (!bin) return {};
      const python = vibePython(realpathSync(bin));
      if (!python) return {};
      const input = `import asyncio, json, sys
from vibe.core.platform_auth._mistral import default_platform_credentials
from vibe.core.platform_auth._http import MistralPlatformHTTPClient, PlatformCredentialUnavailable
async def main():
    creds = default_platform_credentials("MISTRAL_API_KEY")
    if sys.argv[1] == "local":
        return {"signedIn": bool(creds.cached_principal())}
    async with MistralPlatformHTTPClient(base_url="https://api.mistral.ai/v1", credentials=creds, timeout=10.0) as c:
        out = {}
        for p in ("billing/budget", "billing/subscription"):
            try:
                r = await c.get(p)
            except PlatformCredentialUnavailable as e:
                return {"signedIn": False} if e.required.reason in ("missing", "expired", "rejected", "reauthentication_required") else {}
            out[p] = {"status": r.status_code, "body": r.json()}
        return out
print(json.dumps(asyncio.run(main())))`;
      const line = await new Promise((resolve) => {
        const child = spawn(python, ['-I', '-', local ? 'local' : 'budget'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout: 15000, killSignal: 'SIGKILL' });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', (s) => { out += s; });
        child.on('error', () => resolve(''));
        child.on('close', (code) => resolve(code === 0 ? out.trim().split('\n').pop() : ''));
        child.stdin.on('error', () => {});
        child.stdin.end(input);
      });
      data = JSON.parse(line);
    }
    const b = data['billing/budget'], s = data['billing/subscription'];
    if (b?.status === 401 || data.signedIn === false) return { signedIn: false };
    if (local && data.signedIn === true) return { signedIn: true };
    if ((b && b.status !== 200) || (s && s.status !== 200)) return {};
    const v = (b?.body ?? data).vibe_budget, sub = s?.body ?? data;
    const pct = v?.usage_percentage, payg = v?.payg_enabled ?? sub.vibe_payg_enabled;
    if (!Number.isFinite(pct) || pct < 0 || typeof payg !== 'boolean' || v.initial_budget <= 0) return {};
    const date = v.reset_at ?? v.windows?.find((w) => w.name === 'month')?.resets_at;
    const reset = date == null ? null : Date.parse(date);
    if (date != null && (typeof date !== 'string' || !Number.isFinite(reset))) return {};
    // The money behind the %: a monthly budget of a few hundred is at 0% for days, so the amount is what shows use.
    const amount = +v.initial_budget, month = v.windows?.find((w) => w.name === 'month');
    const used = Number.isFinite(month?.used) ? +month.used : amount * pct / 100;
    return { signedIn: true, budget: { pct, reset, payg, exhausted: pct >= 100 && !payg, plan: sub.plan_name || null,
      used: +used.toFixed(4), amount, ...(typeof v.currency === 'string' ? { currency: v.currency } : {}) } };
  } catch { return {}; }
}
export const vibeDate = (ms) => ms ? new Date(ms).toISOString().slice(0, 10) : '?';
export const vibeDownText = 'vibe is not signed in — run `vibe --setup` in a terminal to sign in';
