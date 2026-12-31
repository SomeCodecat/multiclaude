// Results tab: how well the models did (scorecard) and why jobs failed.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { LOCAL, source, labelOf, plugin, pluginJson, launch, tok } from "./lib.js";
import { actionButton } from "./actions.js";
import { page, section, card, chip, empty, whoLine } from "./ui.js";
import { duration, failText, outcome, plural, since, who } from "./words.js";
import { MachineCache, readingRow, failedNotice } from "./tabs-data.js";

export const PERIODS = [
  ["7d", "7 Days"],
  ["30d", "30 Days"],
  ["all", "All Time"],
];

const VERDICT_WORDS = {
  VIABLE: ["Works well", "ansi2"],
  MARGINAL: ["Mixed results", "ansi3"],
  "NOT VIABLE": ["Works poorly", "blocked"],
  UNDECIDED: ["Too few results", "dim"],
};

const FAILURE_ADVICE = {
  QUOTA: "Wait for the limit to reset, or use another provider.",
  CAPACITY: "The provider was busy. Try again later or use another model.",
  AUTH: "Open Setup to sign in to this provider.",
  TIMEOUT: "Split the task into smaller parts, or give the job more time.",
  BUDGET: "Name the exact files in the task so the job reads less.",
  LOOP: "Name the files and an end point in the task.",
  DENIED: "Allow edits when a task runs commands or changes files.",
  EMPTY: "Ask for a final answer at the end of the task.",
  NO_RESULT: "Open Setup and check that the provider answers.",
  TOO_COMPLEX: "Split the task into smaller parts and run them one by one.",
  PATCH_FAILED: "Try again with the current files in the task.",
  OUTSIDE: "Keep the task inside the project folder, or paste outside details into it.",
  PARTIAL: "Ask for a shorter answer, or split the task into smaller parts.",
  FAILED: "Open the job in the Jobs tab to see the error, or check the provider in Setup.",
  ERROR: "Open the job in the Jobs tab to see the error, or check the provider in Setup.",
};
const DEFAULT_ADVICE = "Open the job in the Jobs tab to see the error, or check the provider in Setup.";
const INFRA_CLASSES = new Set(["QUOTA", "CAPACITY", "AUTH"]);

/** Normalize a failure row's class from `class` (3.0) or `status` + `error` (2.22). */
export function failureClass(r) {
  if (r?.class) return String(r.class).trim().toUpperCase();
  const k = String(r?.status || "FAILED").split(/[/\s]/)[0].toUpperCase();
  return k === "FAILED" && /at capacity|overloaded/i.test(r?.error || "") ? "CAPACITY" : k;
}

/** Verdict label + theme key when the data has a verdict, else null. */
export function verdictWord(verdict) {
  return VERDICT_WORDS[verdict] ?? null;
}

/** Plain advice sentence per failure class; never exposes the AI-oriented `why`/`fix` text. */
export function failureAdvice(cls) {
  return FAILURE_ADVICE[cls] ?? DEFAULT_ADVICE;
}

/** Sort scorecard rows with at least one run, most runs first. */
export function scoreRows(score) {
  return (score?.rows ?? [])
    .filter((r) => (r?.runs ?? 0) >= 1)
    .slice()
    .sort((a, b) => (b.runs ?? 0) - (a.runs ?? 0) || (b.ok ?? 0) - (a.ok ?? 0));
}

/** Group failures by `class`, most frequent first, with plain reason, models and last time. */
export function groupFailures(failures, now = Date.now()) {
  const map = new Map();
  for (const r of failures ?? []) {
    if (!r || typeof r !== "object") continue;
    const cls = failureClass(r);
    const tsMs = r.ts ? Date.parse(r.ts) || 0 : 0;
    let g = map.get(cls);
    if (!g) {
      g = { cls, items: [], lastTs: 0 };
      map.set(cls, g);
    }
    g.items.push({ ...r, cls, tsMs });
    if (tsMs > g.lastTs) g.lastTs = tsMs;
  }
  return [...map.values()]
    .map((g) => {
      g.items.sort((a, b) => b.tsMs - a.tsMs);
      const first = g.items[0];
      const reason = outcome({ delegate: first.delegate, status: "failed", proof: `status=${g.cls}` }).word;
      const models = [...new Set(g.items.map((x) => who(x).text).filter(Boolean))];
      const when = g.lastTs > 0 ? since(Math.max(0, now - g.lastTs)) : "";
      return { cls: g.cls, reason, count: g.items.length, models, when, lastTs: g.lastTs, advice: failureAdvice(g.cls), items: g.items };
    })
    .sort((a, b) => b.count - a.count || b.lastTs - a.lastTs);
}

/** Count failures eligible for the pattern-review job (3+ non-QUOTA/CAPACITY/AUTH). */
export function reviewableCount(failures) {
  return (failures ?? []).filter((r) => !INFRA_CLASSES.has(failureClass(r))).length;
}

/**
 * Antigravity takes its task on the command line, and Windows allows 32k characters there, the runner's own
 * words included. Too long: the oldest failures go first, and the rules at the end are cut.
 */
export function fitReview(text, max = 25000) {
  const size = (s) => s.length + (s.match(/["\\]/g)?.length ?? 0);
  if (size(text) <= max) return text;
  const cut = (s, n) => { while (size(s) > n) s = s.slice(0, Math.max(0, s.lastIndexOf("\n", s.length - 2))); return s; };
  const from = text.indexOf("\n## Failed runs\n"), rulesAt = text.lastIndexOf("\n## Current orchestrate");
  if (from < 0 || rulesAt < from) return cut(text, max);
  const head = text.slice(0, from), rules = cut(text.slice(rulesAt), max * 0.35);
  const runs = text.slice(from, rulesAt).split(/\n(?=### \d+\. \d{4}-)/), all = runs.length - 1;
  const whole = () => `${head}\n(Shortened to fit: the newest ${runs.length - 1} of ${all} runs, and the beginning of the rules.)\n${runs.join("\n")}\n${rules}\n`;
  while (runs.length > 2 && size(whole()) > max) runs.pop();
  return cut(whole(), max);
}

/** Start an Antigravity job to look for a pattern in the failure log (old report.js logic). */
export async function startFailureReview(srcName) {
  const src = source(srcName);
  const r = await plugin(src, "scripts/failures.mjs", ["--review-prompt"], { timeout: 60000, merge: false });
  if (/^NO_FAILURES/.test(r.stdout)) return { ok: false, text: "No failed jobs to review" };
  if (!/^You are reviewing/.test(r.stdout)) return { ok: false, text: failText(r) };
  const job = await launch(src, { delegate: "agy", prompt: src.local ? fitReview(r.stdout) : r.stdout, label: "Failure log review" });
  return { ok: true, text: `${job.label} on ${labelOf(srcName)}`, title: "Job started" };
}

export class ResultsTab {
  static machine = true;

  init(cx, params, win) {
    this.win = win;
    this.src = this.src ?? params?.src ?? win?.src ?? LOCAL.name;
    this.period = "30d";
    this.cache = new MachineCache();
    this.expanded = new Set();
    this.sync(cx);
  }

  onMachine(cx) {
    this.sync(cx);
  }

  key() {
    return `${this.src}:${this.period}`;
  }

  setPeriod(p, cx) {
    if (p === this.period) return;
    this.period = p;
    this.sync(cx);
    cx.notify();
  }

  sync(cx, force = false) {
    const k = this.key();
    const slot = this.cache.activate(k);
    if (!force && slot.loaded) return;
    this.load(cx, this.src, this.period);
  }

  load(cx, name = this.src, period = this.period) {
    const src = source(name);
    this.cache.load(`${name}:${period}`, cx, async () => {
      const [score, failures] = await Promise.all([
        pluginJson(src, "scripts/scorecard.mjs", [period, "--json"]),
        pluginJson(src, "scripts/failures.mjs", ["--since", period, "--json"]),
      ]);
      return { score, failures: Array.isArray(failures) ? failures : [] };
    });
  }

  keys(e, cx) {
    if (this.typing?.()) return false;
    if (e.key === "r" && !e.modifiers?.ctrl && !e.modifiers?.alt && !e.modifiers?.meta) {
      this.load(cx);
      return true;
    }
    return false;
  }

  hints() {
    return [["r", "refresh"]];
  }

  render(t, cx) {
    const slot = this.cache.slot(this.key());
    const p = page("tab-results")
      .child(h_flex().gap(6).items_center()
        .children(PERIODS.map(([id, label]) => chip(t, `res-p-${id}`, label, this.period === id, (_e, cx) => this.setPeriod(id, cx), `Show ${label.toLowerCase()}`))));

    if (!slot.data && slot.loading) return p.child(readingRow(t));
    if (!slot.data && slot.error) return p.child(failedNotice(t, "res-retry", slot.error, (cx) => this.load(cx)));
    if (!slot.data) return p.child(empty(t, "No results yet", "Results appear when a job finishes on this machine."));

    const rows = scoreRows(slot.data.score);
    const groups = groupFailures(slot.data.failures);
    const canReview = reviewableCount(slot.data.failures) >= 3;

    return p
      .when(Boolean(slot.error), (el) => el.child(failedNotice(t, "res-retry", slot.error, (cx) => this.load(cx))))
      .child(this.renderModels(t, rows))
      .child(this.renderFailures(t, groups, canReview));
  }

  renderModels(t, rows) {
    return section(t, "Model Performance", {}, [
      rows.length === 0
        ? empty(t, "No jobs in this period", "Choose a longer period.")
        : v_flex().gap(6)
          .child(card(t)
            .child(h_flex().px(12).py(7).gap(10).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
              .child(div().flex_1().min_w(0).child("Model"))
              .child(div().w(50).flex_none().child("Jobs"))
              .child(div().w(54).flex_none().child("Success"))
              .child(div().w(130).flex_none().child("Ratings"))
              .child(div().w(72).flex_none().text_right().child("Time"))
              .child(div().w(72).flex_none().text_right().child("Tokens"))
              .child(div().w(118).flex_none()))
            .children(rows.map((r, idx) => this.renderScoreRow(t, r, idx, idx < rows.length - 1))))
          .child(div().text_size(11.5).text_color(t.dim).whitespace_normal()
            .child("Ratings: green is accepted, yellow needed fixes, red is not used, grey is not rated yet.")),
    ]);
  }

  renderScoreRow(t, r, idx, border) {
    const counted = Math.max(0, (r.runs ?? 0) - (r.infra ?? 0));
    const worked = counted > 0 ? `${Math.round(((r.ok ?? 0) / counted) * 100)}%` : "–";
    const pass = r.pass ?? 0;
    const rework = r.rework ?? 0;
    const fail = r.fail ?? 0;
    const ungraded = Math.max(0, counted - pass - rework - fail);
    const total = pass + rework + fail + ungraded;
    const segments = [
      [pass, t.ansi2],
      [rework, t.ansi3],
      [fail, t.blocked],
      [ungraded, t.border],
    ].filter(([n]) => n > 0);
    const barTip = total > 0
      ? `${pass} accepted, ${rework} needed fixes, ${fail} not used, ${ungraded} not rated`
      : "No jobs to rate yet";
    const verdict = verdictWord(r.verdict);

    return h_flex().id(`res-m-${idx}`).px(12).py(8).gap(10).items_center()
      .when(border, (el) => el.border_b(1).border_color(t.border))
      .child(div().id(`res-m-name-${idx}`).flex_1().min_w(0).tooltip(r.model).child(whoLine(t, r, { bold: true })))
      .child(div().w(50).flex_none().text_size(12).text_color(t.muted).child(String(r.runs)))
      .child(div().w(54).flex_none().text_size(12).text_color(t.foreground).child(worked))
      .child(h_flex().id(`res-bar-${idx}`).w(130).flex_none().h(8).rounded(4).bg(t.border).overflow_hidden().tooltip(barTip)
        .children(total > 0 ? segments.map(([n, c]) => div().h_full().bg(c).w(`${(n / total) * 100}%`)) : []))
      .child(div().w(72).flex_none().text_right().text_size(12).text_color(t.muted).child(r.medDur != null ? duration(r.medDur) : "–"))
      .child(div().w(72).flex_none().text_right().text_size(12).text_color(t.muted).child(r.medTokens != null ? tok(r.medTokens) : "–"))
      .child(div().w(118).flex_none().truncate().text_size(11.5)
        .when(Boolean(verdict), (el) => el.text_color(t[verdict[1]]).child(verdict[0])));
  }

  renderFailures(t, groups, canReview) {
    const reviewBtn = canReview ? actionButton(t, {
      key: `res-review-${this.src}`,
      label: "Review Failures",
      doing: "Starting",
      confirm: "Start a Review Job?",
      title: "Start the review",
      run: () => startFailureReview(this.src),
      after: (res, cx) => { if (res?.ok) this.win?.go("jobs", {}, cx); },
    }) : null;

    return section(t, "Failed Jobs", { right: reviewBtn }, [
      groups.length === 0
        ? empty(t, "No failed jobs in this period")
        : card(t).children(groups.map((g, idx) => this.renderFailureGroup(t, g, idx < groups.length - 1))),
    ]);
  }

  renderFailureGroup(t, g, border) {
    const openKey = `${this.key()}:${g.cls}`;
    const open = this.expanded.has(openKey);
    const modelsText = g.models.join(", ");
    const now = Date.now();
    return v_flex().when(border, (el) => el.border_b(1).border_color(t.border))
      .child(v_flex().id(`res-fail-${g.cls}`).px(12).py(9).gap(3).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (open) this.expanded.delete(openKey);
          else this.expanded.add(openKey);
          cx.notify();
        })
        .child(h_flex().gap(10).items_center()
          .child(div().w(14).flex_none().text_size(11.5).text_color(t.dim).child(open ? "▾" : "▸"))
          .child(div().w(165).flex_none().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(g.reason))
          .child(div().w(72).flex_none().text_size(12).text_color(t.muted).child(plural(g.count, "time")))
          .child(div().id(`res-fail-models-${g.cls}`).flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).tooltip(modelsText).child(modelsText))
          .child(div().w(95).flex_none().text_right().text_size(11.5).text_color(t.dim).child(g.when)))
        .child(div().pl(24).text_size(12).text_color(t.dim).whitespace_normal().child(g.advice)))
      .when(open, (el) => el.child(v_flex().pb(6).pl(36).pr(12).gap(4)
        .children(g.items.slice(0, 20).map((item, idx) => {
          const title = item.label || "Untitled job";
          const when = item.tsMs > 0 ? since(Math.max(0, now - item.tsMs)) : "";
          return h_flex().id(`res-fail-job-${g.cls}-${idx}`).py(3).gap(10).items_center().text_size(12)
            .child(div().id(`res-fail-job-title-${g.cls}-${idx}`).flex_1().min_w(0).truncate().text_color(t.foreground).tooltip(title).child(title))
            .child(div().w(250).flex_none().child(whoLine(t, item, { size: 12 })))
            .child(div().w(95).flex_none().text_right().text_size(11.5).text_color(t.dim).child(when));
        }))
        .when(g.items.length > 20, (el) => el.child(div().py(3).text_size(11.8).text_color(t.dim).child(`${plural(g.items.length - 20, "earlier job")} not shown`)))));
  }
}
