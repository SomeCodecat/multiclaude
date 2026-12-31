// Mascots in the Delegates column: every delegate row (agy / codex job, Claude subagent) leads
// with a small animated Claude mascot showing what it is doing now: reading, writing, thinking,
// running commands … done. multiclaude's herdr-mascots companion (on the machine Claude Code
// runs on) keeps one herdr-core document per Claude Code terminal, mc-activity-<terminal>, with
// a mascot-studio state per actor; mascots-bridge.mjs follows them (two hc connect connections)
// into data/mascots/live/state.json, which this watches. Rows the documents don't cover (another
// machine, the companion off, finished jobs) get a pose from their own status. The time rules
// are ours (mascots-logic.js): done plays ~5 s, then the finished pose; stale documents dropped.
//
// Art: mascot-studio's mascot-assets.zip, downloaded on first run into data/mascots/assets and
// never part of this mod (Claude's character belongs to Anthropic; mascot-studio's NOTICE says
// redistribution permission is unverified). herdr has no web view but plays GIFs: <state>.gif.
// Finished rows and reduced motion (the OS setting) draw <state>.still.svg. No art (not
// downloaded yet, failed): the rows keep their ✓ / ✗ / spinner.

import { image } from "gpui-kit";
import { exec, appHome, readTextFile, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { actorIndex, nextChange, rowMascot, assetFor, titleOf } from "./mascots-logic.js";
import { vibeOf, vibeCaption } from "./vibe-logic.js";

const HOME = appHome();
const SEP = HOME.includes("\\") ? "\\" : "/";
const DATA = [HOME, "data", "mascots"].join(SEP);
const ASSETS = [DATA, "assets"].join(SEP);
const LIVE = [DATA, "live"].join(SEP);
const BRIDGE = [HOME, "mods", "multiclaude", "mascots-bridge.mjs"].join(SEP);
const ART = "data/mascots/assets/";   // image() paths resolve against the app home

// Module code is shared by every copy of this source version: one engine among them.
const ENGINE = { owner: null };
const MASCOTS = { text: null, data: null, assets: null, titles: {}, installing: false, error: null, osReduce: false, bridge: null };

const lastLine = (s) => String(s ?? "").trim().split("\n").pop() ?? "";
const parseLast = (s) => { try { return JSON.parse(lastLine(s)); } catch { return null; } };
const sleep = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));

async function loadAssets() {
  try {
    MASCOTS.assets = new Set(await fs.readdir(ASSETS));
  } catch {
    MASCOTS.assets = null;
    return;
  }
  try {
    const m = JSON.parse((await readTextFile(`${ASSETS}${SEP}gif-manifest.json`)) ?? "{}");
    for (const s of m.states ?? []) if (s?.name && s?.title) MASCOTS.titles[s.name] = s.title;
  } catch {}
}

// True when this view hasn't seen the file's current text yet.
async function loadState(view) {
  const text = await readTextFile(`${LIVE}${SEP}state.json`).catch(() => null);
  if (text === view.mascotText) return false;
  view.mascotText = text;
  if (text !== MASCOTS.text) {
    MASCOTS.text = text;
    try { MASCOTS.data = text ? JSON.parse(text) : null; } catch { /* mid-write: keep the last */ }
  }
  return true;
}

// Art on first run, the OS motion setting, then the bridge for as long as `view` owns the engine.
async function engine(view, cx) {
  await fs.mkdir(LIVE, { recursive: true }).catch(() => {});
  if (!(await fs.exists(`${ASSETS}${SEP}VERSION.json`).catch(() => false))) {
    MASCOTS.installing = true;
    MASCOTS.error = null;
    try {
      const r = await exec("node", [BRIDGE, "install", DATA], { timeout: 180_000 });
      const out = parseLast(r.stdout);
      if (!out?.ok) MASCOTS.error = `mascot art download failed: ${out?.error ?? (lastLine(r.stderr) || `exit ${r.code}`)}`;
    } catch (e) {
      MASCOTS.error = `mascots need Node.js 18+ on PATH (${e?.message ?? e})`;
    }
    MASCOTS.installing = false;
    await loadAssets();
    cx.notify();
  }
  try {
    const r = await exec("node", [BRIDGE, "motion"], { timeout: 20_000 });
    MASCOTS.osReduce = parseLast(r.stdout)?.reduce === true;
  } catch {
    MASCOTS.osReduce = false;
  }
  cx.notify();

  let backoff = 5000;
  while (ENGINE.owner === view) {
    const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const started = Date.now();
    try {
      const r = await exec("node", [BRIDGE, "watch", DATA, token], { timeout: 600_000 });
      MASCOTS.bridge = parseLast(r.stdout)?.why ?? (lastLine(r.stderr) || `exit ${r.code}`);
    } catch (e) {
      MASCOTS.bridge = String(e?.message ?? e);
    }
    if (ENGINE.owner !== view) break;
    cx.notify();   // every pass uses cx: the loop of a replaced build (a saved edit) ends here
    // It ends by itself every ~9 minutes; a quick end (busy: another bridge runs, or a failure) backs off.
    if (Date.now() - started < 5000) {
      await sleep(cx, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    } else {
      backoff = 5000;
    }
  }
}

function claim(view, cx) {
  if (ENGINE.owner) return;
  ENGINE.owner = view;
  cx.spawn(async (cx) => engine(view, cx));
}

/**
 * For a view's init: redraws `view` on news and, unless `engine` is false (a dialog that soon
 * closes), offers it as the owner of the engine (one per module version).
 */
export function mascotsInit(view, cx, { engine: own = true } = {}) {
  view.mascotText = undefined;
  view.mascotWake = null;
  if (own) {
    claim(view, cx);
    cx.timer.every(15_000, (cx) => claim(view, cx));   // take over when the owner goes
  }
  // A done that has played, an idle turning asleep: redraw only when one is due.
  cx.timer.every(1000, (cx) => {
    if (view.mascotWake != null && Date.now() >= view.mascotWake) {
      view.mascotWake = null;
      cx.notify();
    }
  });
  cx.spawn(async (cx) => {
    await fs.mkdir(LIVE, { recursive: true }).catch(() => {});
    await loadAssets();
    await loadState(view);
    cx.notify();
    for (;;) {
      try {
        await watchFolder(LIVE);
      } catch {
        await sleep(cx, 2000);
      }
      if (await loadState(view)) view.onMascots?.(cx);   // e.g. Delegates: rescan when a helper appears that no row shows yet
      cx.notify();   // every pass uses cx: a loop of a replaced build ends here
    }
  });
}

export function mascotsClose(view) {
  if (ENGINE.owner === view) ENGINE.owner = null;
}

/** The reported helpers as they show now (call once per render; sets the view's next wake-up). */
export function mascotIndex(view, now) {
  const index = actorIndex(MASCOTS.data?.docs, now);
  if (view) view.mascotWake = nextChange(index);
  return index;
}

/** What the bridge wrote last (`{ docs, inbox, status }`, see mascots-bridge.mjs), or null. */
export const bridgeState = () => MASCOTS.data;

/** A mascot by its state (a chat's main actor); null when there is no art. `still` = the pose, `tip` replaces its tooltip. */
export function mascotPic(state, { id, size = 34, still = false, detail = "", tip } = {}) {
  if (!MASCOTS.assets) return null;
  const quiet = still || MASCOTS.osReduce;
  const file = assetFor(state, MASCOTS.assets, { still: quiet });
  if (!file) return null;
  return image(ART + file).id(`mascot-${id}-${state}-${quiet ? "s" : "a"}`)
    .w(size).h(Math.round((size * 11) / 12)).flex_none().tooltip(tip ?? `${titleOf(state, MASCOTS.titles)}${detail ? `: ${detail}` : ""}`);
}

/** The publisher's actor for a row (job id, or `agent-<id>` for a subagent), or null. */
export const mascotActor = (j, index) => rowMascot(j, index).actor;

/** A row's mascot (`size` px wide, the art is 12:11), or null when there is no art: keep the glyph. */
export function mascotIcon(j, index, size = 34, ownTip) {
  if (!MASCOTS.assets) return null;
  const m = rowMascot(j, index);
  const still = !m.animate || MASCOTS.osReduce;
  const file = assetFor(m.state, MASCOTS.assets, { still });
  if (!file) return null;
  // A vibe job's mascot is captioned "<family> · <tier>" (herdr-mascots.md, Vibe jobs).
  const cap = vibeCaption(vibeOf(j, m.actor));
  const tip = ownTip ?? `${cap ? cap + ": " : ""}${titleOf(m.state, MASCOTS.titles)}${m.actor?.detail ? `: ${m.actor.detail}` : ""}`;
  // The id carries the state: a new state starts its animation from the beginning.
  return image(ART + file).id(`mascot-${j.src}:${j.id}-${m.state}-${still ? "s" : "a"}`)
    .w(size).h(Math.round((size * 11) / 12)).flex_none().tooltip(tip);
}
