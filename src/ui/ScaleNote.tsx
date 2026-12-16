// Note near the row when there was not enough room: "2× does not fit right now
// — showing 1×" and/or "showing N of M rows — not enough room".
import { useState } from "react";
import { RING_SIZE } from "./sizes.ts";

export function ScaleNote({ text }: { text: string }) {
  const [hovered, setHovered] = useState(false);
  return (
    <div
      className="pointer-events-auto relative flex shrink-0 items-center justify-center"
      style={{ width: RING_SIZE - 4, height: RING_SIZE - 4 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      tabIndex={0}
      role="img"
      aria-label={text}
    >
      <span className="flex size-full items-center justify-center rounded-full border border-dashed border-amber-500 text-[9px] font-semibold leading-none text-amber-600">
        !
      </span>
      {hovered ? (
        <div className="pointer-events-none absolute bottom-full right-0 z-50 mb-1.5 w-56 rounded-md border border-border bg-popover px-2.5 py-2 text-left text-[11px] leading-snug text-popover-foreground shadow-md">
          {text}
        </div>
      ) : null}
    </div>
  );
}
