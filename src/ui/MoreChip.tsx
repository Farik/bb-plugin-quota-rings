// "+N" chip: indicators that did not fit in the row. On hover — a list of the
// rest with their most urgent window. New and stale rows are marked here as well:
// the chip itself carries the new mark when a new indicator did not fit.
import { useState } from "react";
import type { IndicatorItem } from "./layout.ts";
import { STATE_DOT_CLASS } from "./colors.ts";
import { RING_SIZE } from "./sizes.ts";
import { staleText } from "./tooltip.ts";

function worst(item: IndicatorItem): { text: string; state: keyof typeof STATE_DOT_CLASS } {
  if (item.account.status !== "ok") return { text: "no data", state: "unknown" };
  const ring = item.rings.reduce((best, ring) => (best === null || (ring.ratio ?? -Infinity) > (best.ratio ?? -Infinity) ? ring : best), null as null | (typeof item.rings)[number]);
  if (ring === null) return { text: "no windows", state: "unknown" };
  return { text: `${Math.round(ring.window.usedPercent)}%`, state: ring.state };
}

export function MoreChip({ items }: { items: readonly IndicatorItem[] }) {
  const [hovered, setHovered] = useState(false);
  if (items.length === 0) return null;
  const newOnes = items.filter((item) => item.account.isNew).map((item) => item.account.providerLabel);
  return (
    <div
      className="pointer-events-auto relative flex items-center justify-center"
      style={{ width: RING_SIZE - 4, height: RING_SIZE - 4 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      tabIndex={0}
      role="img"
      aria-label={`${items.length} more: ${items.map((i) => i.account.providerLabel).join(", ")}${
        newOnes.length === 0 ? "" : `; new: ${newOnes.join(", ")}`
      }`}
    >
      <span className="flex size-full items-center justify-center rounded-full border border-dashed border-sidebar-border text-[9px] font-medium leading-none text-muted-foreground">
        +{items.length}
      </span>
      {newOnes.length === 0 ? null : (
        <span className="pointer-events-none absolute right-0 top-0 size-1 rounded-full bg-foreground" aria-hidden="true" />
      )}
      {hovered ? (
        <div className="pointer-events-none absolute bottom-full right-0 z-50 mb-1.5 w-56 rounded-md border border-border bg-popover px-2.5 py-2 text-left text-[11px] leading-snug text-popover-foreground shadow-md">
          <div className="font-medium">Did not fit in the row</div>
          <ul className="mt-1 space-y-0.5">
            {items.map((item) => {
              const w = worst(item);
              const stale = item.account.stale;
              return (
                <li key={item.account.identity} className="flex items-center gap-1.5">
                  <span className={`size-1.5 shrink-0 rounded-full ${STATE_DOT_CLASS[w.state]}`} />
                  <span className="truncate">{item.account.providerLabel}</span>
                  {item.account.mnemonic === null ? null : <span className="text-muted-foreground">[{item.account.mnemonic}]</span>}
                  {item.account.isNew ? <span className="shrink-0 text-muted-foreground">· new</span> : null}
                  {stale ? <span className="shrink-0 text-muted-foreground">· stale ({staleText(item.account.staleReason)})</span> : null}
                  <span className="ml-auto shrink-0 text-muted-foreground">{w.text}</span>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
