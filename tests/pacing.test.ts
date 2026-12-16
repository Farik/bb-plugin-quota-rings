import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RED_RATIO, DEFAULT_WARMUP_PERCENT, DEFAULT_WARMUP_RATIO, paceEps, paceOf, paceRatio, paceState, paceWarning, untilReset, warmupDescription, warmupFactor, warmupRedThreshold, PACE_EPS } from "../src/pacing.ts";
import { windowLengthMs, DAY_MS, HOUR_MS } from "../src/windows.ts";
import type { QuotaWindow } from "../src/model.ts";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");

function win(usedPercent: number, kind: QuotaWindow["kind"], resetsAt: string | null): QuotaWindow {
  return { id: "w", kind, label: kind, usedPercent, resetsAt, lengthMs: windowLengthMs(kind), pool: null };
}

test("r = (usage + ε) / (norm + ε), ε fades toward the end of the window", () => {
  const r1 = paceRatio(50, 0.5);
  const r2 = paceRatio(0, 0);
  assert.ok(r1 !== null && Math.abs(r1 - 1) < 1e-12);
  assert.ok(r2 !== null && Math.abs(r2 - 1) < 1e-12, "a fresh window is not penalized");
  assert.equal(paceRatio(50, null), null);
  assert.equal(PACE_EPS, 0.1);
  assert.equal(paceEps(0), 0.1);
  assert.ok(Math.abs(paceEps(0.5) - 0.05) < 1e-12);
  assert.equal(paceEps(1), 0, "toward the end of the window the smoothing does not interfere");
  // at the end of the window r → usage / norm without smoothing
  const late = paceRatio(100, 0.95);
  assert.ok(late !== null && late > 1 && late < 1.1, `late window: r = ${late}`);
});

test("color by pace: teal / amber / red", () => {
  assert.equal(paceState(0.5), "calm");
  assert.equal(paceState(1), "calm");
  assert.equal(paceState(1.01), "warn");
  assert.equal(paceState(1.24), "warn");
  assert.equal(paceState(DEFAULT_RED_RATIO), "over");
  assert.equal(paceState(2), "over");
  assert.equal(paceState(null), "unknown");
});

test("the red threshold is configurable; an invalid threshold falls back to the default", () => {
  assert.equal(paceState(1.3, 1.5), "warn");
  assert.equal(paceState(1.5, 1.5), "over");
  assert.equal(paceState(1.3, 0.5), "over");
  assert.equal(paceState(1.3, Number.NaN), "over");
});

test("window pace at a moment: the norm is the fraction of elapsed time", () => {
  // week, 50% of the time passed, usage 40% → within the norm
  const calm = win(40, "weekly", new Date(NOW + 3.5 * DAY_MS).toISOString());
  assert.equal(paceOf(calm, NOW).state, "calm");
  // 20% of the time passed, usage 25% → ahead of the norm, but not red (r ≈ 1.17)
  const warn = win(25, "weekly", new Date(NOW + 5.6 * DAY_MS).toISOString());
  assert.equal(paceOf(warn, NOW).state, "warn");
  // 20% of the time passed, usage 60% → the window will run out before the reset
  const over = win(60, "weekly", new Date(NOW + 5.6 * DAY_MS).toISOString());
  assert.equal(paceOf(over, NOW).state, "over");
  // the reset has passed — the norm is unknown
  assert.equal(paceOf(win(60, "weekly", new Date(NOW - HOUR_MS).toISOString()), NOW).state, "unknown");
  // a window without a reset — the norm is unknown
  assert.equal(paceOf(win(60, "weekly", null), NOW).state, "unknown");
});

test("the tooltip carries only warnings about exceeding the norm", () => {
  assert.equal(paceWarning("calm", "weekly"), null, "within the norm there is no phrase");
  assert.equal(paceWarning("unknown", "weekly"), null, "an unknown norm is not a warning");
  assert.equal(paceWarning("warn", "five-hour"), "ahead of the norm");
  assert.equal(paceWarning("over", "weekly"), "at this pace the week runs out before the reset");
  assert.equal(paceWarning("over", "monthly"), "at this pace the month runs out before the reset");
  assert.equal(paceWarning("over", "five-hour"), "at this pace the 5 h window runs out before the reset");
});

test("time until the reset", () => {
  assert.equal(untilReset(new Date(NOW + (2 * HOUR_MS + 15 * 60_000)).toISOString(), NOW), "2 h 15 min");
  assert.equal(untilReset(new Date(NOW + (5 * DAY_MS + 10 * HOUR_MS)).toISOString(), NOW), "5 d 10 h");
  assert.equal(untilReset(new Date(NOW + 3 * DAY_MS).toISOString(), NOW), "3 d");
  assert.equal(untilReset(new Date(NOW + 45 * 60_000).toISOString(), NOW), "45 min");
  assert.equal(untilReset(new Date(NOW + 30_000).toISOString(), NOW), "less than a minute");
  assert.equal(untilReset(new Date(NOW - 1000).toISOString(), NOW), null);
  assert.equal(untilReset(null, NOW), null);
});

test("late window: 100% usage — always red, at any elapsed fraction", () => {
  for (const elapsed of [0, 0.2, 0.5, 0.78, 0.8, 0.85, 0.9, 0.95, 0.99]) {
    const reset = new Date(NOW + 5 * HOUR_MS * (1 - elapsed)).toISOString();
    const state = paceOf(win(100, "five-hour", reset), NOW).state;
    assert.equal(state, "over", `elapsed = ${elapsed}`);
  }
});

test("late window: 99% at e = 0.95 — amber, at e = 0.5 — red", () => {
  const late = win(99, "five-hour", new Date(NOW + 5 * HOUR_MS * 0.05).toISOString());
  assert.equal(paceOf(late, NOW).state, "warn");
  const mid = win(99, "five-hour", new Date(NOW + 5 * HOUR_MS * 0.5).toISOString());
  assert.equal(paceOf(mid, NOW).state, "over");
  const calm = win(40, "five-hour", new Date(NOW + 5 * HOUR_MS * 0.5).toISOString());
  assert.equal(paceOf(calm, NOW).state, "calm", "within the norm the smoothing does not break anything");
});

test("warm-up: the warning threshold eases from 1000% to 125% over the first 10% of the window", () => {
  assert.equal(DEFAULT_WARMUP_RATIO, 10);
  assert.equal(DEFAULT_WARMUP_PERCENT, 10);
  assert.equal(warmupFactor(null), 1, "with no norm there is no warm-up either");
  assert.equal(warmupFactor(0), 8, "at the start amber begins at r > 8");
  assert.equal(warmupRedThreshold(0), 10, "1000% of the norm at 0% elapsed");
  assert.ok(Math.abs(warmupRedThreshold(0.05) - 3.5355) < 0.001);
  assert.equal(warmupRedThreshold(0.1), DEFAULT_RED_RATIO, "125% at the end of the warm-up");
  assert.equal(warmupRedThreshold(0.2), DEFAULT_RED_RATIO);
  assert.equal(warmupRedThreshold(1), DEFAULT_RED_RATIO);
  assert.ok(Math.abs(warmupFactor(0.09999) - 1) < 0.001, "no cliff at the end of the warm-up");
  assert.match(warmupDescription(), /0% → 1000%, 5% → 354%, 10% → 125%; after that 125%/);
});

test("warm-up settings: length, start and the default red threshold", () => {
  assert.equal(warmupFactor(0, { warmupPercent: 0 }), 1, "0 turns the warm-up off");
  assert.equal(warmupFactor(0, { warmupRatio: 1.25 }), 1, "a start at the red threshold is no warm-up");
  assert.equal(warmupFactor(0, { warmupRatio: 20 }), 16);
  assert.equal(warmupRedThreshold(0, { warmupRatio: 20, redRatio: 2 }), 20);
  assert.ok(Math.abs(warmupRedThreshold(0.1, { warmupPercent: 20 }) - Math.sqrt(8) * DEFAULT_RED_RATIO) < 1e-9, "a longer warm-up eases slower");
  assert.equal(warmupRedThreshold(0.2, { warmupPercent: 20 }), DEFAULT_RED_RATIO);
  assert.match(warmupDescription({ warmupPercent: 0 }), /No warm-up: warnings start at 125% of the norm/);
  // legacy: a bare number means redRatio only, the warm-up curve keeps its defaults
  assert.equal(warmupRedThreshold(0, 1.5), 10);
});

test("warm-up: early use of a fresh window does not warn, and a real burst still does", () => {
  const at = (used: number) => win(used, "five-hour", new Date(NOW + 5 * HOUR_MS * 0.98).toISOString());
  // e = 0.02, r ≈ 2.53: without warm-up red, with it calm (A ≈ 5.28)
  assert.equal(paceOf(at(20), NOW).state, "calm");
  assert.equal(paceOf(at(20), NOW, { warmupPercent: 0 }).state, "over");
  assert.equal(paceOf(at(60), NOW).state, "warn", "60% in the first 2% of the window is a real burst");
  assert.equal(paceOf(at(80), NOW).state, "over");
  // by 10% elapsed the usual thresholds are fully in force
  const later = win(12, "five-hour", new Date(NOW + 5 * HOUR_MS * 0.9).toISOString());
  assert.equal(paceOf(later, NOW).state, "warn");
  assert.equal(paceOf(later, NOW, { warmupPercent: 20 }).state, "calm", "a longer warm-up keeps easing at 10% elapsed");
});

test("warm-up never hides an exhausted window", () => {
  const exhausted = win(100, "five-hour", new Date(NOW + 5 * HOUR_MS).toISOString());
  assert.equal(paceOf(exhausted, NOW, { warmupRatio: 20 }).state, "over");
  assert.equal(paceOf(exhausted, NOW).ratio, 11, "the raw ratio still orders the windows");
});

test("an exhausted window does not glow amber: 100% at e = 0.99 — red, although r is below the threshold", () => {
  const w = win(100, "weekly", new Date(NOW + 7 * DAY_MS * 0.01).toISOString());
  const pace = paceOf(w, NOW);
  assert.equal(pace.state, "over");
  assert.ok(pace.ratio !== null && pace.ratio < DEFAULT_RED_RATIO, "the 'usage ≥ 100%' rule beats the threshold");
});
