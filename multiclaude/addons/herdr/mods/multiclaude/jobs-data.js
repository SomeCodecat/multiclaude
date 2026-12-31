// One scan for all the job views. A view keeps its own timer, never another view's context.
import { lasting } from "./work.js";
import { shared, setShared } from "herdr";
import { inProject, isLive, labelOf, scanAll, settingsOf, source, sources } from "./lib.js";
import { failText, needsLook, outcome, who } from "./words.js";

export const jobKey = (j) => `${j.src}:${j.id}`;
export const background = (j) => Boolean(j.shadowOf || j.background);
export const titleOf = (j) => {
  const name = j.label && j.label !== j.id ? j.label : "Untitled job";
  return j.shadowOf ? `Copy of ${name.replace(/^shadow · /, "")}` : name;
};
export const whenOf = (j) => j.endedAt ?? j.updatedAt ?? j.startedAt;
// What runs comes first, latest start on top; then what ended, by the time each row shows.
export const newest = (jobs) => [...jobs].sort((a, b) => Number(isLive(b)) - Number(isLive(a))
  || (isLive(a) ? b.startedAt - a.startedAt : whenOf(b) - whenOf(a)));
/** Marks a job that ended badly when the same chat gave the same task out again and that one runs or is done. */
export function noteRetries(jobs) {
  const tasks = new Map(), task = (j) => `${j.src}\n${j.session}\n${j.label}`;
  for (const j of jobs) if (j.session && j.label && j.label !== j.id && j.delegate !== "claude" && !background(j)) tasks.set(task(j), [...(tasks.get(task(j)) ?? []), j]);
  for (const same of tasks.values()) for (const j of same) {
    if (isLive(j) || outcome(j).state === "done") continue;
    const later = same.filter((x) => x.startedAt > j.startedAt), next = later.find((x) => outcome(x).state === "done") ?? later.find(isLive);
    if (next) j.retry = { id: next.id, delegate: next.delegate, live: isLive(next) };
  }
  return jobs;
}
export const lookedIds = () => shared("mc.looked") ?? [];

export function markLooked(jobs) {
  setShared("mc.looked", [...new Set([...jobs.map(jobKey), ...lookedIds()])].slice(0, 300));
}

/**
 * pi repeats jobs for comparison ("shadows"). `of`: the copies by the key of the job they repeat, or of the one that took
 * it over; `alone`: copies whose job isn't in the list (Claude's helpers can be hidden).
 */
export function copiesOf(jobs) {
  const at = new Map(jobs.map((j) => [jobKey(j), j])), of = new Map(), alone = new Set();
  for (const j of newest(jobs.filter((j) => j.shadowOf))) {
    let job = at.get(`${j.src}:${j.shadowOf}`) ?? at.get(`${j.src}:agent-${j.shadowOf}`);
    for (let i = 0; i < 3 && job?.movedTo; i++) job = at.get(`${j.src}:${job.movedTo}`) ?? job;
    if (!job || background(job)) alone.add(j);
    else of.set(jobKey(job), [...(of.get(jobKey(job)) ?? []), j]);
  }
  return { of, alone };
}

// The last group keeps live work outside the project in sight, even while filtering.
export function group(jobs, { ctx, here, looked = [], now = Date.now() } = {}) {
  const running = [], look = [], finished = [], waiting = [], copies = copiesOf(jobs);
  for (const j of newest(jobs)) {
    // A copy stands under its job; on its own only while it runs and there is no job to stand under.
    if (background(j) && !(copies.alone.has(j) && isLive(j))) continue;
    if (here && ctx?.folder && !inProject(j, ctx)) {
      if (isLive(j)) waiting.push(j);
    } else if (isLive(j)) running.push(j);
    else if (needsLook(j, looked, now)) look.push(j);
    else finished.push(j);
  }
  // A finished job that is still being copied stays on top, or a long list would cut it off.
  const copied = (j) => Number(copies.of.get(jobKey(j))?.some(isLive) ?? false);
  finished.sort((a, b) => copied(b) - copied(a));
  return { running, look, finished, waiting, copies: copies.of };
}

export function filterJobs(jobs, { machine, labels, query = "", looked = [], now = Date.now() } = {}) {
  const word = query.trim().toLowerCase();
  const lists = { all: [], running: [], look: [], done: [], stopped: [], background: [] };
  for (const j of newest(jobs)) {
    if (machine && j.src !== machine) continue;
    if (word && ![titleOf(j), who(j).text, j.grade?.note, j.model, j.project, j.cwd, labels?.get(j.src), j.src].join(" ").toLowerCase().includes(word)) continue;
    lists.all.push(j);
    if (background(j)) lists.background.push(j);
    else {
      if (isLive(j)) lists.running.push(j);
      else if (outcome(j).state === "done") lists.done.push(j);
      else lists.stopped.push(j);
      if (needsLook(j, looked, now)) lists.look.push(j);
    }
  }
  return lists;
}

// Codex also writes command previews, filenames and diagnostic lines to its log.
export function plainLine(line, fallback = "Working") {
  if (/^\$ /.test(line)) return "Running a command";
  if (/^± /.test(line)) return "Editing files";
  if (/^⌕ web/.test(line)) return "Browsing the web";
  if (/^↪/.test(line)) return "Trying another model";
  if (/^✗/.test(line)) return "A step failed";
  if (!line || /^[·⚖⚠]|\[dispatch |\bstatus=|\.mjs\b|(?:^|\s)(?:[A-Za-z]:)?[\\/]\S+[\\/]|\b(?:gpt|gemini|claude|mistral)-\d/i.test(line)) {
    return line?.startsWith("Running:") ? "Running a command" : fallback;
  }
  return line[0].toUpperCase() + line.slice(1);
}

export const sentence = (j) => {
  const o = outcome(j);
  return plainLine(o.say, o.state === "running" ? "Working" : o.word);
};

export const feed = { jobs: null, error: "", version: 0 };
export const LIMIT = 500;

// Cleanup covers older files too. Only a full first batch needs a longer read on demand.
export async function allRunnerJobs(name) {
  const got = await scanAll({ limit: Number.MAX_SAFE_INTEGER, tail: 0, agents: false }, [source(name)]);
  if (got.failed.length) throw new Error(failText(got.failed[0].why));
  return got.jobs;
}

let signature, nextAt = 0, pending, again = false;
const asked = new Set();

function options() {
  const { claude, tail } = settingsOf();
  const from = sources();
  const key = JSON.stringify([from.map((m) => m.name), claude, tail]);
  return { from, key, opts: { limit: LIMIT, tail: Math.max(1, tail), agents: claude } };
}

export function refresh(cx, force = true) {
  const { from, key, opts } = options();
  const now = Date.now();
  if (pending && now - pending.at < 30000) {
    if (force) again = true;
    return;
  }
  if (!force && key === signature && now < nextAt) return;
  const request = pending = { at: now };
  // Nobody's own: a view that closes meanwhile must not take the reading of all the others with it.
  let ended;
  const end = new Promise((done) => { ended = done; });
  lasting(cx, async (cx) => {
    let got;
    try { got = await scanAll(opts, from); } catch (e) { if (pending === request) pending = null; nextAt = now + 5000; signature = key; feed.error = failText(e); feed.version++; return ended(); }
    if (pending !== request) return;
    pending = null;
    const stale = key !== options().key;
    if (!stale) {
      signature = key;
      feed.jobs = noteRetries(newest([...got.jobs, ...got.agents]));
      feed.error = got.failed.map((f) => `Couldn’t load jobs on ${labelOf(f.src)}. ${plainLine(failText(f.why), "Check the connection.")}`).join(" ");
      feed.version++;
      nextAt = now + (feed.jobs.some(isLive) ? 2000 : 12000);
      ended();
    }
    if (again || stale) {
      again = false;
      refresh(cx);
    }
  });
  cx.spawn(async (cx) => { await end; try { cx.notify(); } catch {} });   // from a repeated reading there is no view
}

export function watchJobs(cx, tick) {
  let version = feed.version;
  refresh(cx, false);
  return cx.timer.every(1000, (cx) => {
    refresh(cx, false);
    tick?.(cx);
    if (version !== feed.version) {
      version = feed.version;
      cx.notify();
    }
  });
}

export function helpersChanged(cx, ids) {
  const known = new Set((feed.jobs ?? []).map((j) => j.id.replace(/^agent-/, "")));
  let fresh = false;
  for (const id of ids) {
    if (known.has(id) || asked.has(id)) continue;
    asked.add(id);
    fresh = true;
  }
  if (fresh) refresh(cx);
}
