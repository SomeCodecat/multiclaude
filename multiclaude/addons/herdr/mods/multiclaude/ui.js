// Pieces every multiclaude view draws with: buttons, chips, status marks, usage
// bars, a dialog header, and the scripts' plain-text reports in the chat's
// colours (every % is USED: green, yellow from 60, red from 85).

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { usedTone, modelColor, WALLET_COLOR, MODEL_LEGEND, PI_LOGO } from "./lib.js";
import { who } from "./words.js";

export const MONO = "JetBrains Mono";
export const icon = (name) => `mods/workspace-chrome/${name}.svg`;

// Another view of this mod over the window: a dialog by default.
export const openRole = (role, p = {}, spec = {}) =>
  openOverlay({ mod: "multiclaude", kind: "dialog", width: 780, height: 620, ...spec, props: { role, ...p } });
// After an await nobody knows any more whose view was pressed: such a caller keeps its overlay's id.
export const closeSelf = (id = props()?.overlay) => closeOverlay(id);

export function button(t, id, label, onClick, { tip, hot, primary, danger, disabled, small, onHover } = {}) {   // small: fits a 22 px row
  return div().id(id).flex_none().px(small ? 6 : 8).h(small ? 18 : 24).rounded(small ? 5 : 6).flex().items_center().gap(6).text_size(small ? 11 : 12)
    .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground))
    .when(!primary, (el) => el.border(1).border_color(t.border).text_color(danger ? t.blocked : t.foreground))
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(primary ? t.accent : t.hover))
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }))
    .when(Boolean(tip), (el) => el.tooltip(tip)).when(Boolean(onHover), (el) => el.on_hover(onHover))
    .child(label)
    .when(Boolean(hot), (el) => el.child(div().text_size(10.5).text_color(primary ? t.solid_foreground : t.dim).child(hot)));
}

// A small icon or text control in a header row.
export function iconButton(t, id, name, onClick, tip) {
  return div().id(id).flex_none().p(3).rounded(5).text_color(t.dim).cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
    .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
    .child(svg(icon(name)).size(13));
}

export function chip(t, id, label, active, onClick, tip) {
  return div().id(id).flex_none().px(8).h(22).rounded(11).flex().items_center().text_size(11.5)
    .border(1).border_color(active ? t.accent : t.border)
    .text_color(active ? t.foreground : t.muted).when(active, (el) => el.bg(t.selected))
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
    .child(label);
}

// The plugin's status marks: running (a spinner, Herdr's way), ○ queued, ✓ done, – cancelled, ✗ the rest.
export function glyph(t, status, size = 12) {
  if (status === "running") return svg(icon("spinner")).size(size).flex_none().text_color(t.working).spin(900);
  const [mark, color] = status === "waiting" ? ["●", t.blocked] : status === "queued" ? ["○", t.muted]
    : status === "done" ? ["✓", t.ansi2] : status === "cancelled" ? ["–", t.dim] : ["✗", t.blocked];
  return div().w(size).flex_none().text_center().text_size(size).font_bold().text_color(color).child(mark);
}
export const statusTone = (t, s) => (s === "running" ? t.working : s === "queued" ? t.muted : s === "done" ? t.ansi2 : s === "cancelled" ? t.dim : t.blocked);

export function bar(t, pct, color, w) {
  const v = pct == null ? 0 : Math.max(0, Math.min(100, pct));
  return div().w(w).flex_none().h(5).rounded(3).bg(t.border).overflow_hidden()
    .child(div().h_full().rounded(3).bg(color).w(`${v}%`));
}

// pi's three logo colours side by side: its swatch and its ∞ bar.
export const piStrip = (w, h) => h_flex().w(w).h(h).flex_none().rounded(Math.min(3, h / 2)).overflow_hidden()
  .children(PI_LOGO.map((c) => div().flex_1().h_full().bg(c)));

export function legend(t) {
  return h_flex().gap(10).flex_none().text_size(10.5)
    .children(MODEL_LEGEND.map(([name, c]) => h_flex().gap(4).items_center()
      .child(name === "pi" ? piStrip(9, 7) : div().size(7).rounded(2).bg(c)).child(div().text_color(t.dim).child(name))));
}

export function dialogHead(t, title, sub, actions = []) {
  return h_flex().px(16).h(52).flex_none().gap(10).items_center().border_b(1).border_color(t.border)
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(sub), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(sub))))
    .children(actions)
    .child(button(t, "head-close", "Esc", () => closeSelf(), { tip: "Close" }));
}

// ── a script's report, coloured as the chat colours it ──
const SEG = /(█+|░+|\d+(?:\.\d+)?%|\$\d[\d,]*(?:\.\d+)?|\b(?:claude|gpt|gemini|o\d)-[a-z0-9][a-z0-9.-]*|✓|✗|▶|\[ACTIVE\]|\(active\)|\b(?:ON|OFF|present|missing|absent|enabled|disabled|HEALTHY|DEGRADED|MISSING)\b|^\s*(?:CODEX|CLAUDE|AGY)\b)/g;
const GOOD = /^(✓|▶|\[ACTIVE\]|\(active\)|ON|present|enabled|HEALTHY)$/;
const BAD = /^(✗|OFF|missing|absent|disabled|DEGRADED|MISSING)$/;

export function report(t, text, idp) {
  const lines = String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "").split("\n");
  return v_flex().font_family(MONO).text_size(11.5).text_color(t.foreground)
    .children(lines.map((l, i) => reportLine(t, l, `${idp}-${i}`)));
}

function reportLine(t, l, id) {
  if (!l.trim()) return div().id(id).h(9);
  if (/^\s*[═─]{8,}\s*$/.test(l)) return div().id(id).h(1).my(5).bg(t.border);
  let m;
  if ((m = /^\s*▌ (.*)$/.exec(l))) return div().id(id).pt(6).pb(2).font_bold().text_color(t.accent).child(m[1]);
  if (/^\s*\[multiclaude [^\]]*\]/.test(l) || /^\s{2}multiclaude \w+/.test(l)) return div().id(id).font_bold().text_color(t.accent).child(l);
  if ((m = /^(\s*)fix: (.*)$/.exec(l))) return h_flex().id(id).whitespace_nowrap()
    .child(div().text_color(t.ansi3).child(`${m[1]}fix: `)).child(div().font_bold().child(m[2]));
  if (/^\s*✗ /.test(l)) return div().id(id).whitespace_nowrap().text_color(t.blocked).child(l);
  if (/^\s*[·=] /.test(l) || /^\s*(stale \(skip\)|\(bare ID)/.test(l)) return div().id(id).whitespace_nowrap().text_color(t.dim).child(l);
  // A // comment trails dim; the rest is cut at each coloured token.
  const cut = l.indexOf(" // ");
  const head = cut >= 0 ? l.slice(0, cut) : l;
  const firstPct = /(\d+(?:\.\d+)?)%/.exec(head);
  const parts = head.split(SEG).filter((s) => s !== undefined && s !== "");
  const ink = (s) => {
    if (/^█+$/.test(s)) return usedTone(t, firstPct ? +firstPct[1] : 0);
    if (/^░+$/.test(s)) return t.border;
    if (/^\d+(?:\.\d+)?%$/.test(s)) return usedTone(t, parseFloat(s));
    if (/^\$/.test(s)) return "#e5c07b";
    if (/^\s*(CODEX|CLAUDE|AGY)$/.test(s)) return WALLET_COLOR[s.trim().toLowerCase()];
    if (/^(claude|gpt|gemini|o\d)-/.test(s)) return modelColor(/^(gpt|o\d)/.test(s) ? "codex" : "claude", s, t.foreground);
    if (GOOD.test(s)) return t.ansi2;
    if (BAD.test(s)) return t.blocked;
    return null;
  };
  return h_flex().id(id).whitespace_nowrap()
    .children(parts.map((s, i) => {
      const c = ink(s);
      return div().child(s).when(Boolean(c), (el) => el.text_color(c)).when(/%$|^\s*(CODEX|CLAUDE|AGY)$/.test(s), (el) => el.font_bold());
    }))
    .when(cut >= 0, (el) => el.child(div().text_color(t.dim).child(l.slice(cut))));
}

// ── the window's own pieces: every tab is built from these ──
/** A tab's scrolling body. */
export const page = (id) => v_flex().id(id).flex_1().min_h(0).px(16).pt(12).pb(20).gap(16).overflow_y_scrollbar();
/** A titled block: section(t, "Claude", { note, right }, [children]). */
export function section(t, title, { note, right, color, of } = {}, children = []) {   // of: the provider it is about
  return v_flex().flex_none().gap(6)
    .child(h_flex().gap(8).items_center().min_h(24)
      .children([logo(of, 15)].filter(Boolean))
      .child(div().flex_none().text_size(13).font_semibold().text_color(color ?? t.foreground).child(title))
      .child(div().flex_1().min_w(0).truncate().text_size(11.8).text_color(t.dim).child(note ?? ""))
      .children((Array.isArray(right) ? right : [right]).filter(Boolean)))
    .children(children.filter(Boolean));
}
/** A bordered box around rows that belong together. */
export const card = (t) => v_flex().flex_none().rounded(9).border(1).border_color(t.border).bg(t.chrome).overflow_hidden();
/** Something the person should know or do; tone: "warn" | "bad" | "info". */
export function notice(t, tone, text, right) {
  const c = tone === "bad" ? t.blocked : tone === "warn" ? t.ansi3 : t.dim;
  return h_flex().flex_none().gap(10).px(12).py(8).items_center().rounded(8).border(1).border_color(tone === "info" ? t.border : c)
    .child(div().size(7).rounded(4).flex_none().bg(c))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).text_color(t.foreground).child(text))
    .children((Array.isArray(right) ? right : [right]).filter(Boolean));
}
/** Nothing to show, and why: a line, and a second one with what to do. */
export const empty = (t, line, more) => v_flex().flex_none().py(18).gap(3).items_center().text_size(12.5).text_color(t.muted).child(line)
  .when(Boolean(more), (el) => el.child(div().text_size(11.8).text_color(t.dim).child(more)));
/** The colour of a tone from words.js. */
export const toneColor = (t, tone) => (tone === "good" ? t.ansi2 : tone === "busy" ? t.working : tone === "warn" ? t.ansi3 : tone === "bad" ? t.blocked : t.dim);
/** A small filled mark: ● in a tone. */
const LOGOS = { claude: "claude", codex: "codex", agy: "agy", vibe: "vibe", pi: "pi", gemini: "gemini" };
/** The logo of who runs a model, in its own colours, or null for one without. */
export const logo = (d, size = 13) => (LOGOS[d] ? image(`mods/multiclaude/logos/${LOGOS[d]}.svg`).w(size).h(size).flex_none() : null);
/** A provider's name behind its logo; `el` is the name as it is drawn. */
export const withLogo = (d, el, size = 14) => h_flex().min_w(0).gap(7).items_center().children([logo(d, size), el].filter(Boolean));
/**
 * A wallet's name behind its logo. Antigravity has two wallets, one for each family of models: the family is
 * its logo behind the name, and in words on hover. A family without a logo stays in words.
 */
export function walletName(t, r, { size = 12, color, logoSize = 13, id } = {}) {
  const pool = r.pool ? logo(r.pool, logoSize) : null;
  const name = div().min_w(0).truncate().text_size(size).text_color(color ?? t.foreground).child(pool ? r.name.split(" · ")[0] : r.name);
  return h_flex().flex_1().min_w(0).gap(6).items_center().children([logo(r.kind, logoSize), name,
    pool && div().id(id).flex_none().tooltip(r.name).child(pool)].filter(Boolean));
}

/**
 * Who did (or would do) a job, always as "provider · model · effort": the one way a model is written anywhere
 * in the mod. `j` is a job or { provider | delegate, model, effort }; a narrow line cuts the model, never the rest.
 */
export function whoLine(t, j, { size = 12.5, bold = false, quiet = false, color } = {}) {
  const w = who(j), d = j?.delegate ?? j?.provider;
  const tint = quiet ? t.muted : color ?? modelColor(d, j?.model, WALLET_COLOR[d] ?? t.foreground);
  const side = (s) => div().flex_none().text_size(size).text_color(t.dim).child(s);
  return h_flex().min_w(0).gap(4).items_center().overflow_hidden()
    .children([logo(d, Math.round(size))].filter(Boolean))
    .child(w.model ? side(`${w.provider} ·`) : div().min_w(0).truncate().text_size(size).text_color(tint).child(w.provider))
    .when(Boolean(w.model), (el) => el.child(div().min_w(0).truncate().text_size(size).text_color(tint).when(bold, (el) => el.font_semibold()).child(w.model)))
    .when(Boolean(w.effort), (el) => el.child(side(`· ${w.effort}`)));
}
export const dot = (t, tone, size = 7) => div().size(size).rounded(size / 2).flex_none().bg(toneColor(t, tone));
/** A labelled on/off switch. */
export function toggle(t, id, on, onClick, { disabled, tip, onHover } = {}) {
  return div().id(id).flex_none().w(34).h(19).rounded(10).p(2).flex().items_center().bg(on ? t.accent : t.border)
    .when(on, (el) => el.justify_end()).when(Boolean(tip), (el) => el.tooltip(tip)).when(Boolean(onHover), (el) => el.on_hover(onHover)).when(Boolean(disabled), (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().on_click((e, cx) => { cx.stop_propagation(); onClick(!on, cx); }))
    .child(div().size(15).rounded(8).bg(t.background));
}
/** A text that opens something. */
export const link = (t, id, label, onClick, tip) => div().id(id).flex_none().text_size(11.8).text_color(t.accent).cursor_pointer().hover((s) => s.text_color(t.foreground))
  .when(Boolean(tip), (el) => el.tooltip(tip)).on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }).child(label);
