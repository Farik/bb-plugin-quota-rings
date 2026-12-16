// Quota windows: recognition, length, elapsed fraction, segments. Pure module.
import type { QuotaWindow, WindowKind } from "./model.ts";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** Window length: 5 h, 7 days, 30 days. */
export function windowLengthMs(kind: WindowKind): number | null {
  if (kind === "five-hour") return 5 * HOUR_MS;
  if (kind === "weekly") return 7 * DAY_MS;
  if (kind === "monthly") return 30 * DAY_MS;
  return null;
}

/**
 * Window from the source's kind/label. Built-in bb usage provides a kind
 * (five-hour | weekly | custom); plugins provide kind and label; a month
 * arrives as custom + label "month"/"Monthly".
 */
export function classifyWindow(kindRaw: unknown, labelRaw: unknown): WindowKind {
  const tag = `${typeof kindRaw === "string" ? kindRaw : ""} ${typeof labelRaw === "string" ? labelRaw : ""}`;
  if (/five.?hour|5\s*h(our)?s?\b/i.test(tag)) return "five-hour";
  if (/week|7\s*d(ay)?s?\b/i.test(tag)) return "weekly";
  if (/month|30\s*d(ay)?s?\b/i.test(tag)) return "monthly";
  return "unknown";
}

export function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

/** Elapsed fraction of the window = 1 − (resetsAt − now) / length; null — reset unknown or already passed. */
export function elapsedFraction(window: QuotaWindow, nowMs: number): number | null {
  if (window.lengthMs === null || window.resetsAt === null) return null;
  const reset = Date.parse(window.resetsAt);
  if (!Number.isFinite(reset) || reset <= nowMs) return null;
  return clamp01(1 - (reset - nowMs) / window.lengthMs);
}

/** The window's reset has already passed: the usage is stale by now (Opus review, item 7). */
export function resetPassed(window: QuotaWindow, nowMs: number): boolean {
  if (window.resetsAt === null) return false;
  const reset = Date.parse(window.resetsAt);
  return Number.isFinite(reset) && reset <= nowMs;
}

/** Current segment: floor(elapsed fraction × N), not beyond the last one. */
export function currentSegment(elapsed: number | null, segments: number): number | null {
  if (elapsed === null || segments < 2) return null;
  return Math.max(0, Math.min(segments - 1, Math.floor(clamp01(elapsed) * segments)));
}

/**
 * Cumulative fractional fill: used% × N → full segments and a remainder.
 * 47% of a week (N=5) → [1, 1, 0.35, 0, 0].
 */
export function segmentFills(usedPercent: number, segments: number): number[] {
  const total = clamp01(usedPercent / 100) * segments;
  const out: number[] = [];
  for (let i = 0; i < segments; i++) {
    out.push(clamp01(total - i));
  }
  return out;
}

interface RawWindow {
  kind?: unknown;
  id?: unknown;
  label?: unknown;
  usedPercent?: unknown;
  resetsAt?: unknown;
  model?: unknown;
}

/**
 * A source window → QuotaWindow; null — the window is unusable (no usage number).
 * A window with no reset time and zero usage is a stub (seen in
 * system.usageLimits) — dropped only for the built-in source: for
 * provider-usage.v1 plugins it is a valid window that has not started yet
 * (an account with 5 h at 0% and no reset) — we show it as an empty ring.
 */
export function normalizeWindow(raw: RawWindow, index: number, dropStubs = true): QuotaWindow | null {
  const used = typeof raw.usedPercent === "number" && Number.isFinite(raw.usedPercent) ? raw.usedPercent : null;
  if (used === null) return null;
  const resetsAt = typeof raw.resetsAt === "string" && raw.resetsAt !== "" ? raw.resetsAt : null;
  if (dropStubs && resetsAt === null && used === 0) return null;
  const kind = classifyWindow(raw.kind, raw.label);
  const label = typeof raw.label === "string" && raw.label !== "" ? raw.label : kind;
  const pool = typeof raw.model === "string" && raw.model !== "" ? raw.model : null;
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : `${kind}:${label}:${index}`;
  return {
    id,
    kind,
    label,
    usedPercent: Math.max(0, Math.min(100, used)),
    resetsAt,
    lengthMs: windowLengthMs(kind),
    pool,
  };
}

/** `dropStubs` — drop stub windows (0% with no reset); plugins pass false. */
export function normalizeWindows(raws: readonly RawWindow[] | undefined, dropStubs = true): QuotaWindow[] {
  const out: QuotaWindow[] = [];
  (raws ?? []).forEach((raw, index) => {
    const w = normalizeWindow(raw, index, dropStubs);
    if (w !== null) out.push(w);
  });
  return out;
}

/** The window has not started yet: usage is 0 and there is no reset (a normal state for plugins). */
export function notStarted(window: QuotaWindow): boolean {
  return window.resetsAt === null && window.usedPercent === 0;
}
