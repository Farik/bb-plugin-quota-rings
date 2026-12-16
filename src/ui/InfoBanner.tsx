// Banner on hover: the full width of the rings panel, above the rings, in one
// place — never overflows the edge at 1x, 2x, or two rows (the person's word,
// 07-12). Clicks pass through it: pointer-events are not enabled.
import type { PaceOptions } from "../pacing.ts";
import type { QuotaIndicator } from "../model.ts";
import { STATE_DOT_CLASS } from "./colors.ts";
import { describeAccount } from "./tooltip.ts";

export function InfoBanner({ account, nowMs, pace }: { account: QuotaIndicator; nowMs: number; pace: PaceOptions }) {
  const content = describeAccount(account, nowMs, pace);
  return (
    <div
      className="pointer-events-none absolute bottom-full left-0 right-0 z-50 mb-1.5 rounded-md border border-border bg-popover px-2.5 py-1.5 text-left text-[11px] leading-snug text-popover-foreground shadow-md"
      role="status"
      data-quota-rings-banner=""
    >
      <div className="truncate font-medium">{content.title}</div>
      {content.notes.map((note) => (
        <div key={note} className="text-muted-foreground">
          {note}
        </div>
      ))}
      {content.empty === null ? null : <div className="text-muted-foreground">{content.empty}</div>}
      {content.rows.map((row) => (
        <div key={row.id} className="flex flex-wrap items-baseline gap-x-1.5">
          <span className={`size-1.5 shrink-0 self-center rounded-full ${STATE_DOT_CLASS[row.state]}`} />
          <span className="font-medium">{row.head}</span>
          <span className="text-muted-foreground">{row.timing}</span>
          {row.warning === null ? null : <span className="text-muted-foreground">· {row.warning}</span>}
        </div>
      ))}
    </div>
  );
}
