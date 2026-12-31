// Every button that does something, in one place and one way: a press shows that it works, a second
// press meanwhile does nothing, what changes or deletes something asks once more, and the end is
// said in plain words, good or bad. An action checks its own result instead of trusting an exit code.
//
//   press(cx, { key, run, confirm?, toast?, after? })     run(cx) → { ok, text } (or throws)
//   actionButton(t, { key, label, doing, … })             draws it with its state
//   actions.*                                             what they run; no drawing, no view

import { notify } from "herdr";
import { lasting } from "./work.js";
import {
  source, can, labelOf, plugin, pluginJson, jobFiles, scan, isLive, cancelJob, extendJob, closeWorktree, clearFinished, clearTranscripts,
} from "./lib.js";
import { check } from "./machines.js";
import { failText, plural, duration } from "./words.js";
import { button } from "./ui.js";

const STATE = new Map();   // key → { phase: "armed" | "busy" | "ok" | "bad", text, at }
const ARMED = 4000, SHOWN = 6000;
const TWICE = 350;   // a double click is one press, not a question and its answer
/** What the button `key` shows now: null, or { phase, text }. */
export function phaseOf(key) {
  const s = STATE.get(key), life = { armed: ARMED, ok: SHOWN, bad: SHOWN }[s?.phase];
  if (s?.phase === "busy" && s.ticket?.gone) { STATE.delete(key); return null; }   // cut off with its view
  if (life && Date.now() - s.at >= life) { STATE.delete(key); return null; }   // also when its view was closed before it could tidy up
  return s ?? null;
}
export const isBusy = (key) => phaseOf(key)?.phase === "busy";
// The app has no setTimeout; a wait inside an action goes by the action's own cx and no view.
const wait = (cx, ms) => new Promise((r) => cx.timer.after(ms, () => r(), { owner: null }));

function drop(cx, key, entry, ms) {
  cx.timer.after(ms, (cx) => { if (STATE.get(key) === entry) { STATE.delete(key); cx.notify(); } });
}

/** For a button's on_hover: once the mouse leaves it, the question is taken back and the button is as before. */
export const disarm = (key) => (over, cx) => {
  if (over || STATE.get(key)?.phase !== "armed") return;
  STATE.delete(key);
  cx?.notify?.();
};

/** One press on an action. Returns false when it only armed the question or is running already. */
export function press(cx, { key, run, confirm, toast = "always", title, after }) {
  const s = phaseOf(key);
  if (s?.phase === "busy" || (s?.phase === "armed" && Date.now() - s.at < TWICE)) return false;
  if (confirm && s?.phase !== "armed") {
    const entry = { phase: "armed", at: Date.now() };
    STATE.set(key, entry);
    drop(cx, key, entry, ARMED);
    cx.notify();
    return false;
  }
  const busy = { phase: "busy", at: Date.now() };
  STATE.set(key, busy);
  cx.notify();
  // The work goes to a view that stays (work.js): closing the window or the menu neither cuts it off nor
  // leaves its button busy for good. Only the redraw at the end belongs to the view that was pressed.
  let ended;
  const end = new Promise((done) => { ended = done; });
  busy.ticket = lasting(cx, async (cx) => {
    let r;
    try { r = await run(cx); } catch (e) { r = { ok: false, text: failText(e) }; }
    const entry = { phase: r?.ok === false ? "bad" : "ok", text: r?.text ?? "", at: Date.now() };
    STATE.set(key, entry);
    if (toast === "always" || (toast === "bad" && entry.phase === "bad")) notify({
      title: entry.phase === "bad" ? (title ? `Couldn’t ${title[0].toLowerCase()}${title.slice(1)}` : "Something went wrong") : r?.title ?? title ?? "Done", body: entry.text,
      level: entry.phase === "bad" ? "warning" : "success", timeout: entry.phase === "bad" ? 9000 : 5000 });
    ended({ r, entry });
  });
  cx.spawn(async (cx) => {
    const { r, entry } = await end;
    try { after?.(r, cx); } catch {}
    cx.notify();
    drop(cx, key, entry, SHOWN);
  });
  return true;
}

/** `title` says what the press does ("Refresh limits"), for the toast "Couldn’t refresh limits". A button for press(): `label`, `doing` while it runs, `confirm` as the question on the second press. */
export function actionButton(t, spec) {
  const s = phaseOf(spec.key);
  const label = s?.phase === "busy" ? `${spec.doing ?? "Working"}…` : s?.phase === "armed" ? spec.confirm : spec.label;
  return button(t, `act-${spec.key}`, label, (_e, cx) => press(cx, spec), { onHover: spec.confirm && disarm(spec.key),
    small: spec.small, hot: s ? undefined : spec.hot, tip: s?.text || spec.tip, primary: spec.primary && s?.phase !== "armed", danger: spec.danger || s?.phase === "armed" || s?.phase === "bad", disabled: s?.phase === "busy" || spec.disabled });
}

const lastLine = (r) => failText(r);
const good = (text, more) => ({ ok: true, text, ...more });
const bad = (text) => ({ ok: false, text });
const jobNow = async (src, id) => (await scan(src, { limit: 60, tail: 0, agents: false })).jobs.find((j) => j.id === id) ?? null;

export const actions = {
  /** Stops a running job and waits until it has ended. */
  async stop(j, cx) {
    const src = source(j.src);
    const r = await cancelJob(src, j);
    if (r.code !== 0) return bad(lastLine(r));
    for (let i = 0; i < 8; i++) {
      await wait(cx, 1000);
      const now = await jobNow(src, j.id).catch(() => null);
      if (now && !isLive(now)) return good(j.label, { title: "Stopped" });
    }
    return good(`${j.label} will stop shortly`, { title: "Stopping" });
  },

  /** More time for a running job; good only once its runner has taken it. */
  async moreTime(j, cx, seconds = 300) {
    const src = source(j.src);
    const before = (await jobFiles(src, j.id, { lines: 1, answer: false })).meta?.timeout ?? null;
    const r = await extendJob(src, j.id, seconds);
    if (r.code !== 0) return bad(lastLine(r));
    for (let i = 0; i < 6; i++) {
      await wait(cx, 1000);
      const now = (await jobFiles(src, j.id, { lines: 1, answer: false })).meta;
      if (now && now.status !== "running") return bad("The job already ended");
      if (now?.timeout && now.timeout !== before) return good(`${j.label} can now run for ${duration(now.timeout)}`, { title: `Added ${Math.round(seconds / 60)}\u00a0minutes` });
    }
    return bad("The job didn’t accept the extra time. Try again.");
  },

  /** Brings an edit job's changes from its own worktree into the project (not committed), or throws them away. */
  async takeOver(j) {
    const r = await closeWorktree(source(j.src), j.id, true);
    return r.code === 0 ? good("Your project has the changes. They’re not committed yet.", { title: "Changes applied" }) : bad(lastLine(r));
  },
  async throwAway(j) {
    const r = await closeWorktree(source(j.src), j.id, false);
    return r.code === 0 ? good(j.label, { title: "Changes discarded" }) : bad(lastLine(r));
  },

  /** Deletes the finished jobs of one machine. `anyway`: also when their tokens could not be counted first. */
  async clear(srcName, { anyway = false } = {}) {
    try {
      const { gone, kept } = await clearFinished(source(srcName), { anyway });
      return good(`Deleted ${plural(gone, "job")} on ${labelOf(srcName)}.${kept ? ` Kept ${plural(kept, "job")} with unapplied changes.` : ""}`, { title: "Finished jobs deleted" });
    } catch (e) {
      if (e?.uncounted) return { ok: false, uncounted: true, text: `Your jobs are still there. Counting their tokens failed (${e.why}).` };
      throw e;
    }
  },

  /** Deletes only the full transcripts of one machine's finished jobs. */
  async clearTranscripts(srcName) {
    const { gone, bytes } = await clearTranscripts(source(srcName));
    if (!gone) return good(`${labelOf(srcName)} has no transcripts of finished jobs`, { title: "Nothing to delete" });
    return good(`Deleted ${plural(gone, "transcript")} on ${labelOf(srcName)} and freed ${bytes < 1e5 ? "less than 0.1" : (bytes / 1e6).toFixed(1)}\u00a0MB. The jobs and their answers are still there.`, { title: "Transcripts deleted" });
  },

  // ── wallets and accounts ──
  async switchAccount(srcName, a) {
    const r = await plugin(source(srcName), "scripts/accounts.mjs", ["switch", String(a.slot)], { timeout: 60000 });
    if (r.code !== 0) return bad(lastLine(r));
    const now = await pluginJson(source(srcName), "scripts/accounts.mjs", ["list", "--json"], { timeout: 45000 }).catch(() => null);
    const active = now?.accounts?.find((x) => x.active);
    if (active && String(active.slot) !== String(a.slot)) return bad(`Account ${active.slot} is still active. Try again.`);
    return good(`Every chat on ${labelOf(srcName)} now uses ${a.alias || a.email || `account ${a.slot}`}`, { title: "Account switched" });
  },
  async setAuto(srcName, on) {
    const r = await plugin(source(srcName), "scripts/accounts.mjs", ["config", "set", "auto.enabled", on ? "true" : "false"], { timeout: 30000 });
    return r.code === 0 ? good(on ? "multiclaude switches before an account is full" : "Your account stays the same until you switch it", { title: `Automatic switching is ${on ? "on" : "off"}` }) : bad(lastLine(r));
  },

  // ── setup ──
  /** 3.0: one row's own fix. */
  async fix(srcName, id) {
    const r = await plugin(source(srcName), "scripts/setup.mjs", ["fix", id], { timeout: 180000 });
    return r.code === 0 ? good(lastLine(r.stdout), { title: "Fixed" }) : bad(lastLine(r));
  },
  async addon(srcName, name, add, title = name) {
    const old = !can(source(srcName), "setup-status");
    const r = await plugin(source(srcName), "scripts/setup.mjs", [old ? "companions" : "addons", add ? "add" : "remove", name], { timeout: 180000 });
    // 2.22 ends with an error when anything else on the machine needs attention, so its own list decides.
    const row = old && r.code !== 0 ? (await pluginJson(source(srcName), "scripts/setup.mjs", ["companions", "--json"], { timeout: 60000 }).catch(() => null))?.companions?.find((x) => x.name === name) : null;
    return r.code === 0 || (row && Boolean(row.enabled) === add) ? good(add ? "New chats will use it" : "New chats won’t use it", { title: `${title} ${add ? "added" : "removed"}` }) : bad(lastLine(r));
  },
  /** One tiny task to every provider: does it really answer? */
  async smoke(srcName) {
    const r = await plugin(source(srcName), "scripts/probe.mjs", ["--smoke"], { timeout: 240000 });
    return r.code === 0 ? good("", { title: "Test finished", output: r.stdout }) : { ...bad(lastLine(r)), output: r.stdout };
  },
  /** multiclaude's usage bars in Claude Code's own status line. */
  async statusRows(srcName, on) {
    const r = await plugin(source(srcName), "scripts/usage-snapshot.mjs", ["--wallet-rows", on ? "on" : "off"], { timeout: 20000 });
    return r.code === 0 ? good(`Changes on ${labelOf(srcName)} at the next status line update`, { title: `Status line limits are ${on ? "on" : "off"}` }) : bad(lastLine(r));
  },
  async lookAgain(name) {
    await check(name);
    const m = source(name);
    return m.state === "ready" ? good(`multiclaude ${m.plugin?.version}`, { title: `${m.label} is connected` }) : m.state === "none" ? good("multiclaude isn’t installed there", { title: `${m.label} is connected` }) : bad(m.why ?? "No answer. Check that the machine is on.");
  },
};
