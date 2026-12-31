// The Help tab: a short plain-word guide to multiclaude in Herdr and its current shortcuts.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import * as herdr from "herdr";
import { page, section, card } from "./ui.js";

const WINDOW_TABS = [
  ["Jobs", "Running and finished jobs. Click a job to watch it or see its result."],
  ["Limits", "How full each limit is, your Claude accounts, and your usage."],
  ["Models", "Which model does which work, and how Claude chooses."],
  ["Results", "How each model performs and why jobs fail."],
  ["Setup", "The state of every machine and provider, with a fix for each problem."],
  ["Settings", "Right column, notifications, and status line."],
  ["Help", "This guide and your keyboard shortcuts."],
];

const BOUND_KEYS = [
  ["mod.open:multiclaude", "Open the multiclaude menu"],
  ["layout.toggle:multiclaude", "Show or hide the right column"],
  ["multiclaude.back", "Go to the previous chat"],
  ["multiclaude.forward", "Go to the next chat"],
];

const PANE_KEYS = [
  ["o", "Open this window on Jobs or Limits (in the right column)"],
  ["r", "Refresh jobs or limits (in the right column)"],
];

export function keyRows(bindings = []) {
  const list = Array.isArray(bindings) ? bindings : [];
  const rows = BOUND_KEYS.map(([action, what]) => {
    const keys = [...new Set(list.filter((b) => b?.action === action && b.keys).map((b) => b.keys))];
    return { keys: keys.length ? keys.join(" / ") : "No shortcut", bound: keys.length > 0, what };
  });
  for (const [k, what] of PANE_KEYS) rows.push({ keys: k, bound: true, what });
  return rows;
}

const bodyCopy = (t, text) => div().text_size(12.8).text_color(t.muted).whitespace_normal().child(text);

export class HelpTab {
  init(_cx, _params, win) {
    this.win = win;
  }

  render(t) {
    const bindings = typeof herdr.keys === "function" ? (herdr.keys() ?? []) : [];
    const keys = keyRows(bindings);

    const tabsCard = card(t).children(
      WINDOW_TABS.map(([name, what], i) => h_flex().px(14).py(8).gap(14).items_start()
        .when(i < WINDOW_TABS.length - 1, (el) => el.border_b(1).border_color(t.border))
        .child(div().w(110).flex_none().text_size(12.8).font_medium().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).text_size(12.8).text_color(t.muted).whitespace_normal().child(what))),
    );

    const keysCard = card(t).children(
      keys.map((row, i) => h_flex().px(14).py(8).gap(14).items_center()
        .when(i < keys.length - 1, (el) => el.border_b(1).border_color(t.border))
        .child(div().w(200).flex_none().text_size(12.8).font_medium()
          .text_color(row.bound ? t.foreground : t.dim).child(row.keys))
        .child(div().flex_1().min_w(0).text_size(12.8).text_color(t.muted).whitespace_normal().child(row.what))),
    );

    return page("tab-help")
      .child(section(t, "About multiclaude", {}, [
        bodyCopy(t, "Claude hands over work to Codex, Antigravity, and Vibe, which use their own subscriptions. This window shows what each job does, how Claude rated it, and how much room each limit has."),
      ]))
      .child(section(t, "Right Column", {}, [
        bodyCopy(t, "The right column shows your jobs and how full each limit is. Click the button at its top right to collapse or expand it. Click a job to see its result or go to its chat. Hover over a running job to watch it work, add 5\u00a0minutes, or stop it."),
      ]))
      .child(section(t, "Chats", {}, [
        bodyCopy(t, "The list on the left shows your Claude chats, with the ones waiting for you at the top. Click a chat to open it, or use the back and forward shortcuts to return to earlier chats."),
      ]))
      .child(section(t, "Tabs", {}, [tabsCard]))
      .child(section(t, "Job Changes", {}, [
        bodyCopy(t, "Some jobs edit a separate copy of your project, so your own files stay untouched. Open the job to see which files changed, then apply or discard the changes."),
      ]))
      .child(section(t, "Limits & Accounts", {}, [
        bodyCopy(t, "Each bar shows how much of a limit you’ve used and when it resets. With 2 or more Claude accounts, you can switch between them yourself or turn on automatic switching."),
      ]))
      .child(section(t, "Keys", {}, [keysCard]));
  }
}
