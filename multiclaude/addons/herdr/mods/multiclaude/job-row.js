// One job in the column and its folded cell. A press unfolds the job under its row (job-card.js).
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { actions, disarm, phaseOf, press } from "./actions.js";
import { costOf, elapsed, isLive, labelOf, projectName, sources, tok } from "./lib.js";
import { jobKey, sentence, titleOf, whenOf } from "./jobs-data.js";
import { mascotIcon } from "./mascots.js";
import { openWindow } from "./nav.js";
import { glyph, logo, toneColor, whoLine } from "./ui.js";
import { changesOf, duration, nearLimit, outcome, runTime, since, statusOf, verdictOf, who } from "./words.js";

/** "app-name on dev"; the machine only where there is more than one. */
export const place = (j, machine = sources().length > 1 || j.src !== sources()[0]?.name ? labelOf(j.src) : "") => {
  const name = projectName(j);
  return name && machine ? `${name} on ${machine}` : name || (machine && `On ${machine}`);
};

export function facts(j, now, tip = false, machine = labelOf(j.src)) {
  const price = costOf(j).replace("≈$", "≈ $");
  return [
    who(j).text, place(j, machine),
    j.startedAt != null && `${isLive(j) ? "running for" : "took"} ${duration(elapsed(j, now))}${isLive(j) && j.timeout ? `, limit ${duration(j.timeout)}` : ""}`,
    j.tokens != null && `${tok(j.tokens)} tokens`,
    price && tip ? price + (j.costKind === "list" ? " at list price" : " billed") : price,
  ].filter(Boolean).join(tip ? "\n" : " · ");
}

/** For the row: "≈ $0.20" at list price, "$0.20" as billed, "" while nobody knows. */
export const priceOf = (j) => (j?.cost > 0 && j.cost < 0.01 ? "< $0.01" : costOf(j).replace("≈$", "≈ $"));

export const hasControls = (j) => isLive(j) && j.delegate !== "claude";
export function control(j, stop, after) {
  return {
    key: `${stop ? "stop" : "extend"}-${jobKey(j)}`,
    label: stop ? "Stop" : "Add 5 Minutes", title: `${stop ? "Stop" : "Add time to"} ${titleOf(j)}`,
    doing: stop ? "Stopping" : "Adding",
    danger: stop, confirm: stop ? "Stop Job?" : undefined,
    run: (cx) => stop ? actions.stop(j, cx) : actions.moreTime(j, cx), after,
  };
}

function smallButton(t, spec) {
  const state = phaseOf(spec.key);
  const title = state?.phase === "armed" ? spec.confirm : spec.danger ? "Stop" : "+5\u00a0min";
  return div().id(`row-${spec.key}`).h(20).flex_none().px(4).rounded(5).flex().items_center()
    .border(1).border_color(t.border).text_size(11).text_color(spec.danger ? t.blocked : t.foreground)
    .cursor_pointer().hover((s) => s.bg(t.selected))
    .on_click((_e, cx) => { cx.stop_propagation(); press(cx, spec); }).when(Boolean(spec.confirm), (el) => el.on_hover(disarm(spec.key)))
    .child(state?.phase === "busy" ? "…" : title);
}

// Watching starts from the row itself; watch.js draws a row's facts, so it hands its button over here.
let watching = null;
export const setWatching = (w) => { watching = w; };
const lookable = (j) => Boolean(watching?.canWatch(j) || watching?.watchNeeds(j));
function eye(t, j) {
  const needs = watching.canWatch(j) ? null : watching.watchNeeds(j);
  if (needs) return div().id(`row-nowatch-${jobKey(j)}`).size(20).flex_none().flex().items_center().justify_center().text_color(t.dim).opacity(0.55)
    .tooltip(needs).child(svg("mods/multiclaude/eye.svg").size(13));
  const spec = watching.watchSpec(j), busy = phaseOf(spec.key)?.phase === "busy";
  return div().id(`row-${spec.key}`).size(20).flex_none().rounded(5).flex().items_center().justify_center().border(1).border_color(t.border)
    .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.selected)).tooltip(spec.tip)
    .on_click((_e, cx) => { cx.stop_propagation(); press(cx, spec); }).child(busy ? "…" : svg("mods/multiclaude/eye.svg").size(13));
}

/** The row's menu under the mouse, in the place of `end` (its time): the eye first, then the buttons. */
function menu(t, j, over, end) {
  const look = over && isLive(j) && lookable(j), controls = over && hasControls(j);
  if (!look && !controls) return [end];
  return [...(look ? [eye(t, j)] : []), ...(controls ? [smallButton(t, control(j, false)), smallButton(t, control(j, true))] : [])];
}
const timeOf = (t, j, now) => (isLive(j) ? { text: runTime(elapsed(j, now), j.timeout), color: nearLimit(elapsed(j, now), j.timeout) ? t.ansi3 : t.dim } : null);

/** pi's copy of a job, as a line that hangs under the job it repeats. */
export function copyRow(t, j, now, { hovered, onHover, card, cx }) {
  const under = card?.render(t, j, now, cx);
  const w = who(j), end = outcome(j), live = isLive(j), left = statusOf(j) === "OUTSIDE";
  const says = `${w.provider} ${end.state === "waiting" ? "copies this next" : live ? "is copying this" : end.state === "done" ? "did this too" : "tried this too"}`;
  const time = timeOf(t, j, now) ?? { text: end.word, color: left ? t.blocked : t.dim };
  const tip = [titleOf(j), live ? sentence(j) : end.state === "done" ? "Finished" : end.say, facts(j, now, true), "Only for comparison. Claude doesn’t use the result."].join("\n");
  const row = h_flex().id(`copy-${jobKey(j)}`).h(24).flex_none().px(10).gap(7).items_center().rounded(7)
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_hover(onHover).when(!under, (el) => el.tooltip(tip)).on_click((_e, cx) => card.toggle(j, cx))
    // the line that ties it to the job above
    .child(div().w(27).h(24).flex_none().child(div().ml(13).w(12).h(12).border_l(1).border_b(1).border_color(t.dim)))
    .child(h_flex().flex_1().min_w(0).gap(4).items_center().text_size(11.5).text_color(t.dim)
      .children([logo(j.delegate, 12)].filter(Boolean))
      .child(div().flex_1().min_w(0).truncate().when(live, (el) => el.text_color(t.working)).child(says))
      .children(menu(t, j, hovered && !under, div().flex_none().pl(6).text_color(time.color).child(time.text))));
  return under ? v_flex().flex_none().rounded(7).bg(t.selected).child(row).child(under) : row;
}

export function railJob(t, j, mascots) {
  const tip = `${titleOf(j)} · ${sentence(j)}`;
  return div().id(`rail-job-${jobKey(j)}`).w(36).h(34).flex_none().rounded(8).flex().items_center().justify_center()
    .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(tip).on_click(() => openWindow("jobs", { open: jobKey(j) }))
    .child(mascotIcon(j, mascots, 26, tip) ?? glyph(t, j.status, 14));
}

// `where`: the list holds more than one project, so each row names its own.
export function jobRow(t, j, now, { mascots, where, hovered, onHover, card, cx }) {
  const under = card?.render(t, j, now, cx);
  const say = sentence(j);
  const changes = changesOf(j) === "open";
  const tip = [titleOf(j), say, facts(j, now, true), changes && "Changes to apply"].filter(Boolean).join("\n");
  const live = isLive(j);
  const time = timeOf(t, j, now) ?? { text: since(now - whenOf(j)), color: t.dim }, price = priceOf(j);
  const verdict = verdictOf(j), end = outcome(j), bad = end.tone === "bad" && !verdict;
  // The third line only where it says something to act on: what it does now, what went wrong, what waits.
  const third = live ? [say, t.working] : bad ? [say, t.blocked] : end.moved && !verdict ? [say, t.dim] : changes ? ["Changes to apply", t.accent]
    : verdict && verdict.tone !== "good" ? [verdict.word + (verdict.note ? `: ${verdict.note}` : ""), toneColor(t, verdict.tone)] : null;
  const at = where && place(j);
  const row = h_flex().id(`job-${jobKey(j)}`).h(48 + (at ? 18 : 0) + (third && !under ? 18 : 0)).flex_none().px(10).gap(7).items_center().rounded(7)
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_hover(onHover).when(!under, (el) => el.tooltip(tip)).on_click((_e, cx) => card.toggle(j, cx))
    .child(div().w(27).flex_none().flex().justify_center().child(mascotIcon(j, mascots, 27, tip) ?? glyph(t, j.status, 14)))
    .child(v_flex().flex_1().min_w(0)
      .child(h_flex().h(23).items_center().gap(4)
        .child(div().flex_1().min_w(0).truncate().text_size(12.8).text_color(t.foreground).child(titleOf(j)))
        .children(menu(t, j, hovered && !under, div().flex_none().pl(6).text_size(11.5).text_color(time.color).child(time.text))))
      .child(h_flex().h(18).items_center().gap(8).text_size(11.5).text_color(t.dim)
        .child(div().flex_1().min_w(0).child(whoLine(t, j, { size: 11.5 })))
        .when(Boolean(price), (el) => el.child(div().flex_none().child(price))))
      .when(Boolean(at), (el) => el.child(div().h(18).truncate().text_size(11.5).text_color(t.dim).child(at)))
      .when(Boolean(third) && !under, (el) => el.child(div().h(18).truncate().text_size(11.5).text_color(third[1]).child(third[0]))));
  return under ? v_flex().flex_none().rounded(7).bg(t.selected).child(row).child(under) : row;
}
