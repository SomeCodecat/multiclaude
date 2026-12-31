// Setup tab: connected machines, per-machine health checks, add-ons, smoke tests and full report.

import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { LOCAL, source, labelOf, can, plugin, pluginJson } from "./lib.js";
import { allMachines, trouble, setHidden } from "./machines.js";
import { actionButton, actions, disarm, press, phaseOf, isBusy } from "./actions.js";
import { companionsFromData } from "./compat-logic.js";
import { page, section, card, empty, dot, toggle, report, MONO, withLogo } from "./ui.js";
import { failText, plural, providerName } from "./words.js";
import { MachineCache, readingRow, failedNotice } from "./tabs-data.js";

const GROUP_ORDER = [
  ["providers", "Providers"],
  ["claude", "Claude Code"],
  ["addons", "Add-ons"],
  ["herdr", "Herdr"],
];

const ROW_NAMES = { AGY: "Antigravity", herdr: "Herdr" };

const escHtml = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Selectable MONO command box for instructions the person runs in a terminal. */
function pasteBox(t, id, cmd) {
  return v_flex().rounded(6).border(1).border_color(t.border).bg(t.background).px(8).py(5)
    .font_family(MONO).text_size(11.5).text_color(t.foreground)
    .child(typeof TextView?.html === "function"
      ? TextView.html(id, escHtml(cmd)).selectable(true).scrollable(false)
      : div().id(id).whitespace_normal().child(cmd));
}

/** A 2.22 "fix:" line: the Repair button does it, or { where, note, cmd } to type in a chat or a terminal. */
export function fixOf(text) {
  const s = String(text ?? "").trim();
  const own = /^setup apply(\s+--ccstatusline)?\s*(?:\([^)]*\))?[,;]?\s*(.*)$/.exec(s);
  if (own) {
    const rest = own[2].replace(/^then\s+/, "").replace(/^or\s+.*$/, "").trim();
    if (!own[1]) return { button: true, note: rest ? `Then ${rest}` : "" };
    return { where: "Type this in a Claude Code chat on", note: rest, cmd: "/multiclaude:setup apply --ccstatusline" };
  }
  const first = /^([^:]*\bthen):\s+(.+)$/.exec(s);
  return { where: "Run this in a terminal on", note: first ? `${first[1][0].toUpperCase()}${first[1].slice(1)}:` : "", cmd: first ? first[2] : s };
}

/** Plain row name without abbreviations. */
export function setupRowName(row) {
  const n = String(row?.name ?? row?.id ?? "").trim();
  return ROW_NAMES[n] ?? n;
}

/** Turn a setup row's `why` into plain words without raw paths or script filenames. */
export function setupWhyWords(why) {
  const raw = String(why ?? "").trim();
  if (!raw) return "";
  if (/^its launcher is missing/i.test(raw)) return "Its launcher is missing";
  if (/^ccstatusline is set, but/i.test(raw)) return "ccstatusline is on, but its settings file is missing or unreadable";
  if (/^missing or not working:/i.test(raw)) return "Some plugin files are missing or broken";
  return raw
    .replace(/\s*\((?:[A-Za-z]:[\\/]|[/~])[^)]*\)/g, "")
    .replace(/(?:[A-Za-z]:[\\/]|~[\\/]|\/(?:Users|home|etc|usr|var)\/)\S+/g, "")
    .replace(/\bscripts\/([a-z0-9-]+)\.mjs\b/gi, "$1 script")
    .replace(/\b([a-z0-9-]+)\.mjs\b/gi, "$1")
    .replace(/\bhooks\/hooks\.json\b/gi, "plugin hooks")
    .replace(/settings\.json/g, "Claude Code’s settings")
    .replace(/\bagy\b/g, "Antigravity")
    .replace(/\bAGY\b/g, "Antigravity")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function fixButtonLabel(label, id) {
  const s = String(label ?? "").trim();
  if (s && s !== "(label)") return s;
  return id === "statusline" ? "Fix Status Line" : "Fix";
}

function sectionGroup(heading) {
  const h = heading.toLowerCase();
  if (/\b(codex|agy|antigravity|vibe|mistral)\b/.test(h)) return "providers";
  if (/\bherdr\b/.test(h)) return "herdr";
  if (/\bcompanion|add-on\b/.test(h)) return "addons";
  return "claude";
}

/** Parse 2.22 `setup.mjs` text into `needs-you` issues (✗ + fix:) and healthy `ok` rows. */
export function parseSetupText(text) {
  const clean = String(text ?? "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
  const lines = clean.split("\n");
  const issues = [];
  const fine = [];
  let group = "claude";
  let pending = null;
  for (const l of lines) {
    const sec = /^\s*▌\s*(.+)$/.exec(l);
    if (sec) {
      pending = null;
      group = sectionGroup(sec[1]);
      continue;
    }
    const bad = /^\s*✗\s+(.+)$/.exec(l);
    if (bad) {
      if (group === "addons") { pending = null; continue; }
      pending = { group, title: bad[1].trim(), fix: "" };
      issues.push(pending);
      continue;
    }
    const fx = /^\s*fix:\s*(.+)$/.exec(l);
    if (fx && pending) {
      pending.fix = fx[1].trim();
      pending = null;
      continue;
    }
    const good = /^\s*✓\s+(.+)$/.exec(l);
    if (good && group !== "addons") {
      pending = null;
      fine.push({ group, title: good[1].trim() });
      continue;
    }
    if (l.trim() && !/^\s*[·=]/.test(l)) pending = null;
  }
  return { issues, fine };
}

/** Parse `probe.mjs --smoke` output into per-provider rows; unparseable text is never marked ok. */
export function parseSmokeOutput(output) {
  const clean = String(output ?? "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
  const m = /^\s*health:\s*(.+)$/m.exec(clean);
  if (!m) return [];
  const parts = m[1].split(/\s+·\s+(?=[a-z0-9_-]+=)/i);
  const rows = [];
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const provider = part.slice(0, eq).trim().toLowerCase();
    const val = part.slice(eq + 1).trim();
    if (!provider || !val) continue;
    if (val === "HEALTHY") {
      rows.push({ provider, status: "ok", tone: "good", text: "Answered", raw: part });
    } else if (/^DEGRADED\b/i.test(val)) {
      const detail = val.replace(/^DEGRADED\s*[—–-]?\s*/i, "").replace(/\s*[—–-]\s*route around it this session$/i, "").trim();
      rows.push({ provider, status: "bad", tone: "bad", text: detail ? `No answer (${detail})` : "No answer", raw: part });
    } else if (/^QUOTA EXHAUSTED\b/i.test(val)) {
      rows.push({ provider, status: "quota", tone: "warn", text: "Not checked: limit is full", raw: part });
    } else if (val === "skipped") {
      rows.push({ provider, status: "skipped", tone: "quiet", text: "Skipped: not ready", raw: part });
    } else {
      rows.push({ provider, status: "unknown", tone: "bad", text: "Couldn’t check", raw: part });
    }
  }
  return rows;
}

/** Run `setup.mjs apply` on a 2.22 machine and treat partial-exit with applied settings as success. */
export async function applySetup222(srcName) {
  const r = await plugin(source(srcName), "scripts/setup.mjs", ["apply"], { timeout: 180000 });
  const applied = /settings\.json updated|already has everything selected|wrote\s|added\s/i.test(r.stdout ?? "");
  if (r.code === 0 || (applied && !/cannot parse/i.test(r.stdout ?? ""))) {
    return { ok: true, text: `multiclaude updated Claude Code’s settings on ${labelOf(srcName)}`, title: "Settings updated" };
  }
  return { ok: false, text: failText(r) };
}

/** Run `probe.mjs --smoke` and check its parsed lines so unparseable output never passes. */
export async function runSmokeCheck(srcName, store) {
  const r = await actions.smoke(srcName);
  const rows = parseSmokeOutput(r.output ?? "");
  if (store) store.set(srcName, { rows, raw: r.output ?? "" });
  if (!r.ok) return { ok: false, text: r.text };
  if (!rows.length) return { ok: false, text: "Couldn’t read the results. Try again." };
  const bad = rows.filter((x) => x.status === "bad" || x.status === "unknown");
  if (bad.length) return { ok: false, text: bad.map((x) => `${providerName(x.provider)}: ${x.text}`).join(" · ") };
  if (!rows.some((x) => x.status === "ok")) return { ok: false, text: "No provider is ready. Connect one above first." };
  return { ok: true, text: rows.filter((x) => x.status === "ok").map((x) => `${providerName(x.provider)}: ${x.text}`).join(" · "), title: "Check finished" };
}

export class SetupTab {
  static machine = true;

  init(cx, params, win) {
    this.win = win;
    this.src = this.src ?? params?.src ?? win?.src ?? LOCAL.name;
    this.cache = new MachineCache();
    this.smokeResults = new Map();
    this.reportOpen = new Set();
    this.reports = new Map();
    this.reportLoading = new Set();
    this.sync(cx);
  }

  onMachine(cx) {
    this.sync(cx);
  }

  sync(cx, force = false) {
    const name = this.src;
    const slot = this.cache.activate(name);
    if (!force && slot.loaded) return;
    this.load(cx, name);
  }

  load(cx, name = this.src) {
    const src = source(name);
    if (can(src, "setup-status")) {
      this.cache.load(name, cx, async () => ({
        kind: "status",
        status: await pluginJson(src, "scripts/setup.mjs", ["status", "--json"]),
      }));
    } else {
      this.cache.load(name, cx, async () => {
        const [textRes, compRaw] = await Promise.all([
          plugin(src, "scripts/setup.mjs", [], { timeout: 180000 }),
          pluginJson(src, "scripts/setup.mjs", ["companions", "--json"]).catch(() => ({ companions: [] })),
        ]);
        const text = String(textRes?.stdout ?? "");
        if (!text.trim() || (textRes.code !== 0 && !/[✓✗]|multiclaude setup/i.test(text))) {
          throw new Error(failText(textRes));
        }
        this.reports.set(name, text);
        return {
          kind: "text222",
          parsed: parseSetupText(text),
          companions: companionsFromData(compRaw).companions,
          raw: text,
        };
      });
    }
  }

  /** Something was changed on `name`: read it again now, or when it is looked at next. */
  again(cx, name) {
    this.reports.delete(name);
    if (this.src === name) this.load(cx, name);
    else this.cache.slot(name).loaded = false;
  }

  loadFullReport(cx, name = this.src) {
    if (this.reports.has(name) || this.reportLoading.has(name)) return;
    this.reportLoading.add(name);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await plugin(source(name), "scripts/setup.mjs", [], { timeout: 180000 });
        this.reports.set(name, r.stdout?.trim() || failText(r));
      } catch (e) {
        this.reports.set(name, failText(e));
      }
      this.reportLoading.delete(name);
      cx.notify();
    });
  }

  addonSpec(r) {
    const on = this.src, key = `addon-${on}-${r.id}`;
    const name = setupRowName(r);
    const removing = r.enabled;
    return {
      key,
      confirm: removing ? `Remove ${name}?` : undefined,
      title: `${removing ? "Remove" : "Add"} ${name}`,
      run: () => actions.addon(on, r.id, !removing, name),
      after: (res, cx) => { if (res?.ok !== false) this.mark(on, r.id, !removing); this.again(cx, on); },
    };
  }

  /** The switch moves at once; reading everything again takes a while. */
  mark(name, id, added) {
    const d = this.cache.slot(name).data;
    for (const c of d?.companions ?? []) if (c.name === id) c.installed = c.enabled = added;
    for (const row of d?.status?.rows ?? []) if (row.id === id) row.state = added ? "ready" : "off";
  }

  keys(e, cx) {
    if (this.typing?.()) return false;
    if (e.key === "r" && !e.modifiers?.ctrl && !e.modifiers?.alt && !e.modifiers?.meta) {
      this.reports.delete(this.src);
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
    return page("tab-setup")
      .child(this.renderMachines(t))
      .child(this.renderOnMachine(t, slot))
      .child(this.renderSmoke(t))
      .child(this.renderFullReport(t, slot));
  }

  renderMachines(t) {
    const machines = allMachines();
    return section(t, "Machines", {}, [
      card(t).children(machines.map((m, idx) => {
        const tone = m.off ? "quiet" : m.state === "ready" ? "good" : m.state === "offline" ? "warn" : "quiet";
        const stateText = m.off ? "Hidden and not checked" : m.state === "ready"
          ? (m.plugin?.version && m.plugin.version !== "?" ? `multiclaude ${m.plugin.version}` : "multiclaude")
          : m.state === "none" ? "multiclaude isn’t installed"
            : m.state === "offline" ? "Can’t reach this machine"
              : "Checking…";
        const warnText = trouble(m);
        return v_flex().id(`setup-m-${m.name}`).px(12).py(8).gap(4)
          .when(idx < machines.length - 1, (el) => el.border_b(1).border_color(t.border))
          .child(h_flex().gap(10).items_center()
            .child(dot(t, tone))
            .child(div().w(150).flex_none().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(m.label))
            .child(div().id(`setup-m-st-${m.name}`).flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
              .when(Boolean(m.why), (el) => el.tooltip(m.why)).child(stateText))
            .when(!m.local, (el) => el.child(h_flex().gap(6).items_center().flex_none()
              .child(div().text_size(11.5).text_color(t.dim).child("Show"))
              .child(toggle(t, `setup-show-${m.name}`, !m.off, (on, cx) => { setHidden(m.name, !on); cx.notify(); }, { tip: "Show this machine in the tabs" }))))
            .when(!m.off, (el) => el.child(actionButton(t, {
              key: `look-${m.name}`,
              label: "Check Again",
              doing: "Checking",
              title: `Check ${m.label}`,
              run: () => actions.lookAgain(m.name),
            }))))
          .when(Boolean(warnText), (el) => el.child(div().pl(17).text_size(11.5).text_color(t.ansi3).whitespace_normal().child(warnText)));
      })),
      div().text_size(11.5).text_color(t.dim).whitespace_normal()
        .child("Your Herdr machines. This window checks each one for multiclaude."),
    ]);
  }

  renderOnMachine(t, slot) {
    const label = labelOf(this.src);
    const title = `On ${label}`;
    if (!slot.data && slot.loading) return section(t, title, {}, [readingRow(t)]);
    if (!slot.data && slot.error) return section(t, title, {}, [failedNotice(t, "setup-retry", slot.error, (cx) => this.load(cx))]);
    if (!slot.data) return section(t, title, {}, [empty(t, "Not checked yet", "Press R to check this machine.")]);

    const body = slot.data.kind === "status"
      ? this.renderStatus30(t, label, slot.data.status)
      : this.renderStatus222(t, label, slot.data);

    return section(t, title, {}, [
      slot.error ? failedNotice(t, "setup-retry", slot.error, (cx) => this.load(cx)) : null,
      body,
    ]);
  }

  renderStatus30(t, label, status) {
    const rows = status?.rows ?? [];
    const needsCount = rows.filter((r) => r.state === "needs-you").length;
    const sum = needsCount === 0 ? "Everything is ready." : `${plural(needsCount, "item needs", "items need")} your attention.`;

    const byGroup = GROUP_ORDER.map(([gid, gtitle]) => {
      const items = rows.filter((r) => r.group === gid).slice()
        .sort((a, b) => (a.state === "needs-you" ? 0 : 1) - (b.state === "needs-you" ? 0 : 1));
      return { gid, gtitle, items, hasNeeds: items.some((r) => r.state === "needs-you") };
    }).filter((g) => g.items.length > 0)
      .sort((a, b) => Number(b.hasNeeds) - Number(a.hasNeeds));

    return v_flex().gap(10)
      .child(div().text_size(12.5).font_semibold().text_color(needsCount > 0 ? t.ansi3 : t.ansi2).child(sum))
      .children(byGroup.map((g) => section(t, g.gtitle, {}, [
        card(t).children(g.items.map((r, idx) => this.renderRow30(t, label, r, idx < g.items.length - 1))),
      ])));
  }

  renderRow30(t, label, r, border) {
    const tone = r.state === "ready" ? "good" : r.state === "needs-you" ? "warn" : "quiet";
    const name = setupRowName(r);
    const why = setupWhyWords(r.why);
    const isAddon = r.group === "addons";
    const addonData = { id: r.id, name, enabled: r.state === "ready" };
    const spec = isAddon ? this.addonSpec(addonData) : null;
    const ph = spec ? phaseOf(spec.key) : null, on = this.src;

    return v_flex().id(`setup-r-${r.id}`).px(12).py(8).gap(6)
      .when(border, (el) => el.border_b(1).border_color(t.border))
      .child(h_flex().gap(10).items_center()
        .child(dot(t, tone))
        .child(div().w(150).flex_none().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(name))
        .child(div().id(`setup-r-why-${r.id}`).flex_1().min_w(0).truncate().text_size(12).text_color(t.muted)
          .when(Boolean(r.why), (el) => el.tooltip(r.why)).child(why))
        .when(isAddon && ph?.phase === "armed", (el) =>
          el.child(div().text_size(11.5).text_color(t.ansi3).child(spec.confirm)))
        .when(isAddon, (el) => el.child(toggle(t, `setup-addon-${r.id}`, r.state === "ready", (_next, cx) => press(cx, spec), {
          onHover: disarm(spec.key), disabled: isBusy(spec.key) || (r.state !== "ready" && r.fix?.kind === "paste"),
          tip: r.state === "ready" ? `Remove ${name}` : `Add ${name}`,
        })))
        .when(!isAddon && r.state !== "ready" && r.fix?.kind === "run", (el) => el.child(actionButton(t, {
          key: `fix-${this.src}-${r.id}`,
          label: fixButtonLabel(r.fix.label, r.id),
          doing: "Fixing",
          title: `Fix ${name}`,
          run: () => actions.fix(on, r.id),
          after: (_res, cx) => this.again(cx, on),
        }))))
      .when(r.state !== "ready" && r.fix?.kind === "paste" && Boolean(r.fix?.text), (el) => el.child(v_flex().pl(17).gap(4)
        .child(div().text_size(11.5).text_color(t.muted).child(`Run this in a terminal on ${label}:`))
        .child(pasteBox(t, `setup-paste-${r.id}`, r.fix.text))));
  }

  renderStatus222(t, label, data) {
    const { issues = [], fine = [] } = data.parsed ?? {};
    const companions = data.companions ?? [];
    const sum = issues.length === 0 ? "Everything is ready." : `${plural(issues.length, "item needs", "items need")} your attention.`;
    const on = this.src, repairable = issues.some((x) => fixOf(x.fix).button);
    const repairBtn = () => actionButton(t, {
      key: `apply-${on}`,
      label: "Repair Settings",
      doing: "Repairing",
      confirm: "Change Claude Code’s Settings?",
      title: "Repair settings",
      tip: "Saves a backup, then adds missing multiclaude settings and the status line launcher to Claude Code on this machine. Your own settings stay the same.",
      run: () => applySetup222(on),
      after: (_res, cx) => this.again(cx, on),
    });

    const groups = [["providers", "Providers"], ["claude", "Claude Code"], ["herdr", "Herdr"]].map(([gid, gtitle]) => ({
      gid,
      gtitle,
      bad: issues.filter((x) => x.group === gid),
      ok: fine.filter((x) => x.group === gid),
    })).filter((g) => g.bad.length > 0 || g.ok.length > 0)
      .sort((a, b) => Number(b.bad.length > 0) - Number(a.bad.length > 0));

    return v_flex().gap(10)
      .child(h_flex().gap(10).items_center()
        .child(div().flex_1().text_size(12.5).font_semibold().text_color(issues.length > 0 ? t.ansi3 : t.ansi2).child(sum))
        .when(repairable, (el) => el.child(repairBtn())))
      .children(groups.map((g) => {
        const total = g.bad.length + g.ok.length;
        return section(t, g.gtitle, {}, [
          card(t)
            .children(g.bad.map((x, idx) => v_flex().id(`setup-222-bad-${g.gid}-${idx}`).px(12).py(8).gap(6)
              .when(idx < total - 1, (el) => el.border_b(1).border_color(t.border))
              .child(h_flex().gap(10).items_center()
                .child(dot(t, "warn"))
                .child(div().flex_1().min_w(0).whitespace_normal().text_size(12.5).text_color(t.foreground).child(setupWhyWords(x.title))))
              .when(Boolean(x.fix), (el) => {
                const f = fixOf(x.fix), say = (s) => div().text_size(11.5).text_color(t.muted).whitespace_normal().child(s);
                if (f.button) return el.child(v_flex().pl(17).child(say(["Click “Repair Settings” to fix this.", f.note].filter(Boolean).join(" "))));
                return el.child(v_flex().pl(17).gap(4).child(say(f.note.endsWith(":") ? `${f.note.slice(0, -1)} ${f.where.toLowerCase().replace("claude code", "Claude Code")} ${label}:` : `${f.where} ${label}:`))
                  .child(pasteBox(t, `setup-222-paste-${g.gid}-${idx}`, f.cmd)));
              })))
            .children(g.ok.map((x, idx) => h_flex().id(`setup-222-ok-${g.gid}-${idx}`).px(12).py(7).gap(10).items_center()
              .when(g.bad.length + idx < total - 1, (el) => el.border_b(1).border_color(t.border))
              .child(dot(t, "good"))
              .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).tooltip(x.title).child(setupWhyWords(x.title))))),
        ]);
      }))
      .when(companions.length > 0, (el) => el.child(section(t, "Add-ons", {}, [
        card(t).children(companions.map((c, idx) => {
          const spec = this.addonSpec({ id: c.name, name: c.title ?? c.name, enabled: Boolean(c.installed || c.enabled) });
          const ph = phaseOf(spec.key);
          return h_flex().id(`setup-comp-${c.name}`).px(12).py(8).gap(10).items_center()
            .when(idx < companions.length - 1, (el) => el.border_b(1).border_color(t.border))
            .child(dot(t, c.enabled ? "good" : "quiet"))
            .child(div().w(150).flex_none().truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(c.title ?? c.name))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).when(Boolean(c.what), (el2) => el2.tooltip(c.what)).child(c.what ?? ""))
            .when(ph?.phase === "armed", (el2) => el2.child(div().text_size(11.5).text_color(t.ansi3).child(spec.confirm)))
            .child(toggle(t, `setup-addon-${c.name}`, Boolean(c.installed || c.enabled), (_next, cx) => press(cx, spec), {
              onHover: disarm(spec.key), disabled: isBusy(spec.key),
              tip: c.installed ? `Remove ${c.title ?? c.name}` : `Add ${c.title ?? c.name}`,
            }));
        })),
      ])));
  }

  renderSmoke(t) {
    const res = this.smokeResults.get(this.src);
    const btn = actionButton(t, {
      key: `smoke-${this.src}`,
      label: "Check Providers",
      doing: "Checking",
      confirm: "Send 1 Task to Each?",
      title: "Check the providers",
      run: () => runSmokeCheck(this.src, this.smokeResults),
    });

    return section(t, "Provider Check", {
      right: h_flex().gap(8).items_center().child(div().text_size(11.5).text_color(t.dim).child("Sends 1 short task to each provider")).child(btn),
    }, [
      res ? card(t).children(
        res.rows.length === 0
          ? [h_flex().id("setup-smoke-unparsed").px(12).py(8).gap(10).items_center()
            .child(dot(t, "bad"))
            .child(div().text_size(12.5).text_color(t.foreground).child("Couldn’t read the results. Try again."))]
          : res.rows.map((r, idx) => h_flex().id(`setup-smoke-${r.provider}`).px(12).py(8).gap(10).items_center()
            .when(idx < res.rows.length - 1, (el) => el.border_b(1).border_color(t.border))
            .child(dot(t, r.tone))
            .child(div().w(120).flex_none().child(withLogo(r.provider, div().text_size(12.5).font_semibold().text_color(t.foreground).child(providerName(r.provider)))))
            .child(div().id(`setup-smoke-txt-${r.provider}`).flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).tooltip(r.raw).child(r.text))),
      ) : null,
    ]);
  }

  renderFullReport(t, slot) {
    const open = this.reportOpen.has(this.src);
    const text = this.reports.get(this.src) ?? (slot.data?.kind === "text222" ? slot.data.raw : null);
    const loading = this.reportLoading.has(this.src);

    return v_flex().gap(6)
      .child(h_flex().id("setup-full-toggle").py(4).gap(6).items_center().cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (open) this.reportOpen.delete(this.src);
          else {
            this.reportOpen.add(this.src);
            if (!text) this.loadFullReport(cx, this.src);
          }
          cx.notify();
        })
        .child(div().w(14).text_size(12).text_color(t.dim).child(open ? "▾" : "▸"))
        .child(div().text_size(12.5).font_semibold().text_color(t.muted).child("Full Report"))
        .child(div().text_size(11.5).text_color(t.dim).child("Technical details")))
      .when(open, (el) => el.child(card(t).p(12)
        .child(loading && !text ? readingRow(t) : report(t, text ?? "", `setup-rep-${this.src}`))));
  }
}
