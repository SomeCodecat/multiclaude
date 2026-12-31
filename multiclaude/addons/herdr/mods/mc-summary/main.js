// Summary: the left column of a dialog whose right column is the agent's live terminal
// (agents-peek opens it from a row's hover button, props { terminal }). Catch up on an
// agent without waking it: run.mjs reads its terminal history with `hc read` and has a
// cheap model (the wallet picked below, default Claude Haiku) write a catch-up, never
// asking the agent itself. Summaries are cached on disk per agent (data/mc-summary), so
// reopening shows the last one at once; only ↻ (or having none yet) writes a new one,
// and closing the dialog mid-way doesn't lose it. "New Chat from Summary" starts a fresh
// Claude in the same space and folder with the summary as its first message.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { agents, machines, terminals, run, theme, exec, appHome, readTextFile, watchFolder, props, closeOverlay, shared, setShared, notify } from "herdr";

const HOME = appHome();
const SEP = HOME.includes("\\") ? "\\" : "/";
const DIR = [HOME, "data", "mc-summary"].join(SEP);
const RUN = [HOME, "mods", "mc-summary", "run.mjs"].join(SEP);
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const STALE_BUSY_MS = 5 * 60_000;   // run.mjs gives up well before this

const WALLETS = [
  // Aliases, so a new Haiku / Sonnet is picked up without an edit here (as the plugin's shadow.mjs does).
  { id: "claude-haiku", label: "Claude · Haiku", kind: "claude", model: "haiku" },
  { id: "claude-sonnet", label: "Claude · Sonnet", kind: "claude", model: "sonnet" },
  { id: "codex", label: "Codex · Small", kind: "codex", band: "mech" },
  { id: "agy", label: "Antigravity · Small", kind: "agy", band: "gemlo" },
];
// Codex and Antigravity write on a connected machine that has multiclaude (its views note them in
// shared "mc.machines"): the agent's own if it is one, else the first; without one they are not offered.
function wallets(address = "") {
  const found = shared("mc.machines") ?? {}, own = machineOf(address);
  const able = machines().filter((m) => m.name && m.layout !== "unavailable" && found[m.name]?.state === "ready").map((m) => m.name);
  const on = able.includes(own) ? own : able[0];
  return WALLETS.filter((w) => w.kind === "claude" || on).map((w) => (w.kind === "claude" ? w : { ...w, on }));
}
const walletOf = (id, address) => { const list = wallets(address); return list.find((w) => w.id === id) ?? list[0]; };
const writer = (w) => { const [who, size] = w.label.split(" · "); return w.kind === "claude" ? `${who} ${size}` : `a small ${who} model`; };
const STATUS = { blocked: "Waiting for you", working: "Working", idle: "Idle", done: "Idle" };
const walletId = () => walletOf(shared("mc.summary.wallet")).id;

const keyOf = (address) => String(address ?? "").replace(/[^\w.-]/g, "_");
const machineOf = (a) => (a.includes("/") ? a.slice(0, a.lastIndexOf("/")) : null);
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? "just now" : m < 60 ? `${m}\u00a0min ago` : m < 1440 ? `${Math.floor(m / 60)}\u00a0h ago` : m < 2880 ? "yesterday" : `${Math.floor(m / 1440)}\u00a0days ago`; };
const sleep = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));
// The app lets a mod read files, not change them; a program it starts may.
const disk = (what, path) => exec("node", ["-e", `require("fs").${what}(process.argv[1], { recursive: true, force: true })`, path], { timeout: 10_000 }).catch(() => {});
const readJson = async (file) => { try { const t = await readTextFile(file); return t ? JSON.parse(t) : null; } catch { return null; } };

export default class Summary extends View {
  init(_props, cx) {
    this.address = props()?.terminal ?? "";
    this.key = keyOf(this.address);
    this.entry = null;      // the cached summary (run.mjs's .json)
    this.busy = null;       // a run in progress (run.mjs's .busy), or our own "starting"
    this.loaded = false;
    cx.spawn(async (cx) => {
      await this.load();
      this.loaded = true;
      // Nothing cached and nothing running: write the first one.
      if (this.address && !this.entry && !this.busy) this.start(cx, walletId());
      cx.notify();
      for (;;) {
        try { await watchFolder(DIR); } catch { await disk("mkdirSync", DIR); await sleep(cx, 2000); }
        await this.load();
        cx.notify();
      }
    });
    // The seconds counter while one is being written (only then), and every few seconds a
    // check that the writer still runs: one that died leaves its .busy file behind.
    this.ticks = 0;
    cx.timer.every(1000, (cx) => {
      if (!this.busy) return;
      cx.notify();
      if (++this.ticks % 5 === 0 && this.busy.pid && !this.checking) this.checkAlive(cx);
    });
  }

  checkAlive(cx) {
    const b = this.busy;
    this.checking = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [RUN, "--alive", String(b.pid)], { timeout: 10_000 });
        if (r.stdout.trim() === "0" && this.busy === b) {
          await disk("rmSync", `${DIR}${SEP}${this.key}.busy`);
          this.busy = null;
          await this.load();
          if (!this.entry) this.start(cx, b.wallet ?? walletId());   // it died before writing anything: start over
        }
      } catch {}
      this.checking = false;
      cx.notify();
    });
  }

  async load() {
    if (!this.address) return;
    this.entry = await readJson(`${DIR}${SEP}${this.key}.json`);
    const b = await readJson(`${DIR}${SEP}${this.key}.busy`);
    if (b && Date.now() - (b.started ?? 0) < STALE_BUSY_MS) this.busy = b;
    else if (this.busy?.local && Date.now() - this.busy.started < 15_000 && !(this.entry && this.entry.at >= this.busy.started)) { /* run.mjs starting */ }
    else this.busy = null;
  }

  agent() { return agents().find((a) => a.address === this.address) ?? null; }
  term() { return terminals().find((t) => t.address === this.address) ?? null; }

  // run.mjs does the work and writes the cache; we only start it and watch the folder.
  start(cx, wallet) {
    if (!this.address) return;
    const w = walletOf(wallet, this.address);
    const a = this.agent();
    const where = a ? `${a.space_name} / ${a.tab_name}` : this.address;
    this.busy = { local: true, started: Date.now(), step: "Starting", wallet: w.id };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("node", [RUN, DIR, this.address, where, JSON.stringify(w), String(this.term()?.turn ?? "")], { timeout: 280_000 });
        if (r.code !== 0 && !/"ok":false/.test(r.stdout)) notify({ title: "Couldn’t write the summary", body: (r.stderr || r.stdout).trim().slice(0, 300), level: "warning", timeout: 8000 });
      } catch (e) {
        notify({ title: "Couldn’t write the summary", body: String(e?.message ?? e), level: "warning", timeout: 8000 });
      }
      await this.load();
      if (this.busy?.local) this.busy = null;
      cx.notify();
    });
  }

  newChat(text) {
    const a = this.agent();
    const t = this.term();
    if (!a) return notify({ title: "This chat is closed", level: "warning", timeout: 5000 });
    const task = [
      `I'm continuing work from another session (still open in the tab "${a.space_name} / ${a.tab_name}"). Here is a summary of where it stands.`,
      "Read it and check whatever you need in the files, then wait for my next message before changing anything.",
      "",
      text,
    ].join("\n");
    run("tab.new", { space: a.space, folder: t?.cwd ?? undefined, argv: ["claude"], task, name: `${a.tab_name} (new)` });
    closeOverlay(props().overlay);
  }

  render(cx) {
    const t = theme();
    const a = this.agent();
    const term = this.term();
    const e = this.entry;
    const b = this.busy;
    const wallet = walletId();
    const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const btn = (id, label, onClick, { primary, disabled, tip } = {}) => stop(div().id(id).flex_none().px(10).h(26).rounded(6).flex().items_center().text_size(12)
      .when(primary && !disabled, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary || disabled, (el) => el.border(1).border_color(t.border).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.45))
      .when(!disabled, (el) => el.cursor_pointer().hover((st) => st.bg(primary ? t.accent : t.hover)).on_click((ev, cx) => { cx.stop_propagation(); onClick(cx); }))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .child(label));
    const chip = (w) => stop(div().id(`w-${w.id}`).flex_none().px(8).h(22).rounded(11).flex().items_center().text_size(11)
      .border(1).border_color(w.id === wallet ? t.accent : t.border).text_color(w.id === wallet ? t.foreground : t.muted)
      .when(w.id === wallet, (el) => el.bg(t.selected)).cursor_pointer().hover((st) => st.bg(t.hover))
      .tooltip(w.kind === "claude" ? `Write summaries with ${writer(w)} on This PC, using your Claude login` : `Write summaries with ${writer(w)} on ${w.on}`)
      .on_click((ev, cx) => { cx.stop_propagation(); setShared("mc.summary.wallet", w.id); })
      .child(w.label));

    const turnNow = term?.turn ?? null;
    const movedOn = e?.ok && e.turn != null && turnNow != null && turnNow > e.turn;
    const meta = e ? [
      e.ok ? `Written ${ago(e.at)}` : `Failed ${ago(e.at)}`,
      (WALLETS.find((w) => w.id === e.wallet) ?? WALLETS[0]).label,
      e.secs ? `${e.secs}s` : null,
    ].filter(Boolean).join(" · ") : null;

    const busyLine = b ? h_flex().gap(8).items_center().text_color(t.dim)
      .child(div().w(12).flex_none().frames(SPIN, 90).child(SPIN[0]))
      .child(div().child(`${b.step}… ${Math.max(0, Math.round((Date.now() - b.started) / 1000))}s`)) : null;

    const body = v_flex().gap(10)
      .when(Boolean(busyLine), (el) => el.child(busyLine).child(div().text_size(11).text_color(t.dim)
        .child(e ? "Your last summary stays here until the new one is ready. You can close this window." : "This takes 10–30s. You can close this window.")))
      .when(Boolean(e) && !e.ok, (el) => el.child(v_flex().gap(4).child(div().text_color(t.blocked).child("Couldn’t write the summary")).child(div().text_size(12).text_color(t.muted).child(e.error ?? ""))))
      .when(Boolean(e?.ok) && movedOn && !b, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("This chat has new messages. Click Refresh to update the summary.")))
      .when(Boolean(e?.ok), (el) => el.child(TextView.markdown(`sum-${this.key}-${e.at}`, e.text).selectable(true).scrollable(false)))
      .when(!e && !b && this.loaded, (el) => el.child(div().text_color(t.dim).child("No summary yet")));

    return v_flex().size_full().bg(t.popover).text_size(13).text_color(t.foreground)
      .child(h_flex().px(16).h(52).flex_none().gap(10).items_center().border_b(1).border_color(t.border)
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(14).font_semibold().child(a ? `${a.space_name} / ${a.tab_name}` : this.address || "No chat"))
          .child(div().truncate().text_size(11).text_color(t.dim).child([machineOf(this.address) ?? "This PC", STATUS[a?.status], meta].filter(Boolean).join(" · "))))
        .child(btn("close", "✕ Close", () => closeOverlay(props().overlay), { tip: "Close this window. Esc goes to the terminal." })))
      .child(v_flex().id("sum-body").flex_1().min_h(0).px(18).py(14).overflow_y_scrollbar().child(body))
      // Narrow column (its live terminal sits beside it): wallets on one row, actions on the next.
      .child(v_flex().px(14).py(10).flex_none().gap(8).border_t(1).border_color(t.border)
        .child(h_flex().gap(6).flex_wrap().children(wallets(this.address).map(chip)))
        .child(h_flex().gap(8).items_center()
          .child(btn("regen", "Refresh", (cx) => this.start(cx, walletId()), { disabled: Boolean(b), tip: `Write a new summary with ${writer(walletOf(wallet))}` }))
          .child(btn("go", "Go to Chat", () => { closeOverlay(props().overlay); run("agent.focus", { terminal: this.address }); }, { tip: "Open the chat’s tab" }))
          .child(div().flex_1())
          .child(btn("new", "New Chat from Summary", () => this.newChat(e.text), {
            primary: true, disabled: !e?.ok || !a,
            tip: "Starts a new Claude chat in the same folder with this summary. It waits for your message.",
          }))));
  }
}
