// multiclaude in Herdr. One mod, a few views; a copy draws the view its props name (`role`):
//   chats      the list of Claude Code chats (left column)
//   delegates  what other models are working on (right column)
//   wallets    how full every limit is (right column)
//   window     the one window with a tab per subject (nav.js opens it)
//   watch      the bar above a job's live view (watch.js opens it)
// Opened bare (ctrl-shift-m) it is the menu.

import { View } from "gpui-kit";
import { props } from "herdr";
import { probeMachine } from "./lib.js";
import { machinesInit, machinesClose } from "./machines.js";
import { workInit, workClose } from "./work.js";
import { Chats } from "./chats.js";
import { Delegates } from "./delegates.js";
import { WalletsPanel } from "./wallets.js";
import { Window } from "./window.js";
import { Menu } from "./menu.js";
import { WatchBar } from "./watch.js";

const STAYS = { chats: 0, delegates: 1, wallets: 1 };   // the views in the columns, the longest-lived first
const ROLES = { chats: Chats, delegates: Delegates, wallets: WalletsPanel, window: Window, menu: Menu, watch: WatchBar };

export default class Multiclaude extends View {
  init(_props, cx) {
    const p = props() ?? {};
    machinesInit(this, cx, probeMachine);
    workInit(this, cx, STAYS[p.role] ?? null);
    this.view = new (ROLES[p.role] ?? Menu)();
    this.view.init(cx, p);
  }

  render(cx) {
    return this.view.render(cx);
  }

  async close(cx) {
    machinesClose(this);
    workClose(this);
    await this.view.close?.(cx);
  }
}
