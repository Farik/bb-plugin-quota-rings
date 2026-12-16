// Ring selection and ordering, segment colors. Pure module.
import type { QuotaWindow } from "./model.ts";
import { clamp01, currentSegment, elapsedFraction, resetPassed, segmentFills } from "./windows.ts";
import { paceOf, type PaceOptions, type PaceState } from "./pacing.ts";

/** A ring is drawn for a known window; unknown — a solid arc with no norm (grey). */
export type RingKind = "five-hour" | "weekly" | "monthly" | "unknown";

export interface RingOptions extends PaceOptions {
  /** Red threshold (plugin setting). */
  redRatio: number;
  /**
   * Coloring by position relative to the current segment: before it — by the
   * norm, after it — by the pace (the person's word, 04-12).
   */
  segmentSplit: boolean;
  /** Number of segments on the weekly ring (plugin setting). */
  workdaysPerWeek: number;
  /** Number of segments on the monthly ring (plugin setting). */
  workdaysPerMonth: number;
  /**
   * Keep the last fill after the reset time has passed. Used for a stale row: its stored state
   * stays on screen instead of being replaced with an empty ring.
   */
  keepExpiredFill?: boolean;
}

export interface Ring {
  window: QuotaWindow;
  kind: RingKind;
  /** 1 — a solid arc; week and month use the configured workday counts. */
  segments: number;
  /** Fill fraction of the whole ring, 0..1. */
  fill: number;
  /** Fill of each segment, 0..1. */
  fills: number[];
  /** Segment of the current day; null — a solid arc has no segments. */
  currentSegment: number | null;
  ratio: number | null;
  /** Ring color per principle 4 (also the color of the current segment and the arc). */
  state: PaceState;
  /** Color of each segment. */
  segmentStates: PaceState[];
  /** Position-based coloring is active on this ring. */
  split: boolean;
}

const KIND_RANK: Readonly<Record<RingKind, number>> = {
  "five-hour": 0,
  weekly: 1,
  monthly: 2,
  unknown: 3,
};

/**
 * Segment colors relative to the current one: before it — by the norm, after
 * it — by the pace. Ahead of the norm: before — teal, after — amber. Window
 * runs out before the reset: before — amber, after — red. Within the norm and
 * with no norm — a single color.
 */
export function splitColors(state: PaceState): { before: PaceState; after: PaceState } {
  if (state === "warn") return { before: "calm", after: "warn" };
  if (state === "over") return { before: "warn", after: "over" };
  return { before: state, after: state };
}

/** A ring for a single window. */
export function ringFor(window: QuotaWindow, nowMs: number, options: RingOptions): Ring {
  const kind: RingKind = window.kind;
  const segments = kind === "weekly" ? options.workdaysPerWeek : kind === "monthly" ? options.workdaysPerMonth : 1;
  const pace = paceOf(window, nowMs, options);
  const elapsed = elapsedFraction(window, nowMs);
  const current = currentSegment(elapsed, segments);
  const base = pace.state;
  const split = options.segmentSplit && segments > 1 && current !== null && (base === "warn" || base === "over");
  // reset has passed — the ring is empty: the old usage is already stale. A stale row keeps its
  // last known fill instead (the reason and the age are shown in the banner).
  const expired = resetPassed(window, nowMs) && options.keepExpiredFill !== true;
  const { before, after } = splitColors(base);
  const segmentStates: PaceState[] = [];
  for (let i = 0; i < segments; i++) {
    if (!split || current === null) {
      segmentStates.push(base);
    } else if (i < current) {
      segmentStates.push(before);
    } else if (i > current) {
      segmentStates.push(after);
    } else {
      segmentStates.push(base);
    }
  }
  return {
    window,
    kind,
    segments,
    fill: expired ? 0 : clamp01(window.usedPercent / 100),
    fills: expired ? Array.from({ length: segments }, () => 0) : segmentFills(window.usedPercent, segments),
    currentSegment: current,
    ratio: pace.ratio,
    state: base,
    segmentStates,
    split,
  };
}

/**
 * At most two rings from the available windows: first those most ahead of the
 * norm (r descending; windows without a norm go last), on a tie — the faster
 * one. The outer ring is the "faster" window.
 */
export function selectRings(windows: readonly QuotaWindow[], nowMs: number, options: RingOptions): Ring[] {
  const rings = windows.map((w) => ringFor(w, nowMs, options));
  const byUrgency = [...rings].sort((a, b) => {
    const ra = a.ratio ?? Number.NEGATIVE_INFINITY;
    const rb = b.ratio ?? Number.NEGATIVE_INFINITY;
    if (ra !== rb) return rb - ra;
    return KIND_RANK[a.kind] - KIND_RANK[b.kind];
  });
  const picked = byUrgency.slice(0, 2);
  return picked.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind]);
}

/** Ring color for a window ignoring position-based coloring (for tests and the tooltip). */
export function stateOf(window: QuotaWindow, nowMs: number, options: PaceOptions | number = {}): PaceState {
  return paceOf(window, nowMs, options).state;
}
