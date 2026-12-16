// Ring geometry in degrees: 0° is 12 o'clock, clockwise. Pure module.

export interface Point {
  x: number;
  y: number;
}

/** Point on a circle: angleDeg is measured from 12 o'clock, clockwise. */
export function polar(cx: number, cy: number, r: number, angleDeg: number): Point {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

/** Circle arc from fromDeg to toDeg, clockwise (toDeg ≥ fromDeg). */
export function arcPath(cx: number, cy: number, r: number, fromDeg: number, toDeg: number): string {
  const span = Math.max(0, toDeg - fromDeg);
  if (span <= 0) return "";
  if (span >= 359.999) {
    // a full circle as two half arcs — a single arc with equal endpoints degenerates
    return [
      `M ${fmt(polar(cx, cy, r, 0).x)} ${fmt(polar(cx, cy, r, 0).y)}`,
      `A ${fmt(r)} ${fmt(r)} 0 1 1 ${fmt(polar(cx, cy, r, 180).x)} ${fmt(polar(cx, cy, r, 180).y)}`,
      `A ${fmt(r)} ${fmt(r)} 0 1 1 ${fmt(polar(cx, cy, r, 0).x)} ${fmt(polar(cx, cy, r, 0).y)}`,
      "Z",
    ].join(" ");
  }
  const from = polar(cx, cy, r, fromDeg);
  const to = polar(cx, cy, r, toDeg);
  const largeArc = span > 180 ? 1 : 0;
  return `M ${fmt(from.x)} ${fmt(from.y)} A ${fmt(r)} ${fmt(r)} 0 ${largeArc} 1 ${fmt(to.x)} ${fmt(to.y)}`;
}

function fmt(n: number): string {
  return (Math.round(n * 1000) / 1000).toString();
}

export interface AngleSpan {
  from: number;
  to: number;
}

/**
 * Equal sectors of a ring with N segments, starting at 12 o'clock, clockwise,
 * with a gapDeg gap between neighbours. The gap does not eat into the sector:
 * sector = 360/N − gap.
 */
export function segmentSpans(segments: number, gapDeg: number): AngleSpan[] {
  if (segments < 1) return [];
  const share = 360 / segments;
  const gap = segments > 1 ? Math.max(0, Math.min(gapDeg, share * 0.5)) : 0;
  const out: AngleSpan[] = [];
  for (let i = 0; i < segments; i++) {
    const from = i * share + gap / 2;
    out.push({ from, to: (i + 1) * share - gap / 2 });
  }
  return out;
}

/** Middle of a segment — for underlining the current day. */
export function segmentMid(segments: number, gapDeg: number, index: number): number {
  const span = segmentSpans(segments, gapDeg)[index];
  if (!span) return 0;
  return (span.from + span.to) / 2;
}
