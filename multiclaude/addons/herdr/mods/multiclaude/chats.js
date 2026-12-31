// One card per live Claude Code chat from mc-inbox-<terminal> and mc-activity-<terminal>
// (via bridgeState() and inbox-logic.js). Drawn above the jobs in Delegates, or as a list of its
// own (the `chats` role, in the place of herdr's Agents list): then a card leads with the chat's
// title, and the view keeps the back / forward trail.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, run, focused, agents, setAgentOrder, openOverlay, nextCommand } from "herdr";
import { fmtDur, elapsed, ago } from "./lib.js";
import { MONO, glyph } from "./ui.js";
import { mascotsInit, mascotsClose, mascotPic, bridgeState } from "./mascots.js";
import { titleOf, SLEEP_MS } from "./mascots-logic.js";
import { chatCards, compareCards, askLine, isOld, nextCardChange } from "./inbox-logic.js";
import { placeOf } from "./column.js";
import { Trail } from "./trail.js";

const OLDER_KEY = "chats.older";
const LIST_RAIL = 160;   // the left column's lists draw their rail below this width
const oneLine = (v) => String(v ?? "").replace(/\s+/g, " ").trim();

function readStorage(key) {
  try { return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null; } catch { return null; }
}
function writeStorage(key, val) {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(key, val); } catch {}
}

function cardGlyphStatus(card) {
  if (card.state === "waiting") return "waiting";
  if (card.state === "working") return "running";
  if (card.reason === "error" || card.main?.state === "error") return "failed";
  if (card.reason === "aborted" || card.reason === "refusal") return "cancelled";
  return "done";
}

function cardTime(card, now) {
  if (card.state === "waiting") {
    const since = card.ask?.since ?? card.startedAt ?? card.at;
    if (since == null) return "waiting";
    const a = ago(Math.max(0, now - since));
    return a === "now" ? "waiting <1m" : `waiting ${a}`;
  }
  if (card.state === "working") {
    const start = card.startedAt ?? card.at;
    return start != null ? fmtDur(elapsed({ startedAt: start, endedAt: null }, now)) : "";
  }
  const end = card.endedAt ?? card.at;
  if (end == null) return "";
  const a = ago(Math.max(0, now - end));
  return a === "now" ? "now" : `${a} ago`;
}

function cardLine2(t, card) {
  if (card.state === "waiting") {
    return { text: askLine(card.ask) || "Waiting for you", color: t.blocked };
  }
  if (card.state === "working") {
    const detail = oneLine(card.main?.detail);
    return { text: detail || (card.main?.state ? titleOf(card.main.state) : "Working"), color: t.working };
  }
  const first = String(card.outcome ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
  if (card.reason === "error") return { text: first ? `Error: ${first}` : "Stopped with an error", color: t.blocked };
  if (card.reason === "aborted") return { text: first ? `Interrupted: ${first}` : "Interrupted", color: t.muted };
  if (card.reason === "refusal") return { text: first ? `Declined: ${first}` : "Claude declined", color: t.blocked };
  return first ? { text: first, color: t.muted } : null;
}

/** The mascot a card shows: the reported one, else (a chat with an inbox but no activity) one for its state; "" for other programs. */
export function moodOf(card, now) {
  if (card.main) return card.main.state;
  if (card.other) return "";
  if (card.state === "waiting") return "waiting-for-you";
  if (card.state === "working") return "thinking";
  return now - (card.endedAt ?? card.at ?? 0) < SLEEP_MS ? "idle" : "asleep";
}

function promptLine(card) {
  const p = oneLine(card.prompt);
  if (!p) return "";
  if (!card.promptFrom || card.promptFrom === "person") return `› ${p}`;
  if (card.promptFrom === "peer") return `another chat · ${p}`;
  return `automatic · ${p}`;
}

function promptTitle(card) {
  if (card.promptFrom === "peer") return "From another chat";
  if (card.promptFrom && card.promptFrom !== "person") return "Automatic prompt";
  return "Prompt";
}

/** A chat's own title: its pane's name or the agent's; "" when that says no more than the program or a path. */
export function chatTitle(a) {
  if (a?.pane_name) return a.pane_name;
  const raw = String(a?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
  if (!raw || /^[~/]|^[A-Za-z]:\\/.test(raw) || raw.includes("@")) return "";
  const plain = [a.program?.name, a.program?.key, a.app, "claude", "claude code"].filter(Boolean).map((n) => String(n).toLowerCase());
  return plain.includes(raw.toLowerCase()) ? "" : raw;
}
/** An agent that writes no documents (no plugin there, or another program): a card of what herdr itself knows. */
function plainCard(a) {
  const slash = a.address.indexOf("/");
  const state = a.status === "blocked" ? "waiting" : a.status === "working" ? "working" : "ended";
  return {
    address: a.address, machine: slash > 0 ? a.address.slice(0, slash) : "", terminal: a.address.slice(slash + 1), session: "", cwd: "",
    project: a.space_name || a.program?.name || a.address, model: "", state, n: 0, reason: "",
    startedAt: state === "ended" ? null : a.since, endedAt: state === "ended" ? a.since : null, at: a.since,
    prompt: "", promptFrom: "", outcome: "", final: "", ask: null, contextPct: null, main: null, until: null, fresh: false,
    other: a.app !== "claude-code",
  };
}

const titles = () => new Map(agents().map((a) => [a.address, chatTitle(a)]));

// mc-summary beside the live terminal: catch up on a chat without waking it.
const openSummary = (address) => openOverlay({ kind: "dialog", width: 0.92, height: 0.88, layout: { type: "row", divider: { width: 1, color: "border" }, children: [
  { type: "block", id: "summary", size: { px: 470 }, content: { mod: "mc-summary", props: { terminal: address } } },
  { type: "block", id: "terminal", content: { terminal: address } },
] } });

function railTip(t, card, title) {
  const what = cardLine2(t, card)?.text || (card.main?.state ? titleOf(card.main.state) : "Ended");
  return `${title ? `${title} · ` : ""}${card.project}${card.machine ? ` (${card.machine})` : ""}: ${what}`;
}

export class ChatCards {
  // `all`: agents without documents too, for the list that stands in for herdr's own.
  constructor(getState = bridgeState, { all = false } = {}) {
    this.getState = getState;
    this.all = all;
    this.expanded = new Set();
    this.hovered = null;
    this.olderFolded = readStorage(OLDER_KEY) !== "open";
  }

  cards(now = Date.now()) {
    const cards = chatCards(this.getState(), now);
    if (!this.all) return cards;
    const seen = new Set(cards.map((c) => c.address));
    return [...cards, ...agents().filter((a) => !seen.has(a.address)).map(plainCard)].sort(compareCards);
  }

  toggleExpand(address) {
    if (this.expanded.has(address)) this.expanded.delete(address);
    else this.expanded.add(address);
  }

  toggleOlder() {
    this.olderFolded = !this.olderFolded;
    writeStorage(OLDER_KEY, this.olderFolded ? "closed" : "open");
  }

  syncWake(view, cards) {
    const wake = nextCardChange(cards);
    if (view && wake != null) {
      view.mascotWake = view.mascotWake == null ? wake : Math.min(view.mascotWake, wake);
    }
  }

  // `own`: a list of its own, three lines (title, what it does, where); else as in the jobs column.
  cardRow(t, card, now, { own = false, title = "" } = {}) {
    const waiting = card.state === "waiting";
    const isFocused = focused()?.terminal === card.address;
    const hovered = this.hovered === card.address;
    const open = this.expanded.has(card.address);
    // Ended cards whose mascot still transitions (5s done → idle → asleep) stay animated until settled.
    const still = card.state === "ended" && card.until == null;
    const mood = moodOf(card, now);
    const pic = mood ? mascotPic(mood, { id: card.address, size: 34, detail: card.main?.detail, still }) : null;
    const pl = pic ? 0 : 19;

    const ctxPct = card.contextPct != null ? Math.round(card.contextPct) : null;
    const ctxColor = ctxPct == null ? t.dim : ctxPct >= 85 ? t.blocked : ctxPct >= 70 ? t.ansi3 : t.dim;
    const timeStr = own ? cardTime(card, now).replace(/^waiting /, "").replace(/ ago$/, "") : cardTime(card, now);
    const timeColor = waiting ? t.blocked : card.state === "working" ? t.working : t.dim;
    const line2 = cardLine2(t, card);
    const line3 = own ? "" : promptLine(card);
    const where = [title ? card.project : "", card.machine].filter(Boolean).join(" · ");

    const qOpts = waiting && card.ask?.kind === "question"
      ? (card.ask.questions?.[0]?.options ?? []).map((o) => oneLine(o.label)).filter(Boolean).slice(0, 4)
      : [];
    const permDetail = waiting && card.ask?.kind === "permission" ? oneLine(card.ask.detail) : "";
    const fullOutcome = card.final || card.outcome;
    const hasDetail = Boolean(
      card.prompt || fullOutcome || card.ask?.plan
      || (card.ask?.kind === "permission" && card.ask.detail)
      || (card.ask?.kind === "question" && card.ask.questions?.length),
    );

    const iconBtn = (id, name, tip, onClick) => div().id(id).flex_none().p(2).rounded(4).text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(`mods/workspace-chrome/${name}.svg`).size(11));
    const buttons = !(hovered || open) ? [] : [
      ...(hovered ? [iconBtn(`chat-sum-${card.address}`, "file-text", "Summarize this chat without interrupting it", () => openSummary(card.address))] : []),
      ...(hasDetail ? [iconBtn(`chat-exp-${card.address}`, `chevron-${open ? "down" : "right"}`, open ? "Collapse" : "Expand", (cx) => { this.toggleExpand(card.address); cx.notify(); })] : []),
    ];
    const ctxEl = (label) => div().id(`chat-ctx-${card.address}`).flex_none().text_size(10.5).text_color(ctxColor)
      .tooltip(`Context window ${ctxPct}% used`).child(label);

    return h_flex()
      .id(`chat-${card.address}`)
      .px(8)
      .py(5)
      .flex_none()
      .rounded(8)
      .gap(8)
      .items_start()
      .cursor_pointer()
      .when(waiting, (el) => el.border_l(2).border_color(t.blocked))
      .when(isFocused, (el) => el.bg(t.selected))
      .hover((s) => s.bg(isFocused ? t.selected : t.hover))
      .on_hover((on, cx) => {
        if (on) this.hovered = card.address;
        else if (this.hovered === card.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { terminal: card.address }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(6).items_center()
          .when(!pic, (el) => el.child(glyph(t, cardGlyphStatus(card))))
          .child(div().flex_1().min_w(0).truncate().text_color(card.state === "ended" ? t.muted : t.foreground).font_semibold().child(own && title ? title : card.project))
          .when(!own && Boolean(card.machine), (el) => el.child(div().id(`chat-m-${card.address}`).flex_none().px(4).h(15).rounded(4)
            .border(1).border_color(t.border).text_size(10).text_color(t.dim).flex().items_center().child(card.machine)))
          .when(!own && ctxPct != null, (el) => el.child(ctxEl(`ctx ${ctxPct}%`)))
          .when(Boolean(timeStr), (el) => el.child(div().flex_none().text_size(11).text_color(timeColor).child(timeStr)))
          .when(!own, (el) => el.children(buttons)))
        .when(Boolean(line2), (el) => el.child(div().pl(pl).text_size(11).truncate().text_color(line2.color).child(line2.text)))
        .when(qOpts.length > 0, (el) => el.child(h_flex().pl(pl).gap(4).flex_wrap()
          .children(qOpts.map((lbl, i) => div().id(`chat-opt-${card.address}-${i}`).max_w(130).truncate()
            .px(5).py(1).rounded(4).border(1).border_color(t.border).text_size(10).text_color(t.dim).child(lbl)))))
        .when(Boolean(permDetail), (el) => el.child(div().pl(pl).font_family(MONO).text_size(10.5).text_color(t.muted)
          .whitespace_normal().max_h(30).overflow_hidden().child(permDetail)))
        .when(own && Boolean(where || ctxPct != null || buttons.length), (el) => el.child(h_flex().pl(pl).h(16).gap(4).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(where))
          .when(ctxPct != null, (r) => r.child(ctxEl(`${ctxPct}%`)))
          .children(buttons)))
        .when(Boolean(line3), (el) => el.child(div().pl(pl).text_size(11).truncate().text_color(t.dim).child(line3)))
        .when(open && hasDetail, (el) => el.child(
          v_flex().id(`chat-detail-${card.address}`).ml(pl).mt(4).p(6).gap(6)
            .rounded(6).bg(t.background).border(1).border_color(t.border)
            .max_h(180).min_h(0).overflow_y_scrollbar()
            .when(Boolean(card.prompt), (box) => box.child(v_flex().gap(2)
              .child(div().text_size(10).font_medium().text_color(t.dim).child(promptTitle(card)))
              .child(div().text_size(11).text_color(t.muted).whitespace_normal().child(card.prompt))))
            .when(card.ask?.kind === "question" && Boolean(card.ask.questions?.length), (box) => box.child(v_flex().gap(2)
              .children(card.ask.questions.map((q, qi) => v_flex().id(`chat-dq-${card.address}-${qi}`).gap(1)
                .when(Boolean(q.question), (el) => el.child(div().text_size(11).text_color(t.blocked).whitespace_normal().child(q.question)))
                .when(q.options.length > 0, (el) => el.child(div().text_size(10.5).text_color(t.dim).whitespace_normal()
                  .child(q.options.map((o) => o.label).filter(Boolean).join(" · "))))))))
            .when(card.ask?.kind === "permission" && Boolean(card.ask.detail), (box) => box.child(v_flex().gap(2)
              .child(div().text_size(10).font_medium().text_color(t.blocked).child(card.ask.tool ? `Permission (${card.ask.tool})` : "Permission"))
              .child(div().font_family(MONO).text_size(10.5).text_color(t.muted).whitespace_normal().child(card.ask.detail))))
            .when(card.ask?.kind === "plan" && Boolean(card.ask.plan), (box) => box.child(v_flex().gap(2)
              .child(div().text_size(10).font_medium().text_color(t.blocked).child("Plan"))
              .child(div().text_size(11).text_color(t.foreground).whitespace_normal().child(card.ask.plan))))
            .when(Boolean(fullOutcome), (box) => box.child(v_flex().gap(2)
              .child(div().text_size(10).font_medium().text_color(t.dim).child("Outcome"))
              .child(div().text_size(11).text_color(t.foreground).whitespace_normal().child(fullOutcome)))),
        )));
  }

  section(t, now = Date.now(), { view, headerRight, standalone = false } = {}) {
    const cards = this.cards(now);
    this.syncWake(view, cards);
    if (cards.length === 0) return null;

    const waiting = cards.filter((c) => c.state === "waiting").length;
    const working = cards.filter((c) => c.state === "working").length;
    const recent = cards.filter((c) => !isOld(c, now));
    const older = cards.filter((c) => isOld(c, now));

    const header = h_flex().id("chats-head").px(16).h(41).pt(14).pb(5).flex_none().items_center().gap(6)
      .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Chats"))
      .when(waiting > 0, (el) => el.child(div().text_size(11).text_color(t.blocked).child(`${waiting} waiting`)))
      .when(working > 0, (el) => el.child(div().text_size(11).text_color(t.working).child(`${working} working`)))
      .child(div().flex_1())
      .when(Boolean(headerRight), (el) => el.child(headerRight));

    const names = standalone ? titles() : null;
    const row = (c) => this.cardRow(t, c, now, { own: standalone, title: names?.get(c.address) ?? "" });
    const items = recent.map(row);
    if (older.length > 0) {
      items.push(h_flex().id("sec-chats-older").px(8).py(4).flex_none().gap(6).items_center()
        .text_size(11).font_medium().text_color(t.dim).cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.toggleOlder(); cx.notify(); })
        .child(div().child(`Older · ${older.length}`))
        .child(svg(`mods/workspace-chrome/chevron-${this.olderFolded ? "right" : "down"}.svg`).size(11).text_color(t.dim)));
      if (!this.olderFolded) items.push(...older.map(row));
    }

    if (standalone) {
      return v_flex().id("chats-section").flex_1().min_h(0)
        .child(header)
        .child(v_flex().id("chat-list").flex_1().min_h(0).px(8).pb(6).gap(3).overflow_y_scrollbar().children(items));
    }

    return v_flex().id("chats-section").flex_none().max_h("45%").min_h(0).border_b(1).border_color(t.border)
      .child(header)
      .child(v_flex().id("chat-list").flex_initial().min_h(0).px(8).pb(6).gap(3).overflow_y_scrollbar().children(items));
  }

  railCells(t, now = Date.now(), { view } = {}) {
    const cards = this.cards(now);
    this.syncWake(view, cards);
    const names = titles();
    return cards.filter((c) => !isOld(c, now)).map((card) => {
      const waiting = card.state === "waiting";
      const isFocused = focused()?.terminal === card.address;
      const still = card.state === "ended" && card.until == null;
      // The mascot lies over the cell: it carries the cell's tooltip, which names the chat.
      const tip = railTip(t, card, names.get(card.address));
      const mood = moodOf(card, now);
      const pic = mood ? mascotPic(mood, { id: `rail-${card.address}`, size: 28, still, tip }) : null;
      return div().id(`rail-chat-${card.address}`).w(36).h(34).flex_none().rounded(8)
        .flex().items_center().justify_center().cursor_pointer()
        .when(waiting, (el) => el.border(2).border_color(t.blocked))
        .when(isFocused, (el) => el.bg(t.selected))
        .hover((s) => s.bg(isFocused ? t.selected : t.hover))
        .tooltip(tip)
        .on_click(() => run("pane.focus", { terminal: card.address }))
        .child(pic ?? glyph(t, cardGlyphStatus(card), 14));
    });
  }
}

export class Chats {
  init(cx) {
    this.chats = new ChatCards(bridgeState, { all: true });
    this.trail = new Trail();
    this.handle = cx.focus_handle();
    mascotsInit(this, cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "back") this.trail.step(-1);
        else if (c === "forward") this.trail.step(1);
        else if (c === "focus") this.handle.focus();
        cx.notify();
      }
    });
    // Keep elapsed and "ago" labels moving when no timed mascot transition occurs.
    cx.timer.every(12_000, (cx) => {
      if (this.chats.cards(Date.now()).length > 0) cx.notify();
    });
  }

  close() {
    mascotsClose(this);
  }

  render() {
    const t = theme();
    const now = Date.now();
    this.mascotWake = null;
    this.trail?.visit(focused()?.terminal);
    setAgentOrder(this.chats.cards(now).map((c) => c.address));   // agent.next / agent.prev follow the list
    if ((placeOf("chats")?.px ?? Infinity) < LIST_RAIL) return v_flex().id("chats").track_focus(this.handle)
      .size_full().min_h(0).py(6).gap(4).items_center().bg(t.chrome).overflow_y_scrollbar()
      .children(this.chats.railCells(t, now, { view: this }));
    const sec = this.chats.section(t, now, { view: this, standalone: true });
    return v_flex()
      .id("chats")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(12.8)
      .child(sec ?? div().px(16).pt(14).text_size(11.5).text_color(t.dim).child("No open chats"));
  }
}
