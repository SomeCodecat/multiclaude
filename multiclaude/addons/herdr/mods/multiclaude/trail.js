// Back and forward through the terminals you went to, like a browser's (keys.json:
// "multiclaude.back" / "multiclaude.forward"). Taken over from agents-peek, whose list the chats replace.

import { terminals, panes, run } from "herdr";

export class Trail {
  constructor() {
    this.hist = [];
    this.at = -1;
    this.going = null;   // where back / forward is taking us: arriving there isn't a new visit
  }

  /** Call on every render (focus changes re-render): a new place starts a new branch. */
  visit(address) {
    if (!address || this.hist[this.at] === address) return;
    if (this.going === address) { this.going = null; return; }
    this.going = null;
    this.hist = [...this.hist.slice(0, this.at + 1).filter((x) => x !== address), address].slice(-50);
    this.at = this.hist.length - 1;
  }

  step(dir) {
    const live = new Set(terminals().filter((t) => t.state === "live").map((t) => t.address));
    for (let i = this.at + dir; i >= 0 && i < this.hist.length; i += dir) {
      const address = this.hist[i];
      if (!live.has(address)) continue;
      this.at = i;
      this.going = address;
      const pane = panes().find((p) => p.terminal === address);
      run("pane.focus", pane ? { pane: pane.pane } : { terminal: address });
      return;
    }
  }
}
