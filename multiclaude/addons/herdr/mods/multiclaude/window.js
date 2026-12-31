// The multiclaude window: one frame, a tab per subject, and the page of one job, which belongs to
// the Jobs tab. The frame draws the tabs, the machine picker and the footer with the tab's keys.
//
// A tab is a class: init(cx, params, win), render(t, cx) → its body, and optionally
//   keys(e, cx) → true when it used the key · hints() → [[key, what]] for the footer
//   onMachine(cx) when the machine picker moved · show(params, cx) when asked for again · close()
//   static machine = true when it shows one machine (the frame draws the picker) · typing() while a text field has focus
// `win`: { src, setSrc(name, cx), go(tab, params, cx), back(cx) }.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme } from "herdr";
import { sources, context, LOCAL } from "./lib.js";
import { allMachines, trouble } from "./machines.js";
import { icon, chip, closeSelf } from "./ui.js";
import { openWindow, windowOpened, windowBeat, windowClosed, takeRequest } from "./nav.js";
import { JobsTab } from "./tab-jobs.js";
import { WalletsTab } from "./tab-wallets.js";
import { ModelsTab } from "./tab-models.js";
import { ResultsTab } from "./tab-results.js";
import { SetupTab } from "./tab-setup.js";
import { SettingsTab } from "./tab-settings.js";
import { HelpTab } from "./tab-help.js";
import { JobPage } from "./page-job.js";

export const TABS = [
  ["jobs", "Jobs", JobsTab, "Running and finished jobs"],
  ["wallets", "Limits", WalletsTab, "Every limit, your Claude accounts, and usage"],
  ["models", "Models", ModelsTab, "Which model does which work"],
  ["results", "Results", ResultsTab, "How each model performs and why jobs fail"],
  ["setup", "Setup", SetupTab, "Check connections and fix problems"],
  ["settings", "Settings", SettingsTab, "Right column, notifications, and status line"],
  ["help", "Help", HelpTab, "How multiclaude works, and your shortcuts"],
];
const PAGES = { job: ["jobs", "Job", JobPage] };
const classOf = (id) => TABS.find((x) => x[0] === id)?.[2] ?? PAGES[id]?.[2] ?? JobsTab;

export class Window {
  init(cx, p) {
    const here = context()?.src;
    const all = sources();
    this.src = p.params?.src ?? (all.some((m) => m.name === here) ? here : all[0]?.name ?? LOCAL.name);
    this.kept = {};   // tab id → its view, so going back finds it as it was
    this.trail = [];
    this.win = {
      get src() { return self.src; },
      setSrc: (name, cx) => this.setSrc(name, cx),
      go: (tab, params, cx) => this.go(tab, params, cx),
      back: (cx) => this.back(cx),
      close: () => closeSelf(own),
    };
    const self = this, own = props()?.overlay;
    this.handle = cx.focus_handle();
    windowOpened(this);
    this.go(p.tab ?? "jobs", p.params ?? {}, cx);
    cx.timer.after(200, () => { if (!this.view?.typing?.()) this.handle.focus(); });
    cx.timer.every(1000, () => windowBeat(this));
    // Looked up on the window's own timer: turned from inside the menu's key press, a tab's reading would
    // belong to the menu and end with it (it closes at once), and the tab would say "Reading…" for good.
    cx.timer.every(80, (cx) => {
      const a = takeRequest(this);
      if (a) this.go(a.tab, a.params, cx);
    });
  }

  close(cx) {
    windowClosed(this);
    for (const v of Object.values(this.kept)) v.close?.(cx);
  }

  /** To a tab or page. A page is made new each time; a tab is kept. */
  go(id, params = {}, cx) {
    if (!TABS.some((x) => x[0] === id) && !PAGES[id]) id = "jobs";
    if (params?.src && params.src !== this.src) this.src = params.src;
    if (this.at && this.at !== id) this.trail = [...this.trail.filter((x) => x !== id), this.at].slice(-8);
    if (PAGES[id]) { this.kept[id]?.close?.(cx); delete this.kept[id]; }
    this.at = id;
    if (this.kept[id]) this.kept[id].show?.(params, cx);
    else {
      const v = new (classOf(id))();
      this.kept[id] = v;
      v.src = this.src;
      v.init?.(cx, params, this.win);
    }
    this.view = this.kept[id];
    if (this.view.src !== this.src && classOf(id).machine) { this.view.src = this.src; this.view.onMachine?.(cx); }
    if (!this.view.typing?.()) this.handle.focus();
    cx?.notify?.();
  }

  back(cx) {
    const to = this.trail.pop();
    if (!to) return this.go(PAGES[this.at]?.[0] ?? "jobs", {}, cx);
    const rest = this.trail;
    this.go(to, {}, cx);
    this.trail = rest;
  }

  setSrc(name, cx) {
    if (name === this.src) return;
    this.src = name;
    this.view.src = name;
    this.view.onMachine?.(cx);
    cx.notify();
  }

  step(dir, cx) {
    const at = TABS.findIndex((x) => x[0] === (PAGES[this.at]?.[0] ?? this.at));
    this.go(TABS[(at + dir + TABS.length) % TABS.length][0], {}, cx);
  }

  render(cx) {
    const t = theme();
    const page = PAGES[this.at];
    const lit = page ? page[0] : this.at;
    const Tab = classOf(this.at);
    const all = sources();
    const alarm = allMachines().some((m) => m.state === "ready" && trouble(m));
    const hints = [...(page ? [["Esc", "close"], ["Backspace", "back"]] : [["← →", "tabs"], ["Esc", "close"]]), ...(this.view.hints?.() ?? [])];
    return v_flex().id("mc-window").track_focus(this.handle).size_full().bg(t.popover).text_size(12.8).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (this.view.keys?.(e, cx)) { cx.stop_propagation(); return cx.notify(); }
        if (this.view.typing?.()) return;
        const k = e.key;
        if (k === "right" || k === "left") this.step(k === "right" ? 1 : -1, cx);
        else if (k === "backspace" && (page || this.trail.length)) this.back(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().h(50).flex_none().px(14).gap(4).items_center().border_b(1).border_color(t.border)
        .children(TABS.map(([id, label, , what]) => div().id(`tab-${id}`).flex_none().h(28).px(10).rounded(7).flex().items_center().gap(5).text_size(12.8).cursor_pointer()
          .text_color(lit === id ? t.foreground : t.muted).when(lit === id, (el) => el.bg(t.selected).font_semibold())
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(what)
          .on_click((_e, cx) => { cx.stop_propagation(); this.go(id, {}, cx); })
          .child(label)
          .when(id === "setup" && alarm, (el) => el.child(div().size(6).rounded(3).bg(t.ansi3)))))
        .child(div().flex_1())
        .child(div().id("w-close").flex_none().p(5).rounded(6).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Close (Esc)").on_click((_e, cx) => { cx.stop_propagation(); closeSelf(); }).child(svg(icon("x")).size(14))))
      .when(Boolean(Tab.machine) && all.length > 1, (el) => el.child(h_flex().flex_none().px(16).pt(10).gap(6).items_center()
        .children(all.map((m) => chip(t, `src-${m.name}`, m.label, this.src === m.name, (_e, cx) => this.setSrc(m.name, cx), `Show ${m.label}`)))))
      .child(v_flex().id(`body-${this.at}`).flex_1().min_h(0).child(this.view.render(t, cx)))
      .child(h_flex().h(28).flex_none().px(16).gap(14).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .children(hints.map(([k, what]) => h_flex().gap(5).child(div().text_color(t.muted).child(k)).child(what))));
  }
}
export { openWindow };
