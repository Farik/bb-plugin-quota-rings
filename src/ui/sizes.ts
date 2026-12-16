// Indicator sizes (px). Pure module — no React, so that both the layout and
// the SVG can use it.

/** Side of the indicator square. */
export const RING_SIZE = 26;
/** Ring thickness. */
export const RING_STROKE = 2.4;
/** Gap between the outer and inner ring at 2x, px. */
export const RING_GAP = 3;
/** Gap between rings at 1x, px (the person's word, 04-12: half as much). */
export const RING_GAP_1X = 1.5;
/** Gap between neighbouring ring segments, degrees. */
export const SEGMENT_GAP_DEG = 5;
/** Thickness of the current-segment arc at 2x, px. */
export const CURRENT_ARC_STROKE = 1.4;
/** Thickness of the current-segment arc at 1x, px. */
export const CURRENT_ARC_STROKE_1X = 0.9;
/** Padding of the current-segment arc from the ring at 2x, px. */
export const CURRENT_ARC_PADDING = 0.8;
/** Padding of the current-segment arc at 1x, px. */
export const CURRENT_ARC_PADDING_1X = 0.3;
