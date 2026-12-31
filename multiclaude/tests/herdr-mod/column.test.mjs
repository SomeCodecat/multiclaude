// node column.test.mjs — folding the right column (column.js).
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import * as path from "node:path";

const STUBS = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "test-stubs.mjs")).href;
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "herdr" || spec === "gpui-kit" || spec === "gpui-base") return { url: ${JSON.stringify(STUBS)}, shortCircuit: true };
  return next(spec, ctx);
}`));
const { setLayout, RUNS, setShared } = await import(STUBS);
const { narrow, toggleColumn, columnHidden } = await import("../../addons/herdr/mods/multiclaude/column.js");

const column = (px, extra = {}) => ({ id: "root", children: [{ id: "sidebar", size: { px: 268 } }, { id: "body", children: [{ id: "multiclaude", size: { px }, ...extra }] }] });
const press = (px) => { setLayout(column(px)); RUNS.length = 0; toggleColumn(); return RUNS.at(-1); };

assert.equal(narrow(), false, "no layout: full rows");
setLayout(column(44)); assert.equal(narrow(), true);
setLayout(column(300)); assert.equal(narrow(), false);
assert.equal(columnHidden(), false);
setLayout(column(300, { hidden: true })); assert.equal(columnHidden(), true);
assert.deepEqual(press(44), ["layout.resize", { id: "multiclaude", px: 300 }], "never folded before: the default width");
assert.deepEqual(press(412), ["layout.resize", { id: "multiclaude", px: 44 }]);
assert.deepEqual(press(44), ["layout.resize", { id: "multiclaude", px: 412 }], "back to the width it had");
setShared("mc.column.width", 90);
assert.deepEqual(press(44), ["layout.resize", { id: "multiclaude", px: 200 }], "never unfolds into a rail");
console.log("ok   folding the right column\n\nall passed");
