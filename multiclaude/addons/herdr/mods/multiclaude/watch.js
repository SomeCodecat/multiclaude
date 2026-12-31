// Watching a job at work: a dialog with a small bar on top and the plugin's own viewer below it
// (scripts/watch.mjs in a terminal of the job's machine). For jobs of every provider and for Claude's
// helpers, running or finished. The terminal ends with the dialog.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { hc, home, openOverlay, theme } from "herdr";
import { actionButton } from "./actions.js";
import { can, elapsed, isLive, labelOf, PRELUDE, source } from "./lib.js";
import { feed, jobKey, refresh, titleOf, watchJobs } from "./jobs-data.js";
import { control, hasControls, place, priceOf, setWatching } from "./job-row.js";
import { closeSelf, glyph, icon, whoLine } from "./ui.js";
import { duration, failText, runTime } from "./words.js";

const known = (j) => Boolean(j.delegate === "claude" ? j.file : j.id);
export const canWatch = (j) => can(source(j.src), "watch") && known(j);
/** Why a job cannot be watched, when an update of its machine would help; else null. */
export const watchNeeds = (j) => { const src = source(j.src); return src.plugin?.version && known(j) && !can(src, "watch") ? `To watch this job, update multiclaude on ${labelOf(j.src)} to 3.0` : null; };

/** Starts the viewer and opens the dialog → { ok, text }. */
export async function watch(j) {
  const src = source(j.src), root = String(src.plugin?.viewer ?? "").replace(/\\/g, "/"), what = j.delegate === "claude" ? j.file : j.id;
  const start = ["run", "--bg", "--json", "--rm", "--no-parent", "--no-notify", "--label", `mc.watch=${String(j.id).replace(/[^\w.-]/g, "")}`];
  const r = await hc(src.local ? [...start, "--cwd", home(), "--", "node", `${root}/scripts/watch.mjs`, what, "--no-title"]
    : [...start, "--on", src.on, "--", "sh", "-c", `${PRELUDE}\nexec "$NODE" "$1/scripts/watch.mjs" "$2" --no-title`, "sh", root, what]);
  let terminal = null;
  try { terminal = JSON.parse(r.stdout).address; } catch {}
  if (r.code !== 0 || !terminal) return { ok: false, text: failText(r) };
  openOverlay({ kind: "dialog", width: 0.74, height: 0.88, layout: { type: "column", divider: { width: 1, color: "border" }, children: [
    { type: "block", id: "watch-bar", size: { px: 54 }, content: { mod: "multiclaude", props: { role: "watch", job: j, terminal } } },
    { type: "block", id: "terminal", content: { terminal } },
  ] } });
  return { ok: true };
}

/** What a press does, for a button in a card or a row. `leave`: closes the window the button is in, so two never lie on each other. */
export const watchSpec = (j, leave) => ({
  key: `watch-${jobKey(j)}`, label: isLive(j) ? "Watch" : "View Steps", doing: "Opening", title: "Open the live view", toast: "bad",
  tip: isLive(j) ? "Watch it work: what it says, runs, and changes" : "See what it said, ran, and changed",
  run: async () => { const r = await watch(j); if (r.ok) leave?.(); return r; },
});

setWatching({ canWatch, watchNeeds, watchSpec });

/** The bar above the terminal. */
export class WatchBar {
  init(cx, { job, terminal }) {
    this.j = job;
    this.terminal = terminal;
    watchJobs(cx, (cx) => { if (isLive(this.now())) cx.notify(); });
  }
  now() { return (feed.jobs ?? []).find((x) => jobKey(x) === jobKey(this.j)) ?? this.j; }
  async close() { await hc(["kill", this.terminal]).catch(() => null); }

  render(cx) {
    const t = theme(), j = this.now(), live = isLive(j);
    const facts = [place(j), live ? runTime(elapsed(j, Date.now()), j.timeout) : duration(elapsed(j, Date.now())), priceOf(j)].filter(Boolean).join(" · ");
    return h_flex().id("watch-bar").size_full().px(14).gap(10).items_center().bg(t.popover).text_size(12.8).text_color(t.foreground)
      .child(glyph(t, j.status, 14))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().font_semibold().child(titleOf(j)))
        .child(h_flex().min_w(0).gap(8).items_center().text_size(11.8).text_color(t.dim)
          .child(whoLine(t, j, { size: 11.8 }))
          .child(div().flex_none().child(facts))))
      .when(live && hasControls(j), (el) => el.children([control(j, false, (_r, cx) => refresh(cx)), control(j, true, (_r, cx) => refresh(cx))].map((s) => actionButton(t, s))))
      .child(div().id("watch-close").flex_none().p(5).rounded(6).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Close (Esc)").on_click((_e, cx) => { cx.stop_propagation(); closeSelf(); }).child(svg(icon("x")).size(14)));
  }
}
