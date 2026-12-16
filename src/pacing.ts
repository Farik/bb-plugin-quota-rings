// Usage pace and ring color. Pure module.
import type { QuotaWindow, WindowKind } from "./model.ts";
import { clamp01, elapsedFraction, resetPassed, HOUR_MS, DAY_MS } from "./windows.ts";

/** Smoothing at the start of a window: the first move in a fresh window (elapsed ≈ 0) is not penalized. */
export const PACE_EPS = 0.1;
/** Default red threshold (staff 04-12): r ≥ 1.25 — the window will run out before the reset. */
export const DEFAULT_RED_RATIO = 1.25;
/** Default red threshold at the very start of a window: 10 = 1000% of the norm. */
export const DEFAULT_WARMUP_RATIO = 10;
/** Default warm-up length: 10% of the window's elapsed time. */
export const DEFAULT_WARMUP_PERCENT = 10;

export type PaceState = "calm" | "warn" | "over" | "unknown";

export interface PaceOptions {
  /** Red threshold once the warm-up is over (r ≥ threshold — the window runs out before the reset). */
  redRatio?: number;
  /** Red threshold at the very start of a window, as a ratio of the norm (10 = 1000%). */
  warmupRatio?: number;
  /** Percent of the window's time over which the threshold eases to redRatio; 0 — no warm-up. */
  warmupPercent?: number;
}

function redRatioOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 1 && value <= 10 ? value : DEFAULT_RED_RATIO;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function warmupSpan(options: PaceOptions): number {
  return clamp01(numberOr(options.warmupPercent, DEFAULT_WARMUP_PERCENT) / 100);
}

/**
 * Smoothing fades toward the end of the window: ε·(1 − e). At the start the
 * first move is not penalized, and at the end ε does not hide that the window
 * is exhausted (Opus review: at e ≥ 0.78 red was unreachable).
 */
export function paceEps(elapsed: number): number {
  return PACE_EPS * (1 - clamp01(elapsed));
}

/**
 * r = (usage + ε) / (norm + ε) by wall clock. The norm is the fraction of the
 * window's elapsed time. null — the norm is unknown (no reset, length not
 * determined, reset has passed).
 */
export function paceRatio(usedPercent: number, elapsed: number | null): number | null {
  if (elapsed === null) return null;
  const eps = paceEps(elapsed);
  return (clamp01(usedPercent / 100) + eps) / (clamp01(elapsed) + eps);
}

export function paceState(ratio: number | null, redRatio: number = DEFAULT_RED_RATIO): PaceState {
  if (ratio === null || !Number.isFinite(ratio)) return "unknown";
  const red = redRatioOf(redRatio);
  if (ratio <= 1) return "calm";
  if (ratio < red) return "warn";
  return "over";
}

/**
 * Warm-up multiplier A(e): amber starts at r > A(e), red at r ≥ A(e)·redRatio.
 * A geometric ease from warmupRatio at e = 0 to redRatio at e = warmupPercent/100:
 *   A(e) = (warmupRatio / redRatio)^(1 − e / span), and 1 after the span.
 *
 * Why the ease ends early instead of stretching over the whole window: the largest
 * possible r already shrinks as the window fills — (1 + ε) / (e + ε) is 11 at
 * e = 0, 5.74 at e = 0.1, 1.91 at e = 0.5 and 1.11 at e = 0.9. A threshold
 * that falls linearly from 10 to 1.25 across the window exceeds that ceiling
 * from e ≈ 0.01 onward, so no amber or red would ever appear until exhaustion.
 * Easing within the first 10% of the window leaves the usual 100%/125%
 * thresholds in force for the remaining 90%, is continuous at the end of the
 * warm-up (A = 1 there), and still catches a genuinely large starting burst —
 * unlike a hard "no warnings for the first 10%".
 */
export function warmupFactor(elapsed: number | null, options: PaceOptions | number = {}): number {
  const opts = typeof options === "number" ? { redRatio: options } : options;
  const red = redRatioOf(opts.redRatio);
  const span = warmupSpan(opts);
  const start = Math.max(red, Math.min(numberOr(opts.warmupRatio, DEFAULT_WARMUP_RATIO), 100));
  if (elapsed === null || span <= 0 || start <= red) return 1;
  const e = clamp01(elapsed);
  if (e >= span) return 1;
  return Math.pow(start / red, 1 - e / span);
}

/** Red threshold at a given elapsed fraction of the window (for the settings preview). */
export function warmupRedThreshold(elapsed: number, options: PaceOptions | number = {}): number {
  const opts = typeof options === "number" ? { redRatio: options } : options;
  return redRatioOf(opts.redRatio) * warmupFactor(elapsed, opts);
}

function percentText(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** Short description of the effective warning curve — drawn on the settings page. */
export function warmupDescription(options: PaceOptions | number = {}): string {
  const opts = typeof options === "number" ? { redRatio: options } : options;
  const red = redRatioOf(opts.redRatio);
  const span = warmupSpan(opts);
  if (span <= 0 || warmupFactor(0, opts) <= 1) return `No warm-up: warnings start at ${percentText(red)} of the norm.`;
  const points = [0, span / 2, span].map((e) => `${percentText(e)} → ${percentText(warmupRedThreshold(e, opts))}`);
  return `Red threshold by elapsed time: ${points.join(", ")}; after that ${percentText(red)}.`;
}

export interface WindowPace {
  ratio: number | null;
  state: PaceState;
  elapsed: number | null;
}

/**
 * Pace of a single window at nowMs. `ratio` stays the raw r — it orders windows
 * by urgency; the colour compares r against the warm-up threshold A(e):
 * calm at r ≤ A(e), amber above it, red at r ≥ A(e)·redRatio. An exhausted
 * window (used ≥ 100%) is always red, even during the warm-up.
 * A number as the third argument is the legacy redRatio only.
 */
export function paceOf(window: QuotaWindow, nowMs: number, options: PaceOptions | number = {}): WindowPace {
  const opts = typeof options === "number" ? { redRatio: options } : options;
  // reset has passed — usage is already stale, there is no pace
  if (resetPassed(window, nowMs)) return { ratio: null, state: "unknown", elapsed: null };
  const elapsed = elapsedFraction(window, nowMs);
  const ratio = paceRatio(window.usedPercent, elapsed);
  const effective = ratio === null ? null : ratio / warmupFactor(elapsed, opts);
  const state = window.usedPercent >= 100 ? "over" : paceState(effective, redRatioOf(opts.redRatio));
  return { ratio, state, elapsed };
}

const WINDOW_WORD: Readonly<Record<WindowKind, string>> = {
  "five-hour": "the 5 h window",
  weekly: "the week",
  monthly: "the month",
  unknown: "the window",
};

/**
 * Warning about exceeding the norm — a single phrase, for the tooltip. Within
 * the norm and with an unknown norm there is no phrase: the tooltip carries
 * warnings only (the person's word, 04-12).
 */
export function paceWarning(state: PaceState, kind: WindowKind): string | null {
  if (state === "warn") return "ahead of the norm";
  if (state === "over") return `at this pace ${WINDOW_WORD[kind]} runs out before the reset`;
  return null;
}

/** "2 h 15 min", "5 d 10 h", "less than a minute"; null — reset unknown or already passed. */
export function untilReset(resetsAt: string | null, nowMs: number): string | null {
  if (resetsAt === null) return null;
  const reset = Date.parse(resetsAt);
  if (!Number.isFinite(reset) || reset <= nowMs) return null;
  const left = reset - nowMs;
  if (left < 60_000) return "less than a minute";
  const days = Math.floor(left / DAY_MS);
  const hours = Math.floor((left % DAY_MS) / HOUR_MS);
  const minutes = Math.floor((left % HOUR_MS) / 60_000);
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${minutes} min`;
}
