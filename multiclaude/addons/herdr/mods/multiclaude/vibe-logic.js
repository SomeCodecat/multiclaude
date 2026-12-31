// Vibe in the Delegates column and the Wallets: pure rules, no herdr imports (vibe.test.mjs
// runs them under node). Contract: multiclaude's docs/herdr-mascots.md, "Vibe jobs" and "Wallets".
//
// A vibe job runs one model of the Vibe CLI, a "tier" (short label) in a "family" (the label's
// first word: mistral, glm, deepseek …, more to come). Its actor and its job file carry `tier` and
// `family`; its `model` is the real id, with no "@effort". The wallet is ONE "Vibe" wallet
// for every tier and family, with a monthly window.

export const VIBE_COLOR = "#ff7000";   // the wallet's own colour (Mistral orange)

const s = (v) => (typeof v === "string" ? v.trim() : "");

/** A family's colour: a stable hue from the family string, so a family never seen before still gets one. */
export function familyColor(family, fallback = null) {
  const f = s(family).toLowerCase();
  if (!f) return fallback;
  let h = 0x811c9dc5;   // FNV-1a
  for (let i = 0; i < f.length; i++) {
    h ^= f.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  // Hue from the low bits; lightness and saturation from others, so near hues still differ.
  const light = [0.58, 0.66, 0.74][(h >>> 9) % 3];
  const sat = [0.55, 0.75][(h >>> 13) % 2];
  return hsl(h % 360, sat, light);
}

function hsl(hue, sat, light) {
  const a = sat * Math.min(light, 1 - light);
  const ch = (n) => {
    const k = (n + hue / 30) % 12;
    const c = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, "0");
  };
  return `#${ch(0)}${ch(8)}${ch(4)}`;
}

/**
 * A vibe job's tier and family, from its row (job file) or its actor: { tier, family } or null when
 * it is not a vibe job. The family falls back to the tier's first word.
 */
export function vibeOf(job, actor) {
  const isVibe = job?.delegate === "vibe" || actor?.kind === "vibe";
  if (!isVibe) return null;
  const tier = s(job?.tier) || s(actor?.tier);
  const family = s(job?.family) || s(actor?.family) || (tier ? tier.split("-")[0] : "");
  return { tier, family };
}

/**
 * "vibe · <tier>" (the delegate, then the tier: "vibe · mistral-large"), or null while the job has
 * no tier yet. The family is never in the label (the tier already starts with it); it is for colour.
 */
export function vibeCaption(v) {
  if (!v || !v.tier) return null;
  return `vibe · ${v.tier}`;
}

/** A Vibe %: one decimal below 10 (a fresh monthly budget would read 0% for days), else whole. */
export function vibePct(p) {
  if (typeof p !== "number" || !Number.isFinite(p)) return "–";
  return p > 0 && p < 9.95 ? p.toFixed(1) : String(Math.round(p));
}

const CUR = { EUR: "€", USD: "$", GBP: "£" };
const cash = (n, cur) => `${CUR[cur] ?? (cur ? cur + " " : "")}${n >= 100 || Number.isInteger(n) ? Math.round(n) : n.toFixed(2)}`;
/** Money used of the monthly budget: "€11.58 of €255" (short: "€11.58"), "" when the account gave no amounts. */
export function vibeMoney(v, short = false) {
  return Number.isFinite(v?.used) && v.amount > 0
    ? cash(v.used, v.currency) + (short ? "" : ` of ${cash(v.amount, v.currency)}`) : "";
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** ms epoch → "1 Jan" (local time), or "" for none. */
export function shortDate(at) {
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return "";
  const d = new Date(at);
  return `${d.getDate()} ${MON[d.getMonth()]}`;
}

const ageText = (ms) => {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.round(ms / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
};

/** Plain-words reason for a failed Vibe budget read (`vibe.budgetError`). */
export function vibeErrorText(err) {
  if (!err || typeof err !== "object") return "";
  const detail = s(err.detail);
  switch (err.kind) {
    case "timeout": return err.ms ? `timed out after ${Math.round(err.ms / 1000)}s` : "timed out";
    case "http": return `HTTP ${err.code ?? "error"}${detail ? ` (${detail})` : ""}`;
    case "credentials": return `could not get credentials${detail ? ` (${detail})` : ""}`;
    case "exit": return `command failed (exit ${err.code ?? "?"})${detail ? `: ${detail}` : ""}`;
    case "spawn": return `could not start vibe${detail ? ` (${detail})` : ""}`;
    case "parse": return `unexpected response${detail ? ` (${detail})` : ""}`;
    case "no-python": return detail || "vibe interpreter not found";
    case "shape": return `unexpected response shape${detail ? ` (${detail})` : ""}`;
    default: return [s(err.kind), detail].filter(Boolean).join(": ");
  }
}

const count = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n || 0)));
const spend = (b) => (b && typeof b === "object"
  ? `${b.runs ?? 0} run${b.runs === 1 ? "" : "s"} · ${count(b.tokens ?? 0)} tok` : "–");
const usd = (b) => (b && b.usd > 0 ? `${b.approx ? "≈" : ""}$${b.usd < 0.01 ? b.usd.toFixed(4) : b.usd.toFixed(2)}` : "");

/**
 * The one Vibe wallet row from the snapshot's `vibe` key, or null to draw nothing (vibe
 * null / absent). With a budget: `month` { pct, at, date, text (the % as drawn), used ("€11.58"),
 * of ("€11.58 of €255") } and the name marked ✗ when exhausted (as
 * an exhausted Codex wallet is), its bar shown full. Budget unknown: a `note` with the run and token
 * counts of today and the last 7 days, no bar.
 */
export function vibeWallet(v, now = Date.now()) {
  if (!v || typeof v !== "object") return null;
  const name = "Vibe";   // an older plugin sends a longer name
  const counts = `today ${spend(v.today)} · 7d ${spend(v.d7)}`;
  const money = [usd(v.today) && `${usd(v.today)} today`, usd(v.d7) && `${usd(v.d7)} 7d`].filter(Boolean).join(" · ");
  if (typeof v.pct !== "number" || !Number.isFinite(v.pct)) {
    const err = vibeErrorText(v.budgetError);
    if (v.signedIn === false) {
      return { kind: "vibe", name, color: VIBE_COLOR, note: `signed out · ${counts}`,
        tip: `${name}: signed out. To sign in, run vibe --setup in a terminal · ${counts}${money ? " · " + money : ""}` };
    }
    return { kind: "vibe", name, color: VIBE_COLOR, note: `budget unknown · ${counts}`,
      tip: `${name}: the monthly budget is unknown (${err || "not signed in, offline or disabled"}). Runs by the multiclaude runner, every tier: ${counts}${money ? " · " + money : ""}` };
  }
  const exhausted = v.exhausted === true;
  const stale = v.stale === true;
  const date = shortDate(v.reset);
  const err = stale ? vibeErrorText(v.budgetError) : "";
  const atAge = stale && typeof v.budgetAt === "number" ? ageText(now - v.budgetAt) : "";
  const staleTip = stale ? `last known numbers${atAge ? " (" + atAge + ")" : ""}${err ? ": " + err : ""}` : "";
  const tip = [
    `${name}: ${vibePct(v.pct)}% of the monthly budget used${vibeMoney(v) ? " (" + vibeMoney(v) + ")" : ""}`,
    date ? `resets ${date}` : "no reset date",
    v.plan ? `plan ${v.plan}` : "",
    v.payg ? "pay-as-you-go on" : "",
    exhausted ? "limit reached, new jobs go to other providers until it resets" : "",
    staleTip,
    counts,
    money,
  ].filter(Boolean).join(" · ");
  return { kind: "vibe", name: `${name}${exhausted ? " ✗" : ""}`, color: VIBE_COLOR, exhausted, ...(stale ? { stale: true } : {}), tip,
    plan: v.plan ?? null, payg: v.payg === true, counts, money,
    month: { pct: exhausted ? Math.max(v.pct, 100) : v.pct, at: v.reset ?? null, date,
      text: `${vibePct(v.pct)}%`, used: vibeMoney(v, true), of: vibeMoney(v) } };
}

const BUDGET = ["pct", "reset", "payg", "exhausted", "plan", "used", "amount", "currency"];
/**
 * A read whose budget came back unknown (pct null) while the previous read had one keeps that budget
 * for `keep` ms after it was really read (`budgetAt`), with the new read's run counts; the plugin's
 * budget read fails now and then, and the wallet should not blink to "budget unknown" for one refresh.
 */
export function keepBudget(vibe, prev, prevAt, keep, now = Date.now()) {
  if (!vibe || vibe.pct != null || vibe.signedIn === false || typeof prev?.pct !== "number") return vibe;
  const budgetAt = prev.budgetAt ?? prevAt;
  if (!budgetAt || now - budgetAt >= keep) return vibe;
  const out = { ...vibe };
  for (const k of BUDGET) if (prev[k] !== undefined) out[k] = prev[k];
  return { ...out, budgetAt, stale: true };
}
