// Shared helpers and per-machine cache for the Models, Results and Setup tabs.

import { div } from "gpui-kit";
import { button, notice } from "./ui.js";
import { failText } from "./words.js";

export const KIND_ORDER = ["feature", "hard", "review", "research", "small", "ui"];

export const KIND_LABELS = {
  feature: "Code changes",
  hard: "Hard problems",
  review: "Reviews",
  research: "Research",
  small: "Small tasks",
  ui: "UI & design",
};

export const kindLabel = (id) => KIND_LABELS[id] ?? (id ? id[0].toUpperCase() + id.slice(1) : "");

/** Per-machine (or machine + period) cache that drops answers arriving after the view moved on. */
export class MachineCache {
  constructor() {
    this.slots = new Map();
    this.seq = 0;
    this.activeKey = null;
  }

  slot(key) {
    let s = this.slots.get(key);
    if (!s) {
      s = { data: null, error: null, loading: false, loaded: false };
      this.slots.set(key, s);
    }
    return s;
  }

  activate(key) {
    if (this.activeKey !== key) {
      this.activeKey = key;
      this.seq++;
      for (const s of this.slots.values()) s.loading = false;
    }
    return this.slot(key);
  }

  load(key, cx, fetcher) {
    this.activeKey = key;
    const mySeq = ++this.seq;
    const s = this.slot(key);
    s.loading = true;
    s.error = null;
    cx?.notify?.();
    cx.spawn(async (cx) => {
      try {
        const data = await fetcher();
        if (mySeq !== this.seq || key !== this.activeKey) return;
        s.data = data;
        s.error = null;
        s.loaded = true;
        s.loading = false;
      } catch (e) {
        if (mySeq !== this.seq || key !== this.activeKey) return;
        s.error = failText(e);
        s.loading = false;
      }
      cx.notify();
    });
  }
}

export const readingRow = (t) => div().py(18).text_size(12.5).text_color(t.dim).child("Loading…");

export const failedNotice = (t, id, err, onRetry) =>
  notice(t, "bad", err, button(t, id, "Try Again", (_e, cx) => onRetry(cx)));
