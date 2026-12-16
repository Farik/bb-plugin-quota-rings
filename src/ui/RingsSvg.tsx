// One indicator: up to two concentric rings around the provider glyph.
// Geometry is in pixels (src/ui/ringLayout.ts): when the size grows, the rings
// and the glyph grow, while the distance between the rings, the current-segment
// arc and its padding stay constant.
import type { ReactNode } from "react";
import type { Ring } from "../rings.ts";
import { arcPath, segmentSpans } from "../geometry.ts";
import { STATE_CLASS, STATE_DIM_CLASS, TRACK_CLASS } from "./colors.ts";
import { arcRadius, arcStrokeOf, ringRadii, sideOf, strokeOf } from "./ringLayout.ts";
import { SEGMENT_GAP_DEG } from "./sizes.ts";

function RingPaths({
  ring,
  radius,
  cx,
  scale,
  showSegmentMark,
}: {
  ring: Ring;
  radius: number;
  cx: number;
  scale: number;
  showSegmentMark: boolean;
}) {
  const paths: ReactNode[] = [];
  const stroke = strokeOf(scale);
  if (ring.segments <= 1) {
    // solid arc: fill clockwise from 12 o'clock, proportional to usage
    paths.push(<path key="track" d={arcPath(cx, cx, radius, 0, 360)} className={TRACK_CLASS} fill="none" strokeWidth={stroke} />);
    if (ring.fill > 0) {
      paths.push(
        <path
          key="fill"
          d={arcPath(cx, cx, radius, 0, 360 * ring.fill)}
          className={STATE_CLASS[ring.state]}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="butt"
        />,
      );
    }
    return <g>{paths}</g>;
  }

  const spans = segmentSpans(ring.segments, SEGMENT_GAP_DEG);
  spans.forEach((span, index) => {
    const state = ring.segmentStates[index] ?? ring.state;
    const fill = ring.fills[index] ?? 0;
    const width = span.to - span.from;
    const filledTo = span.from + width * fill;
    // unfilled remainder of the segment: with position-based coloring — a dimmed
    // segment color, otherwise the neutral track
    paths.push(
      <path
        key={`t${index}`}
        d={arcPath(cx, cx, radius, span.from, span.to)}
        className={ring.split ? STATE_DIM_CLASS[state] : TRACK_CLASS}
        fill="none"
        strokeWidth={stroke}
      />,
    );
    if (fill > 0) {
      paths.push(
        <path
          key={`f${index}`}
          d={arcPath(cx, cx, radius, span.from, filledTo)}
          className={STATE_CLASS[state]}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="butt"
        />,
      );
    }
  });

  if (showSegmentMark && ring.currentSegment !== null) {
    // current-day segment: an arc on the inner side of the ring, opposite the
    // segment, the same color as the ring (shown by the segmentMark setting)
    const span = spans[ring.currentSegment];
    if (span !== undefined) {
      paths.push(
        <path
          key="current"
          d={arcPath(cx, cx, arcRadius(radius, scale), span.from, span.to)}
          className={STATE_CLASS[ring.state]}
          fill="none"
          strokeWidth={arcStrokeOf(scale)}
          strokeLinecap="round"
        />,
      );
    }
  }
  return <g>{paths}</g>;
}

export function RingsSvg({
  rings,
  scale = 1,
  showSegmentMark = false,
  dimmed = false,
}: {
  rings: readonly Ring[];
  scale?: number;
  /** Show the current-segment arc (the segmentMark setting, hidden by default). */
  showSegmentMark?: boolean;
  /** Values are not the current answer of the source: the rings are drawn dimmed. */
  dimmed?: boolean;
}) {
  const side = sideOf(scale);
  const cx = side / 2;
  const radii = ringRadii(scale, rings.length);
  return (
    <svg
      width={side}
      height={side}
      viewBox={`0 0 ${side} ${side}`}
      className={`shrink-0 overflow-visible${dimmed ? " opacity-50" : ""}`}
      aria-hidden="true"
    >
      {rings.map((ring, index) => (
        <RingPaths
          key={ring.window.id}
          ring={ring}
          radius={radii[index] ?? radii[radii.length - 1]}
          cx={cx}
          scale={scale}
          showSegmentMark={showSegmentMark}
        />
      ))}
    </svg>
  );
}
