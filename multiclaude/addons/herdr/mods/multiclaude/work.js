// Work that must outlast the view it was started from. When an overlay (the window, the menu) closes, the app
// ends everything it had started, `owner: null` or not: a button would stay on "Working…" for good. So the views
// that stay, those in the columns, do the work: one of them, the host, takes it from a queue on its own timer.

const TICK = 100, SILENT = 2000;
const W = { host: null, queue: [], loose: [] };
const alive = () => Boolean(W.host) && Date.now() - W.host.beat < SILENT;

/** For a view's init. `rank`: 0 for the view that stays longest, null for one that closes. */
export function workInit(view, cx, rank) {
  if (rank == null) return;
  cx.timer.every(TICK, (cx) => {
    const now = Date.now();
    if (W.host?.view !== view) {
      if (alive() && W.host.rank <= rank) return;
      W.host = { view, rank, beat: now, tickets: new Set() };
    }
    const host = W.host;
    host.beat = now;
    for (const { f, ticket } of W.queue.splice(0)) {
      host.tickets.add(ticket);
      cx.spawn(async (cx) => { try { await f(cx); } finally { host.tickets.delete(ticket); } });
    }
  });
}

/** For a view's close: whatever it was doing is over. */
export function workClose(view) {
  if (W.host?.view === view) { for (const t of W.host.tickets) t.gone = true; W.host = null; }
  else for (const t of W.loose.splice(0)) t.gone = true;
}

/** Runs f(cx) in a view that stays, or in the asking one when there is none. The ticket's `gone`: it was cut off. */
export function lasting(cx, f) {
  const ticket = { gone: false };
  if (alive()) W.queue.push({ f, ticket });
  else {
    W.loose.push(ticket);
    cx.spawn(async (cx) => { try { await f(cx); } finally { W.loose = W.loose.filter((t) => t !== ticket); } }, { owner: null });
  }
  return ticket;
}
/** Tests. */
export const forgetWork = () => { W.host = null; W.queue = []; W.loose = []; };
