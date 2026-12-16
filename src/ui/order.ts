// User-defined order and hiding of indicators. Pure module.
// Order and visibility are addressed by the stable identity of an indicator, so they survive a
// change of source, a failure and a restart.
import type { Layout } from "../model.ts";
import type { IndicatorItem } from "./layout.ts";

export interface EditableItem {
  item: IndicatorItem;
  hidden: boolean;
}

const byUrgency = (a: IndicatorItem, b: IndicatorItem): number => {
  if (a.urgency !== b.urgency) return b.urgency - a.urgency;
  return a.account.identity < b.account.identity ? -1 : a.account.identity > b.account.identity ? 1 : 0;
};

/**
 * All indicators in display order: first those the user listed (in their
 * order), then new ones — by urgency. Vanished identities are ignored.
 */
export function editableList(items: readonly IndicatorItem[], layout: Layout): EditableItem[] {
  const rank = new Map<string, number>();
  layout.order.forEach((identity, index) => {
    if (!rank.has(identity)) rank.set(identity, index);
  });
  const hidden = new Set(layout.hidden);
  const known: EditableItem[] = [];
  const fresh: EditableItem[] = [];
  for (const item of items) {
    const entry: EditableItem = { item, hidden: hidden.has(item.account.identity) };
    if (rank.has(item.account.identity)) known.push(entry);
    else fresh.push(entry);
  }
  known.sort((a, b) => (rank.get(a.item.account.identity) ?? 0) - (rank.get(b.item.account.identity) ?? 0));
  fresh.sort((a, b) => byUrgency(a.item, b.item));
  return [...known, ...fresh];
}

/** What the overlay draws: the user's order without the hidden ones. */
export function visibleItems(items: readonly IndicatorItem[], layout: Layout): IndicatorItem[] {
  return editableList(items, layout)
    .filter((entry) => !entry.hidden)
    .map((entry) => entry.item);
}

/** Layout from the current settings-page list: order as on screen. */
export function layoutOf(entries: readonly { identity: string; hidden: boolean }[]): Layout {
  return {
    order: entries.map((entry) => entry.identity),
    hidden: entries.filter((entry) => entry.hidden).map((entry) => entry.identity),
  };
}

/** Swapping two neighbours in the settings-page list. */
export function moveEntry<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || to < 0 || from >= list.length || to >= list.length || from === to) return [...list];
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}
