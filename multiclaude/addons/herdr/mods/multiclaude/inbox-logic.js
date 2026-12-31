// Inbox cards from multiclaude's mc-inbox-<terminal> and mc-activity-<terminal> documents:
// pure rules, no herdr or Node imports. Contract: multiclaude's docs/herdr.md.

import { KNOWN_VERSION, SLEEP_MS, readDoc, claudeRuns, present } from "./mascots-logic.js";

export const OLD_MS = 24 * 60 * 60_000;

const VALID_STATES = new Set(["waiting", "working", "ended"]);
const ENDED_MAIN = new Set(["done", "idle", "asleep", "greeting", "typing", "error"]);   // typing: the person writes, no turn runs
const STATE_RANK = { waiting: 0, working: 1, ended: 2 };

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");
const localTime = (v, offset) => (typeof v === "number" && Number.isFinite(v) ? v + offset : null);
const oneLine = (v) => str(v).replace(/\s+/g, " ").trim();

function parseAddress(address) {
  const i = address.lastIndexOf("/");
  return i < 0 ? { machine: null, terminal: address } : { machine: address.slice(0, i) || null, terminal: address.slice(i + 1) };
}

function folderName(cwd) {
  if (typeof cwd !== "string") return "";
  const cleaned = cwd.replace(/[\\/]+$/, "");
  if (!cleaned || /^[a-zA-Z]:$/.test(cleaned)) return "";
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || "";
}

/** The inbox document, or null when deleted, malformed or a newer contract. */
export function readInbox(value) {
  if (!isObj(value)) return null;
  if (typeof value.v !== "number" || !Number.isFinite(value.v) || value.v > KNOWN_VERSION) return null;
  if (!isObj(value.turn)) return null;
  return value;
}

/**
 * Normalise an inbox `ask` object into local time (`offset` = local − publisher clock).
 * Unknown kinds become `{ kind: "other", since }` so the card still shows it waits; malformed → null.
 */
export function readAsk(ask, offset = 0) {
  if (!isObj(ask) || typeof ask.kind !== "string" || !ask.kind) return null;
  const off = Number.isFinite(offset) ? offset : 0;
  const since = localTime(ask.since, off);
  if (ask.kind === "question") {
    if (!Array.isArray(ask.questions)) return null;
    const questions = ask.questions.filter(isObj).map((q) => ({
      question: str(q.question),
      header: str(q.header),
      options: Array.isArray(q.options)
        ? q.options.filter(isObj).map((o) => ({ label: str(o.label), description: str(o.description) }))
        : [],
      multiSelect: q.multiSelect === true,
    }));
    return { kind: "question", since, questions };
  }
  if (ask.kind === "permission") {
    return { kind: "permission", since, tool: str(ask.tool), detail: str(ask.detail) };
  }
  if (ask.kind === "plan") {
    return { kind: "plan", since, plan: str(ask.plan) };
  }
  return { kind: "other", since };
}

/** One-line caption for a normalised ask. */
export function askLine(ask) {
  if (!isObj(ask)) return "";
  if (ask.kind === "question") {
    const q = oneLine(ask.questions?.[0]?.question);
    return q || "Waiting for you";
  }
  if (ask.kind === "permission") {
    const tool = oneLine(ask.tool);
    const detail = oneLine(ask.detail);
    if (tool && detail) return `${tool}: ${detail}`;
    return tool || detail || "Waiting for you";
  }
  if (ask.kind === "plan") return "Plan ready for your approval";
  return "Waiting for you";
}

function stateFromMain(main) {
  if (!main) return "ended";
  if (main.state === "waiting-for-you") return "waiting";
  return ENDED_MAIN.has(main.state) ? "ended" : "working";
}

export function compareCards(a, b) {
  const rank = STATE_RANK[a.state] - STATE_RANK[b.state];
  if (rank !== 0) return rank;
  if (a.state === "waiting") {
    // Longest waiting first (smallest timestamp first).
    const ta = a.ask?.since ?? a.startedAt ?? a.at ?? Infinity;
    const tb = b.ask?.since ?? b.startedAt ?? b.at ?? Infinity;
    if (ta !== tb) return ta - tb;
  } else if (a.state === "working") {
    // Newest start first.
    const ta = a.startedAt ?? a.at ?? -Infinity;
    const tb = b.startedAt ?? b.at ?? -Infinity;
    if (ta !== tb) return tb - ta;
  } else {
    // Most recent end first; without endedAt use `at`.
    const ta = a.endedAt ?? a.at ?? -Infinity;
    const tb = b.endedAt ?? b.at ?? -Infinity;
    if (ta !== tb) return tb - ta;
  }
  return a.address.localeCompare(b.address);
}

/**
 * One card per live Claude Code terminal in `state` (parsed state.json), combining its inbox and
 * activity documents. Terminals with only an activity document still get a card with empty texts.
 */
export function chatCards(state, now) {
  if (!isObj(state)) return [];
  const inboxMap = isObj(state.inbox) ? state.inbox : {};
  const docsMap = isObj(state.docs) ? state.docs : {};
  const addresses = new Set([...Object.keys(inboxMap), ...Object.keys(docsMap)]);
  const cards = [];

  for (const address of addresses) {
    const inboxEntry = isObj(inboxMap[address]) ? inboxMap[address] : null;
    const actEntry = isObj(docsMap[address]) ? docsMap[address] : null;
    const inboxDoc = inboxEntry && claudeRuns(inboxEntry.term) ? readInbox(inboxEntry.value) : null;
    const actDoc = actEntry && claudeRuns(actEntry.term) ? readDoc(actEntry.value) : null;
    if (!inboxDoc && !actDoc) continue;

    const { machine, terminal } = parseAddress(address);
    const inboxOff = Number.isFinite(inboxEntry?.offset) ? inboxEntry.offset : 0;
    const actOff = Number.isFinite(actEntry?.offset) ? actEntry.offset : 0;

    const mainActor = actDoc
      ? actDoc.actors.find((a) => isObj(a) && (a.id === "main" || a.kind === "main")) ?? null
      : null;
    const presented = mainActor ? present(mainActor, now, actOff) : null;
    const main = presented ? { state: presented.state, detail: str(mainActor.detail) } : null;
    const until = presented?.until ?? null;

    const usedPct = actDoc?.context?.usedPct;
    const contextPct = typeof usedPct === "number" && Number.isFinite(usedPct) ? usedPct : null;

    const inboxAt = inboxDoc ? localTime(inboxDoc.at, inboxOff) : null;
    const actAt = actDoc ? localTime(actDoc.at, actOff) : null;
    const at = inboxAt != null && actAt != null ? Math.max(inboxAt, actAt) : (inboxAt ?? actAt);

    const cwd = str(inboxDoc?.cwd);
    const project = folderName(cwd) || str(mainActor?.label) || terminal;
    const model = str(inboxDoc?.model) || str(mainActor?.model);

    let stateVal;
    let n = 0;
    let reason = "";
    let startedAt = null;
    let endedAt = null;
    let prompt = "";
    let promptFrom = "";
    let outcome = "";
    let final = "";
    let ask = null;

    if (inboxDoc) {
      const turn = inboxDoc.turn;
      ask = readAsk(inboxDoc.ask, inboxOff);
      if (ask) stateVal = "waiting";
      else stateVal = VALID_STATES.has(turn.state) ? turn.state : "ended";
      n = typeof turn.n === "number" && Number.isFinite(turn.n) && turn.n >= 0 ? turn.n : 0;
      reason = str(turn.reason);
      startedAt = localTime(turn.startedAt, inboxOff);
      endedAt = localTime(turn.endedAt, inboxOff);
      prompt = str(inboxDoc.prompt);
      promptFrom = str(inboxDoc.promptFrom);
      outcome = str(inboxDoc.outcome);
      final = str(inboxDoc.final);
    } else {
      stateVal = stateFromMain(main);
    }

    // A chat left alone falls asleep whatever it showed last: greeting, typing and error have no
    // end of their own in present(), so an old one would greet for days.
    let mainUntil = until;
    if (main && stateVal === "ended" && main.state !== "asleep" && at != null) {
      const sleepAt = at + SLEEP_MS;
      if (now >= sleepAt) { main.state = "asleep"; mainUntil = null; }
      else mainUntil = Math.min(until ?? Infinity, sleepAt);
    }

    cards.push({
      address,
      machine,
      terminal,
      session: str(inboxDoc?.session),
      cwd,
      project,
      model,
      state: stateVal,
      n,
      reason,
      startedAt,
      endedAt,
      prompt,
      promptFrom,
      outcome,
      final,
      ask,
      contextPct,
      main,
      until: mainUntil,
      at,
      fresh: n === 0 && !prompt,
    });
  }

  cards.sort(compareCards);
  return cards;
}

/** True when a card is ended and has had no activity for longer than `ms` (default 24 h). */
export function isOld(card, now, ms = OLD_MS) {
  if (!isObj(card) || card.state !== "ended") return false;
  const at = typeof card.at === "number" && Number.isFinite(card.at) ? card.at : null;
  const endedAt = typeof card.endedAt === "number" && Number.isFinite(card.endedAt) ? card.endedAt : null;
  const last = at != null && endedAt != null ? Math.max(at, endedAt) : (at ?? endedAt);
  if (last == null) return false;
  return now - last > ms;
}

/** The smallest `until` across cards (ms epoch), or null when none changes by itself. */
export function nextCardChange(cards) {
  let next = Infinity;
  for (const c of cards ?? []) if (c?.until != null && c.until < next) next = c.until;
  return next === Infinity ? null : next;
}
