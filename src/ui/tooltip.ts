// Banner content on hover. Pure module: only warnings about exceeding the
// norm (the person's word, 04-12), no "within the norm" notes.
import type { QuotaIndicator, StaleReason } from "../model.ts";
import { paceOf, paceWarning, untilReset, type PaceOptions } from "../pacing.ts";
import { notStarted, resetPassed } from "../windows.ts";

export interface TooltipRow {
  id: string;
  /** Window and usage: "5 h: 94%". */
  head: string;
  /** Time to reset, or "window not started" / "reset passed, data is stale". */
  timing: string;
  /** Warning about exceeding the norm; null — no warning. */
  warning: string | null;
  state: ReturnType<typeof paceOf>["state"];
}

export interface TooltipContent {
  title: string;
  /** Indicator without data: the reason. */
  empty: string | null;
  /** Notes above the windows: staleness of the values and the new-account mark. */
  notes: string[];
  rows: TooltipRow[];
}

const WINDOW_TITLE: Record<string, string> = {
  "five-hour": "5 h",
  weekly: "Week",
  monthly: "Month",
  unknown: "Window",
};

/** Why the values are not the current answer — our own short texts, never the source's error. */
const STALE_TEXT: Record<StaleReason, string> = {
  timeout: "the source did not answer in time",
  "list-error": "the source did not list its resources",
  "resource-error": "the source did not answer for this account",
  "source-missing": "the source is not in the current answer",
  "builtin-error": "built-in usage did not answer",
  "source-no-data": "the source has no data now",
  "older-observation": "the source answered with an older reading",
};

export function staleText(reason: StaleReason | null): string {
  return reason === null ? "the source did not answer" : STALE_TEXT[reason];
}

/** How long ago an observation was made: "just now", "12 min ago", "3 h ago", "2 d ago". */
export function ageText(at: number | null, nowMs: number): string {
  if (at === null || !Number.isFinite(at)) return "at an unknown time";
  const minutes = Math.floor((nowMs - at) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function windowTitle(kind: string, label: string): string {
  return WINDOW_TITLE[kind] ?? label;
}

/** Banner for an account at nowMs. A number as the third argument is the legacy redRatio only. */
export function describeAccount(account: QuotaIndicator, nowMs: number, options: PaceOptions | number = {}): TooltipContent {
  const title = account.accountLabel === null ? account.providerLabel : `${account.providerLabel} · ${account.accountLabel}`;
  const notes: string[] = [];
  if (account.isNew) notes.push("New account: added at the end of the list.");
  if (account.stale) {
    notes.push(`Stale: last successful reading ${ageText(account.observedAt, nowMs)} — ${staleText(account.staleReason)}.`);
  }
  if (account.status !== "ok") {
    return { title, empty: `No data: ${account.statusText ?? "the source did not answer"}`, notes, rows: [] };
  }
  const rows = account.windows.map((w) => {
    const pace = paceOf(w, nowMs, options);
    const left = untilReset(w.resetsAt, nowMs);
    const timing = resetPassed(w, nowMs)
      ? "reset passed, data is stale"
      : notStarted(w)
        ? "window not started"
        : left === null
          ? "reset unknown"
          : `reset in ${left}`;
    return {
      id: w.id,
      head: `${windowTitle(w.kind, w.label)}: ${Math.round(w.usedPercent)}%`,
      timing,
      warning: paceWarning(pace.state, w.kind),
      state: pace.state,
    };
  });
  return { title, empty: null, notes, rows };
}
