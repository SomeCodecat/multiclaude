// Jump into a project under ~/dev (or ~/projects, ~/src, ~/code, ~/repos) on any machine Herdr is connected to: its open space if
// there is one, else a new space there.
// Type to filter, ↑/↓ to move; Enter opens a shell, Ctrl+Enter starts Claude Code,
// Shift+Enter starts it with orchestration armed (/multiclaude:orchestrate). A
// project whose CLAUDE.md says `orchestrate: off` is marked: its code stays home.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, machines, spaces, run, shared, theme, props, closeOverlay } from "herdr";

const ROOTS = "dev Dev projects Projects src code Code repos";   // under each home: the first that is there
const ORCHESTRATE = "/multiclaude:orchestrate";
const sh = (on, script) => exec("sh", ["-c", script], { on, timeout: 15000 });

function ago(sec) {
  const d = Math.floor((Date.now() / 1000 - sec) / 86400);
  return d < 1 ? "today" : d < 30 ? `${d}d` : `${Math.floor(d / 30)}mo`;
}

export default class Projects extends View {
  init(_props, cx) {
    this.filter = "";
    this.at = 0;
    this.projects = null;
    this.input = InputState.new({ placeholder: "Search projects…" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); this.at = 0; cx.notify(); });
    this.input.on("submit", (e) => this.go(this.rows()[this.at], e?.secondary ? "claude" : e?.shift ? "orchestrate" : "shell"));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.handle = cx.focus_handle();
    // name, mtime, git branch, CLAUDE.md, its orchestrate opt-out, path; all machines, newest first.
    const script = `for r in ${ROOTS}; do [ -d "$HOME/$r" ] && break; r=; done; [ -n "$r" ] && cd "$HOME/$r" || exit 0; for d in */; do d=\${d%/}
  b=$(git -C "$d" branch --show-current 2>/dev/null)
  o=$(grep -qiE '^[[:space:]]*orchestrate:[[:space:]]*off([[:space:]]|$)' "$d/CLAUDE.md" 2>/dev/null && echo off)
  printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$d" "$(stat -c %Y "$d")" "$b" "$([ -f "$d/CLAUDE.md" ] && echo c)" "$o" "$HOME/$r/$d"
done`;
    cx.spawn(async (cx) => {
      // Switched off in the multiclaude window (Setup): not asked. Not connected right now: only the mark.
      const off = shared("mc.machinesHidden") ?? [], all = machines().filter((m) => m.name && !off.includes(m.name));
      const names = all.filter((m) => m.layout === "ready").map((m) => m.name), gone = all.filter((m) => m.layout === "unavailable").map((m) => ({ name: m.name }));
      const got = await Promise.all(names.map((on) => sh(on, script).catch((e) => ({ code: 1, stderr: String(e?.message ?? e), stdout: "" }))
        .then((r) => ({ on, r }))));
      this.away = [...gone, ...got.filter((g) => g.r.code !== 0).map((g) => ({ name: g.on }))];
      this.projects = got.flatMap(({ on, r }) => r.stdout.split("\n").filter(Boolean).map((l) => {
        const [name, mtime, branch, claude, optOut, path] = l.split("\t");
        return { on, name, mtime: Number(mtime), branch, claude: claude === "c", optOut: optOut === "off", path };
      })).sort((a, b) => b.mtime - a.mtime);
      cx.notify();
    });
  }

  rows() {
    const f = this.filter.toLowerCase();
    return (this.projects ?? []).filter((p) => !f || p.name.toLowerCase().includes(f));
  }

  // A space already working there (by its live folder) is selected instead of doubled.
  openSpace(p) {
    return spaces().find((s) => s.machine === p.on && (s.folder === p.path || s.folder?.startsWith(p.path + "/")));
  }

  // how: "shell" | "claude" | "orchestrate" (Claude Code with /multiclaude:orchestrate as its first prompt).
  go(p, how) {
    if (!p || this.gone) return;
    this.gone = true;
    closeOverlay(props().overlay);
    const open = this.openSpace(p);
    if (open && how === "shell") return run("space.select", { id: open.id });
    const claude = how === "shell" ? null : how === "orchestrate" && !p.optOut ? ["claude", ORCHESTRATE] : ["claude"];
    if (open) return run("tab.new", { space: open.id, name: "claude", argv: claude });
    run("space.new", { machine: p.on, folder: p.path, ...(claude ? { argv: claude } : {}) });
  }

  render() {
    const t = theme();
    const rows = this.rows();
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    return v_flex()
      .id("projects")
      .track_focus(this.handle)
      .size_full()
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return closeOverlay(props().overlay);
        if (k === "down") this.at = (this.at + 1) % Math.max(1, rows.length);
        else if (k === "up") this.at = (this.at + rows.length - 1) % Math.max(1, rows.length);
        else if (k === "enter" && e.modifiers.control) return this.go(rows[this.at], "claude");
        else if (k === "enter" && e.modifiers.shift) return this.go(rows[this.at], "orchestrate");
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center()
        .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Projects"))
        // A machine that can't be reached is a mark, not a text: its projects are missing here.
        .when(Boolean(this.away?.length), (el) => el.child(div().id("pj-away").ml(8).size(7).rounded(4).bg(t.ansi3)
          .tooltip(`Can’t reach ${this.away.map((a) => a.name).join(", ")}. Projects there don’t show here.`)))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("Enter: shell · Ctrl+Enter: Claude · Shift+Enter: Claude that hands over work")))
      .child(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
        .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .when(this.projects === null, (el) => el.child(div().px(10).text_size(12).text_color(t.dim).child("Loading…")))
      .when(this.projects?.length === 0, (el) => el.child(div().px(10).text_size(12).text_color(t.dim).child("No projects found. This window looks in ~/dev, ~/projects, ~/src, ~/code, and ~/repos.")))
      .child(v_flex().id("pj-list").flex_1().min_h(0).overflow_y_scrollbar().children(rows.map((p, i) => {
        const open = this.openSpace(p);
        return h_flex()
          .id(`pj-${p.on}-${p.name}`)
          .mx(4)
          .px(10)
          .h(32)
          .flex_none()
          .rounded(7)
          .gap(10)
          .items_center()
          .cursor_pointer()
          .when(i === this.at, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click((e) => this.go(p, e?.modifiers?.control ? "claude" : e?.modifiers?.shift ? "orchestrate" : "shell"))
          .child(svg(`mods/workspace-chrome/${open ? "layers" : "folder"}.svg`).size(14).flex_none().text_color(open ? t.accent : t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.name))
          .when(Boolean(open), (el) => el.child(div().text_size(11).text_color(t[open.status] ?? t.accent).child(open.status === "blocked" ? "needs you" : "open")))
          .when(p.optOut, (el) => el.child(div().text_size(10.5).text_color(t.ansi3).tooltip("Handing over work is off for this project, so its code stays with Claude. Shift+Enter starts Claude only.").child("Claude only")))
          .when(p.claude && !p.optOut, (el) => el.child(div().text_size(10.5).text_color(t.ansi5).child("CLAUDE.md")))
          .when(Boolean(p.branch), (el) => el.child(div().max_w(120).truncate().text_size(11).text_color(t.dim).child(p.branch)))
          .child(div().w(54).flex_none().text_size(11).truncate().text_color(t.muted).child(p.on))
          .child(div().w(40).text_right().text_size(11).text_color(t.dim).child(ago(p.mtime)));
      })));
  }
}
