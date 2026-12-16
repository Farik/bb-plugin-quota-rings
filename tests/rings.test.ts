import test from "node:test";
import assert from "node:assert/strict";
import { ringFor, selectRings, splitColors, type RingOptions } from "../src/rings.ts";
import { windowLengthMs, DAY_MS, HOUR_MS } from "../src/windows.ts";
import type { QuotaWindow, WindowKind } from "../src/model.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const PLAIN: RingOptions = { redRatio: 1.25, segmentSplit: false, workdaysPerWeek: 5, workdaysPerMonth: 22 };
const SPLIT: RingOptions = { redRatio: 1.25, segmentSplit: true, workdaysPerWeek: 5, workdaysPerMonth: 22 };

function win(kind: WindowKind, usedPercent: number, resetsInMs: number | null): QuotaWindow {
  return {
    id: `${kind}:${usedPercent}`,
    kind,
    label: kind,
    usedPercent,
    resetsAt: resetsInMs === null ? null : new Date(NOW + resetsInMs).toISOString(),
    lengthMs: windowLengthMs(kind),
    pool: null,
  };
}

/** A window with `elapsed` (0..1) of its time passed. */
function at(kind: WindowKind, usedPercent: number, elapsed: number): QuotaWindow {
  const len = windowLengthMs(kind) ?? 30 * DAY_MS;
  return win(kind, usedPercent, len * (1 - elapsed));
}

test("the 5 h ring — a solid arc, fill by usage, no segments", () => {
  const ring = ringFor(at("five-hour", 40, 0.5), NOW, PLAIN);
  assert.equal(ring.segments, 1);
  assert.equal(ring.fill, 0.4);
  assert.deepEqual(ring.fills, [0.4]);
  assert.equal(ring.currentSegment, null);
  assert.equal(ring.state, "calm");
});

test("the week ring — 5 segments, fractional fill, current segment", () => {
  const ring = ringFor(at("weekly", 47, 0.5), NOW, PLAIN);
  assert.equal(ring.segments, 5);
  assert.deepEqual(ring.fills.map((f) => Math.round(f * 100) / 100), [1, 1, 0.35, 0, 0]);
  assert.equal(ring.currentSegment, 2);
  assert.deepEqual(ring.segmentStates, Array(5).fill(ring.state));
  assert.equal(ring.split, false);
});

test("the month ring — 22 segments by default", () => {
  const ring = ringFor(at("monthly", 37, 0.5), NOW, PLAIN);
  assert.equal(ring.segments, 22);
  assert.equal(ring.currentSegment, 11);
  assert.equal(ring.fills.filter((f) => f === 1).length, 8);
});

test("configured workday counts change only segment geometry and position-based coloring", () => {
  const options = { ...PLAIN, workdaysPerWeek: 3, workdaysPerMonth: 10 };
  const weekWindow = at("weekly", 47, 0.5);
  const week = ringFor(weekWindow, NOW, options);
  assert.equal(week.segments, 3);
  assert.equal(week.currentSegment, 1);
  assert.deepEqual(week.fills.map((f) => Math.round(f * 100) / 100), [1, 0.41, 0]);
  assert.equal(week.ratio, ringFor(weekWindow, NOW, PLAIN).ratio, "the pace formula does not depend on segment count");

  const month = ringFor(at("monthly", 37, 0.5), NOW, options);
  assert.equal(month.segments, 10);
  assert.equal(month.currentSegment, 5);
  assert.equal(month.fills.filter((f) => f === 1).length, 3);
  assert.equal(ringFor(at("five-hour", 40, 0.5), NOW, options).segments, 1, "the 5 h ring stays solid");
  assert.equal(ringFor(at("weekly", 40, 0.5), NOW, { ...PLAIN, workdaysPerWeek: 1 }).currentSegment, null, "one workday is a solid arc");
});

test("a window with an unrecognized length — a solid grey arc", () => {
  const ring = ringFor(win("unknown", 8, 13 * DAY_MS), NOW, PLAIN);
  assert.equal(ring.segments, 1);
  assert.equal(ring.state, "unknown");
  assert.equal(ring.ratio, null);
});

test("warm-up colors an early ring by the eased threshold, without changing the raw ratio or selection", () => {
  const early = at("five-hour", 20, 0.02);
  assert.equal(ringFor(early, NOW, PLAIN).state, "calm");
  assert.equal(ringFor(early, NOW, { ...PLAIN, warmupPercent: 0 }).state, "over");
  assert.equal(ringFor(early, NOW, PLAIN).ratio, ringFor(early, NOW, { ...PLAIN, warmupPercent: 0 }).ratio, "the pace formula is unchanged");
  const windows = [early, at("weekly", 60, 0.2), at("monthly", 30, 0.5)];
  assert.deepEqual(selectRings(windows, NOW, PLAIN).map((r) => r.kind), selectRings(windows, NOW, { ...PLAIN, warmupPercent: 0 }).map((r) => r.kind), "urgency keeps the raw ratio");
});

test("selection: at most two, those most ahead of the norm", () => {
  // r: 5 h = 0.33, week = 2.33, month = 0.67 → the week and the month are picked
  const windows = [at("five-hour", 10, 0.5), at("weekly", 60, 0.2), at("monthly", 30, 0.5)];
  const rings = selectRings(windows, NOW, PLAIN);
  assert.equal(rings.length, 2);
  assert.deepEqual(rings.map((r) => r.kind), ["weekly", "monthly"], "the outer one is the faster window");
  assert.ok(rings.every((r) => r.kind !== "five-hour"));
});

test("selection: a single window (Qwen — month only) — a single ring", () => {
  const rings = selectRings([at("monthly", 55, 0.5)], NOW, PLAIN);
  assert.equal(rings.length, 1);
  assert.equal(rings[0].kind, "monthly");
});

test("selection: at equal pace the faster window is picked", () => {
  const rings = selectRings([at("monthly", 50, 0.5), at("weekly", 50, 0.5), at("five-hour", 50, 0.5)], NOW, PLAIN);
  assert.deepEqual(rings.map((r) => r.kind), ["five-hour", "weekly"]);
});

test("selection: windows without a norm go last", () => {
  const rings = selectRings([win("unknown", 90, null), at("weekly", 20, 0.5), at("monthly", 20, 0.5)], NOW, PLAIN);
  assert.deepEqual(rings.map((r) => r.kind), ["weekly", "monthly"]);
});

test("order: the week outside, the month inside", () => {
  const rings = selectRings([at("monthly", 80, 0.2), at("weekly", 40, 0.2)], NOW, PLAIN);
  assert.deepEqual(rings.map((r) => r.kind), ["weekly", "monthly"]);
});

test("color by position: ahead of the norm — teal before the current day, amber after", () => {
  // month, 40% of the time passed, usage 45% → r ≈ 1.1 → amber
  const ring = ringFor(at("monthly", 45, 0.4), NOW, SPLIT);
  assert.equal(ring.state, "warn");
  assert.equal(ring.split, true);
  assert.equal(ring.currentSegment, 8);
  assert.deepEqual(ring.segmentStates.slice(0, 8), Array(8).fill("calm"));
  assert.equal(ring.segmentStates[8], "warn", "the current segment follows principle 4");
  assert.deepEqual(ring.segmentStates.slice(9), Array(13).fill("warn"));
});

test("color by position: the window runs out before the reset — amber before, red after", () => {
  // month, 40% of the time passed, usage 60% → r > 1.25 → red
  const ring = ringFor(at("monthly", 60, 0.4), NOW, SPLIT);
  assert.equal(ring.state, "over");
  assert.equal(ring.split, true);
  assert.deepEqual(ring.segmentStates.slice(0, 8), Array(8).fill("warn"));
  assert.equal(ring.segmentStates[8], "over");
  assert.deepEqual(ring.segmentStates.slice(9), Array(13).fill("over"));
});

test("color by position: on the week it works the same as on the month", () => {
  // 40% of the week passed → the current segment is 2
  const ring = ringFor(at("weekly", 60, 0.4), NOW, SPLIT);
  assert.equal(ring.state, "over");
  assert.equal(ring.currentSegment, 2);
  assert.deepEqual(ring.segmentStates, ["warn", "warn", "over", "over", "over"]);
});

test("color by position: within the norm, with no norm, and on a solid arc — a single color", () => {
  assert.equal(ringFor(at("monthly", 30, 0.4), NOW, SPLIT).split, false);
  assert.equal(ringFor(at("monthly", 30, 0.4), NOW, SPLIT).segmentStates.every((s) => s === "calm"), true);
  assert.equal(ringFor(win("monthly", 60, null), NOW, SPLIT).split, false);
  assert.equal(ringFor(at("five-hour", 60, 0.4), NOW, SPLIT).split, false);
});

test("position-based coloring can be turned off — the ring is single-colored", () => {
  const ring = ringFor(at("monthly", 60, 0.4), NOW, PLAIN);
  assert.equal(ring.split, false);
  assert.deepEqual(ring.segmentStates, Array(22).fill("over"));
});

test("splitColors: before and after the current segment", () => {
  assert.deepEqual(splitColors("calm"), { before: "calm", after: "calm" });
  assert.deepEqual(splitColors("warn"), { before: "calm", after: "warn" });
  assert.deepEqual(splitColors("over"), { before: "warn", after: "over" });
  assert.deepEqual(splitColors("unknown"), { before: "unknown", after: "unknown" });
});

test("reset has passed — the ring is empty, not the old usage", () => {
  const expired = win("weekly", 100, -HOUR_MS);
  const ring = ringFor(expired, NOW, SPLIT);
  assert.equal(ring.fill, 0);
  assert.deepEqual(ring.fills, [0, 0, 0, 0, 0]);
  assert.equal(ring.state, "unknown", "the norm is unknown — the reset has passed");
  // until the reset passes, the fill stays the same
  assert.equal(ringFor(win("weekly", 100, HOUR_MS), NOW, SPLIT).fill, 1);
});

test("reset has passed on the 5 h window — the arc is empty", () => {
  const ring = ringFor(win("five-hour", 80, -60_000), NOW, SPLIT);
  assert.equal(ring.fill, 0);
  assert.deepEqual(ring.fills, [0]);
});

test("a stale ring keeps its last fill after the reset time has passed", () => {
  const passed = win("weekly", 60, -HOUR_MS);
  const plain = ringFor(passed, NOW, PLAIN);
  assert.equal(plain.fill, 0, "a current row whose reset has passed is drawn empty");
  const stale = ringFor(passed, NOW, { ...PLAIN, keepExpiredFill: true });
  assert.equal(stale.fill, 0.6, "a stale row keeps the stored state instead of zero");
  assert.deepEqual(stale.fills, [1, 1, 1, 0, 0]);
  assert.equal(stale.ratio, null, "there is no pace after the reset");
});
