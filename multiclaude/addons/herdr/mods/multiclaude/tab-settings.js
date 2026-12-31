// The Settings tab: how the right column behaves, whether Claude Code's status line shows
// usage limits on each machine, and a link to choose which machines to show.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settingsOf, saveSettings, sources, node } from "./lib.js";
import { press, actions, isBusy } from "./actions.js";
import { failText } from "./words.js";
import { page, section, card, notice, empty, chip, toggle, link, button } from "./ui.js";

export const HIDE_IDLE_OPTIONS = [
  { value: 0, label: "Never" },
  { value: 30, label: "After 30s" },
  { value: 120, label: "After 2\u00a0min" },
  { value: 600, label: "After 10\u00a0min" },
];

const STATUSLINE_PROBE = String.raw`
import { existsSync } from "node:fs";
import { join } from "node:path";
console.log(existsSync(join(process.env.MC, "statusline.off")) ? "off" : "on");
`;

export function parseStatusLine(result) {
  if (!result || result.code !== 0) throw new Error(failText(result));
  const last = String(result.stdout ?? "").trim().split("\n").pop()?.trim();
  if (last === "on") return true;
  if (last === "off") return false;
  throw new Error(failText(result) || "Couldn’t read the setting");
}

function settingRow(t, label, note, control, divider) {
  return h_flex().px(14).py(10).gap(16).items_center().justify_between()
    .when(divider, (el) => el.border_b(1).border_color(t.border))
    .child(v_flex().flex_1().min_w(0).max_w(430).gap(2)
      .child(div().text_size(12.8).text_color(t.foreground).whitespace_normal().child(label))
      .when(Boolean(note), (el) => el.child(div().text_size(11.8).text_color(t.dim).whitespace_normal().child(note))))
    .child(h_flex().flex_none().gap(6).items_center().justify_end().child(control));
}

export class SettingsTab {
  init(cx, _params, win) {
    this.win = win;
    this.closed = false;
    this.rows = {};
    this.refreshStatusLines(cx);
  }

  show(_params, cx) {
    this.refreshStatusLines(cx);
  }

  close() {
    this.closed = true;
  }

  refreshStatusLines(cx) {
    for (const src of sources()) this.readStatus(src, cx);
  }

  readStatus(src, cx) {
    const prev = this.rows[src.name];
    const seq = (prev?.seq ?? 0) + 1;
    const entry = { seq, reading: true, on: prev?.on ?? null, error: null };
    this.rows[src.name] = entry;
    cx.spawn(async (cx) => {
      try {
        const r = await node(src, STATUSLINE_PROBE, [], 15000);
        const on = parseStatusLine(r);
        if (this.closed || this.rows[src.name]?.seq !== seq) return;
        this.rows[src.name] = { seq, reading: false, on, error: null };
      } catch (e) {
        if (this.closed || this.rows[src.name]?.seq !== seq) return;
        this.rows[src.name] = { seq, reading: false, on: prev?.on ?? null, error: failText(e) };
      }
      cx.notify();
    });
  }

  toggleStatus(src, nextOn, cx) {
    const key = `statusline-${src.name}`;
    press(cx, {
      key,
      title: "Change the status line",
      run: () => actions.statusRows(src.name, nextOn),
      after: (r, cx) => {
        if (r?.ok !== false && !this.closed) this.readStatus(src, cx);
      },
    });
  }

  render(t, cx) {
    const s = settingsOf();
    const list = sources();
    for (const src of list) {
      if (!this.rows[src.name]) this.readStatus(src, cx);
    }

    const jobsCard = card(t).children([
      settingRow(
        t,
        "Show the right column when a job starts",
        null,
        toggle(t, "set-showOnStart", Boolean(s.showOnStart), (v, cx) => { saveSettings({ showOnStart: v }); cx.notify(); }),
        true,
      ),
      settingRow(
        t,
        "Hide the right column when nothing is running",
        "Hides after a job ends, but never while you point at it.",
        h_flex().gap(6).flex_wrap().justify_end().children(
          HIDE_IDLE_OPTIONS.map((opt) =>
            chip(t, `set-hideIdle-${opt.value}`, opt.label, s.hideIdle === opt.value, (_e, cx) => {
              saveSettings({ hideIdle: opt.value });
              cx.notify();
            }),
          ),
        ),
        true,
      ),
      settingRow(
        t,
        "Show Claude’s subagents",
        "Claude helpers that a chat starts for its own work.",
        toggle(t, "set-claude", Boolean(s.claude), (v, cx) => { saveSettings({ claude: v }); cx.notify(); }),
        true,
      ),
      settingRow(
        t,
        "Notify you when a job ends",
        null,
        toggle(t, "set-notify", Boolean(s.notify), (v, cx) => { saveSettings({ notify: v }); cx.notify(); }),
        false,
      ),
    ]);

    const statusErrors = list
      .map((src) => ({ src, entry: this.rows[src.name] }))
      .filter(({ entry }) => entry?.error);

    const statusBlock = list.length === 0
      ? [empty(t, "No machines found", "Open Setup to see what’s missing.")]
      : [
          card(t).children(list.map((src, i) => {
            const entry = this.rows[src.name];
            const firstReading = !entry || (entry.reading && entry.on === null);
            const busy = Boolean(entry?.reading) || isBusy(`statusline-${src.name}`) || entry?.on === null;
            const note = firstReading ? "Show limits · Loading…" : "Show limits";
            return settingRow(
              t,
              src.label,
              note,
              toggle(
                t,
                `statusline-${src.name}`,
                Boolean(entry?.on),
                (nextOn, cx) => this.toggleStatus(src, nextOn, cx),
                { disabled: busy },
              ),
              i < list.length - 1,
            );
          })),
          ...statusErrors.map(({ src, entry }) => notice(
            t,
            "bad",
            `${src.label}: ${entry.error}`,
            button(t, `statusline-retry-${src.name}`, "Try Again", (_e, cx) => {
              this.readStatus(src, cx);
              cx.notify();
            }),
          )),
        ];

    const machinesCard = card(t).child(
      settingRow(
        t,
        "Choose which machines appear in the tabs.",
        null,
        link(t, "settings-machines-link", "Choose Machines", (_e, cx) => this.win?.go("setup", {}, cx)),
        false,
      ),
    );

    return page("tab-settings")
      .child(section(t, "Jobs", {}, [jobsCard]))
      .child(section(t, "Claude Code Status Line", {}, statusBlock))
      .child(section(t, "Machines", {}, [machinesCard]));
  }
}
