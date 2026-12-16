import test from "node:test";
import assert from "node:assert/strict";
import { decideScale, FALLBACK_FREE_PX, requestedScale, rowHeight, ROW_GAP_PX } from "../src/ui/space.ts";
import { RING_SIZE } from "../src/ui/sizes.ts";

test("row height: 26 px at 1×, 52 px at 2× (plus the gap)", () => {
  assert.equal(rowHeight(1), RING_SIZE + ROW_GAP_PX);
  assert.equal(rowHeight(2), RING_SIZE * 2 + ROW_GAP_PX);
  assert.equal(rowHeight(2), 54);
});

test("scale from the setting: '2' → 2, anything else → 1", () => {
  assert.equal(requestedScale("2"), 2);
  assert.equal(requestedScale(2), 2);
  assert.equal(requestedScale("1"), 1);
  assert.equal(requestedScale(undefined), 1);
  assert.equal(requestedScale(true), 1);
});

test("1× is never downgraded", () => {
  assert.deepEqual(decideScale(1, 0), { scale: 1, requested: 1, downgraded: false, free: 0 });
  assert.deepEqual(decideScale(1, null), { scale: 1, requested: 1, downgraded: false, free: null });
});

test("2× fits when the headroom is at least the row height", () => {
  const decision = decideScale(2, rowHeight(2));
  assert.equal(decision.scale, 2);
  assert.equal(decision.downgraded, false);
});

test("2× falls back to 1× with less headroom", () => {
  const decision = decideScale(2, rowHeight(2) - 1);
  assert.deepEqual(decision, { scale: 1, requested: 2, downgraded: true, free: rowHeight(2) - 1 });
  // the worst case on this machine — 40 px
  assert.equal(decideScale(2, 40).downgraded, true);
});

test("headroom unknown — assume the worst case (40 px) and downgrade 2×", () => {
  const decision = decideScale(2, null);
  assert.equal(decision.scale, 1);
  assert.equal(decision.downgraded, true);
  assert.equal(decision.free, null);
  assert.equal(FALLBACK_FREE_PX, 40);
});

import { blockHeight, decideLayout, MAX_ROWS, requestedRows } from "../src/ui/space.ts";

test("row count from the setting: an integer 1..4, anything else — 1", () => {
  assert.equal(requestedRows(3), 3);
  assert.equal(requestedRows(0), 1);
  assert.equal(requestedRows(9), MAX_ROWS);
  assert.equal(requestedRows(2.7), 2);
  assert.equal(requestedRows(undefined), 1);
  assert.equal(requestedRows("3"), 1);
});

test("block height: rows, gaps between them and to the footer", () => {
  assert.equal(blockHeight(1, 1), 28);
  assert.equal(blockHeight(2, 1), 54);
  assert.equal(blockHeight(1, 2), 2 * 26 + 2 * 2);
  assert.equal(blockHeight(2, 3), 3 * 52 + 3 * 2);
});

test("everything fits as requested — nothing is cut", () => {
  assert.deepEqual(decideLayout(2, 3, blockHeight(2, 3) + 5), {
    scale: 2,
    rows: 3,
    requestedScale: 2,
    requestedRows: 3,
    downgraded: false,
    free: blockHeight(2, 3) + 5,
  });
});

test("not enough room — first cut the rows, keep the icon size", () => {
  // 2×, 3 rows = 162 px; headroom 78 px → 2× in one row (54 px)
  const decision = decideLayout(2, 3, 78);
  assert.equal(decision.scale, 2);
  assert.equal(decision.rows, 1);
  assert.equal(decision.downgraded, true);
  // 1×, 2 rows = 56 px; headroom 60 px → as requested
  assert.equal(decideLayout(1, 2, 60).downgraded, false);
  // 1×, 3 rows = 84 px; headroom 60 px → 2 rows (56 px)
  assert.deepEqual([decideLayout(1, 3, 60).rows, decideLayout(1, 3, 60).scale], [2, 1]);
});

test("even one 2× row does not fit — fall back to 1× with a note", () => {
  const decision = decideLayout(2, 1, 40);
  assert.deepEqual([decision.scale, decision.rows, decision.downgraded], [1, 1, true]);
  assert.equal(decideLayout(2, 2, null).scale, 1, "headroom unknown — the worst-case 40 px");
});

test("1× in a single row is never cut", () => {
  assert.equal(decideLayout(1, 1, 0).downgraded, false);
  assert.equal(decideLayout(1, 1, null).downgraded, false);
});

import { layoutNote } from "../src/ui/space.ts";

test("the note: what exactly was cut", () => {
  assert.equal(layoutNote(decideLayout(1, 1, 100)), null);
  assert.equal(layoutNote(decideLayout(2, 1, 100)), null);
  assert.match(layoutNote(decideLayout(2, 1, 40)) ?? "", /^2× does not fit — showing 1×$/);
  assert.match(layoutNote(decideLayout(2, 3, 78)) ?? "", /showing 1 row of 3 — not enough room/);
  assert.match(layoutNote(decideLayout(1, 3, 60)) ?? "", /showing 2 rows of 3/);
  assert.match(layoutNote(decideLayout(2, 3, 40)) ?? "", /2× does not fit.*showing 1 row of 3/s);
});
