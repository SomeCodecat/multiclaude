// What a job came to, unfolded under its row: Claude's verdict and why, the files it changed, and the
// way to the chat it belongs to. The answer itself is written for Claude and stays behind a small link.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, focused, run, spaces } from "herdr";
import { actionButton, actions, isBusy } from "./actions.js";
import { costOf, elapsed, isLive, jobDid, LOCAL, source, can, tok } from "./lib.js";
import { feed, jobKey, lookedIds, markLooked, refresh, sentence, titleOf } from "./jobs-data.js";
import { chatCards } from "./inbox-logic.js";
import { bridgeState } from "./mascots.js";
import { openJob } from "./nav.js";
import { canWatch, watchSpec } from "./watch.js";
import { button, dot, link, toneColor } from "./ui.js";
import { changesOf, duration, failText, outcome, plural, statusOf, verdictOf, who } from "./words.js";

const ADVICE = {
  QUOTA: "Ask Claude to try again. A provider with room will take the task.",
  CAPACITY: "Your task is fine. Ask Claude to try again later.",
  AUTH: "Open Setup to sign in to the provider on that machine.",
  TIMEOUT: "Ask Claude to split the task into smaller parts.",
  BUDGET: "Ask Claude to split the task into smaller parts.",
  LOOP: "Ask Claude to give the task a clearer goal and an end point.",
  DENIED: "Ask Claude to let the job run commands.",
  TOO_COMPLEX: "Ask Claude to start with one small part.",
  PATCH_FAILED: "Ask Claude to try again with the current files.",
  OUTSIDE: "Ask Claude to keep the task inside your project folder.",
};
export const advice = (j) => ADVICE[statusOf(j) ?? j.status?.toUpperCase()] ?? "";

const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, "")} …`);

/** { say, tone, note }: how it ended for the person, in a line, and the reason. */
export function cameTo(j, jobs = [], now = Date.now()) {
  const time = isLive(j) && j.timeout ? `Running for ${duration(elapsed(j, now))}. The time limit is ${duration(j.timeout)}.` : "";
  // pi's copy of a job: nobody waits for it, so there is nothing to rate and nothing to ask Claude for.
  if (j.shadowOf) return { say: isLive(j) ? sentence(j) : outcome(j).state === "done" ? "Finished" : outcome(j).say, tone: isLive(j) ? outcome(j).tone : "quiet",
    note: [time, `${who(j).text} repeats this job for comparison. Claude doesn’t use the result.`].filter(Boolean).join(" ") };
  if (isLive(j)) return { say: sentence(j), tone: outcome(j).tone, note: time };
  if (j.movedTo) {
    const next = jobs.find((x) => x.src === j.src && x.id === j.movedTo);
    return { say: outcome(j).say, tone: "quiet", note: next ? `${who(next).text} took over: ${verdictOf(next)?.say ?? outcome(next).word}` : "" };
  }
  const v = verdictOf(j);
  if (v) return { say: v.say, tone: v.tone, note: v.note };
  const o = outcome(j);
  if (o.state !== "done") return { say: o.say, tone: o.tone, note: o.state === "stopped" ? "" : advice(j) };
  return { say: j.delegate === "claude" ? "Finished" : "Finished. Claude hasn’t rated it yet.", tone: "quiet", note: j.result ?? "" };
}

/** The chat that handed the job out, by its session; without one the only Claude chat in that folder. null: gone or unknown. */
export function chatOf(j, now = Date.now(), cards = j.session ? chatCards(bridgeState(), now) : []) {
  const here = (machine) => (machine || LOCAL.name) === j.src;
  const card = j.session && cards.find((c) => c.session === j.session && here(c.machine));
  if (card) return card.address;
  const flat = (f) => String(f ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!j.project) return null;
  const there = new Set(spaces().filter((s) => here(s.machine) && flat(s.folder) === flat(j.project)).map((s) => s.id));
  const chats = agents().filter((a) => a.app === "claude-code" && there.has(a.space));
  return chats.length === 1 ? chats[0].address : null;
}

const WHERE = { taken: "applied to your project", dropped: "discarded" };

/** One card for a list: which row is open, and what was read for it. */
export class JobCard {
  constructor({ close } = {}) { this.leave = close; this.key = null; }
  isOpen(j) { return this.key === jobKey(j); }
  /** The jobs seen, for a list: the open one counts only once it is folded, so it does not leave its group under the mouse. */
  looked() { return this.fresh && this.fresh === this.key ? lookedIds().filter((k) => k !== this.key) : lookedIds(); }

  toggle(j, cx) {
    if (this.isOpen(j)) { this.key = null; return cx.notify(); }
    this.open(j, cx);
  }
  open(j, cx) {
    this.key = jobKey(j);
    this.fresh = lookedIds().includes(this.key) ? null : this.key;
    if (!isLive(j)) markLooked([j]);
    this.read(j, cx);
    cx.notify();
  }

  /** The files; read once per opening, and again when the job ends or its changes went somewhere. */
  read(j, cx) {
    const request = this.request = { of: `${jobKey(j)} ${j.status} ${j.closed ?? ""}` };
    this.did = null;
    if (j.delegate === "claude") return;
    cx.spawn(async (cx) => {
      let did;
      try { did = await jobDid(source(j.src), j.id); } catch (e) { did = { error: failText(e) }; }
      if (this.request !== request) return;
      this.did = did;
      cx.notify();
    });
  }

  files(t, j) {
    const d = this.did;
    if (!d || d.error || !d.n) return null;
    const where = changesOf(j) === "open" ? "not in your project yet" : WHERE[/^taken/.test(j.closed ?? "") ? "taken" : j.closed ? "dropped" : ""] ?? "";
    const names = d.files.slice(0, 8), more = d.n - names.length;
    return v_flex().gap(2)
      .child(div().whitespace_normal().text_color(t.muted).child([`${plural(d.n, "file")} changed`, where].filter(Boolean).join(", ")))
      .when(names.length > 0, (el) => el.child(div().whitespace_normal().text_color(t.dim)
        .child(names.map((f) => f.split("/").pop()).join(", ") + (more > 0 ? ` and ${more} more` : ""))));
  }

  /** The card, or null when this row is not the open one. */
  render(t, j, now, cx, { pl = 44, clipAt = 330 } = {}) {
    if (!this.isOpen(j)) return null;
    if (this.request?.of !== `${jobKey(j)} ${j.status} ${j.closed ?? ""}`) this.read(j, cx);
    const r = cameTo(j, feed.jobs ?? [], now), id = jobKey(j), live = isLive(j), runner = j.delegate !== "claude";
    const chat = chatOf(j, now), after = (_r, cx) => refresh(cx);
    const open = changesOf(j) === "open" && can(source(j.src), "take-drop");
    const cost = costOf(j).replace("≈$", "≈ $");
    const facts = live ? "" : [`Took ${duration(elapsed(j, now))}`, j.tokens != null && `${tok(j.tokens)} tokens`, cost].filter(Boolean).join(" · ");
    const buttons = [
      chat && chat !== focused()?.terminal && button(t, `go-${id}`, "Go to Chat", () => { run("pane.focus", { terminal: chat }); this.leave?.(); }, { tip: "Open the chat that started this job" }),
      canWatch(j) && actionButton(t, watchSpec(j, () => this.leave?.())),
      live && runner && actionButton(t, { key: `extend-${id}`, label: "Add 5 Minutes", doing: "Adding", title: `Add time to ${titleOf(j)}`, run: (cx) => actions.moreTime(j, cx), after }),
      live && runner && actionButton(t, { key: `stop-${id}`, label: "Stop", doing: "Stopping", danger: true, confirm: "Stop This Job?", title: `Stop ${titleOf(j)}`, run: (cx) => actions.stop(j, cx), after }),
      open && actionButton(t, { key: `take-${id}`, label: "Apply Changes", doing: "Applying", title: "Apply the changes", primary: true, confirm: "Apply to Your Project?", disabled: isBusy(`drop-${id}`), run: () => actions.takeOver(j), after }),
      open && actionButton(t, { key: `drop-${id}`, label: "Discard Changes", doing: "Discarding", title: "Discard the changes", danger: true, confirm: "Discard for Good?", disabled: isBusy(`take-${id}`), run: () => actions.throwAway(j), after }),
      !live && outcome(j).state === "done" && link(t, `answer-${id}`, "View Answer", () => openJob(j), "Read what the job wrote to Claude"),
    ].filter(Boolean);
    return v_flex().id(`card-${id}`).flex_none().pl(pl).pr(14).pb(11).gap(7).text_size(11.8)
      .on_click((_e, cx) => cx.stop_propagation())
      .child(h_flex().gap(7).items_start()
        .child(div().pt(6).flex_none().child(dot(t, r.tone)))
        .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.3).text_color(toneColor(t, r.tone === "quiet" ? "" : r.tone)).child(r.say)))
      .when(Boolean(r.note), (el) => el.child(div().whitespace_normal().text_color(t.foreground).child(clip(r.note, clipAt))))
      .children([this.files(t, j)].filter(Boolean))
      .when(Boolean(facts), (el) => el.child(div().text_color(t.dim).child(facts)))
      .when(buttons.length > 0, (el) => el.child(h_flex().flex_wrap().gap(7).items_center().children(buttons)));
  }
}
