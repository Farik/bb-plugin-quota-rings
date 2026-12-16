// Indicator geometry in pixels. Pure module (no React).
// When the size grows, the rings and the glyph grow, but the distance between
// the rings, the current-segment arc and its padding stay constant (the
// person's word, 04-12).
import {
  CURRENT_ARC_PADDING,
  CURRENT_ARC_PADDING_1X,
  CURRENT_ARC_STROKE,
  CURRENT_ARC_STROKE_1X,
  RING_GAP,
  RING_GAP_1X,
  RING_SIZE,
  RING_STROKE,
} from "./sizes.ts";

/** Indicator side, px. */
export function sideOf(scale: number): number {
  return RING_SIZE * scale;
}

/** Ring thickness, px: grows with the size. */
export function strokeOf(scale: number): number {
  return RING_STROKE * scale;
}

/** Gap between rings, px: at 1x half of what it is at 2x. */
export function gapOf(scale: number): number {
  return scale >= 2 ? RING_GAP : RING_GAP_1X;
}

/** Thickness of the current-segment arc, px. */
export function arcStrokeOf(scale: number): number {
  return scale >= 2 ? CURRENT_ARC_STROKE : CURRENT_ARC_STROKE_1X;
}

/** Padding of the current-segment arc from the ring, px. */
export function arcPaddingOf(scale: number): number {
  return scale >= 2 ? CURRENT_ARC_PADDING : CURRENT_ARC_PADDING_1X;
}

/** Ring radii: the outer one is the faster window. */
export function ringRadii(scale: number, count: number): number[] {
  const outer = sideOf(scale) / 2 - strokeOf(scale) / 2 - 0.5;
  if (count <= 1) return [outer];
  return [outer, outer - strokeOf(scale) - gapOf(scale)];
}

/** Radius of the current-segment arc: inside the ring, in the gap between rings. */
export function arcRadius(ringRadius: number, scale: number): number {
  return ringRadius - strokeOf(scale) / 2 - arcPaddingOf(scale) - arcStrokeOf(scale) / 2;
}

/**
 * Size of the glyph in the center: up to the inner ring, or up to the
 * current-segment arc if the inner ring has one.
 */
export function iconSize(scale: number, count: number, segmentedInner: boolean): number {
  const radii = ringRadii(scale, count);
  const inner = radii[radii.length - 1];
  const half = strokeOf(scale) / 2;
  const reserved = segmentedInner
    ? half + arcPaddingOf(scale) * 2 + arcStrokeOf(scale) + 0.4
    : half + 0.6;
  return Math.max(6, Math.floor((inner - reserved) * 2));
}

/**
 * Size of the glyph in the center — always as if there were two rings,
 * regardless of how many rings are actually drawn (the person's word, 04-12).
 * The glyph is inscribed by the diagonal so it covers neither the ring nor the
 * current-segment arc (Opus review, item 6).
 */
export function glyphSize(scale: number, segmentMark: boolean): number {
  const inner = ringRadii(scale, 2)[1];
  const limit = segmentMark ? arcRadius(inner, scale) - arcStrokeOf(scale) / 2 : inner - strokeOf(scale) / 2;
  return Math.max(6, Math.floor(((limit - 0.4) * 2) / Math.SQRT2));
}
