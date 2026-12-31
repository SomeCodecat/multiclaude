// Opening things. There is one multiclaude window: whatever asks for a view of it while it is open
// turns that window to the view, so two never lie on top of each other.

import { openOverlay } from "herdr";

export const SIZE = { width: 900, height: 700 };
const W = { view: null, beat: 0, opening: 0, asked: null };
const alive = (now = Date.now()) => (W.view && now - W.beat < 4000) || now - W.opening < 1500;

/** openWindow("wallets"), openWindow("jobs", { filter: "…" }), openWindow("job", { job }). */
export function openWindow(tab = "jobs", params = {}) {
  if (alive()) {
    W.asked = { tab, params };   // the window takes it at its next look (window.js)
    return;
  }
  W.opening = Date.now();
  openOverlay({ mod: "multiclaude", kind: "dialog", ...SIZE, props: { role: "window", tab, params } });
}
export const openJob = (job) => openWindow("job", { job });

/** For the window itself: it lives, it looks for the next request, it goes. */
export function windowOpened(view) { W.view = view; W.beat = Date.now(); W.opening = 0; }
export function windowBeat(view) { if (W.view === view) W.beat = Date.now(); }
export function windowClosed(view) { if (W.view === view) W.view = null; }
/** What was asked of the open window since it last looked, or null. */
export function takeRequest(view) {
  if (W.view !== view || !W.asked) return null;
  const a = W.asked;
  W.asked = null;
  return a;
}
