// The confirmed layout pair on screen and which layout answer may be drawn.
//
// The stored layout carries a monotonic revision, and one revision describes exactly one confirmed
// state: its layout, its identities and nothing else. So a snapshot answer and the answer of a
// confirmed save are comparable:
// - a snapshot computed before a confirmed save is older and must not roll the layout back;
// - a snapshot computed after the save carries the newer revision of the state it just committed
//   (a retired placeholder handed its hidden flag to the rows that replaced it), so it is drawn
//   together with its accounts;
// - two quick saves produce two revisions, and an earlier answer that arrives last is ignored;
// - the identities come from the state itself, never from `layout.order`: an explicit reset
//   empties the order while the rows remain, and a row beyond the pinning boundary may be known
//   without being in the order. A row of an older answer that the confirmed state no longer has
//   (a retired placeholder) is dropped at once; the rows that remain keep their marks and values.
import type { Layout } from "../model.ts";

export interface LayoutPair {
  layout: Layout;
  revision: number;
  /** Identities of the confirmed state of this revision — the registry, not the order. */
  identities: Iterable<string>;
}

export interface DrawnLayout {
  /** Revision of the pair on screen; -1 — nothing is drawn yet. */
  readonly revision: number;
  /** The layout of that pair; null — nothing is drawn yet. */
  readonly layout: Layout | null;
  /** Identities of the confirmed state that pair describes. */
  readonly identities: ReadonlySet<string>;
  /** May a pair carrying this revision be drawn? The same revision is drawn again unchanged. */
  accepts(revision: number): boolean;
  /** Remember the pair that is now on screen. */
  apply(pair: LayoutPair): void;
  /** The rows that the confirmed state still has: everything else belongs to a past state. */
  known<T extends { identity: string }>(accounts: readonly T[]): T[];
}

export function createDrawnLayout(): DrawnLayout {
  let revision = -1;
  let layout: Layout | null = null;
  let identities = new Set<string>();
  return {
    get revision() {
      return revision;
    },
    get layout() {
      return layout;
    },
    get identities() {
      return identities;
    },
    accepts: (next: number) => next >= revision,
    apply: (pair: LayoutPair) => {
      layout = pair.layout;
      revision = pair.revision;
      identities = new Set(pair.identities);
    },
    known: (accounts) => accounts.filter((account) => identities.has(account.identity)),
  };
}
