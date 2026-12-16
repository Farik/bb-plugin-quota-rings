// Indicator scale and the headroom under the sidebar footer. Pure module.
import { RING_SIZE } from "./sizes.ts";

/** Gap between the indicator row and the footer, px. */
export const ROW_GAP_PX = 2;
/** Headroom assumed when measuring fails: the worst case on this machine. */
export const FALLBACK_FREE_PX = 40;

/** Row height at scale (1 or 2). */
export function rowHeight(scale: number): number {
  return RING_SIZE * scale + ROW_GAP_PX;
}

/** Scale from the setting: "1" → 1, "2" → 2, anything else → 1. */
export function requestedScale(value: string | number | boolean | undefined): number {
  return value === "2" || value === 2 ? 2 : 1;
}

export interface ScaleDecision {
  /** What we actually draw. */
  scale: number;
  /** What the user asked for. */
  requested: number;
  /** 2x did not fit — 1x is shown. */
  downgraded: boolean;
  /** Measured headroom, px; null — could not be measured. */
  free: number | null;
}

/**
 * 2x is drawn only if the space under the footer is at least the height of a
 * 2x row. Headroom unknown — assume the worst case (40 px), i.e. 2x falls back
 * to 1x.
 */
export function decideScale(requested: number, free: number | null): ScaleDecision {
  const want = requested >= 2 ? 2 : 1;
  if (want === 1) return { scale: 1, requested: 1, downgraded: false, free };
  const available = free === null ? FALLBACK_FREE_PX : free;
  if (available >= rowHeight(2)) return { scale: 2, requested: 2, downgraded: false, free };
  return { scale: 1, requested: 2, downgraded: true, free };
}

/** How many rows may be requested. */
export const MAX_ROWS = 4;

/** Row count from the setting: an integer 1..MAX_ROWS, anything else — 1. */
export function requestedRows(value: string | number | boolean | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_ROWS, Math.floor(value)));
}

/** Height of a block of rows rows at scale: rows + gaps between them + gap to the footer. */
export function blockHeight(scale: number, rows: number): number {
  return rows * RING_SIZE * scale + rows * ROW_GAP_PX;
}

export interface LayoutDecision {
  /** What we draw: scale. */
  scale: number;
  /** What we draw: number of rows. */
  rows: number;
  requestedScale: number;
  requestedRows: number;
  /** Something was cut back (rows and/or scale) — a note is needed. */
  downgraded: boolean;
  /** Measured headroom, px; null — could not be measured. */
  free: number | null;
}

/**
 * First keep the icon size and cut rows; if even one row does not fit — fall
 * back to size 1x. Headroom unknown — assume the worst case (40 px).
 */
export function decideLayout(requestedScale: number, requestedRows: number, free: number | null): LayoutDecision {
  const wantScale = requestedScale >= 2 ? 2 : 1;
  const wantRows = Math.max(1, Math.min(MAX_ROWS, Math.floor(requestedRows)));
  const available = free === null ? FALLBACK_FREE_PX : free;
  const base = { requestedScale: wantScale, requestedRows: wantRows, free };
  // 1x in a single row is always drawn — there is nothing to cut
  if (wantScale === 1 && wantRows === 1) {
    return { ...base, scale: 1, rows: 1, downgraded: false };
  }
  if (available >= blockHeight(wantScale, wantRows)) {
    return { ...base, scale: wantScale, rows: wantRows, downgraded: false };
  }
  for (let rows = wantRows - 1; rows >= 1; rows--) {
    if (available >= blockHeight(wantScale, rows)) {
      return { ...base, scale: wantScale, rows, downgraded: true };
    }
  }
  return { ...base, scale: 1, rows: 1, downgraded: true };
}

function rowsWord(n: number): string {
  return n === 1 ? "row" : "rows";
}

/** Note near the row when something was cut back; null — drawn as requested. */
export function layoutNote(decision: LayoutDecision): string | null {
  if (!decision.downgraded) return null;
  const parts: string[] = [];
  if (decision.scale < decision.requestedScale) {
    parts.push(`${decision.requestedScale}× does not fit — showing 1×`);
  }
  if (decision.rows < decision.requestedRows) {
    parts.push(`showing ${decision.rows} ${rowsWord(decision.rows)} of ${decision.requestedRows} — not enough room`);
  }
  return parts.length === 0 ? null : parts.join("; ");
}
