// Ring colors. Tailwind classes are compiled against the live bb theme; the
// teal/amber/red shades are set explicitly — they are the pace signal.
import type { PaceState } from "../pacing.ts";

export const STATE_CLASS: Readonly<Record<PaceState, string>> = {
  calm: "stroke-teal-500",
  warn: "stroke-amber-500",
  over: "stroke-red-500",
  unknown: "stroke-muted-foreground/60",
};

/** Unfilled part of the ring (the track). */
export const TRACK_CLASS = "stroke-muted-foreground/25";

/**
 * Unfilled remainder of a segment with variant 8 active: the same color but
 * dimmed — "this much is still to be spent here".
 */
export const STATE_DIM_CLASS: Readonly<Record<PaceState, string>> = {
  calm: "stroke-teal-500/35",
  warn: "stroke-amber-500/35",
  over: "stroke-red-500/35",
  unknown: TRACK_CLASS,
};

/** Dot/badge of the same color as the ring (for the tooltip). */
export const STATE_DOT_CLASS: Readonly<Record<PaceState, string>> = {
  calm: "bg-teal-500",
  warn: "bg-amber-500",
  over: "bg-red-500",
  unknown: "bg-muted-foreground/60",
};
