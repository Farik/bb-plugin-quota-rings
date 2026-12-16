import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyWindow,
  currentSegment,
  elapsedFraction,
  normalizeWindows,
  notStarted,
  segmentFills,
  windowLengthMs,
  DAY_MS,
  HOUR_MS,
} from "../src/windows.ts";
import type { QuotaWindow } from "../src/model.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

function win(partial: Partial<QuotaWindow>): QuotaWindow {
  return {
    id: "w",
    kind: "weekly",
    label: "week",
    usedPercent: 0,
    resetsAt: null,
    lengthMs: windowLengthMs("weekly"),
    pool: null,
    ...partial,
  };
}

test("window length: 5 h, 7 days, 30 days", () => {
  assert.equal(windowLengthMs("five-hour"), 5 * HOUR_MS);
  assert.equal(windowLengthMs("weekly"), 7 * DAY_MS);
  assert.equal(windowLengthMs("monthly"), 30 * DAY_MS);
  assert.equal(windowLengthMs("unknown"), null);
});

test("window recognition by kind and label", () => {
  assert.equal(classifyWindow("five-hour", "Current session"), "five-hour");
  assert.equal(classifyWindow("five-hour", "5 hour"), "five-hour");
  assert.equal(classifyWindow("weekly", "Weekly limit"), "weekly");
  assert.equal(classifyWindow("custom", "month"), "monthly");
  assert.equal(classifyWindow("custom", "Monthly"), "monthly");
  assert.equal(classifyWindow("custom", "CodaCloud Token Plan"), "unknown");
  assert.equal(classifyWindow(undefined, "Plan usage"), "unknown");
});

test("elapsed fraction = 1 − (reset − now) / length", () => {
  const w = win({ resetsAt: new Date(NOW + 3.5 * DAY_MS).toISOString() });
  assert.ok(Math.abs((elapsedFraction(w, NOW) ?? 0) - 0.5) < 1e-9);
  // the reset has passed or is unknown — there is no norm
  assert.equal(elapsedFraction(win({ resetsAt: new Date(NOW - 1000).toISOString() }), NOW), null);
  assert.equal(elapsedFraction(win({ resetsAt: null }), NOW), null);
  // the length is not determined — there is no norm
  assert.equal(
    elapsedFraction(win({ kind: "unknown", lengthMs: null, resetsAt: new Date(NOW + DAY_MS).toISOString() }), NOW),
    null,
  );
});

test("the elapsed fraction is clamped to 0..1", () => {
  const w = win({ resetsAt: new Date(NOW + 30 * DAY_MS).toISOString() });
  assert.equal(elapsedFraction(w, NOW), 0);
});

test("current segment = floor(elapsed fraction × N)", () => {
  assert.equal(currentSegment(0.0, 5), 0);
  assert.equal(currentSegment(0.19, 5), 0);
  assert.equal(currentSegment(0.2, 5), 1);
  assert.equal(currentSegment(0.47, 5), 2);
  assert.equal(currentSegment(0.999, 5), 4);
  assert.equal(currentSegment(1, 5), 4);
  assert.equal(currentSegment(0.5, 30), 15);
  assert.equal(currentSegment(null, 5), null);
  assert.equal(currentSegment(0.5, 1), null);
});

test("cumulative fractional fill: 47% of a week — 2 full segments and the third at 35%", () => {
  const fills = segmentFills(47, 5);
  assert.equal(fills.length, 5);
  assert.deepEqual(fills.map((f) => Math.round(f * 100) / 100), [1, 1, 0.35, 0, 0]);
});

test("fill: the 0 and 100 percent boundaries", () => {
  assert.deepEqual(segmentFills(0, 30).every((f) => f === 0), true);
  assert.deepEqual(segmentFills(100, 30).every((f) => f === 1), true);
  assert.deepEqual(segmentFills(150, 5), [1, 1, 1, 1, 1]);
  assert.deepEqual(segmentFills(-5, 5), [0, 0, 0, 0, 0]);
});

test("the '0% with no reset' stub is dropped only for the built-in source", () => {
  const raw = [{ kind: "five-hour", label: "5h", usedPercent: 0, resetsAt: null }];
  assert.deepEqual(normalizeWindows(raw), [], "built-in bb usage: the stub window is dropped");
  const kept = normalizeWindows(raw, false);
  assert.equal(kept.length, 1, "a provider-usage.v1 plugin: the window has not started yet");
  assert.equal(kept[0].kind, "five-hour");
  assert.equal(kept[0].usedPercent, 0);
  assert.equal(kept[0].resetsAt, null);
  assert.equal(notStarted(kept[0]), true);
  assert.equal(notStarted({ ...kept[0], usedPercent: 5 }), false);
});

test("normalization: stub windows (no reset and zero usage) are dropped", () => {
  const out = normalizeWindows([
    { kind: "custom", label: "CodaCloud Token Plan", usedPercent: 0, resetsAt: null },
    { kind: "weekly", label: "Weekly", usedPercent: 24, resetsAt: "2026-12-10T02:00:00.000Z", model: "Gemini" },
    { label: "Plan usage", usedPercent: 8, resetsAt: "2026-12-17T09:38:40Z" },
    { kind: "weekly", label: "Broken", usedPercent: "nope" },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].kind, "weekly");
  assert.equal(out[0].pool, "Gemini");
  assert.equal(out[0].lengthMs, 7 * DAY_MS);
  assert.equal(out[1].kind, "unknown");
  assert.equal(out[1].lengthMs, null);
});

test("normalization: usage is clamped to 0..100, a non-string reset — null", () => {
  const out = normalizeWindows([{ kind: "five-hour", label: "5h", usedPercent: 140, resetsAt: "" }]);
  assert.equal(out[0].usedPercent, 100);
  assert.equal(out[0].resetsAt, null);
});
