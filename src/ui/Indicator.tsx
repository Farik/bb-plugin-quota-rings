// One account indicator: rings, provider glyph, mnemonic badge.
// It does not draw the tooltip itself: on hover or focus it notifies the
// overlay, which shows a shared banner across the full panel width above the rings.
import { useState } from "react";
import type { QuotaIndicator } from "../model.ts";
import type { Ring } from "../rings.ts";
import { normalizeProviderId } from "../accounts.ts";
import { joinLabels } from "./label.ts";
import { ProviderGlyph } from "./providerIcon.tsx";
import { glyphSize, sideOf } from "./ringLayout.ts";
import { RingsSvg } from "./RingsSvg.tsx";
import { staleText, windowTitle } from "./tooltip.ts";

/** bb provider record: only the name for the label. */
export interface IconProvider {
  id: string;
  displayName?: string;
}

export function Indicator({
  account,
  rings,
  provider,
  scale = 1,
  showBadge = true,
  showSegmentMark = false,
  icon = null,
  iconStyle = "mono-tint",
  onActiveChange,
}: {
  account: QuotaIndicator;
  rings: readonly Ring[];
  provider: IconProvider | null;
  /** Scale 1 or 2: same geometry, sizes multiplied. */
  scale?: number;
  /** The mnemonic letter is shown only when two indicators of one provider are on screen. */
  showBadge?: boolean;
  /** Show the current-segment arc (the segmentMark setting). */
  showSegmentMark?: boolean;
  /** Sanitized provider glyph SVG from the configured source; null — a letter. */
  icon?: string | null;
  /** Glyph style (the iconStyle setting). */
  iconStyle?: "mono-tint" | "mono-plate" | "color";
  /** Hover or keyboard focus on this indicator. */
  onActiveChange?: (active: boolean) => void;
}) {
  const [active, setActive] = useState(false);
  const noData = account.status !== "ok";
  const ringCount = noData ? 1 : rings.length;
  const side = sideOf(scale);
  const badgeScale = Math.min(scale, 1.5);
  // the glyph size does not depend on the ring count — always as if there were two
  const size = glyphSize(scale, showSegmentMark);
  const providerName = provider?.displayName ?? account.providerLabel;
  const label = joinLabels(providerName, account.accountLabel);
  const setActiveState = (value: boolean) => {
    setActive(value);
    onActiveChange?.(value);
  };
  const marks = `${account.isNew ? ", new" : ""}${account.stale ? `, stale: ${staleText(account.staleReason)}` : ""}`;
  return (
    <div
      className="pointer-events-auto relative flex items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      style={{ width: side, height: side }}
      onMouseEnter={() => setActiveState(true)}
      onMouseLeave={() => setActiveState(false)}
      onFocus={() => setActiveState(true)}
      onBlur={() => setActiveState(false)}
      tabIndex={0}
      role="img"
      aria-label={
        noData
          ? `${label}: no data${marks}`
          : `${label}: ${account.windows.map((w) => `${windowTitle(w.kind, w.label)} ${Math.round(w.usedPercent)}%`).join(", ")}${marks}`
      }
    >
      {noData ? (
        <svg width={side} height={side} viewBox={`0 0 ${side} ${side}`} className="shrink-0" aria-hidden="true">
          <circle cx={side / 2} cy={side / 2} r={side / 2 - 1.7} className="stroke-muted-foreground/40" fill="none" strokeWidth={2.4 * scale} strokeDasharray="2 2.4" />
        </svg>
      ) : (
        <RingsSvg rings={rings} scale={scale} showSegmentMark={showSegmentMark} dimmed={account.stale} />
      )}
      <span
        className="pointer-events-none absolute inset-0 flex items-center justify-center text-foreground"
        style={{ width: side, height: side }}
        aria-hidden="true"
      >
        <ProviderGlyph label={providerName} size={size} icon={icon} style={iconStyle} />
      </span>
      {account.mnemonic === null || !showBadge ? null : (
        <span
          className="pointer-events-none absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full bg-sidebar font-semibold leading-none text-sidebar-foreground ring-1 ring-sidebar-border"
          // the badge grows slower than the indicator so it does not cover the rings
          style={{ width: 12 * badgeScale, height: 12 * badgeScale, fontSize: 7 * badgeScale }}
          aria-hidden="true"
        >
          {account.mnemonic}
        </span>
      )}
      {/* the values are not the current answer of the source: a muted dot in the top left corner */}
      {account.stale ? (
        <span
          className="pointer-events-none absolute left-0 top-0 rounded-full bg-muted-foreground"
          style={{ width: 4 * badgeScale, height: 4 * badgeScale }}
          aria-hidden="true"
        />
      ) : null}
      {/* a new account the user has not acted on yet: a dot in the top right corner */}
      {account.isNew ? (
        <span
          className="pointer-events-none absolute right-0 top-0 rounded-full bg-foreground"
          style={{ width: 4 * badgeScale, height: 4 * badgeScale }}
          aria-hidden="true"
        />
      ) : null}
      {/* activity is needed only for the focus style; the overlay draws the banner */}
      <span className="hidden" data-active={active ? "true" : "false"} aria-hidden="true" />
    </div>
  );
}
