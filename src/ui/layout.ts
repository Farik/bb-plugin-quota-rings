// Indicator row layout: order by urgency and how many fit.
// Pure module.
import type { QuotaIndicator } from "../model.ts";
import type { Ring } from "../rings.ts";
import { RING_SIZE } from "./sizes.ts";

/** Width of an indicator including the gap (gap-1.5), px. */
export const ITEM_WIDTH = RING_SIZE + 6;
/** Width of the "+N" chip, px. */
export const CHIP_WIDTH = 26;
/** Horizontal padding of the row (px-2), px. */
export const ROW_PADDING = 16;

export interface IndicatorItem {
  account: QuotaIndicator;
  rings: readonly Ring[];
  /** Maximum r across the rings; -Infinity — no norm or no data. */
  urgency: number;
}

export function urgencyOf(account: QuotaIndicator, rings: readonly Ring[]): number {
  if (account.status !== "ok") return Number.NEGATIVE_INFINITY;
  let best = Number.NEGATIVE_INFINITY;
  for (const ring of rings) {
    if (ring.ratio !== null && ring.ratio > best) best = ring.ratio;
  }
  return best;
}

/**
 * First those most ahead of the norm; on a tie — by identity, so the order does not
 * "jitter" when a source changes. Indicators without data go last.
 */
export function sortByUrgency(items: readonly IndicatorItem[]): IndicatorItem[] {
  return [...items].sort((a, b) => {
    if (a.urgency !== b.urgency) return b.urgency - a.urgency;
    return a.account.identity < b.account.identity ? -1 : a.account.identity > b.account.identity ? 1 : 0;
  });
}

/**
 * How many indicators fit in one row. If not all fit, the last slot is given
 * to the "+N" chip. Zero width — show one.
 */
export function fitCount(width: number, total: number): { shown: number; hidden: number } {
  if (total <= 0) return { shown: 0, hidden: 0 };
  const available = Math.max(0, width - ROW_PADDING);
  const all = Math.floor(available / ITEM_WIDTH);
  if (all >= total) return { shown: total, hidden: 0 };
  const withChip = Math.floor((available - CHIP_WIDTH) / ITEM_WIDTH);
  const shown = Math.max(1, Math.min(total - 1, withChip));
  return { shown, hidden: total - shown };
}

/** How many indicators fit in one row at scale. */
export function perRow(width: number, scale: number): number {
  return Math.max(1, Math.floor(Math.max(0, width - ROW_PADDING) / (ITEM_WIDTH * scale)));
}

/**
 * How many indicators fit in rows rows. If not all fit, the last slot is given
 * to the "+N" chip; fewer than one indicator is never shown.
 */
export function fitRows(width: number, scale: number, rows: number, total: number): { shown: number; hidden: number } {
  if (total <= 0) return { shown: 0, hidden: 0 };
  const capacity = perRow(width, scale) * Math.max(1, rows);
  if (capacity >= total) return { shown: total, hidden: 0 };
  const shown = Math.max(1, capacity - 1);
  return { shown, hidden: total - shown };
}

/**
 * Grouping key by provider — its label: pools and accounts of one provider
 * (z.ai, Antigravity) land in one group even if sources name it differently.
 */
export function providerKey(account: QuotaIndicator): string {
  return account.providerLabel;
}

/**
 * Keys of providers with more than one indicator on screen: only then is the
 * mnemonic letter needed (the person's word, 04-12).
 */
export function ambiguousKeys(items: readonly IndicatorItem[]): Set<string> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = providerKey(item.account);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) out.add(key);
  }
  return out;
}
