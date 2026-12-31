// Reading wallet limits from documents or machine scripts, and shaping rows and plain-word summaries
// shared by the right-column pane (wallets.js) and the Wallets tab (tab-wallets.js).

import { lasting } from "./work.js";
import { shared, setShared } from "herdr";
import { LOCAL, source, node, context } from "./lib.js";
import { since, within, failText, plural } from "./words.js";
import { vibeWallet, vibePct, vibeErrorText, shortDate, keepBudget } from "./vibe-logic.js";
import { bridgeState } from "./mascots.js";
import { statusFor, snapFromStatus, docUsable, mergeState, neverBack } from "./status-logic.js";

export const POLL = 30000;
export const POLL_ACC = 120000;
export const DOCS_WAIT = 3000;
export const KEEP = 15 * 60000;
export const BUSY_MAX = 200000;

export const here = () => context()?.src ?? LOCAL.name;
export const bridgeKey = (name) => (name === LOCAL.name ? "" : name);
export const docsPending = (view, now = Date.now()) => view.mascotText === undefined && now < (view.docsBy ?? 0);

export function docSnapFor(name, bridge = bridgeState(), now = Date.now()) {
  const key = bridgeKey(name);
  const doc = statusFor(bridge, key);
  if (!doc) return null;
  const offset = bridge?.status?.[key]?.offset ?? 0;
  return snapFromStatus(doc, now, offset);
}

export function currentState(reader, name, bridge = bridgeState(), now = Date.now()) {
  return mergeState(reader?.state(name) ?? null, docSnapFor(name, bridge, now), now);
}

// One read of a machine, in one process there: the plugin's cached snapshot, its stored Claude
// accounts, which CLIs are installed, and the headroom note for wallets without figures.
export const STATE = String.raw`
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as os from "node:os";
import * as path from "node:path";
const P = process.env.PLUGIN;
const refresh = process.argv[1] === "1";
const accountsOnly = process.argv[2] === "1" && !refresh;
const json = (rel, args, timeout) => new Promise((done) => execFile(process.execPath, [path.join(P, rel), ...args],
  { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 8 << 20 }, (e, out, err) => {
    try { done({ v: JSON.parse(out) }); } catch { done({ error: String(err || (e && e.message) || "no output").trim().split("\n").pop() }); }
  }));
let which = null;
try { which = (await import(pathToFileURL(path.join(P, "scripts", "lib", "mc.mjs")).href)).which; } catch {}
const has = (n) => { try { return Boolean(which && which(n)); } catch { return false; } };
const stale = (s) => !s.v || s.v.ageSec == null || s.v.ageSec > (s.v.ttlSec ?? 300);
const snapshot = async () => {
  const first = await json("scripts/usage-snapshot.mjs", ["--json"].concat(refresh ? ["--force"] : []), refresh ? 130000 : 30000);
  if (!refresh && !stale(first)) return first;
  if (!refresh) {
    const forced = await json("scripts/usage-snapshot.mjs", ["--json", "--force"], 130000);
    if (forced.v && !stale(forced)) return forced;
  }
  await new Promise((done) => execFile(process.execPath, [path.join(P, "scripts/usage-snapshot.mjs"), "--refresh"],
    { timeout: 120000, windowsHide: true }, () => done()));
  const again = await json("scripts/usage-snapshot.mjs", ["--json"], 30000);
  return again.v ? again : first;
};
const [snap, acc] = await Promise.all([
  accountsOnly ? Promise.resolve({ v: null }) : snapshot(),
  json("scripts/accounts.mjs", ["list", "--json"].concat(refresh ? ["--refresh"] : []), refresh ? 90000 : 45000),
]);
let line = "";
try { line = readFileSync(path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "multiclaude", "usage.txt"), "utf8"); } catch {}
const why = (k) => (line.match(new RegExp("\\b" + k + " (.*?)(?: \\| |\\. Bias|\\n|$)")) || [])[1] || null;
console.log(JSON.stringify({ at: Date.now(), snap: snap.v || null, snapError: snap.error || null, acc: acc.v || null, accError: acc.error || null,
  cli: { codex: has("codex"), agy: has("agy"), pi: has("pi"), vibe: has("vibe") }, why: { codex: why("CODEX"), agy: why("AGY") } }));
`;

export async function readMachine(name, prev, { refresh = false, accountsOnly = false } = {}) {
  const args = refresh ? ["1", "0"] : accountsOnly ? ["0", "1"] : [];
  const timeout = refresh ? 180000 : accountsOnly ? 60000 : 150000;
  const r = await node(source(name), STATE, args, timeout);
  let st;
  try { st = JSON.parse(r.stdout.trim().split("\n").pop()); }
  catch { throw new Error((r.stderr || r.stdout || "").trim().split("\n").pop() || `exit ${r.code}`); }
  if (accountsOnly) {
    st.snap = prev?.snap ?? null;
    st.snapError = prev?.snapError ?? null;
  } else {
    if (st.snap && prev?.snap?.at && Date.now() - prev.snap.at < KEEP) {
      for (const k of ["claude", "codex", "agy"]) if (!st.snap[k] && prev.snap[k]) st.snap[k] = prev.snap[k];
    }
    if (st.snap && st.snap.vibe === undefined && prev?.snap?.vibe && prev.snap.at && Date.now() - prev.snap.at < KEEP) {
      st.snap.vibe = prev.snap.vibe;
    }
    if (st.snap?.vibe) st.snap.vibe = keepBudget(st.snap.vibe, prev?.snap?.vibe, prev?.snap?.at, KEEP);
  }
  if (!st.acc && prev?.acc) st.acc = prev.acc;
  return st;
}

const SHARED = (name) => `mc.wallets.${name}`;

export class Reader {
  constructor() {
    this.states = {};
    this.busy = {};
    this.turns = {};
    this.lastFullAt = {};
    this.lastAccAt = {};
  }

  state(name) {
    const mine = this.states[name] ?? null;
    const theirs = shared(SHARED(name)) ?? null;
    return (theirs?.at ?? 0) > (mine?.at ?? 0) ? theirs : mine;
  }

  maybePoll(name, cx, hasUsableDoc, now = Date.now()) {
    if (hasUsableDoc) {
      if (now - (this.lastAccAt[name] ?? 0) < POLL_ACC) return false;
      this.poll(name, cx, false, true);
      return true;
    }
    if (now - (this.lastFullAt[name] ?? 0) < POLL) return false;
    this.poll(name, cx, false, false);
    return true;
  }

  poll(name, cx, refresh = false, accountsOnly = false) {
    if (this.busy[name] && !refresh && Date.now() - this.busy[name] < BUSY_MAX) return;
    const now = Date.now();
    this.busy[name] = now;
    if (accountsOnly) this.lastAccAt[name] = now;
    else {
      this.lastFullAt[name] = now;
      this.lastAccAt[name] = now;
    }
    const turn = (this.turns[name] = (this.turns[name] ?? 0) + 1);
    // Nobody's own: a view that closes meanwhile must not leave the machine marked as being read.
    let ended;
    const end = new Promise((done) => { ended = done; });
    lasting(cx, async () => { await this._run(name, turn, { refresh, accountsOnly }); ended(); });
    cx.spawn(async (cx) => { await end; cx.notify(); });
  }

  /** Full refresh awaited by an action button; succeeds only when newer figures arrive. */
  async refresh(name, bridge = bridgeState()) {
    const now = Date.now();
    const beforeAt = mergeState(this.state(name), docSnapFor(name, bridge, now), now)?.snap?.at ?? 0;
    this.busy[name] = now;
    this.lastFullAt[name] = now;
    this.lastAccAt[name] = now;
    const turn = (this.turns[name] = (this.turns[name] ?? 0) + 1);
    const st = await this._run(name, turn, { refresh: true, accountsOnly: false });
    if (st.error) return { ok: false, text: failText(st.error) };
    const afterAt = st.snap?.at ?? 0;
    if (!afterAt || afterAt <= beforeAt) {
      return { ok: false, text: st.snapError ? failText(st.snapError) : "No newer limits yet. Try again in a minute." };
    }
    const age = since(Math.max(0, Date.now() - afterAt));
    return { ok: true, title: "Limits refreshed", text: age === "just now" ? "Updated just now" : `Updated ${age}` };
  }

  async _run(name, turn, opts) {
    const prev = this.state(name);
    let out;
    try {
      const st = { ...(await readMachine(name, prev, opts)), error: null };
      st.snap = neverBack(prev?.snap, st.snap);
      this.states[name] = st;
      setShared(SHARED(name), st);
      out = st;
    } catch (e) {
      out = { ...(prev ?? {}), error: failText(e) };
      this.states[name] = out;
    }
    if (turn === this.turns[name]) this.busy[name] = false;
    return out;
  }
}

// ── plain-word formatting helpers ──

export function ageOld(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "under 1\u00a0min old";
  if (m < 60) return `${m}\u00a0min old`;
  if (m < 1440) return `${Math.floor(m / 60)}\u00a0h old`;
  const d = Math.floor(m / 1440);
  return `${d}\u00a0day${d === 1 ? "" : "s"} old`;
}

export function staleTooltip(fetchedAt, now = Date.now(), detail = "") {
  const age = typeof fetchedAt === "number" && fetchedAt > 0 ? ageOld(now - fetchedAt) : "";
  const head = age ? `Last known limits, ${age}` : "Last known limits";
  return detail ? `${head} (${detail})` : head;
}

export function usedUpText(untilAt, now = Date.now()) {
  const w = within(untilAt, now);
  return w ? `Full, resets ${w}` : "Full";
}

export function emptiesText(at, now = Date.now()) {
  const w = within(at, now);
  return w ? `resets ${w}` : "";
}

/** Alias or email local-part; duplicates get " (2)", " (3)", … */
export function accountNames(accounts = []) {
  const bases = accounts.map((a) => (a.alias && String(a.alias).trim())
    || (a.email ? String(a.email).split("@")[0].trim() : "")
    || `Account ${a.slot}`);
  const counts = new Map();
  for (const b of bases) {
    const k = b.toLowerCase();
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const seen = new Map();
  const out = new Map();
  accounts.forEach((a, i) => {
    const b = bases[i];
    const k = b.toLowerCase();
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.set(String(a.slot), counts.get(k) > 1 && n > 1 ? `${b} (${n})` : b);
  });
  return out;
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");

function averagePct(accounts, pick) {
  const vals = accounts.map(pick).filter((v) => typeof v === "number" && Number.isFinite(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

function accountDeadNote(a) {
  if (a.dead) return "Signed out. Sign in again in Claude Code, then add this account again.";
  if (a.disabled) return `Excluded from automatic switching. Run /multiclaude accounts enable ${a.slot} in Claude Code to include it.`;
  return "";
}

export function walletRows(st, now = Date.now()) {
  const snap = st?.snap;
  const acc = st?.acc;
  const accounts = acc?.accounts ?? [];
  const names = accountNames(accounts);
  const active = accounts.find((a) => a.active);
  const c = snap?.claude;
  const inUse = new Set((acc?.inUse ?? []).map((m) => String(m).toLowerCase()));
  const rows = [];

  const scopedOf = (a) => (a?.usage?.scoped ?? []).filter((s) => s?.name).map((s) => ({
    name: s.name,
    pct: s.pct ?? null,
    at: s.resetsAt ?? null,
    inUse: inUse.has(String(s.name).toLowerCase()),
  }));

  // Claude: always present when we have state; average across accounts when pooled.
  const fiveAvg = c?.fiveHour ?? (accounts.length ? averagePct(accounts, (a) => a.usage?.fiveHour?.pct) : null);
  const weekAvg = c?.sevenDay ?? (accounts.length ? averagePct(accounts, (a) => a.usage?.sevenDay?.pct) : null);
  const claudeTip = accounts.length > 1
    ? `Average of ${accounts.length} Claude accounts${active ? ` · using ${names.get(String(active.slot))}` : ""}`
    : accounts.length === 1
    ? accounts[0].email
    : null;
  rows.push({
    kind: "claude",
    name: "Claude",
    shortName: "Claude",
    tip: claudeTip,
    five: { pct: fiveAvg, at: c?.fiveHourReset ?? accounts[0]?.usage?.fiveHour?.resetsAt ?? null },
    week: { pct: weekAvg, at: c?.sevenDayReset ?? accounts[0]?.usage?.sevenDay?.resetsAt ?? null },
    scoped: accounts.length === 1 ? scopedOf(accounts[0]) : [],
  });

  if (accounts.length > 1) {
    for (const a of accounts) {
      const displayName = names.get(String(a.slot));
      const stale = Boolean(a.usage?.error && !a.dead);
      const deadTip = accountDeadNote(a);
      const retry = a.usage?.backoffUntil ? within(a.usage.backoffUntil, now) : "";
      const staleTip = stale ? staleTooltip(a.usage.fetchedAt, now, retry ? `next try ${retry}` : a.usage.error) : "";
      const tip = [a.email, deadTip, staleTip].filter(Boolean).join(" · ") || undefined;
      rows.push({
        kind: "account",
        account: a,
        name: displayName,
        email: a.email,
        active: Boolean(a.active),
        dead: Boolean(a.dead),
        disabled: Boolean(a.disabled),
        usable: !a.active && !a.disabled && !a.dead,
        stale,
        tip,
        five: { pct: a.usage?.fiveHour?.pct ?? null, at: a.usage?.fiveHour?.resetsAt ?? null },
        week: { pct: a.usage?.sevenDay?.pct ?? null, at: a.usage?.sevenDay?.resetsAt ?? null },
        scoped: scopedOf(a),
      });
    }
  }

  // Codex
  const cw = snap?.codex?.windows ?? [];
  const win = (re) => {
    const w = cw.find((x) => re.test(x.label));
    return w ? { pct: w.pct, at: w.reset } : null;
  };
  const resets = snap?.codex?.resets;
  const expDate = resets && Number.isFinite(resets.expiresAt) ? shortDate(resets.expiresAt) : "";
  const resetsNote = resets?.count > 0
    ? `${plural(resets.count, "unused limit reset")}${expDate ? ` (until ${expDate})` : ""}`
    : "";
  const codexExhausted = Boolean(snap?.codex?.exhausted);
  const codexUntil = snap?.codex?.until ?? null;
  const codexUsedUp = codexExhausted ? usedUpText(codexUntil, now) : "";
  const codexTip = [codexUsedUp, resetsNote].filter(Boolean).join(" · ") || undefined;

  if (cw.length) {
    rows.push({
      kind: "codex",
      name: "Codex",
      shortName: "Codex",
      exhausted: codexExhausted,
      untilAt: codexUntil,
      usedUp: codexUsedUp,
      ...(codexTip ? { tip: codexTip } : {}),
      ...(resetsNote ? { resetsNote } : {}),
      five: win(/5h|hour/i),
      week: win(/wk|week/i),
    });
  } else if (codexExhausted) {
    rows.push({
      kind: "codex",
      name: "Codex",
      shortName: "Codex",
      exhausted: true,
      untilAt: codexUntil,
      usedUp: codexUsedUp,
      ...(codexTip ? { tip: codexTip } : {}),
      ...(resetsNote ? { resetsNote } : {}),
    });
  } else if (st?.cli?.codex) {
    rows.push({
      kind: "codex",
      name: "Codex",
      shortName: "Codex",
      ...(resetsNote ? { tip: resetsNote, resetsNote } : {}),
      note: "Not reported yet",
    });
  }

  // Antigravity
  const agyStale = typeof snap?.agyStale === "string" && snap.agyStale.trim() ? snap.agyStale.trim() : null;
  const pools = Object.entries(snap?.agy ?? {});
  for (const [pool, p] of pools) {
    const poolName = cap(pool);
    const exhausted = Boolean(p.exhausted);
    const untilAt = p.until ?? null;
    const usedUp = exhausted ? usedUpText(untilAt, now) : "";
    const staleTip = agyStale ? staleTooltip(snap?.at, now, agyStale) : "";
    const tip = [staleTip, usedUp].filter(Boolean).join(" · ") || undefined;
    rows.push({
      kind: "agy",
      pool,
      name: `Antigravity · ${poolName}`,
      shortName: `AG ${poolName.slice(0, 3)}`,
      exhausted,
      untilAt,
      usedUp,
      ...(agyStale ? { stale: true } : {}),
      ...(tip ? { tip } : {}),
      five: p.fiveHour != null ? { pct: exhausted ? Math.max(p.fiveHour, 100) : p.fiveHour, at: p.fiveHourReset } : null,
      week: { pct: exhausted ? Math.max(p.weekly ?? 0, 100) : p.weekly, at: p.weeklyReset },
    });
  }
  if (!pools.length && st?.cli?.agy) {
    rows.push({ kind: "agy", name: "Antigravity", shortName: "AG", note: "Not reported yet" });
  }

  // Vibe
  const vibe = vibeWallet(snap?.vibe, now);
  if (vibe) {
    const rawVibe = snap.vibe;
    const exhausted = Boolean(vibe.exhausted);
    const stale = Boolean(vibe.stale);
    const untilAt = rawVibe?.reset ?? null;
    const usedUp = exhausted ? usedUpText(untilAt, now) : "";
    const err = stale ? vibeErrorText(rawVibe?.budgetError) : "";
    const staleTip = stale ? staleTooltip(rawVibe?.budgetAt, now, err) : "";
    if (vibe.month) {
      const pctStr = `${vibePct(vibe.month.pct)}% of the month`;
      const moneyDate = [vibe.month.of, vibe.month.date ? `resets ${vibe.month.date}` : ""].filter(Boolean).join(" · ");
      const tip = [
        staleTip,
        pctStr,
        vibe.month.of,
        vibe.month.date ? `Resets ${vibe.month.date}` : "No reset date",
        vibe.plan ? `Plan ${vibe.plan}` : "",
        vibe.payg ? "Pay-as-you-go is on" : "",
        usedUp,
      ].filter(Boolean).join(" · ");
      rows.push({
        kind: "vibe",
        name: "Vibe",
        shortName: "Vibe",
        exhausted,
        untilAt,
        usedUp,
        stale,
        tip,
        moneyDate,
        month: { ...vibe.month, label: pctStr },
      });
    } else {
      const signedOut = rawVibe?.signedIn === false;
      rows.push({
        kind: "vibe",
        name: "Vibe",
        shortName: "Vibe",
        note: signedOut ? "Signed out" : "Limit unknown",
        tip: signedOut
          ? "Vibe is signed out. Run vibe --setup in a terminal to sign in."
          : `Vibe’s monthly limit is unknown${vibeErrorText(rawVibe?.budgetError) ? ` (${vibeErrorText(rawVibe.budgetError)})` : ""}`,
      });
    }
  }

  // pi: in mc-status (3.0) only while its add-on is on; script-path snapshots keep the cli fallback.
  const hasPi = snap?.pi?.installed === false && !snap.pi.d7?.runs ? false : st?.fromDoc ? Boolean(snap?.pi && typeof snap.pi === "object") : Boolean(snap?.pi || st?.cli?.pi);
  if (hasPi) {
    rows.push({
      kind: "pi",
      name: "pi",
      shortName: "pi",
      unlimited: true,
      tip: "pi has no 5-hour or weekly limit. You pay per token.",
    });
  }

  return rows;
}

export function missing(st, rows) {
  if (!st?.cli) return [];
  const check = st.fromDoc
    ? [["codex", "Codex"], ["agy", "Antigravity"]]
    : [["codex", "Codex"], ["agy", "Antigravity"], ["pi", "pi"]];
  return check.filter(([k]) => !rows.some((r) => r.kind === k)).map(([, n]) => n)
    .concat(st.cli.vibe === false && !rows.some((r) => r.kind === "vibe") ? ["Vibe"] : []);
}

// ── Wallets tab pure wording functions ──

const pad2 = (n) => String(n).padStart(2, "0");

function untilClock(at, now = Date.now()) {
  if (!Number.isFinite(at) || at <= now) return "";
  const d = new Date(at);
  const n = new Date(now);
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const dayStart = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((dayStart(d) - dayStart(n)) / 86400000);
  if (diffDays <= 0) return `until ${hhmm}`;
  if (diffDays === 1) return `until tomorrow ${hhmm}`;
  return `until ${shortDate(at)} ${hhmm}`;
}

/** The top of the Limits tab, one line per state: [tone, "Almost full", "Codex (5 hours) · Antigravity Gemini (week)"]. */
export function walletSummary(rows = [], st = null, now = Date.now()) {
  if (!st) return [];
  const top = rows.filter((r) => r.kind !== "account"), at = { full: [], near: [], warm: [] };
  const plain = (name) => name.replace(" · ", " ");
  const until = (when) => { const u = untilClock(when, now); return u ? ` ${u}` : ""; };
  let hasQuota = false;
  for (const r of top) {
    if (r.unlimited || r.note) continue;
    const windows = [["5 hours", r.five], ["week", r.week], ["month", r.month]].filter(([, w]) => Number.isFinite(w?.pct));
    if (windows.length) hasQuota = true;
    const over = (pct) => windows.filter(([, w]) => w.pct >= pct), said = (list) => `${plain(r.name)} (${list.map(([n]) => n).join(", ")})`;
    // Full is full, whichever window it is; it has room again when the last of them starts anew.
    if (r.exhausted || over(100).length) at.full.push(plain(r.name) + until(r.untilAt ?? (Math.max(0, ...over(100).map(([, w]) => w.at ?? 0)) || (r.week?.at ?? r.five?.at ?? r.month?.at))));
    else if (over(85).length) at.near.push(said(over(85)));
    else if (over(60).length) at.warm.push(said(over(60)));
  }
  // A model's own week (Fable), when a chat uses that model: on the account in use now.
  const own = rows.find((r) => r.kind === "account" && r.active) ?? top.find((r) => r.kind === "claude");
  for (const s of (own?.scoped ?? []).filter((x) => x.inUse && typeof x.pct === "number")) {
    const name = `${s.name}${own.kind === "account" ? ` on ${own.name}` : ""}`;
    if (s.pct >= 100) at.full.push(name + until(s.at));
    else if (s.pct >= 85) at.near.push(`${name} (week)`);
    else if (s.pct >= 60) at.warm.push(`${name} (week)`);
  }
  const lines = [["bad", "Full", at.full], ["warn", "Almost full", at.near]].filter(([, , l]) => l.length);
  if (!lines.length && at.warm.length) lines.push(["", "Filling up", at.warm]);
  if (lines.length) return lines.map(([tone, label, l]) => [tone, label, l.join(" · ")]);
  return [["", "", hasQuota ? "Every limit has room." : "No limits reported yet."]];
}

/** Plain-word explanation of `accounts.mjs` auto-switch config. */
export function autoSwitchText(auto, models = []) {
  if (!auto) return "";
  const own = models.map((m) => ` It also counts ${m}’s weekly limit while a chat uses ${m}.`).join("");
  const th5 = auto.threshold ?? 90;
  const thW = auto.weeklyThreshold ?? th5;
  const gap = auto.balanceGap ?? 10;
  const limits = thW === th5 ? `${th5}%` : `${th5}% (5 hours) or ${thW}% (week)`;
  let rule;
  if (auto.strategy === "consume-first") {
    rule = `multiclaude uses the account whose week resets first. It switches at ${limits}.`;
  } else if (auto.strategy === "best") {
    rule = `multiclaude stays on one account until ${limits}. It then switches to the one with the most room.`;
  } else {
    rule = `multiclaude spreads work evenly over each week. It switches when another account lags by ${gap} points, or at ${limits}. An account whose week ends within 5\u00a0hours is used up first.`;
  }
  rule += own;
  return auto.enabled ? rule : `You switch accounts yourself. When on, ${rule}`;
}

/** Plain-word sentence for `acc.lastSwitch`. */
export function lastSwitchText(lastSwitch, nameBySlot, now = Date.now()) {
  if (!lastSwitch || lastSwitch.from == null || lastSwitch.to == null) return "";
  const fromName = nameBySlot?.get(String(lastSwitch.from)) ?? `account ${lastSwitch.from}`;
  const toName = nameBySlot?.get(String(lastSwitch.to)) ?? `account ${lastSwitch.to}`;
  const when = since(Math.max(0, now - (lastSwitch.at ?? now)));
  const r = String(lastSwitch.reason ?? "");
  let why = "";
  let m;
  if (/^auto:\s*balance:/i.test(r)) why = "because weekly use was uneven";
  else if (/^auto:\s*ending week:/i.test(r)) why = "because its week ends soon and the rest would expire";
  else if (/^auto:\s*consume-first:/i.test(r)) why = "because its week resets first";
  else if (/^auto:\s*all accounts at their lines/i.test(r)) why = "because every account was almost full";
  else if (/^auto:.*\b7d\s+\d+%/i.test(r)) why = "because the weekly limit was almost full";
  else if (/^auto:.*\b5h\s+\d+%/i.test(r)) why = "because the 5-hour limit was almost full";
  else if ((m = /^auto:.*\b([A-Za-z]+)\s+\d+%/.exec(r))) why = `because ${m[1]}’s weekly limit was almost full`;
  else if (/^auto:/i.test(r)) why = "automatically";
  return `Switched from ${fromName} to ${toName} ${when}${why ? ` ${why}` : ""}.`;
}

export { mergeState, docUsable, snapFromStatus, statusFor };
