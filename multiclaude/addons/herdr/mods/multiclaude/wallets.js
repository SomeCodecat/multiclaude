// The Limits pane in the right column: follows the focused space's machine and draws compact
// usage bars for each wallet (or a narrow rail when the column is folded).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, nextCommand } from "herdr";
import { sources, labelOf, usedTone } from "./lib.js";
import { since } from "./words.js";
import { actionButton, phaseOf, actions } from "./actions.js";
import { walletName } from "./ui.js";
import { openWindow } from "./nav.js";
import { mascotsInit, mascotsClose } from "./mascots.js";
import { narrow } from "./column.js";
import { vibePct } from "./vibe-logic.js";
import {
  POLL, DOCS_WAIT, Reader, here, docsPending, docSnapFor, currentState, docUsable,
  usedUpText, emptiesText, walletRows,
} from "./wallets-data.js";

const stateKey = (st) => `${st?.snap?.at ?? ""}:${st?.at ?? ""}:${st?.fromDoc ? 1 : 0}:${st?.error ?? ""}`;

function railValue(t, r) {
  if (r.exhausted) return { text: "Full", color: t.blocked };
  if (r.unlimited) return { text: "∞", color: t.ansi2 };
  if (r.month) {
    const pct = r.month.pct;
    if (typeof pct === "number" && pct >= 100) return { text: "Full", color: t.blocked };
    return { text: typeof pct === "number" && Number.isFinite(pct) ? vibePct(pct) : "–", color: usedTone(t, pct) };
  }
  const vals = [r.five?.pct, r.week?.pct].filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!vals.length) return { text: "–", color: t.dim };
  const pct = Math.max(...vals);
  if (pct >= 100) return { text: "Full", color: t.blocked };
  return { text: String(Math.round(pct)), color: usedTone(t, pct) };
}

function railTip(r, now) {
  if (r.exhausted) return `${r.name}: ${r.usedUp || "Full"}`;
  if (r.unlimited) return `${r.name}: no limit`;
  if (r.note) return `${r.name}: ${r.note}`;
  if (r.month) return r.tip || `${r.name}: ${r.month.label}`;
  const parts = [];
  if (r.five) parts.push(`5 hours ${r.five.pct == null ? "unknown" : `${Math.round(r.five.pct)}% used`}${emptiesText(r.five.at, now) ? `, ${emptiesText(r.five.at, now)}` : ""}`);
  if (r.week) parts.push(`Week ${r.week.pct == null ? "unknown" : `${Math.round(r.week.pct)}% used`}${emptiesText(r.week.at, now) ? `, ${emptiesText(r.week.at, now)}` : ""}`);
  return [[r.name, parts.join(". ")].filter(Boolean).join(": "), r.stale ? r.tip : ""].filter(Boolean).join(". ");
}

const providerOf = (r) => (r.kind === "account" ? "claude" : r.kind);
const NAME = 134;   // the name column

function windowTip(label, w, now = Date.now()) {
  if (!w) return "";
  const pctStr = w.pct == null ? "Not reported yet" : w.pct >= 100 ? usedUpText(w.at, now) : `${Math.round(w.pct)}% used`;
  const emptyStr = w.pct != null && w.pct < 100 ? emptiesText(w.at, now) : "";
  return `${label}: ${pctStr}${emptyStr ? `, ${emptyStr}` : ""}`;
}

function barCell(t, w, id, label, stale, now) {
  if (!w) return div().flex_1().min_w(0);
  const tip = windowTip(label, w, now);
  if (typeof w.pct === "number" && w.pct >= 100) {
    const msg = usedUpText(w.at, now);
    return div().id(id).flex_1().min_w(0).truncate().text_size(11).text_color(t.blocked).tooltip(tip).child(msg);
  }
  const pct = w.pct;
  const pctText = pct == null ? "–" : `${Math.round(pct)}%`;
  const pctColor = stale ? t.dim : pct != null && pct >= 85 ? t.blocked : t.muted;
  const barColor = stale ? t.dim : usedTone(t, pct);
  return h_flex().id(id).flex_1().min_w(0).gap(5).items_center().tooltip(tip)
    .child(div().flex_1().min_w(0).h(5).rounded(3).bg(t.border).overflow_hidden()
      .child(div().h_full().rounded(3).bg(barColor).w(`${Math.max(0, Math.min(100, pct ?? 0))}%`)))
    .child(div().flex_none().w(34).text_right().text_size(11).text_color(pctColor).child(pctText));
}

function monthCell(t, r, id, now) {
  const m = r.month;
  if (r.exhausted || (typeof m.pct === "number" && m.pct >= 100)) {
    const msg = r.usedUp || usedUpText(m.at, now);
    return div().id(id).flex_1().min_w(0).truncate().text_size(11).text_color(t.blocked).tooltip(r.tip || msg).child(msg);
  }
  const barColor = r.stale ? t.dim : usedTone(t, m.pct);
  const textColor = r.stale ? t.dim : m.pct >= 85 ? t.blocked : t.muted;
  return h_flex().id(id).flex_1().min_w(0).gap(6).items_center().tooltip(r.tip || m.label)
    .child(div().flex_1().min_w(0).h(5).rounded(3).bg(t.border).overflow_hidden()
      .child(div().h_full().rounded(3).bg(barColor).w(`${Math.max(0, Math.min(100, m.pct ?? 0))}%`)))
    .child(div().flex_none().text_size(11).text_color(textColor).child(m.label));
}

export class WalletsPanel {
  init(cx) {
    this.reader = new Reader();
    this.src = here();
    this.bridge = null;
    this.hovered = null;
    this.handle = cx.focus_handle();
    this.docsBy = Date.now() + DOCS_WAIT;
    mascotsInit(this, cx);
    this.maybePoll(cx);
    cx.timer.every(POLL, (cx) => this.maybePoll(cx));
    cx.timer.every(1500, (cx) => {
      const k = stateKey(this.currentState(this.src));
      if (this.follow(cx) || this.maybePoll(cx) || k !== this.drawnAt) cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.handle.focus();
        cx.notify();
      }
    });
  }

  close() { mascotsClose(this); }

  currentState(name, now = Date.now()) {
    return currentState(this.reader, name, this.bridge, now);
  }

  maybePoll(cx, now = Date.now()) {
    if (docsPending(this, now)) return false;
    return this.reader.maybePoll(this.src, cx, docUsable(docSnapFor(this.src, this.bridge, now), now), now);
  }

  pollAccounts(name, cx, now = Date.now()) {
    this.reader.poll(name, cx, false, docUsable(docSnapFor(name, this.bridge, now), now));
  }

  follow(cx) {
    const want = here();
    if (want === this.src) return false;
    this.src = want;
    this.hovered = null;
    if (this.reader?.maybePoll && cx?.spawn) this.maybePoll(cx);
    return true;
  }

  openWindow() { openWindow("wallets", { src: this.src }); }

  render(cx) {
    this.follow(cx);
    if (this.reader?.maybePoll && cx?.spawn) this.maybePoll(cx);
    const t = theme();
    const now = Date.now();
    const st = this.currentState(this.src, now);
    this.drawnAt = stateKey(st);
    const rows = st ? walletRows(st, now) : [];
    const onKey = (e, cx) => {
      if (e.key === "r") this.reader.poll(this.src, cx, true, false);
      else if (e.key === "o") this.openWindow();
      else return;
      cx.stop_propagation();
    };

    if (narrow()) {
      const railRows = rows.filter((r) => r.kind !== "account");
      return v_flex().id("wallets").track_focus(this.handle).size_full().min_h(0)
        .bg(t.chrome).border_t(1).border_color(t.border).px(2).py(6).items_center().cursor_pointer()
        .on_click(() => this.openWindow())
        .on_key_down(onKey)
        .when(!st, (el) => el.child(div().id("wallet-reading").w(36).text_size(10.5).text_color(t.dim).text_center()
          .tooltip(`Loading limits on ${labelOf(this.src)}`).child("…")))
        .when(Boolean(st), (el) => el.child(v_flex().id("wallet-rows").w_full().max_w(40).flex_1().min_h(0).items_center().gap(6).overflow_y_scrollbar()
          .children(railRows.map((r, i) => {
            const val = railValue(t, r);
            return v_flex().id(`wr-${i}`).w(38).py(3).gap(1).items_center().rounded(5)
              .hover((s) => s.bg(t.hover))
              .tooltip(railTip(r, now))
              .child(div().max_w(36).truncate().text_size(9).text_color(r.stale ? t.dim : t.muted).child(r.shortName))
              .child(div().text_size(10.5).text_color(val.color).text_center().child(val.text));
          }))));
    }

    const at = st?.snap?.at;
    const reading = this.reader.busy[this.src];
    const multiMachine = sources().length > 1;
    const ageText = reading && !st ? "Loading…"
      : st?.error && !st.fromDoc ? "Couldn’t load"
      : at ? since(Math.max(0, now - at)) : "";
    const ageColor = st?.error && !st.fromDoc ? t.blocked
      : at && now - at > 30 * 60000 ? t.ansi3 : t.dim;
    const ageTip = st?.error && !st.fromDoc ? st.error
      : `Limits on ${labelOf(this.src)}. Click for details, or press R to refresh.`;

    return v_flex().id("wallets").track_focus(this.handle).size_full().min_h(0)
      .bg(t.chrome).border_t(1).border_color(t.border).px(16).pb(8).text_size(12).cursor_pointer()
      .on_click(() => this.openWindow())
      .on_key_down(onKey)
      .child(h_flex().h(30).flex_none().items_center().gap(4)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Limits"))
        .when(multiMachine, (el) => el.child(div().text_size(12).text_color(t.dim).min_w(0).truncate().child(`· ${labelOf(this.src)}`)))
        .child(div().flex_1())
        .when(Boolean(ageText), (el) => el.child(div().id("wallets-age").text_size(11).text_color(ageColor).tooltip(ageTip).child(ageText))))
      .child(h_flex().h(16).flex_none().gap(8).items_center().text_size(10.5).text_color(t.dim)
        .child(div().w(NAME).flex_none())
        .child(div().flex_1().min_w(0).child("5 hours"))
        .child(div().flex_1().min_w(0).child("Week")))
      .when(!st, (el) => el.child(div().text_size(11).text_color(t.dim).child("Loading limits…")))
      .when(Boolean(st && !st.snap && st.error), (el) => el.child(div().text_size(11).text_color(t.blocked).child(st.error)))
      .child(v_flex().id("wallet-rows").flex_1().min_h(0).overflow_y_scrollbar()
        .children(rows.flatMap((r, i) => [
          // A line where the next provider begins; its accounts and its two wallets stay together.
          ...(i > 0 && providerOf(r) !== providerOf(rows[i - 1]) ? [div().id(`wd-${i}`).h(1).my(4).flex_none().bg(t.border)] : []),
          this.renderRow(t, r, i, now), ...(r.scoped ?? []).map((s, k) => this.renderScoped(t, r, s, `${i}-${k}`, now))])));
  }

  // A model's own weekly limit (Fable): a row of its own, for an account can have room while its Fable week is used up.
  renderScoped(t, r, s, i, now) {
    return h_flex().id(`ws-${i}`).h(18).flex_none().gap(8).items_center()
      .tooltip(`${s.name}’s weekly limit` + (!r.account ? "" : ` on ${r.name}. ${s.inUse ? "A chat uses it now, so automatic switching counts it." : "Automatic switching counts it while a chat uses it."}`))
      .child(div().w(NAME).flex_none().pl(r.account ? 23 : 10).truncate().text_size(11).text_color(s.inUse && !r.stale ? t.muted : t.dim).child(s.name))
      .child(div().flex_1().min_w(0))
      .child(barCell(t, { pct: s.pct, at: s.at }, `wsw-${i}`, `${s.name}’s week`, r.stale, now));
  }

  renderRow(t, r, i, now) {
    const a = r.account, on = this.src;
    const swKey = a ? `panel-sw-${on}-${a.slot}` : null;
    const hovered = Boolean(a && (this.hovered === a.slot || phaseOf(swKey)));
    const dimRow = Boolean(r.stale || r.dead || r.disabled);
    const nameColor = a?.active ? t.foreground : dimRow ? t.dim : a ? t.muted : t.foreground;
    const bothFull = r.exhausted || (typeof r.five?.pct === "number" && r.five.pct >= 100 && typeof r.week?.pct === "number" && r.week.pct >= 100);

    return h_flex().id(`wr-${i}`).h(22).flex_none().gap(8).items_center()
      .when(Boolean(r.tip), (el) => el.tooltip(r.tip))
      .when(Boolean(a), (el) => el.on_hover((on, cx) => {
        if (on) this.hovered = a.slot;
        else if (this.hovered === a.slot) this.hovered = null;
        cx.notify();
      }))
      .child(h_flex().w(NAME).flex_none().gap(6).items_center().when(Boolean(a), (el) => el.pl(10))
        .when(Boolean(a), (el) => el.child(a.active
          ? div().size(7).rounded(4).flex_none().bg(t.ansi2)
          : div().size(7).rounded(4).flex_none().border(1).border_color(dimRow ? t.dim : t.muted)))
        .child(!a ? walletName(t, r, { color: nameColor, id: `wp-${i}` }) : div().flex_1().min_w(0).truncate().text_size(11.5).text_color(nameColor)
          .when(a.active, (el) => el.font_semibold())
          .child(r.name)))
      .when(hovered && r.usable, (el) => el.child(h_flex().flex_1().min_w(0).justify_end()
        .child(actionButton(t, {
          key: swKey,
          small: true,
          label: "Use Account",
          doing: "Switching",
          confirm: "Switch Every Chat?",
          title: "Switch the account",
          tip: `Switch every chat on ${labelOf(this.src)} to ${r.name}${r.email ? ` (${r.email})` : ""}`,
          run: () => actions.switchAccount(on, a),
          after: (res, cx) => { if (res?.ok !== false) this.pollAccounts(on, cx); },
        }))))
      .when(!(hovered && r.usable) && Boolean(r.note), (el) => el.child(div().id(`wn-${i}`).flex_1().min_w(0).truncate()
        .text_size(11).text_color(t.dim).tooltip(r.tip || r.note).child(r.note)))
      .when(!(hovered && r.usable) && !r.note && r.unlimited, (el) => el.child(div().id(`wpi-${i}`).flex_1().min_w(0)
        .text_size(11).text_color(t.dim).child("No limit")))
      .when(!(hovered && r.usable) && !r.note && !r.unlimited && Boolean(r.month), (el) => el.child(monthCell(t, r, `wm-${i}`, now)))
      .when(!(hovered && r.usable) && !r.note && !r.unlimited && !r.month && bothFull, (el) => el.child(div().id(`wfull-${i}`).flex_1().min_w(0).truncate()
        .text_size(11).text_color(t.blocked).tooltip(r.tip || r.usedUp || "Full")
        .child(r.usedUp || usedUpText(Math.min(r.five?.at ?? Infinity, r.week?.at ?? Infinity), now))))
      .when(!(hovered && r.usable) && !r.note && !r.unlimited && !r.month && !bothFull, (el) => el
        .child(barCell(t, r.five, `w5-${i}`, "5 hours", r.stale, now))
        .child(barCell(t, r.week, `ww-${i}`, "Week", r.stale, now)));
  }
}
