// Pure compatibility mappings shared between plugin 2.22 and 3.0 (no Node / Herdr
// imports so both the app's runtime and node tests load this directly).

export const WORK_KINDS = ["feature", "hard", "review", "research", "small", "ui"];

// Map `scripts/routing.mjs --json` output onto per-kind choices for codex and agy.
// Providers absent from `order` become null, with their reason kept in `left`.
export function kindsFromRouting(routing) {
  const src = routing?.kinds;
  if (!src || typeof src !== "object") return null;
  const pick = (order, provider) => {
    const o = (order ?? []).find((x) => x?.provider === provider);
    return o ? { model: o.model ?? null, effort: o.effort ?? null, name: o.name ?? o.model ?? null, why: o.why ?? "" } : null;
  };
  const out = {};
  let any = false;
  for (const kind of WORK_KINDS) {
    const k = src[kind];
    if (!k) continue;
    any = true;
    const left = {};
    for (const l of k.left ?? []) if (l?.provider && l.why) left[l.provider] = l.why;
    out[kind] = { what: k.what ?? "", codex: pick(k.order, "codex"), agy: pick(k.order, "agy"), left };
  }
  return any ? out : null;
}

// Normalize `setup.mjs companions --json` (2.22) or `setup.mjs status --json` (3.0)
// into `{ companions: [{ id, name, title, installed, enabled, state, what, paste }], cli }`.
export function companionsFromData(raw) {
  if (Array.isArray(raw?.companions)) {
    return {
      cli: raw.cli,
      companions: raw.companions.map((x) => ({ ...x, id: x.id ?? x.name, title: x.title ?? x.name, paste: null })),
    };
  }
  if (Array.isArray(raw?.rows)) {
    const companions = raw.rows
      .filter((r) => r?.group === "addons")
      .map((r) => ({
        id: r.id,
        name: r.id,
        title: r.name || r.id,
        installed: r.state === "ready",
        enabled: r.state === "ready",
        state: r.state ?? "off",
        what: r.why ?? "",
        paste: r.fix?.kind === "paste" ? { label: r.fix.label ?? "", text: r.fix.text ?? "" } : null,
      }));
    return { companions, cli: undefined };
  }
  throw new Error("unexpected setup output");
}

// Normalize POSIX or Windows paths for comparison: forward slashes, no trailing slash
// (except root "/" or drive root "c:/"), lowercase drive letter.
export function normPath(p) {
  if (typeof p !== "string" || !p.trim()) return "";
  let s = p.trim().replace(/\\/g, "/");
  s = s.startsWith("//") ? "//" + s.slice(2).replace(/\/+/g, "/") : s.replace(/\/+/g, "/");
  while (s.length > 1 && s.endsWith("/") && !/^[a-zA-Z]:\/$/.test(s)) s = s.slice(0, -1);
  if (/^[A-Z]:(?:\/|$)/.test(s)) s = s[0].toLowerCase() + s.slice(1);
  return s;
}

const pathSegs = (p) => p.replace(/^[a-zA-Z]:/, "").split("/").filter(Boolean);
const isUnder = (child, parent) => {
  if (!child || !parent) return false;
  if (child === parent) return true;
  const pref = parent.endsWith("/") ? parent : parent + "/";
  return child.startsWith(pref);
};

// Where a job works. One started by a script in a temp folder is filed under that folder, so its `cwd`
// says more; a worktree counts as the project it was made from.
const TEMP = /^\/(?:private\/)?(?:var\/)?tmp(?:\/|$)|^\/var\/folders\/|\/AppData\/Local\/Temp(?:\/|$)/i;
export function projectOf(j) {
  const project = normPath(j?.project), cwd = normPath(j?.cwd);
  const at = (!project || TEMP.test(project)) && cwd && !TEMP.test(cwd) ? cwd : project || cwd || "";
  return at.replace(/\/\.claude\/worktrees\/[^/]+(?:\/.*)?$/, "");
}
/** Its name for a person: the last folder, or "Home folder". */
export function projectName(j) {
  const at = projectOf(j);
  return /^(?:\/home\/[^/]+|\/root|\/Users\/[^/]+|[a-z]:\/Users\/[^/]+)$/i.test(at) ? "Home folder" : pathSegs(at).pop() ?? "";
}

// A job belongs to the focused project by where it works.
export function inProject(j, ctx) {
  if (!ctx || j.src !== ctx.src) return false;
  if (!ctx.folder) return true;
  const target = projectOf(j);
  const folder = normPath(ctx.folder);
  if (!target || !folder) return false;
  return isUnder(target, folder) || (pathSegs(target).length >= 3 && isUnder(folder, target));
}

// Secondary `cwd:` label when a job ran in a different directory than its chat's `project`:
// `./rel` under the project, else the last three folders (`…/a/b/c`, or the whole path if shorter).
export function cwdDetail(cwd, project) {
  const c = normPath(cwd), p = normPath(project);
  if (!c || !p || c === p) return null;
  if (isUnder(c, p)) {
    const pref = p.endsWith("/") ? p : p + "/";
    return `cwd: ./${c.slice(pref.length)}`;
  }
  const parts = pathSegs(c);
  return parts.length > 3 ? `cwd: …/${parts.slice(-3).join("/")}` : `cwd: ${c}`;
}
