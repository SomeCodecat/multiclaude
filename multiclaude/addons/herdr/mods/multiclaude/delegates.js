// The right column's jobs, with chat cards when the layout has no separate chat list.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { nextCommand, notify, run, theme } from "herdr";
import { phaseOf } from "./actions.js";
import { ChatCards } from "./chats.js";
import { chatsApart, columnHead, columnHidden, narrow } from "./column.js";
import { context, isLive, settingsOf, showColumn } from "./lib.js";
import { offline } from "./machines.js";
import { mascotIndex, mascotsClose, mascotsInit } from "./mascots.js";
import { openWindow } from "./nav.js";
import { button, chip, empty, iconButton, link, notice } from "./ui.js";
import { outcome, statusOf, who } from "./words.js";
import { background, feed, group, helpersChanged, jobKey, lookedIds, markLooked, refresh, sentence, titleOf, watchJobs } from "./jobs-data.js";
import { copyRow, jobRow, place, railJob } from "./job-row.js";
import { JobCard } from "./job-card.js";

const SCOPE = "mc.jobs.scope";
const allJobs = () => openWindow("jobs");

// A change is announced only once, even when two panes see the same scan.
let previous, lastEnd = 0;
const warned = new Set();

function announce(j, warning) {
  const o = outcome(j);
  notify({
    title: titleOf(j), body: `${who(j).text}: ${warning ? "almost out of time" : o.state === "done" ? "done" : sentence(j)}${place(j) ? ` (${place(j)})` : ""}`,
    level: warning || o.tone === "bad" ? "warning" : o.tone === "good" ? "success" : "info",
    timeout: warning ? 12000 : 8000, action: { name: "layout.show", args: { id: "multiclaude" } },
  });
}

function react(jobs, settings) {
  if (!jobs || previous === jobs) return;
  const before = previous;
  previous = jobs;
  if (!before) return;
  const was = new Map(before.map((j) => [jobKey(j), j]));
  let started = false;
  for (const j of jobs) {
    const key = jobKey(j), old = was.get(key);
    const outside = j.shadowOf && statusOf(j) === "OUTSIDE";
    if (background(j) && !outside) continue;
    if (isLive(j)) {
      if (!old) started = true;
      if (settings.notify && j.warn && !warned.has(key)) {
        warned.add(key);
        announce(j, true);
      }
    } else if (old && isLive(old)) {
      warned.delete(key);
      if (!background(j) && !columnHidden()) lastEnd = Date.now();
      if (settings.notify && !j.workflow && !phaseOf(`stop-${key}`)) announce(j, false);   // a workflow has dozens of helpers: no message for each
        // stopped by hand: the press has said so
    }
  }
  if (started && settings.showOnStart && columnHidden()) showColumn();
}

function header(t) {
  const names = offline().map((m) => m.label).join(", ");
  return columnHead(t, [
    div().pl(16).flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child("Jobs"),
    ...(names ? [div().id("jobs-offline").p(6).cursor_pointer().tooltip(`Can’t reach ${names}. Jobs there don’t show here.`)
      .on_click(() => openWindow("setup")).child(div().size(6).rounded(3).bg(t.dim))] : []),
    iconButton(t, "jobs-all", "layers", allJobs, "Show all jobs"),
  ]);
}

export class Delegates {
  card = new JobCard();   // the row that is unfolded

  init(cx) {
    this.feed = feed;
    this.here = localStorage.getItem(SCOPE) !== "all";
    this.chats = new ChatCards();
    this.handle = cx.focus_handle();
    mascotsInit(this, cx);
    this.timer = watchJobs(cx, () => this.update());
    this.update();
    cx.spawn(async (cx) => {
      for (;;) {
        if (await nextCommand() === "focus") this.handle.focus();
        cx.notify();
      }
    });
  }

  update() {
    const settings = settingsOf();
    const { jobs, error } = this.feed;
    react(jobs, settings);
    if (!lastEnd || !settings.hideIdle || this.over || error || columnHidden()) return;
    if (Date.now() - lastEnd < settings.hideIdle * 1000 || jobs?.some((j) => !background(j) && isLive(j))) return;
    lastEnd = 0;
    run("layout.hide", { id: "multiclaude" });
  }

  close() {
    this.timer?.cancel?.();
    mascotsClose(this);
  }

  onMascots(cx) {
    helpersChanged(cx, mascotIndex(null, Date.now()).keys());
  }

  keys(e, cx) {
    const k = e.keystroke ?? e.key;
    if (k === "o") allJobs();
    else if (k === "r") refresh(cx);
    else return false;
    return true;
  }

  rail(t, now, mascots) {
    const cells = chatsApart() ? [] : this.chats.railCells(t, now, { view: this });
    const { running, look } = group(this.feed.jobs ?? [], { looked: lookedIds(), now });
    cells.push(...running.map((j) => railJob(t, j, mascots)));
    if (look.length) cells.push(div().id("rail-look").w(36).h(30).flex_none().text_center().font_semibold().text_color(t.blocked)
      .cursor_pointer().tooltip("Jobs that need review").on_click(() => openWindow("jobs", { filter: "look" })).child(String(look.length)));
    return cells;
  }

  scope(t) {
    return h_flex().flex_none().px(16).py(5).gap(6).children(["This Project", "All"].map((label, i) =>
      chip(t, `jobs-scope-${i}`, label, this.here === !i, (_e, cx) => {
        this.here = !i;
        localStorage.setItem(SCOPE, this.here ? "here" : "all");
        cx.notify();
      })));
  }

  list(t, now, ctx, mascots, cx) {
    const { jobs, error } = this.feed;
    const body = v_flex().id("jobs-list").flex_1().min_h(0).pb(12).overflow_y_scrollbar();
    if (!jobs) return body.child(empty(t, "Loading…"));
    const { running, look, finished, waiting, copies } = group(jobs, { ctx, here: this.here, looked: this.card.looked(), now });
    const mixed = !(this.here && ctx?.folder);
    const block = (title, rows, right, where = mixed) => {
      if (!rows.length) return;
      body.child(h_flex().flex_none().px(16).pt(10).pb(4).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(title))
        .when(right, (el) => el.child(right)));
      const look = (key) => ({
        mascots, where, hovered: this.hovered === key, card: this.card, cx,
        onHover: (over, cx) => {
          if (over) this.hovered = key;
          else if (this.hovered === key) this.hovered = null;
          cx.notify();
        },
      });
      for (const j of rows) {
        body.child(jobRow(t, j, now, look(jobKey(j))));
        for (const copy of copies.get(jobKey(j)) ?? []) body.child(copyRow(t, copy, now, look(jobKey(copy))));
      }
    };
    if (error) body.child(notice(t, "bad", error, button(t, "jobs-retry", "Try Again", (_e, cx) => refresh(cx))));
    block("Running", running);
    block("Running in Other Projects", waiting, null, true);
    block("Needs Review", look, link(t, "jobs-seen", "Mark as Seen", (_e, cx) => { markLooked(look); cx.notify(); }));
    block("Finished", finished.slice(0, 12));
    if (finished.length > 12) body.child(div().pl(16).child(link(t, "jobs-more", "Show All Jobs", allJobs)));
    if (!error && !running.length && !look.length && !finished.length && !waiting.length) {
      body.child(empty(t, "No jobs yet", "Jobs appear here when Claude hands over work.").px(12));
    }
    return body;
  }

  render(cx) {
    const t = theme(), now = Date.now(), mascots = mascotIndex(this, now);
    const root = v_flex().id("delegates").track_focus(this.handle).size_full().min_h(0).bg(t.chrome).text_size(12.8)
      .on_mouse_down("left", () => this.handle.focus()).on_hover((over) => { this.over = over; })
      .on_key_down((e, cx) => { if (this.keys(e, cx)) cx.stop_propagation(); });
    if (narrow()) {
      const cells = this.rail(t, now, mascots);
      return root.items_center().child(columnHead(t)).when(cells.length, (el) => el.child(
        v_flex().id("rail-list").w(40).flex_1().min_h(0).gap(6).items_center().overflow_y_scrollbar().children(cells)));
    }
    const ctx = context();
    const chats = chatsApart() ? null : this.chats.section(t, now, { view: this });
    return root.child(header(t)).when(chats, (el) => el.child(chats))
      .when(ctx?.folder, (el) => el.child(this.scope(t)))
      .child(this.list(t, now, ctx, mascots, cx));
  }
}
