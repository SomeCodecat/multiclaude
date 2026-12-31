// Models tab: which model gets which kind of work (3.0 routing or 2.22 difficulty bands).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { LOCAL, source, can, pluginJson, bands, modelColor } from "./lib.js";
import { mascotsInit, mascotsClose, bridgeState } from "./mascots.js";
import { statusFor, routingView } from "./status-logic.js";
import { page, section, card, notice, empty, bar, whoLine } from "./ui.js";
import { who } from "./words.js";
import { KIND_ORDER, kindLabel, MachineCache, readingRow, failedNotice } from "./tabs-data.js";

const bridgeKey = (name) => (name === LOCAL.name ? "" : name);

const CODEX_BANDS = [
  ["mech", "Small tasks"],
  ["std", "Standard work"],
  ["hard", "Hard problems"],
  ["max", "Hardest problems"],
];

const AGY_LEVELS = [
  ["gemlo", "Light scans"],
  ["gemmed", "Standard work"],
  ["gemhi", "Hard problems"],
  ["gemtop", "Top Gemini"],
  ["prohi", "Pro"],
  ["sonnet", "Heavy reasoning"],
  ["opus", "Hardest reasoning"],
];

const ULTRACODE = ["With Ultracode", "Claude Code splits every larger task across many helpers. Those are Claude models and use your Claude limit. multiclaude tells Claude to use only small helpers that pass the work on, and the rules above still decide who gets it."];

/** How the choice is made: [title, text] rows. 3.0 decides in code, 2.22 gives Claude a table to go by. */
export const CHOOSING = {
  routing: [
    ["Kind of work", "Claude names the kind of work, such as a feature, a review, or research. It doesn’t pick the model."],
    ["Who’s left out", "Providers that are full, signed out, or not installed. Models that keep failing at this kind of work pause for up to 14\u00a0days."],
    ["Who’s best", "Each model has a score for each kind of work. Claude’s ratings of past jobs move it up or down."],
    ["Whose turn", "Good providers take turns. One with more room gets more jobs, and one that’s using its limit too fast goes last."],
    ["If it’s full", "The job moves to the next provider by itself, at most twice."],
    ULTRACODE,
  ],
  bands: [
    ["Small tasks", "Go to Vibe if it’s connected and has room, otherwise to a small Codex or Antigravity model."],
    ["Code", "Goes to Codex, Antigravity, or Vibe, whichever has the most room. Hard or sensitive code never goes to Vibe."],
    ["Reviews and research", "Go to Antigravity."],
    ["Which model", "Claude judges how hard the task is. When unsure, it starts with the smaller model and moves up if the result isn’t good enough."],
    ["If it’s full", "The job isn’t started, and Claude picks another provider."],
    ULTRACODE,
  ],
};

/** Turn a routing entry's `why` text into plain phrases; unknown parts are left out. */
export function whyWords(why) {
  const s = String(why ?? "");
  if (!s) return "";
  const out = [];
  const rate = /\b(\d+)\s+of\s+100\b/i.exec(s);
  if (rate) out.push(`rated ${rate[1]} of 100`);
  const own = /\b(\d+)\s+own\s+grades?\b/i.exec(s);
  if (own) out.push(`rated by Claude ${own[1] === "1" ? "once" : `${own[1]} times`}`);
  else if (/\bown\s+grades?\b/i.test(s)) out.push("rated by Claude");
  if (/\bits\s+turn\b/i.test(s)) out.push("next in turn");
  if (/\bsaving\s+its\s+quota\b/i.test(s)) out.push("saving its limit");
  return out.join(" · ");
}

function untilWords(why, now = Date.now()) {
  const utc = /\buntil\s+(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?(?:\s*UTC)?/i.exec(why);
  if (utc) {
    const ms = Date.parse(`${utc[1]}T${utc[2] ?? "00:00"}:00Z`);
    if (Number.isFinite(ms)) {
      const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      const diff = ms - now;
      if (diff >= -86400_000 && diff <= 7 * 86400_000) return `Full until ${days[new Date(ms).getUTCDay()]}`;
      const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const d = new Date(ms);
      return `Full until ${d.getUTCDate()} ${mon[d.getUTCMonth()]}`;
    }
  }
  const resets = /\bresets\s+([^)]+)\)/i.exec(why);
  if (resets) return `Full until ${resets[1].trim()}`;
  return "Full";
}

/** Plain dim note when a model cannot be used right now, or "" when usable. */
export function modelNote(model, kinds, now = Date.now()) {
  const prov = model?.provider;
  if (!prov) return "";
  const inOrder = (kinds ?? []).some((k) => k.order?.some((o) => o.provider === prov));
  if (!inOrder) {
    const leftWhy = (kinds ?? []).flatMap((k) => k.left ?? []).find((l) => l.provider === prov)?.why ?? "";
    if (/not installed/i.test(leftWhy)) return "Not installed";
    if (/signed out/i.test(leftWhy)) return "Signed out";
    if (/\bused\b|quota|exhausted/i.test(leftWhy)) return untilWords(leftWhy, now);
    if (/failed/i.test(leftWhy)) return "Paused after failures";
  }
  if (model.current === false) return "Older version";
  return "";
}

/** Normalise either a `routingView` (from mc-status) or `scripts/routing.mjs --json` into one shape. */
export function normalizeRouting(raw, delegation = null) {
  if (!raw) return null;
  if (raw.kinds instanceof Array) {
    return { kind: "routing", asOf: raw.asOf ?? "", delegation: delegation ?? raw.delegation ?? null, kinds: raw.kinds, models: [...(raw.models?.values() ?? [])] };
  }
  const v = routingView({ v: 1, routing: raw });
  if (!v) return null;
  return { kind: "routing", asOf: v.asOf, delegation: raw.delegation ?? delegation ?? null, kinds: v.kinds, models: [...v.models.values()] };
}

export class ModelsTab {
  static machine = true;

  init(cx, params, win) {
    this.win = win;
    this.src = this.src ?? params?.src ?? win?.src ?? LOCAL.name;
    this.bridge = params?.bridge ?? null;
    this.cache = new MachineCache();
    mascotsInit(this, cx, { engine: false });
    this.sync(cx);
  }

  close() {
    mascotsClose(this);
  }

  onMachine(cx) {
    this.sync(cx);
  }

  docView() {
    const bridge = this.bridge ?? bridgeState();
    const doc = statusFor(bridge, bridgeKey(this.src));
    return routingView(doc);
  }

  sync(cx, force = false) {
    const name = this.src;
    const slot = this.cache.activate(name);
    if (!force && (this.docView() || slot.loaded)) return;
    this.load(cx, name);
  }

  load(cx, name = this.src) {
    const src = source(name);
    if (can(src, "routing")) {
      this.cache.load(name, cx, async () => normalizeRouting(await pluginJson(src, "scripts/routing.mjs", ["--json"])));
    } else {
      this.cache.load(name, cx, async () => ({ kind: "bands", version: src.plugin?.version ?? "", bands: await bands(src) }));
    }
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
    const slot = this.cache.slot(this.src);
    const docRouting = normalizeRouting(this.docView());
    const data = docRouting ?? slot.data;
    const p = page("tab-models");

    if (!data && slot.loading) return p.child(readingRow(t));
    if (!data && slot.error) return p.child(failedNotice(t, "models-retry", slot.error, (cx) => this.load(cx)));
    if (!data) return p.child(empty(t, "No routing yet", "Routing appears once multiclaude runs on this machine."));

    return p
      .when(Boolean(slot.error && data), (el) => el.child(failedNotice(t, "models-retry", slot.error, (cx) => this.load(cx))))
      .child(data.kind === "bands" ? this.renderBands(t, data) : this.renderRouting(t, data));
  }

  renderRouting(t, data) {
    const hasRatings = data.models.some((m) => m.ratings && KIND_ORDER.some((k) => typeof m.ratings[k] === "number" && Number.isFinite(m.ratings[k])));
    const kinds = data.kinds ?? [];
    return v_flex().gap(14)
      .when(data.delegation?.on === false, (el) => el.child(notice(t, "warn", "Handing over work is off here. Claude does all the work.")))
      .child(div().text_size(12.8).text_color(t.muted).whitespace_normal()
        .child("Claude names the kind of work. multiclaude picks the best model with room."))
      .when(kinds.length === 0, (el) => el.child(empty(t, "No routing rules yet", "Rules appear once multiclaude checks the models on this machine.")))
      .when(kinds.length > 0, (el) => el.child(card(t).children(kinds.map((k, idx) => this.renderKindRow(t, k, idx < kinds.length - 1)))))
      .child(this.renderChoosing(t, CHOOSING.routing))
      .when(hasRatings, (el) => el.child(this.renderAllModels(t, data.models, kinds)));
  }

  renderKindRow(t, k, border) {
    const [first, ...others] = k.order ?? [];
    const next = others.slice(0, 2);
    return h_flex().id(`mod-kind-${k.id}`).px(14).py(9).gap(14).items_center()
      .when(border, (el) => el.border_b(1).border_color(t.border))
      .child(div().id(`mod-kind-name-${k.id}`).w(200).flex_none().truncate().text_size(12.5).font_semibold().text_color(t.foreground)
        .when(Boolean(k.what), (el) => el.tooltip(k.what)).child(kindLabel(k.id)))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(first
          ? div().id(`mod-k-${k.id}-0`).tooltip(whyWords(first.why) || who(first).text).child(whoLine(t, first, { bold: true }))
          : div().text_size(12).text_color(t.dim).child("No model available"))
        .when(next.length > 0, (el) => el.child(div().id(`mod-k-${k.id}-next`).truncate().text_size(11.5).text_color(t.dim)
          .tooltip(next.map((o) => [who(o).text, whyWords(o.why)].filter(Boolean).join(": ")).join("\n"))
          .child(`If it’s full: ${next.map((o) => who(o).text).join(", then ")}`))));
  }

  renderChoosing(t, rows) {
    return section(t, "How Claude Chooses", {}, [
      card(t).children(rows.map(([name, what], i) => h_flex().id(`mod-choose-${i}`).px(14).py(8).gap(14).items_start()
        .when(i < rows.length - 1, (el) => el.border_b(1).border_color(t.border))
        .child(div().w(150).flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.muted).whitespace_normal().child(what)))),
    ]);
  }

  renderAllModels(t, models, kinds) {
    const rated = models.filter((m) => m.ratings && KIND_ORDER.some((k) => typeof m.ratings[k] === "number" && Number.isFinite(m.ratings[k])));
    return section(t, "All Models", {}, [
      card(t)
        .child(h_flex().px(12).py(8).gap(8).items_end().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
          .child(div().flex_1().min_w(0).child("Model"))
          .children(KIND_ORDER.map((k) => div().id(`mod-head-${k}`).w(68).flex_none().whitespace_normal().tooltip(kindLabel(k)).child(kindLabel(k))))
          .child(div().w(125).flex_none()))
        .children(rated.map((m, idx) => {
          const note = modelNote(m, kinds);
          const color = modelColor(m.provider, m.id, t.foreground);
          const tip = [m.good, m.watch].filter(Boolean).join(" · ");
          return h_flex().id(`mod-row-${idx}`).px(12).py(7).gap(8).items_center()
            .when(idx < rated.length - 1, (el) => el.border_b(1).border_color(t.border))
            .child(div().id(`mod-name-${idx}`).flex_1().min_w(0)
              .when(Boolean(tip), (el) => el.tooltip(tip))
              .child(whoLine(t, { provider: m.provider, model: m.id }, { bold: m.current === true })))
            .children(KIND_ORDER.map((k) => {
              const v = m.ratings?.[k];
              const ok = typeof v === "number" && Number.isFinite(v);
              const val = ok ? Math.round(v) : null;
              return div().id(`mod-bar-${idx}-${k}`).w(68).flex_none()
                .tooltip(val != null ? `${kindLabel(k)}: ${val} of 100` : `${kindLabel(k)}: not rated`)
                .when(!ok, (el) => el.opacity(0.35))
                .child(bar(t, val ?? 0, color, 56));
            }))
            .child(div().w(125).flex_none().truncate().text_size(11.5).text_color(t.dim).when(Boolean(note), (el) => el.tooltip(note)).child(note));
        })),
    ]);
  }

  renderBands(t, data) {
    const ver = data.version && data.version !== "?" ? ` (${data.version})` : "";
    const b = data.bands ?? {};
    const codexRows = b.codex?.ok
      ? CODEX_BANDS.map(([k, label]) => [k, label, b.codex[k]]).filter(([, , v]) => v?.model)
      : [];
    const agyRows = b.agy?.ok
      ? AGY_LEVELS.map(([k, label]) => [k, label, b.agy[k]]).filter(([, , id]) => typeof id === "string" && id)
      : [];
    return v_flex().gap(14)
      .child(div().text_size(12.8).text_color(t.muted).whitespace_normal()
        .child(`multiclaude${ver} on this machine sorts work by difficulty.`))
      .when(!codexRows.length && !agyRows.length, (el) =>
        el.child(empty(t, "No models found on this machine", "Open Setup to connect Codex or Antigravity.")))
      .when(codexRows.length > 0, (el) => el.child(section(t, "Codex", { of: "codex" }, [
        card(t).children(codexRows.map(([k, label, band], i) => h_flex().id(`mod-b-codex-${k}`).h(38).px(12).gap(12).items_center()
          .when(i < codexRows.length - 1, (el) => el.border_b(1).border_color(t.border))
          .child(div().w(190).flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child(label))
          .child(div().id(`mod-b-codex-m-${k}`).flex_1().min_w(0).truncate().text_size(12.5)
            .tooltip(band.model)
            .child(whoLine(t, { provider: "codex", ...band }))))),
      ])))
      .when(agyRows.length > 0, (el) => el.child(section(t, "Antigravity", { of: "agy" }, [
        card(t).children(agyRows.map(([k, label, id], i) => h_flex().id(`mod-b-agy-${k}`).h(38).px(12).gap(12).items_center()
          .when(i < agyRows.length - 1, (el) => el.border_b(1).border_color(t.border))
          .child(div().w(190).flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child(label))
          .child(div().id(`mod-b-agy-m-${k}`).flex_1().min_w(0).truncate().text_size(12.5)
            .tooltip(id)
            .child(whoLine(t, { provider: "agy", model: id }))))),
      ])))
      .child(this.renderChoosing(t, CHOOSING.bands))
      .child(div().text_size(12).text_color(t.dim).whitespace_normal()
        .child("multiclaude 3 sorts by kind of work and learns from results."));
  }
}
