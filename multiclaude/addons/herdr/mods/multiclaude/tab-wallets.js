// The Wallets tab in the multiclaude window: shows one machine's limits, Claude accounts and
// automatic switching, other providers, missing setup, and token/cost usage across periods.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { source, labelOf, pluginJson, tok, dollars, usedTone } from "./lib.js";
import { providerName, since, failText } from "./words.js";
import { press, actionButton, isBusy, actions } from "./actions.js";
import { page, section, card, notice, empty, bar, button, chip, toggle, link, whoLine, toneColor, walletName, withLogo } from "./ui.js";
import { mascotsInit, mascotsClose } from "./mascots.js";
import {
  POLL, DOCS_WAIT, Reader, here, docsPending, docSnapFor, currentState, docUsable,
  usedUpText, emptiesText, accountNames, walletRows, missing,
  walletSummary, autoSwitchText, lastSwitchText,
} from "./wallets-data.js";

const PERIODS = [
  ["today", "Today"],
  ["7d", "7 Days"],
  ["30d", "30 Days"],
  ["all", "All Time"],
];

const NAME_W = 190;
const WIN_W = 185;
const BAR_W = 130;
const MONTH_W = WIN_W * 2 + 12;

const stateKey = (st) => `${st?.snap?.at ?? ""}:${st?.at ?? ""}:${st?.fromDoc ? 1 : 0}:${st?.error ?? ""}`;
const cachedOf = (x) => (x?.cacheRead ?? 0) + (x?.cacheWrite ?? 0) + (x?.cacheWrite1h ?? 0);
const tokenTip = (x, prefix = "") => {
  const parts = [
    prefix,
    `Input ${tok(x?.in ?? 0)}`,
    `Cached ${tok(cachedOf(x))}`,
    `Output ${tok(x?.out ?? 0)}`,
  ].filter(Boolean);
  return parts.join(" · ");
};

function usageAccountName(a, accNameMap) {
  const known = accNameMap?.get(String(a.account));
  if (known) return known;
  if (a.label === "unattributed") return "Other chats";
  if (a.label && a.label.includes("@")) return a.label.split("@")[0];
  if (a.label && a.label !== "(label)") return a.label;
  return `Account ${a.account}`;
}

function windowColumn(t, w, scoped = [], stale = false, now = Date.now(), id = "win") {
  if (!w) return div().w(WIN_W).flex_none();
  if (typeof w.pct === "number" && w.pct >= 100) {
    return v_flex().w(WIN_W).flex_none().gap(2)
      .id(id)
      .child(div().text_size(12).text_color(t.blocked).child(usedUpText(w.at, now)))
      .children(scoped.map((s, si) => scopedLine(t, s, now, `${id}-s${si}`)));
  }
  const pct = w.pct;
  const pctText = pct == null ? "–" : `${Math.round(pct)}%`;
  const barColor = stale ? t.dim : usedTone(t, pct);
  const pctColor = stale ? t.dim : pct != null && pct >= 85 ? t.blocked : t.foreground;
  const emp = pct != null ? emptiesText(w.at, now) : "";
  return v_flex().w(WIN_W).flex_none().gap(2)
    .id(id)
    .child(h_flex().gap(8).items_center()
      .child(bar(t, pct, barColor, BAR_W))
      .child(div().w(44).flex_none().text_right().text_size(12).font_medium().text_color(pctColor).child(pctText)))
    .when(Boolean(emp), (el) => el.child(div().text_size(11).text_color(t.dim).child(emp)))
    .children(scoped.map((s, si) => scopedLine(t, s, now, `${id}-s${si}`)));
}

function scopedLine(t, s, now, id) {
  const hot = s.inUse && typeof s.pct === "number" && s.pct >= 85;
  const emp = emptiesText(s.at, now);
  return div().text_size(11).text_color(hot ? t.ansi3 : t.dim)
    .when(Boolean(emp), (el) => el.id(id).tooltip(`${s.name}: ${emp}`))
    .child(`${s.name} ${s.pct == null ? "–" : `${Math.round(s.pct)}%`} this week`);
}

function colHeader(t) {
  return h_flex().px(14).pt(8).pb(6).gap(12).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
    .child(div().w(NAME_W).flex_none())
    .child(div().w(WIN_W).flex_none().child("5 hours"))
    .child(div().w(WIN_W).flex_none().child("Week"))
    .child(div().flex_1().min_w(0));
}

export class WalletsTab {
  static machine = true;

  init(cx, params, win) {
    this.win = win;
    this.src = params?.src ?? win?.src ?? here();
    this.reader = new Reader();
    this.bridge = null;
    this.usage = null;
    this.usageBusy = false;
    this.usageError = null;
    this.usageReq = 0;
    this.docsBy = Date.now() + DOCS_WAIT;
    mascotsInit(this, cx, { engine: false });
    this.maybePoll(cx);
    this.loadUsage(cx);
    cx.timer.every(POLL, (cx) => this.maybePoll(cx));
    cx.timer.every(1500, (cx) => {
      const k = stateKey(this.currentState(this.src));
      if (this.maybePoll(cx) || k !== this.drawnAt) cx.notify();
    });
  }

  show(params, cx) {
    if (params?.src && params.src !== this.src) {
      this.src = params.src;
      this.onMachine(cx);
    }
  }

  onMachine(cx) {
    this.usage = null;
    this.usageError = null;
    this.maybePoll(cx);
    this.loadUsage(cx);
    cx?.notify?.();
  }

  close() { mascotsClose(this); }

  hints() { return [["r", "refresh"], ["p", "next period"]]; }

  keys(e, cx) {
    if (this.typing?.()) return false;
    if (e.key === "r") { press(cx, this.refreshSpec()); return true; }
    if (e.key === "p") { this.nextPeriod(cx); return true; }
    return false;
  }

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

  view() { return { period: "7d", ...(shared("mc.usageView") ?? {}) }; }

  setPeriod(period, cx) {
    if (this.view().period === period) return;
    setShared("mc.usageView", { ...this.view(), period });
    this.usage = null;
    this.usageError = null;
    this.loadUsage(cx);
    cx?.notify?.();
  }

  nextPeriod(cx) {
    const cur = this.view().period;
    const idx = PERIODS.findIndex(([id]) => id === cur);
    const next = PERIODS[(idx + 1) % PERIODS.length][0];
    this.setPeriod(next, cx);
  }

  loadUsage(cx) {
    const req = ++this.usageReq;
    const want = { src: this.src, period: this.view().period };
    this.usageBusy = true;
    this.usageError = null;
    cx?.notify?.();
    cx.spawn(async (cx) => {
      try {
        const read = (...more) => pluginJson(source(want.src), "scripts/tracker.mjs", [want.period, "--json", ...more], { timeout: 300000 });
        // When it can't count what is new, what it counted before is still worth showing, with the reason.
        const u = await read().catch(async (e) => {
          const before = await read("--no-scan").catch(() => null);
          if (!before?.scannedAt) throw e;
          return { ...before, stopped: failText(e) };
        });
        if (req !== this.usageReq || want.src !== this.src || want.period !== this.view().period) return;
        this.usage = { ...u, src: want.src, period: want.period };
        this.usageError = null;
      } catch (e) {
        if (req !== this.usageReq || want.src !== this.src || want.period !== this.view().period) return;
        this.usageError = failText(e);
      }
      if (req === this.usageReq && want.src === this.src && want.period === this.view().period) {
        this.usageBusy = false;
        cx.notify();
      }
    });
  }

  refreshSpec() {
    const src = this.src;
    return {
      key: `tab-refresh-${src}`,
      label: "Refresh",
      doing: "Refreshing",
      hot: "r",
      title: "Refresh limits",
      tip: `Get the latest limits and usage on ${labelOf(src)}`,
      run: () => this.reader.refresh(src, this.bridge),
      after: (_r, cx) => this.loadUsage(cx),
    };
  }

  render(t, cx) {
    if (this.reader?.maybePoll && cx?.spawn) this.maybePoll(cx);
    const now = Date.now();
    const st = this.currentState(this.src, now);
    this.drawnAt = stateKey(st);
    const rows = st ? walletRows(st, now) : [];
    const accounts = st?.acc?.accounts ?? [];
    const accNameMap = accountNames(accounts);
    const auto = st?.acc?.config?.auto;
    const absent = st ? missing(st, rows) : [];

    const claudeRow = rows.find((r) => r.kind === "claude");
    const accountRows = rows.filter((r) => r.kind === "account");
    const otherRows = rows.filter((r) => ["codex", "agy", "vibe", "pi"].includes(r.kind));

    const summary = !st ? [["", "", "Loading limits…"]]
      : st.snap ? walletSummary(rows, st, now)
      : [["", "", "Couldn’t load limits"]];
    const age = st?.snap?.at ? since(Math.max(0, now - st.snap.at)) : "";

    return page("tab-wallets")
      // 1. Summary + Refresh
      .child(v_flex().flex_none().gap(4)
        .child(h_flex().gap(12).items_center()
          .child(v_flex().flex_1().min_w(0).gap(5)
            .child(v_flex().id("wallets-summary").gap(3).children(summary.map(([tone, label, what]) => h_flex().gap(8).items_start().text_size(13)
              .when(Boolean(label), (el) => el.child(div().w(80).flex_none().font_semibold().text_color(tone ? toneColor(t, tone) : t.muted).child(label)))
              .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.foreground).child(what)))))
            .when(Boolean(age), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`Updated ${age} on ${labelOf(this.src)}`))))
          .child(actionButton(t, this.refreshSpec()))))

      .when(Boolean(st && !st.snap && st.error), (el) => el
        .child(notice(t, "bad", st.error, actionButton(t, { ...this.refreshSpec(), key: `retry-limits-${this.src}`, label: "Try Again", hot: undefined }))))

      // 2. Claude
      .when(Boolean(st?.snap), (el) => el
        .child(section(t, "Claude", {
          of: "claude",
          note: accountRows.length > 1 ? `${accountRows.length} accounts` : (accounts[0] ? accNameMap.get(String(accounts[0].slot)) : ""),
        }, [
          st.accError
            ? notice(t, "bad", failText(st.accError), actionButton(t, { ...this.refreshSpec(), key: `retry-acc-${this.src}`, label: "Try Again", hot: undefined }))
            : null,
          accountRows.length > 1
            ? card(t).child(colHeader(t)).children(accountRows.map((r, i) => this.renderAccountRow(t, r, i, now, cx)))
            : claudeRow
            ? card(t).child(colHeader(t)).child(this.renderProviderRow(t, claudeRow, "claude", now))
            : null,
          accountRows.length > 1 && auto ? this.renderAutoBlock(t, auto, st.acc?.lastSwitch, accNameMap, now, [...new Set(rows.flatMap((r) => (r.scoped ?? []).map((s) => s.name)))]) : null,
        ].filter(Boolean))))

      // 3. Other providers
      .when(Boolean(st?.snap && otherRows.length > 0), (el) => el
        .child(section(t, "Other Providers", {}, [
          card(t).child(colHeader(t)).children(otherRows.map((r, i) => this.renderProviderRow(t, r, `other-${i}`, now))),
        ])))

      // 4. Not set up here
      .when(absent.length > 0, (el) => el
        .child(section(t, "Not Set Up", {}, [
          h_flex().gap(10).items_center()
            .child(div().text_size(12.5).text_color(t.dim).child(absent.join(", ")))
            .child(link(t, "go-setup", "Set Up", (_e, cx) => this.win?.go("setup", {}, cx), "Open Setup")),
        ])))

      // 5. What was used
      .child(this.renderUsage(t, accNameMap, cx));
  }

  renderAccountRow(t, r, i, now, cx) {
    const a = r.account, on = this.src;
    const dimRow = Boolean(r.stale || r.dead || r.disabled);
    const nameColor = r.active ? t.foreground : dimRow ? t.dim : t.muted;   // the one in use stays readable, its old figures are dim
    return h_flex().id(`tab-acc-${i}`).px(14).py(10).gap(12).items_center()
      .when(i > 0, (el) => el.border_t(1).border_color(t.border))
      .when(Boolean(r.tip), (el) => el.tooltip(r.tip))
      .child(h_flex().w(NAME_W).flex_none().gap(8).items_center()
        .child(r.active
          ? div().size(7).rounded(4).flex_none().bg(t.ansi2)
          : div().size(7).rounded(4).flex_none().border(1).border_color(dimRow ? t.dim : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(nameColor)
          .when(r.active, (el) => el.font_semibold()).child(r.name)))
      .child(windowColumn(t, r.five, [], r.stale, now, `tab-acc-5h-${i}`))
      .child(windowColumn(t, r.week, r.scoped, r.stale, now, `tab-acc-wk-${i}`))
      .child(h_flex().flex_1().min_w(0).justify_end()
        .when(r.active, (el) => el.child(div().text_size(12).font_medium().text_color(t.ansi2).child("In use")))
        .when(r.usable, (el) => el.child(actionButton(t, {
          key: `tab-sw-${on}-${a.slot}`,
          label: "Use Account",
          doing: "Switching",
          confirm: "Switch Every Chat?",
          title: "Switch the account",
          tip: `Switch every chat on ${labelOf(this.src)} to ${r.name}${a.email ? ` (${a.email})` : ""}`,
          run: () => actions.switchAccount(on, a),
          after: (res, cx) => { if (res?.ok !== false) this.pollAccounts(on, cx); },
        })))
        .when(!r.active && !r.usable, (el) => el.child(div().text_size(11.5).text_color(t.dim)
          .child(r.dead ? "Signed out" : "Excluded"))));
  }

  renderAutoBlock(t, auto, lastSwitch, accNameMap, now, models = []) {
    const on = this.src, autoKey = `auto-${on}`;
    const lastText = lastSwitchText(lastSwitch, accNameMap, now);
    return v_flex().flex_none().pt(4).gap(4)
      .child(h_flex().gap(10).items_center()
        .child(toggle(t, "auto-switch-toggle", Boolean(auto.enabled), (nextOn, cx) => {
          press(cx, {
            key: autoKey,
            title: "Change automatic switching",
            toast: "always",
            run: () => actions.setAuto(on, nextOn),
            after: (res, cx) => { if (res?.ok !== false) this.pollAccounts(on, cx); },
          });
        }, { disabled: isBusy(autoKey), tip: autoSwitchText(auto, models) }))
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Switch accounts automatically")))
      .child(div().pl(44).whitespace_normal().text_size(11.8).text_color(t.dim).child(autoSwitchText(auto, models)))
      .when(Boolean(lastText), (el) => el.child(div().pl(44).whitespace_normal().text_size(11.8).text_color(t.dim).child(lastText)));
  }

  renderProviderRow(t, r, key, now) {
    const dimRow = Boolean(r.stale);
    const bothFull = r.exhausted || (typeof r.five?.pct === "number" && r.five.pct >= 100 && typeof r.week?.pct === "number" && r.week.pct >= 100);
    const hasBorder = key !== "claude" && key !== "other-0";
    return h_flex().id(`tab-row-${key}`).px(14).py(10).gap(12).items_center()
      .when(hasBorder, (el) => el.border_t(1).border_color(t.border))
      .when(Boolean(r.tip), (el) => el.tooltip(r.tip))
      .child(div().w(NAME_W).flex_none().child(walletName(t, r, { size: 12.5, logoSize: 14, color: dimRow ? t.dim : t.foreground, id: `tab-pool-${key}` })))
      .when(Boolean(r.note), (el) => el
        .child(div().w(MONTH_W).flex_none().text_size(12).text_color(t.dim).child(r.note))
        .child(div().flex_1().min_w(0)))
      .when(!r.note && r.unlimited, (el) => el
        .child(div().w(MONTH_W).flex_none().text_size(12).text_color(t.dim).child("No limit"))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child("You pay per token")))
      .when(!r.note && !r.unlimited && Boolean(r.month), (el) => this.renderMonthCols(el, t, r, now))
      .when(!r.note && !r.unlimited && !r.month && bothFull, (el) => el
        .child(div().w(MONTH_W).flex_none().text_size(12).text_color(t.blocked)
          .child(r.usedUp || usedUpText(Math.min(r.five?.at ?? Infinity, r.week?.at ?? Infinity), now)))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child(r.resetsNote ?? "")))
      .when(!r.note && !r.unlimited && !r.month && !bothFull, (el) => el
        .child(windowColumn(t, r.five, [], r.stale, now, `tab-5h-${key}`))
        .child(windowColumn(t, r.week, r.scoped ?? [], r.stale, now, `tab-wk-${key}`))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child(r.resetsNote ?? "")));
  }

  renderMonthCols(el, t, r, now) {
    const m = r.month;
    if (r.exhausted || (typeof m.pct === "number" && m.pct >= 100)) {
      return el
        .child(div().w(MONTH_W).flex_none().text_size(12).text_color(t.blocked).child(r.usedUp || usedUpText(m.at, now)))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).truncate().child(r.moneyDate ?? ""));
    }
    const barColor = r.stale ? t.dim : usedTone(t, m.pct);
    const textColor = r.stale ? t.dim : m.pct >= 85 ? t.blocked : t.foreground;
    return el
      .child(h_flex().w(MONTH_W).flex_none().gap(8).items_center()
        .child(bar(t, m.pct, barColor, 240))
        .child(div().flex_1().min_w(0).text_size(12).font_medium().text_color(textColor).child(m.label)))
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).truncate().child(r.moneyDate ?? ""));
  }

  renderUsage(t, accNameMap, cx) {
    const v = this.view();
    const u = this.usage;
    const periodNote = [
      u?.period === "all" && u.firstDay ? `Since ${u.firstDay}` : u?.from && u.period !== "today" ? `Since ${u.from}` : "",
      this.usageBusy && u ? "Counting…" : "",
    ].filter(Boolean).join(" · ");

    const chips = PERIODS.map(([id, label]) => chip(t, `period-${id}`, label, v.period === id, (_e, cx) => this.setPeriod(id, cx)));
    const body = [];

    if (u?.stopped && !this.usageError) body.push(notice(t, "warn", `Last counted ${since(Date.now() - u.scannedAt)}. ${u.stopped}`, button(t, "usage-again", "Try Again", (_e, cx) => this.loadUsage(cx))));
    if (this.usageError) {
      body.push(notice(t, "bad", this.usageError, button(t, "usage-retry", "Try Again", (_e, cx) => this.loadUsage(cx))));
    } else if (!u) {
      body.push(empty(t, "Counting tokens…", "The first count reads your whole history, so it takes longer."));
    } else if ((!u.wallets?.length && !u.models?.length) || (u.totals?.total ?? 0) === 0) {
      body.push(empty(t, "No usage in this period", "Choose a longer period."));
    } else {
      const totalAll = u.totals?.total || 0;
      const claudeAccounts = (u.accounts ?? []).filter((a) => a.wallet === "claude");
      const showAccounts = claudeAccounts.length > 1;
      const models = u.models ?? [];

      const providerCard = card(t).flex_1().min_w(0)
        .child(h_flex().px(12).py(8).gap(8).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
          .child(div().w(124).flex_none().font_semibold().text_color(t.foreground).child("By provider"))
          .child(div().w(58).flex_none().text_right().child("Tokens"))
          .child(div().flex_1().min_w(0).child("Share"))
          .child(div().w(68).flex_none().text_right().child("≈ $")))
        .children((u.wallets ?? []).flatMap((w, wi) => {
          const share = totalAll > 0 ? (w.total / totalAll) * 100 : 0;
          const rows = [
            h_flex().id(`u-prov-${w.wallet}`).px(12).py(6).gap(8).items_center()
              .when(wi > 0, (el) => el.border_t(1).border_color(t.border))
              .tooltip(tokenTip(w, providerName(w.wallet)))
              .child(div().w(124).flex_none().child(withLogo(w.wallet, div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(providerName(w.wallet)))))
              .child(div().w(58).flex_none().text_right().text_size(12).text_color(t.muted).child(tok(w.total)))
              .child(div().flex_1().min_w(0).child(bar(t, share, t.accent, 88)))
              .child(div().w(68).flex_none().text_right().text_size(12).text_color(t.foreground).child(`≈ ${dollars(w)}`)),
          ];
          if (w.wallet === "claude" && showAccounts) {
            for (const a of claudeAccounts) {
              const aShare = totalAll > 0 ? (a.total / totalAll) * 100 : 0;
              const aName = usageAccountName(a, accNameMap);
              rows.push(h_flex().id(`u-acc-${a.account}`).px(12).py(5).gap(8).items_center()
                .tooltip(tokenTip(a, aName))
                .child(div().w(124).flex_none().pl(12).truncate().text_size(11.8).text_color(t.dim).child(aName))
                .child(div().w(58).flex_none().text_right().text_size(11.5).text_color(t.dim).child(tok(a.total)))
                .child(div().flex_1().min_w(0).child(bar(t, aShare, t.muted, 88)))
                .child(div().w(68).flex_none().text_right().text_size(11.5).text_color(t.dim).child(`≈ ${dollars(a)}`)));
            }
          }
          return rows;
        }));

      const shownModels = models.slice(0, 10);
      const modelCard = card(t).flex_1().min_w(0)
        .child(h_flex().px(12).py(8).gap(8).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
          .child(div().flex_1().min_w(0).font_semibold().text_color(t.foreground).child("By model"))
          .child(div().w(58).flex_none().text_right().child("Tokens"))
          .child(div().w(68).flex_none().text_right().child("≈ $")))
        .children(shownModels.map((m, mi) => {
          return h_flex().id(`u-mod-${mi}`).px(12).py(6).gap(8).items_center()
            .when(mi > 0, (el) => el.border_t(1).border_color(t.border))
            .tooltip(tokenTip(m, m.model))
            .child(div().flex_1().min_w(0).child(whoLine(t, { delegate: m.wallet, model: m.model })))
            .child(div().w(58).flex_none().text_right().text_size(12).text_color(t.muted).child(tok(m.total)))
            .child(div().w(68).flex_none().text_right().text_size(12).text_color(t.foreground).child(`≈ ${dollars(m)}`));
        }))
        .when(models.length > 10, (el) => el.child(div().px(12).py(7).border_t(1).border_color(t.border)
          .text_size(11.5).text_color(t.dim).child(`and ${models.length - 10} more`)));

      body.push(h_flex().gap(14).items_start().child(providerCard).child(modelCard));
      body.push(div().text_size(11.5).text_color(t.dim).child("≈ $ shows what these tokens would cost at list price. It’s not a bill."));
    }

    return section(t, "Usage", { note: periodNote, right: chips }, body);
  }
}
