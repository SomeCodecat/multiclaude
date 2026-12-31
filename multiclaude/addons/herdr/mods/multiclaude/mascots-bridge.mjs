// Mascots bridge: the mod's link to multiclaude's documents in herdr-core (started by mascots.js;
// the contract is multiclaude's docs/herdr.md). Node, built-ins only. Modes:
//
//   node bridge.mjs install <dataDir>
//     Downloads mascot-studio's latest mascot-assets.zip and extracts only the art the mod
//     draws (gifs/*.gif, *.svg, NOTICE.md, manifests) into <dataDir>/assets. The art is never
//     part of the mod itself: see NOTICE.md there (Claude's character belongs to Anthropic).
//     herdr draws GIFs animated, but draws SVGs without their CSS (var() fills turn black and
//     every frame shows at once), so each <state>.svg also gets <state>.still.svg: the pose its
//     own prefers-reduced-motion rule shows, with plain colors. The mod uses those for
//     reduced motion.
//
//   node bridge.mjs motion
//     One JSON line: { reduce, source } — whether the OS asks for reduced motion (Windows:
//     SPI_GETCLIENTAREAANIMATION, what browsers map prefers-reduced-motion to; GNOME:
//     enable-animations; macOS: reduceMotion).
//
//   node bridge.mjs watch <dataDir> <token>
//     Two `hc connect` connections to this computer's core: one calls events.subscribe and from
//     then on only streams events (snapshot, then every change, connected machines included),
//     the other answers doc.get / terminal.get. Keeps every mc-activity-<terminal>,
//     mc-inbox-<terminal> and mc-status document plus the facts needed to drop stale terminal
//     ones, and writes them to <dataDir>/live/state.json on each change (the mod watches that
//     folder). One at a time: while another bridge's lock is live (an older build after a reload,
//     another copy) it exits at once ("busy") and the mod tries again later. Ends by itself:
//     after LIFETIME_MS (the mod starts the next one), when another bridge holds the lock, when
//     the app that started it is gone, or when a connection dies.

import { spawn, execFile } from "node:child_process";
import { createInterface } from "node:readline";
import { inflateRawSync } from "node:zlib";
import * as fs from "node:fs";
import * as path from "node:path";

export const ACTIVITY_PREFIX = "mc-activity-";
export const INBOX_PREFIX = "mc-inbox-";
export const STATUS_DOC = "mc-status";

const ZIP_URL = "https://github.com/Harriszed/mascot-studio/releases/latest/download/mascot-assets.zip";
const LIFETIME_MS = 9 * 60_000;      // under exec's 10-minute cap
const QUIET_MS = 45_000;             // the core sends a heartbeat every 15 s
const CALL_MS = 15_000;
const REFRESH_MS = 10_000;           // foreground has no event: re-read it for doc terminals
const HC = process.env.HC_BIN || "hc";
const HC_ARGS = (() => {
  if (!process.env.HC_ARGS) return [];
  try {
    const a = JSON.parse(process.env.HC_ARGS);
    return Array.isArray(a) ? a.map(String) : [];
  } catch {
    return [];
  }
})();

/** Classify a herdr-core document name: { kind: "activity"|"inbox"|"status", id }, or null. */
export function docKind(name) {
  if (typeof name !== "string") return null;
  if (name === STATUS_DOC) return { kind: "status", id: null };
  if (name.startsWith(ACTIVITY_PREFIX)) {
    const id = name.slice(ACTIVITY_PREFIX.length);
    return id ? { kind: "activity", id } : null;
  }
  if (name.startsWith(INBOX_PREFIX)) {
    const id = name.slice(INBOX_PREFIX.length);
    return id ? { kind: "inbox", id } : null;
  }
  return null;
}

/** Build a herdr-core document name from kind and terminal id, or null. */
export function docName(kind, id) {
  if (kind === "status") return STATUS_DOC;
  if (typeof id !== "string" || !id) return null;
  if (kind === "activity") return ACTIVITY_PREFIX + id;
  if (kind === "inbox") return INBOX_PREFIX + id;
  return null;
}

// mascots.test.mjs sets this before importing (to test stillSvg); then nothing runs.
const direct = !globalThis.__MASCOTS_BRIDGE_IMPORT__;
const [mode, dataDir, token] = direct ? process.argv.slice(2) : [];
if (direct && !dataDir && mode !== "motion") {
  console.log(JSON.stringify({ ok: false, error: "usage: bridge.mjs install|watch <dataDir> [token] | motion" }));
  process.exit(2);
}

// ---------------------------------------------------------------- install

// Only these names leave the zip, flattened, so nothing can land outside assets/.
const WANTED = /^(?:gifs\/)?([a-z0-9][a-z0-9-]*\.(?:gif|svg))$/;
const KEEP = new Map([["NOTICE.md", "NOTICE.md"], ["gifs/manifest.json", "gif-manifest.json"], ["manifest.json", "manifest.json"]]);

function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip directory");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    const flat = KEEP.get(name) ?? name.match(WANTED)?.[1];
    if (!flat || usize > 8 * 1024 * 1024) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("bad zip entry");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
    if (data) out.push([flat, data]);
  }
  return out;
}

// The still pose of an animated mascot SVG, for a renderer without CSS: the frame its
// prefers-reduced-motion rule shows (frame 0 when it names none), var(--x, fallback) → fallback.
export function stillSvg(text) {
  const media = text.indexOf("@media (prefers-reduced-motion: reduce)");
  const pick = media >= 0 ? text.slice(media, text.indexOf("</style>", media)).match(/\.cm-frame-(\d+) \{ opacity: 1/)?.[1] : null;
  const open = text.match(/<svg\b[^>]*>/)?.[0];
  const groups = [...text.matchAll(/<g class="cm-frame cm-frame-(\d+)">[\s\S]*?<\/g>/g)];
  const g = groups.find((m) => m[1] === (pick ?? "0")) ?? groups[0];
  if (!open || !g) return null;
  const title = text.match(/<title>[^<]*<\/title>/)?.[0] ?? "";
  const body = g[0].replace(/^<g class="[^"]*">/, "<g>").replace(/var\(--[\w-]+,\s*([^)]+)\)/g, "$1");
  const still = `${open.replace(/\s(?:class|data-state)="[^"]*"/g, "")}${title}${body}</svg>\n`;
  return still.includes("var(") ? null : still;
}

function motion() {
  const ask = (cmd, args) => new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err, stdout) => resolve({ err, out: String(stdout ?? "").trim() }));
  });
  const say = (o) => console.log(JSON.stringify(o));
  (async () => {
    if (process.platform === "win32") {
      const script = `Add-Type -Namespace MascotsW -Name Spi -MemberDefinition '[DllImport("user32.dll")] public static extern bool SystemParametersInfo(int a, int b, ref bool c, int d);'; $v = $true; [void][MascotsW.Spi]::SystemParametersInfo(0x1042, 0, [ref]$v, 0); if ($v) { "on" } else { "off" }`;
      const r = await ask("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]);
      if (r.err || !/^(on|off)$/.test(r.out)) return say({ reduce: false, source: "default", error: String(r.err?.message ?? r.out).slice(0, 200) });
      return say({ reduce: r.out === "off", source: "SPI_GETCLIENTAREAANIMATION" });
    }
    if (process.platform === "linux") {
      const r = await ask("gsettings", ["get", "org.gnome.desktop.interface", "enable-animations"]);
      if (r.err) return say({ reduce: false, source: "default", error: String(r.err.message).slice(0, 200) });
      return say({ reduce: r.out === "false", source: "gsettings enable-animations" });
    }
    if (process.platform === "darwin") {
      const r = await ask("defaults", ["read", "com.apple.universalaccess", "reduceMotion"]);
      return say({ reduce: !r.err && r.out === "1", source: "universalaccess reduceMotion" });
    }
    return say({ reduce: false, source: "default" });
  })().catch((e) => say({ reduce: false, source: "default", error: String(e?.message ?? e).slice(0, 200) }));
}

async function install() {
  // Follow redirects by hand to learn the release tag (…/releases/download/<tag>/…); the last
  // hop is a signed CDN link, which isn't worth keeping.
  let url = ZIP_URL;
  let release = ZIP_URL;
  let res;
  for (let hop = 0; hop < 6; hop++) {
    res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(90_000) });
    const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!next) break;
    url = new URL(next, url).href;
    if (/\/releases\/download\/[^/]+\//.test(url)) release = url;
  }
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 64 * 1024 * 1024) throw new Error("download too large");
  const files = unzip(buf);
  if (!files.some(([n]) => n === "using-tool.gif") || !files.some(([n]) => n === "using-tool.svg")) {
    throw new Error("the zip has no using-tool art: unexpected release layout");
  }
  const tag = release.match(/\/download\/([^/]+)\//)?.[1] ?? "latest";
  const tmp = path.join(dataDir, `assets.tmp-${process.pid}`);
  const dest = path.join(dataDir, "assets");
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  let stills = 0;
  for (const [name, data] of files) {
    fs.writeFileSync(path.join(tmp, name), data);
    if (!name.endsWith(".svg")) continue;
    const still = stillSvg(data.toString("utf8"));
    if (still) { fs.writeFileSync(path.join(tmp, name.replace(/\.svg$/, ".still.svg")), still); stills++; }
  }
  fs.writeFileSync(path.join(tmp, "VERSION.json"), JSON.stringify({ tag, url: release, at: Date.now(), files: files.length, stills }) + "\n");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  return { ok: true, tag, files: files.length, stills };
}

// ---------------------------------------------------------------- watch

const live = path.join(dataDir ?? ".", "live");
const lockFile = path.join(dataDir ?? ".", "bridge.lock");
const logFile = path.join(dataDir ?? ".", "bridge.log");

function log(...parts) {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 256 * 1024) fs.rmSync(logFile, { force: true });
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${process.pid} ${parts.join(" ")}\n`);
  } catch {}
}

function quit(code, why) {
  log("exit", code, why);
  console.log(JSON.stringify({ ok: code === 0, why }));
  process.exit(code);
}

// One JSON-RPC connection over `hc connect` (one message per line).
function connect(tag, onNote) {
  const child = spawn(HC, [...HC_ARGS, "connect"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = new Map();
  let next = 0;
  createInterface({ input: child.stdout }).on("line", (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.id != null && pending.has(m.id)) {
      const { resolve, timer } = pending.get(m.id);
      clearTimeout(timer);
      pending.delete(m.id);
      resolve(m);
    } else if (m.method) {
      onNote?.(m);
    }
  });
  child.stderr.on("data", (d) => log(tag, "stderr", String(d).trim().slice(0, 300)));
  child.on("error", (e) => quit(1, `${tag}: ${e.message}`));
  child.on("exit", (code) => quit(1, `${tag} connection ended (${code})`));
  return {
    child,
    call(method, params) {
      return new Promise((resolve) => {
        const id = ++next;
        const timer = setTimeout(() => { pending.delete(id); resolve({ error: { message: "timeout" } }); }, CALL_MS);
        pending.set(id, { resolve, timer });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    },
  };
}

// "dev/t1" → { on: "dev", id: "t1" }; "t1" → { on: null, id: "t1" }
function parse(address) {
  const i = address.lastIndexOf("/");
  return i < 0 ? { on: null, id: address } : { on: address.slice(0, i), id: address.slice(i + 1) };
}
const addressOf = (machine, id) => (machine ? `${machine}/${id}` : id);

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

function watch() {
  fs.mkdirSync(live, { recursive: true });
  const started = Date.now();
  const parent = process.ppid;
  try {
    const held = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    if (held.token !== token && Number.isInteger(held.pid) && held.pid !== process.pid && alive(held.pid)
        && started - (held.started ?? 0) < LIFETIME_MS + 60_000) {
      quit(0, "busy: another bridge runs");
    }
  } catch {}
  fs.writeFileSync(lockFile, JSON.stringify({ token, pid: process.pid, started }));
  log("start", token);

  const terms = new Map();       // address → { live, app, fg, refreshed }
  const docs = new Map();        // address → { value, version, got } (activity)
  const inbox = new Map();       // address → { value, version, got }
  const status = new Map();      // machine ("" for this computer) → { value, version, got }
  const fetching = new Map();    // `${machine}\0${name}` → { busy, dirty, fresh }
  const statusAsked = new Set(); // machines whose mc-status has been requested
  // Clock skew per machine ("" = this one), local − publisher, in ms. Only a doc.get answering a
  // doc event for activity or inbox says anything about it (the write just happened); a snapshot
  // read of an old document or mc-status (whose `at` is when wallets were read) must not feed it.
  // Kept across bridges through state.json.
  const skew = new Map();
  try {
    const prev = JSON.parse(fs.readFileSync(path.join(live, "state.json"), "utf8"));
    for (const [m, v] of Object.entries(prev.skew ?? {})) if (Number.isFinite(v)) skew.set(m, v);
  } catch {}
  function learnSkew(machine, sample) {
    const prev = skew.get(machine);
    // Latency only ever adds: the smallest sample is the best; drift up slowly.
    skew.set(machine, Math.round(prev == null || sample < prev ? sample : prev + Math.min(sample - prev, 2000) * 0.1));
  }
  let lastNote = Date.now();
  let written = null;
  let writeTimer = null;

  function serializeTermMap(map) {
    const out = {};
    for (const [address, d] of [...map].sort(([a], [b]) => a.localeCompare(b))) {
      const t = terms.get(address);
      const offset = skew.get(parse(address).on ?? "") ?? 0;
      out[address] = { value: d.value, version: d.version, got: d.got, offset, term: t ? { live: t.live, app: t.app, fg: t.fg } : null };
    }
    return out;
  }

  function scheduleWrite() {
    if (writeTimer) return;
    writeTimer = setTimeout(() => {
      writeTimer = null;
      const outStatus = {};
      for (const [machine, d] of [...status].sort(([a], [b]) => a.localeCompare(b))) {
        const offset = skew.get(machine) ?? 0;
        outStatus[machine] = { value: d.value, version: d.version, got: d.got, offset };
      }
      const text = JSON.stringify({
        v: 1,
        skew: Object.fromEntries(skew),
        docs: serializeTermMap(docs),
        inbox: serializeTermMap(inbox),
        status: outStatus,
      });
      if (text === written) return;
      written = text;
      const file = path.join(live, "state.json");
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, text);
        try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, text); fs.rmSync(tmp, { force: true }); }
      } catch (e) {
        log("write failed", e.message);
        written = null;
      }
    }, 60);
  }

  const req = connect("requests");

  async function fetchDoc(name, machine = null, fresh = false) {
    const info = docKind(name);
    if (!info) return;
    const on = machine || null;
    const fetchKey = `${on ?? ""}\0${name}`;
    const f = fetching.get(fetchKey) ?? { busy: false, dirty: false, fresh: false };
    fetching.set(fetchKey, f);
    f.fresh ||= fresh;
    if (f.busy) { f.dirty = true; return; }
    f.busy = true;
    try {
      do {
        f.dirty = false;
        const wasFresh = f.fresh;
        f.fresh = false;
        const r = await req.call("doc.get", on ? { name, on } : { name });
        if (r.error) { log("doc.get", on ? `${on}/${name}` : name, r.error.message ?? JSON.stringify(r.error)); continue; }
        const { value, version } = r.result ?? {};
        const map = info.kind === "activity" ? docs : info.kind === "inbox" ? inbox : status;
        const mapKey = info.kind === "status" ? (on ?? "") : addressOf(on, info.id);
        const known = map.get(mapKey);
        if (known && Number.isFinite(version) && Number.isFinite(known.version) && version < known.version) continue;
        const got = Date.now();
        // mc-status's `at` is when the wallet figures were read (may be minutes old), never skew.
        if (wasFresh && info.kind !== "status" && Number.isFinite(value?.at)) learnSkew(on ?? "", got - value.at);
        if (value == null) map.delete(mapKey);
        else map.set(mapKey, { value, version, got });
        if (info.kind !== "status" && value != null && !terms.get(mapKey)?.refreshed) refresh(mapKey);
        scheduleWrite();
      } while (f.dirty);
    } finally {
      f.busy = false;
    }
  }

  function askStatusOnce(machine) {
    const m = machine || "";
    if (statusAsked.has(m)) return null;
    statusAsked.add(m);
    return fetchDoc(STATUS_DOC, m || null);
  }

  function hasTermDoc(address) {
    return docs.has(address) || inbox.has(address);
  }

  async function refresh(address) {
    const t = terms.get(address) ?? { live: true, app: null, fg: null };
    t.refreshed = Date.now();
    terms.set(address, t);
    const r = await req.call("terminal.get", { terminal: address });
    if (r.error) {
      if (r.error.data?.kind === "not_found") { t.live = false; scheduleWrite(); }
      return;
    }
    absorb(r.result);
    scheduleWrite();
  }

  function absorb(term) {
    if (!term?.address) return;
    const t = terms.get(term.address) ?? {};
    t.live = term.state === "live";
    t.app = term.status?.app ?? null;
    t.fg = term.foreground?.name ?? null;
    terms.set(term.address, t);
  }

  function onEvent(p) {
    const type = p.type;
    if (type === "missed") quit(0, "fell behind: resubscribing");
    if (type === "doc") {
      const name = p.data?.name ?? "";
      const info = docKind(name);
      if (info?.kind === "status") {
        statusAsked.add(p.machine || "");
        fetchDoc(STATUS_DOC, p.machine || null, true);
        return;
      }
      if (p.machine) askStatusOnce(p.machine);
      if (info) fetchDoc(name, p.machine || null, true);
      return;
    }
    const machine = p.machine || (p.terminal ? parse(p.terminal).on : null);
    if (machine) askStatusOnce(machine);
    const address = p.terminal;
    if (!address) return;
    const t = terms.get(address) ?? { live: true, app: null, fg: null };
    terms.set(address, t);
    if (type === "created" || type === "restarted") {
      t.live = true;
      refresh(address);
      const { on, id } = parse(address);
      fetchDoc(ACTIVITY_PREFIX + id, on);
      fetchDoc(INBOX_PREFIX + id, on);
    } else if (type === "finished") {
      t.live = false;
    } else if (type === "removed") {
      t.live = false;
      const hadDoc = docs.delete(address);
      const hadInbox = inbox.delete(address);
      if (hadDoc || hadInbox) scheduleWrite();
      return;
    } else if (type === "status") {
      if ("status" in (p.data ?? {})) t.app = p.data.status?.app ?? null;
      if (hasTermDoc(address)) refresh(address);
    } else if (type === "lost" || type === "turn") {
      if (hasTermDoc(address)) refresh(address);
    } else {
      return;
    }
    if (hasTermDoc(address)) scheduleWrite();
  }

  const events = connect("events", (m) => {
    lastNote = Date.now();
    if (m.method === "event" && m.params) onEvent(m.params);
  });

  (async () => {
    const s = await events.call("events.subscribe", {});
    if (s.error) quit(1, `subscribe failed: ${s.error.message}`);
    lastNote = Date.now();
    const machines = new Set([""]);
    for (const term of s.result.terminals ?? []) {
      absorb(term);
      if (term?.address) machines.add(parse(term.address).on ?? "");
    }
    log("subscribed", (s.result.terminals ?? []).length, "terminals");
    // The snapshot names terminals, not documents: ask for each live terminal's activity and
    // inbox docs, and for mc-status on this computer plus every machine seen in addresses.
    const fetches = [];
    for (const [address, t] of terms) {
      if (!t.live) continue;
      const { on, id } = parse(address);
      fetches.push(fetchDoc(ACTIVITY_PREFIX + id, on));
      fetches.push(fetchDoc(INBOX_PREFIX + id, on));
    }
    for (const m of machines) {
      const p = askStatusOnce(m);
      if (p) fetches.push(p);
    }
    await Promise.all(fetches);
    scheduleWrite();
  })();

  setInterval(() => {
    const now = Date.now();
    if (now - started > LIFETIME_MS) quit(0, "lifetime");
    if (now - lastNote > QUIET_MS) quit(1, "events went quiet");
    try {
      if (JSON.parse(fs.readFileSync(lockFile, "utf8")).token !== token) quit(0, "a newer bridge took over");
    } catch {}
    if (process.ppid !== parent) quit(0, "parent gone");
    try { process.kill(parent, 0); } catch (e) { if (e.code === "ESRCH") quit(0, "parent gone"); }
    for (const address of new Set([...docs.keys(), ...inbox.keys()])) {
      const t = terms.get(address);
      if (!t?.refreshed || now - t.refreshed > REFRESH_MS) refresh(address);
    }
  }, 5000);
}

if (!direct) {
  // imported: nothing to run
} else if (mode === "install") {
  install().then(
    (r) => console.log(JSON.stringify(r)),
    (e) => { console.log(JSON.stringify({ ok: false, error: String(e?.message ?? e) })); process.exit(1); },
  );
} else if (mode === "watch") {
  if (!token) quit(2, "watch needs a token");
  watch();
} else if (mode === "motion") {
  motion();
} else {
  console.log(JSON.stringify({ ok: false, error: `unknown mode ${mode}` }));
  process.exit(2);
}
