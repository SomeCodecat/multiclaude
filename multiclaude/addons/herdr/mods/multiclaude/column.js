// The right column (layout node "multiclaude"): hidden with ctrl-shift-d, or folded to a rail
// the way the left sidebar folds. The rail goes by the width, not a flag: dragging the column's
// edge narrows it too. The layout's `min` for the node must allow RAIL.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, shared, setShared } from "herdr";

export const COLUMN = "multiclaude";
export const RAIL = 44;
export const DEFAULT_WIDTH = 300;
const NARROW = 200;       // below this the full rows no longer fit: every block draws its rail
const WIDTH_KEY = "mc.column.width";

export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

/**
 * Where the layout shows a role of this mod: `{ px, hidden }`, the width of the box around it (null
 * when it takes what is left) and whether it or a box around it is hidden; null when it is not there.
 */
export function placeOf(role, node = layout(), px = null, hidden = false, inRow = false) {
  if (!node) return null;
  // Only a child of a row has its size as a width; in a column it is a height.
  const width = inRow && node.size?.px != null ? node.size.px : px;
  const off = hidden || node.hidden === true;
  if (node.content?.mod === "multiclaude" && node.content.props?.role === role) return { px: width, hidden: off };
  for (const child of node.children ?? []) {
    const found = placeOf(role, child, width, off, node.type === "row");
    if (found) return found;
  }
  return null;
}
/** The chats have a block of their own in this layout, and it shows. */
export const chatsApart = () => placeOf("chats")?.hidden === false;

export const columnHidden = () => find(layout(), COLUMN)?.hidden === true;
export const narrow = () => (find(layout(), COLUMN)?.size?.px ?? Infinity) < NARROW;

/** To the rail, or back to the width it had. */
export function toggleColumn() {
  if (narrow()) return run("layout.resize", { id: COLUMN, px: Math.max(shared(WIDTH_KEY) ?? DEFAULT_WIDTH, NARROW) });
  const width = find(layout(), COLUMN)?.size?.px;
  if (width) setShared(WIDTH_KEY, width);
  run("layout.resize", { id: COLUMN, px: RAIL });
}

/** The header's height and the button's place are the same folded and unfolded, so it never moves. */
export const HEAD = 42;
/**
 * The one button that folds the column and opens it again: the left sidebar's own (workspace-chrome:
 * 26 px, a 15 px icon), mirrored. Put it last in a row from columnHead().
 */
export function foldButton(t) {
  return div().id("mc-column-fold").size(26).flex_none().rounded(6).flex().items_center().justify_center()
    .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(narrow() ? "Expand column" : "Collapse column")
    .on_click((_e, cx) => { cx.stop_propagation(); toggleColumn(); })
    .child(svg("mods/workspace-chrome/panel-right.svg").size(15));
}
/** The column's top row: what stands left of the button (nothing when folded), then the button. */
export const columnHead = (t, children = []) => h_flex().h(HEAD).w_full().flex_none().pr(8).items_center().justify_end().children(children).child(foldButton(t));
