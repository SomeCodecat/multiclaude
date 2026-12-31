// The full answer of one job, for the times it is the result itself (research, a review).
import { div } from "gpui-kit";
import { v_flex, TextView } from "gpui-base";
import { agentFiles, jobFiles, source } from "./lib.js";
import { plainLine, titleOf } from "./jobs-data.js";
import { facts } from "./job-row.js";
import { button, empty, link, notice, page } from "./ui.js";
import { failText } from "./words.js";
import { jobKey } from "./jobs-data.js";

const LONG = 20000;

export class JobPage {
  init(cx, { job }, win) {
    this.win = win;
    this.j = job;
    this.load(cx);
  }
  close() { this.closed = true; }

  load(cx) {
    const j = this.j, src = source(j.src);
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const got = j.delegate === "claude" ? await agentFiles(src, j.file) : await jobFiles(src, j.id, { lines: 1 });
        if (this.closed) return;
        // A failed read comes back as its message in the only log line.
        if (!got.md && (j.delegate === "claude" ? /error:|node:|connection lost|permission denied|no such file/i.test(got.log?.[0] ?? "") : !got.meta)) throw new Error(got.log?.[0] || "Couldn’t load the answer. Try again.");
        this.md = got.md ?? "";
      } catch (e) {
        if (this.closed) return;
        this.error = plainLine(failText(e), "Couldn’t load the answer. Try again.");
      }
      cx.notify();
    });
  }

  render(t) {
    const j = this.j, info = facts(j, Date.now()), md = this.md;
    return page("job-page")
      .child(link(t, "job-back", "Back", (_e, cx) => this.win.back(cx)))
      .child(v_flex().flex_none().gap(4)
        .child(div().id("job-title").truncate().tooltip(titleOf(j)).text_size(15).font_semibold().child(titleOf(j)))
        .child(div().id("job-facts").truncate().tooltip(info).text_color(t.muted).child(info)))
      .child(this.error ? notice(t, "bad", this.error, button(t, "job-retry", "Try Again", (_e, cx) => { this.load(cx); cx.notify(); }))
        : md == null ? empty(t, "Loading…") : !md ? empty(t, "This job saved no answer")
          : TextView.markdown(`answer-${jobKey(j)}`, md.length > LONG ? `${md.slice(0, LONG)}\n\n… and ${md.length - LONG} more characters` : md).selectable(true).scrollable(false));
  }
}
