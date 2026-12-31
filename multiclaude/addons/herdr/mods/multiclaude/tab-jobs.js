// The window's searchable job history. Deletion always applies to a whole machine.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { actions, actionButton, phaseOf, press } from "./actions.js";
import { can, elapsed, isLive, labelOf, source, tok } from "./lib.js";
import { allRunnerJobs, feed, filterJobs, jobKey, LIMIT, refresh, sentence, titleOf, watchJobs, whenOf } from "./jobs-data.js";
import { facts, place, priceOf } from "./job-row.js";
import { JobCard } from "./job-card.js";
import { button, chip, empty, glyph, link, notice, page, whoLine } from "./ui.js";
import { changesOf, duration, failText, outcome, plural, runTime, since, verdictOf } from "./words.js";

const PIECE = 40;   // rows drawn at a time
const FILTERS = { all: "All", running: "Running", look: "Needs Review", done: "Done", stopped: "Failed & Stopped", background: "Background" };

export function deletable(jobs, machine) {
  return jobs.filter((j) => j.src === machine && !isLive(j) && j.delegate !== "claude" && changesOf(j) !== "open").length;
}

function tableRow(t, j, now, card, machine, cx) {
  const title = j ? titleOf(j) : "Title";
  // Finished: what Claude made of it, and where it worked. Otherwise what it does now, or what went wrong.
  const at = j ? place(j, machine) : "";
  const verdict = j && verdictOf(j), done = j && outcome(j).state === "done";
  const under = j && card.render(t, j, now, cx, { pl: 34, clipAt: 700 });
  const say = !j ? "" : [done || under ? verdict?.word : sentence(j), at].filter(Boolean).join(" · ");
  const fixed = (w, text) => div().w(w).flex_none().truncate().child(text);
  const row = h_flex().flex_none().h(j ? 46 : 26).gap(10).px(6).items_center().text_color(j ? t.muted : t.dim)
    .text_size(j ? 12.5 : 11.5).when(!under, (el) => el.border_b(1).border_color(t.border))
    .when(j, (el) => el.id(`history-${jobKey(j)}`).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(!under, (el) => el.tooltip([title, !done && sentence(j), facts(j, now, true, machine)].filter(Boolean).join("\n")))
      .on_click((_e, cx) => card.toggle(j, cx)))
    .child(div().w(18).flex_none().when(j, (el) => el.child(glyph(t, j.status, 13))))
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().when(j, (el) => el.text_color(t.foreground)).child(title))
      .when(j, (el) => el.child(div().truncate().text_size(11.8).text_color(t.dim).child(say))))
    .child(j ? div().w(250).flex_none().child(whoLine(t, j, { size: 12 })) : fixed(250, "Model"))
    .child(fixed(76, j ? (isLive(j) ? runTime(elapsed(j, now), j.timeout) : duration(elapsed(j, now))) : "Time"))
    .child(fixed(54, j ? j.tokens == null ? "–" : tok(j.tokens) : "Tokens"))
    .child(fixed(54, j ? priceOf(j) || "–" : "Cost"))
    .child(fixed(80, j ? since(now - (isLive(j) ? j.startedAt : whenOf(j))) : "When"));
  return under ? v_flex().flex_none().bg(t.chrome).border_b(1).border_color(t.border).child(row).child(under) : row;
}

export class JobsTab {
  init(cx, params, win) {
    this.win = win;
    this.feed = feed;
    this.filter = "all";
    this.input = InputState.new({ placeholder: "Search titles, models, folders, and machines…" });
    this.input.on("focus", (_e, cx) => { this.focused = true; cx?.notify?.(); });
    this.input.on("blur", (_e, cx) => { this.focused = false; cx?.notify?.(); });
    this.input.on("change", (_e, cx) => cx.notify());
    this.card = new JobCard({ close: () => win?.close?.() });
    this.show(params, cx);
    this.timer = watchJobs(cx);
  }

  typing() { return Boolean(this.focused); }

  show({ filter, open } = {}, cx) {
    if (open) {   // one job, asked for from the column: on top, unfolded
      filter = "all";
      this.first = open;
      const j = (this.feed.jobs ?? []).find((x) => jobKey(x) === open);
      if (j) this.card.open(j, cx);
    }
    if (Object.hasOwn(FILTERS, filter)) {
      this.filter = filter;
      this.machine = null;
      this.uncounted = null;
      this.input.set_value("");
    }
  }

  close() {
    this.check = null;
    this.timer?.cancel?.();
    this.input.release?.();
  }

  // Arm the question only once we know how many files the machine-wide action covers.
  countAll(cx, name, multiple, anyway) {
    const check = this.check = { anyway, reading: true };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const jobs = await allRunnerJobs(name);
        if (this.check !== check) return;
        const count = deletable(jobs, name);
        check.spec = this.clearSpec(name, count, multiple, anyway);
        if (count && phaseOf(check.spec.key)?.phase !== "armed") press(cx, check.spec);
        if (!count) {
          check.error = "This machine has no finished jobs to delete.";
          refresh(cx);
        }
      } catch (e) {
        check.error = failText(e);
      }
      check.reading = false;
      if (this.check === check) cx.notify();
    });
  }

  clearButton(t, jobs, name, multiple, anyway = false) {
    const spec = this.clearSpec(name, deletable(jobs, name), multiple, anyway);
    if (!name || jobs.filter((j) => j.src === name && j.delegate !== "claude").length < LIMIT) return actionButton(t, spec);
    const check = this.check;
    if (check?.anyway === anyway && check.spec && ["armed", "busy"].includes(phaseOf(check.spec.key)?.phase)) {
      return actionButton(t, check.spec);
    }
    return button(t, `count-${spec.key}`, check?.reading && check.anyway === anyway ? "Loading…" : spec.label,
      (_e, cx) => this.countAll(cx, name, multiple, anyway), { disabled: check?.reading, danger: true, tip: spec.tip });
  }

  clearSpec(name, count, multiple, anyway = false) {
    const suffix = multiple && name ? ` on ${labelOf(name)}` : "";
    return {
      key: `clear-${anyway ? "anyway-" : ""}${name}-${count}`,
      label: anyway ? "Delete Anyway" : `Delete Finished Jobs${suffix}`,
      danger: true, disabled: !name || !count, doing: "Deleting", title: "Delete finished jobs",
      tip: !name ? "Choose a machine first" : "Deletes every finished job on this machine with its answer and transcript, including ones your search hides. Jobs with unapplied changes stay.",
      confirm: `Delete ${plural(count, "Job")} & ${count === 1 ? "Its Answer" : "Their Answers"}?`,
      run: () => anyway ? actions.clear(name, { anyway: true }) : actions.clear(name),
      after: (result, cx) => {
        if (result.ok) refresh(cx);
        if (this.selected === name) this.uncounted = result.uncounted ? name : null;
      },
    };
  }

  /** Only where the machine's multiclaude keeps transcripts. */
  transcriptsButton(t, name) {
    if (!name || !can(source(name), "delete")) return null;
    return actionButton(t, { key: `transcripts-${name}`, label: "Delete Transcripts", doing: "Deleting", title: "Delete transcripts", danger: true,
      tip: "Deletes only the full transcripts of finished jobs. The jobs, their answers, and your usage stay.",
      confirm: "Delete All Transcripts?", run: () => actions.clearTranscripts(name) });
  }

  render(t, cx) {
    const { jobs, error } = this.feed;
    const now = Date.now();
    const machines = [...new Set((jobs ?? []).map((j) => j.src))];
    const multiple = machines.length > 1;
    const name = multiple ? (machines.includes(this.machine) ? this.machine : null) : machines[0];
    if (this.selected !== name) {
      this.selected = name;
      this.check = null;
      this.uncounted = null;
    }
    const labels = new Map(machines.map((m) => [m, labelOf(m)]));
    const lists = filterJobs(jobs ?? [], { machine: name, labels, query: this.input.value(), looked: this.card.looked(), now });
    const list = lists[this.filter], first = list.find((j) => jobKey(j) === this.first);
    // The app breaks off a drawing that takes too long, so a long list comes in pieces.
    const what = [this.filter, name, this.input.value()].join("|");
    if (this.what !== what) { this.what = what; this.shown = PIECE; }
    const rows = (first ? [first, ...list.filter((j) => j !== first)] : list).slice(0, this.shown), rest = list.length - rows.length;
    const body = page("jobs-history")
      .child(h_flex().h(32).flex_none().px(10).items_center().rounded(8).border(1).border_color(this.focused ? t.accent : t.border).bg(t.background)
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .child(h_flex().flex_none().flex_wrap().gap(5).items_center()
        .children(Object.entries(FILTERS).map(([id, label]) => chip(t, `filter-${id}`, `${label} ${lists[id].length}`, this.filter === id,
          (_e, cx) => { this.filter = id; cx.notify(); }))))
      // a machine and what can be done to it
      .child(h_flex().flex_none().flex_wrap().gap(5).items_center()
        .children((multiple ? [null, ...machines] : []).map((m) => chip(t, m ? `machine-${m}` : "all-machines", m ? labels.get(m) : "All Machines", name === m,
          (_e, cx) => { this.machine = m; this.uncounted = null; cx.notify(); })))
        .child(div().flex_1())
        .children([this.transcriptsButton(t, name)].filter(Boolean))
        .child(this.clearButton(t, jobs ?? [], name, multiple)))
      .when(name && this.uncounted === name, (el) => el.child(notice(t, "warn",
        "Counting the tokens failed. If you delete these jobs now, your usage won’t include them.", [
          this.clearButton(t, jobs, name, multiple, true),
          button(t, "jobs-keep", "Keep Jobs", (_e, cx) => { this.check = null; this.uncounted = null; cx.notify(); }),
        ])))
      .when(this.check?.error, (el) => el.child(notice(t, "bad", this.check.error,
        button(t, "count-retry", "Try Again", (_e, cx) => this.countAll(cx, name, multiple, this.check.anyway)))))
      .when(error, (el) => el.child(notice(t, "bad", error, button(t, "history-retry", "Try Again", (_e, cx) => refresh(cx)))));
    if (!jobs) return body.child(empty(t, "Loading…"));
    if (!rows.length) {
      if (error && !jobs.length) return body;
      return body.child(jobs.length ? empty(t, "No matching jobs", "Try another search or filter.")
        : empty(t, "No jobs yet", "Jobs appear here when Claude hands over work."));
    }
    return body.child(v_flex().flex_none().child(tableRow(t)).children(rows.map((j) => tableRow(t, j, now, this.card, labels.get(j.src), cx))))
      .when(rest > 0, (el) => el.child(h_flex().flex_none().justify_center().py(4)
        .child(link(t, "jobs-more-rows", rest > PIECE ? `Show ${PIECE} More of ${rest}` : `Show ${rest} More`, (_e, cx) => { this.shown += PIECE; cx.notify(); }))));
  }
}
