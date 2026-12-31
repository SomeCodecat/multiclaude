// The multiclaude menu: a 560 px popup opened with a key, as tall as its content,
// jumping straight to a tab of the window or an action.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run } from "herdr";
import { focusedChat, sendToAgent } from "./lib.js";
import { press } from "./actions.js";
import { failText } from "./words.js";
import { openWindow } from "./nav.js";
import { icon, closeSelf } from "./ui.js";

async function handWorkOver(to) {
  const r = await sendToAgent(to, "/multiclaude:orchestrate");
  return r.code === 0
    ? { ok: true, title: "Ready to hand over work", text: "Claude can give your next task to another model." }
    : { ok: false, text: failText(r) };
}

export function menuEntries(agent) {
  const hasAgent = Boolean(agent);
  return [
    { id: "jobs", key: "j", icon: "clock", label: "Jobs", what: "Running and finished jobs", go: () => openWindow("jobs") },
    { id: "wallets", key: "w", icon: "layers", label: "Limits", what: "Every limit, your Claude accounts, and usage", go: () => openWindow("wallets") },
    { id: "models", key: "m", icon: "git-compare", label: "Models", what: "Which model does which work", go: () => openWindow("models") },
    { id: "results", key: "r", icon: "file-text", label: "Results", what: "How each model performs and why jobs fail", go: () => openWindow("results") },
    { id: "setup", key: "s", icon: "circle-check", label: "Setup", what: "Check connections and fix problems", go: () => openWindow("setup") },
    { id: "settings", key: ",", icon: "settings", label: "Settings", what: "Right column, notifications, and status line", go: () => openWindow("settings") },
    { divider: true },
    {
      id: "orchestrate",
      key: "o",
      icon: "square-pen",
      label: "Let This Chat Hand Over Work",
      what: hasAgent ? "Claude can then give tasks to other models" : "Select a chat first",
      disabled: !hasAgent,
      go: (cx) => press(cx, { key: "orchestrate", title: "Hand over work", run: () => handWorkOver(agent) }),
    },
    { id: "projects", key: "p", icon: "folder", label: "Open Project", what: "Your project folders on every machine", go: () => run("mod.open", { name: "mc-projects" }) },
    { id: "column", key: "c", icon: "panel-right", label: "Toggle Right Column", what: "Show or hide jobs and limits", go: () => run("layout.toggle", { id: "multiclaude" }) },
  ];
}

const HELP_ENTRY = { id: "help", key: "h", go: () => openWindow("help") };
const ROW_H = 32;
const DIV_H = 9;

export class Menu {
  init(cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(150, () => this.handle.focus());
  }

  go(item, cx) {
    if (!item || item.disabled) return;
    closeSelf();
    item.go(cx);
  }

  render() {
    const t = theme();
    const agent = focusedChat();
    const entries = menuEntries(agent);
    const items = entries.filter((e) => !e.divider);
    if (this.at >= items.length) this.at = 0;
    const listHeight = items.length * ROW_H + entries.filter((e) => e.divider).length * DIV_H;

    return v_flex()
      .id("mc-menu")
      .track_focus(this.handle)
      .w(560)
      .p(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") { cx.stop_propagation(); return closeSelf(); }
        if (k === "down") this.at = (this.at + 1) % items.length;
        else if (k === "up") this.at = (this.at + items.length - 1) % items.length;
        else if (k === "enter") { cx.stop_propagation(); return this.go(items[this.at], cx); }
        else if (k === HELP_ENTRY.key) { cx.stop_propagation(); return this.go(HELP_ENTRY, cx); }
        else {
          const hit = items.find((i) => i.key === k);
          if (!hit) return;
          cx.stop_propagation();
          return this.go(hit, cx);
        }
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().px(8).pt(4).pb(8).gap(8).items_center()
        .child(div().flex_1().text_size(14).font_semibold().text_color(t.foreground).child("multiclaude"))
        .child(div().id("menu-help").size(24).rounded(6).flex().items_center().justify_center()
          .text_size(12.5).font_semibold().text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Help (h)")
          .on_click((_e, cx) => { cx.stop_propagation(); this.go(HELP_ENTRY, cx); })
          .child("?")))
      .child(v_flex().id("mc-items").h(listHeight).flex_none()
        .children(entries.map((it) => {
          if (it.divider) return div().id("menu-divider").h(1).my(4).mx(6).flex_none().bg(t.border);
          const idx = items.indexOf(it);
          const active = idx === this.at;
          return h_flex()
            .id(`menu-${it.id}`)
            .h(ROW_H)
            .px(8)
            .gap(10)
            .flex_none()
            .rounded(7)
            .items_center()
            .tooltip(it.what)
            .when(it.disabled, (el) => el.opacity(0.45))
            .when(!it.disabled, (el) => el.cursor_pointer()
              .when(active, (el2) => el2.bg(t.hover))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); this.go(it, cx); }))
            .when(Boolean(it.disabled) && active, (el) => el.bg(t.hover))
            .child(svg(icon(it.icon)).size(14).flex_none().text_color(it.disabled ? t.dim : t.muted))
            .child(div().flex_none().text_color(it.disabled ? t.dim : t.foreground).child(it.label))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(it.what))
            .child(div().w(16).flex_none().text_right().text_size(11.5).font_semibold().text_color(t.dim).child(it.key));
        })));
  }
}
