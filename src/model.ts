// Shared types of the quota rings plugin. Pure module: neither bb nor React.

/** A quota window reduced to what the rings need. */
export type WindowKind = "five-hour" | "weekly" | "monthly" | "unknown";

export interface QuotaWindow {
  /** Stable key of the window within the account. */
  id: string;
  kind: WindowKind;
  /** Window label from the source ("5h", "week", "month", "Current session"). */
  label: string;
  /** Usage in percent, 0..100. */
  usedPercent: number;
  /** ISO reset time; null — the source did not provide one. */
  resetsAt: string | null;
  /** Window length in ms; null — could not be determined. */
  lengthMs: number | null;
  /** Pool within the provider (the model field at the sources); null — shared window. */
  pool: string | null;
}

/**
 * Why the values on screen are not the current answer of the source. Codes only:
 * the raw error text of a source is never published.
 */
export type StaleReason =
  /** The source plugin did not answer within the per-plugin timeout. */
  | "timeout"
  /** listResources of the source plugin failed. */
  | "list-error"
  /** getResource of this resource failed. */
  | "resource-error"
  /** The source (plugin, resource or built-in provider) is not in the current answer. */
  | "source-missing"
  /** The built-in usage call failed. */
  | "builtin-error"
  /** The source answered, but without data for this account. */
  | "source-no-data"
  /** The source answered with an observation older than the last successful one. */
  | "older-observation";

/** One indicator as a source reports it: a provider account (or a pool within an account). */
export interface QuotaAccount {
  /** Key of the indicator inside its source; changes when another source wins the merge. */
  id: string;
  source: "bb" | "plugin";
  /** id of the source plugin; null for the built-in bb usage. */
  pluginId: string | null;
  /** bb provider id — for the icon; may be missing from the bb catalog. */
  providerId: string;
  /** Human-readable provider name. */
  providerLabel: string;
  /** Account label (email, "main — primary"); null — nothing to show. */
  accountLabel: string | null;
  /** Opaque account key from the source (any format); null — the source did not provide one. */
  accountKey: string | null;
  /** Mnemonic letter on the badge (second account, pool); null — no badge. */
  mnemonic: string | null;
  /** ok — windows present; no-data — the source did not answer / was not polled. */
  status: "ok" | "no-data";
  /** Reason for no-data (for the tooltip). */
  statusText: string | null;
  windows: QuotaWindow[];
  /** Observation time of the source, ms; null — unknown. */
  observedAt: number | null;
}

/** One indicator as the plugin publishes it: an account plus its stable identity and freshness. */
export interface QuotaIndicator extends QuotaAccount {
  /** Opaque stable key of the indicator: order and visibility are kept by it. */
  identity: string;
  /** The values come from the last known good state, not from the current answer of the source. */
  stale: boolean;
  /** Why the state is stale; null when the values are current. */
  staleReason: StaleReason | null;
  /** Discovered after the initial migration and not yet acted on by the user. */
  isNew: boolean;
}

/** Order and hidden indicators set by the user on the settings page. */
export interface Layout {
  /** Indicator identities in the user's order; those missing from the list go last, by urgency. */
  order: string[];
  /** Identities of hidden indicators (account or pool). */
  hidden: string[];
}

/**
 * Realtime channel of a confirmed layout save: the server publishes it after the write, so every
 * open window applies the new order and visibility at once, without a snapshot.
 */
export const LAYOUT_CHANNEL = "layout";

/**
 * Realtime channel of confirmed settings: the payload carries the full stored values, so an open
 * overlay applies appearance and icon changes without waiting for its next quota snapshot.
 */
export const SETTINGS_CHANNEL = "settings";

/** What the overlay actually drew in the last sidebar window. */
export interface ScaleState {
  /** What the user asked for: size (1 or 2). */
  requested: number;
  /** What was drawn: size (1 or 2). */
  scale: number;
  /** How many rows the user asked for. */
  requestedRows: number;
  /** How many rows were drawn. */
  rows: number;
  /** Free strip under the footer, px; null — could not be measured. */
  free: number | null;
  /** 2x did not fit — 1x is shown. */
  downgraded: boolean;
  /** Observation moment, ms. */
  at: number;
}

/** Server response to the frontend. */
export interface Snapshot {
  accounts: QuotaIndicator[];
  /** Collection moment, ms. */
  fetchedAt: number;
  /** Layout as existing consumers see it: entries are `account.id` of the current rows. */
  layout: Layout;
  /**
   * The same order and visibility by identity — unambiguous even when two rows share one source
   * id. This is what the plugin's own overlay and settings page use.
   */
  identityLayout: Layout;
  /**
   * Revision of the stored layout this snapshot was built from: a save and a snapshot answer are
   * ordered by it, so an answer computed before a confirmed save never rolls the layout back.
   */
  layoutRevision: number;
  /** Effective plugin settings. */
  settings: Record<string, string | number | boolean>;
}
