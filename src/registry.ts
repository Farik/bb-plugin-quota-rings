// Registry of indicator identities, layout merging and layout migration. Server-side module:
// the public identity is a digest (src/stableId.ts), never the accountKey of a source.
//
// Rules:
// - an identity is matched by the opaque accountKey of the source, or by the source id of a known
//   resource — never by provider name or label;
// - a row that has never been confirmed by a key may be confirmed later (a known resource starts
//   sending an accountKey) without losing its position and visibility;
// - two explicitly different non-empty keys are two different accounts: the previous row stays,
//   the new one is appended.
import type { Layout, QuotaAccount, QuotaWindow } from "./model.ts";
import { identityKey, poolOf } from "./identity.ts";
import { stableId } from "./stableId.ts";

export const REGISTRY_KEY = "registry";
export const LAST_GOOD_PREFIX = "last-good:";

export interface SourceRef {
  kind: "bb" | "plugin";
  pluginId: string | null;
  providerId: string;
  /** Resource of the source plugin; null for built-in bb usage or when it cannot be derived. */
  resourceId: string | null;
}

export interface IdentityRecord {
  identity: string;
  /** Non-empty accountKey confirmed by a source; null — the row is not confirmed yet. */
  confirmedKey: string | null;
  /** Last source id (`account.id`) seen for this identity. */
  lastId: string;
  /** Last known source; null — a migrated row that has not been matched to a source yet. */
  source: SourceRef | null;
  providerLabel: string;
  firstSeenAt: number;
  /** Discovered after the initial migration; cleared only by an explicit user action on the row. */
  isNew: boolean;
}

export interface Registry {
  version: 2;
  /** The first collection has been reconciled: accounts seen then are not "new". */
  initialized: boolean;
  /** The stored layout has been converted to identities. */
  layoutMigrated: boolean;
  /** identity → record */
  records: Record<string, IdentityRecord>;
  /** identity key → identity */
  byKey: Record<string, string>;
  /** source id (`account.id`) → identity */
  bySourceId: Record<string, string>;
}

export function emptyRegistry(): Registry {
  return { version: 2, initialized: false, layoutMigrated: false, records: {}, byKey: {}, bySourceId: {} };
}

function strRecord(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value !== "") out[key] = value;
  }
  return out;
}

/** Storage → registry; anything unexpected falls back to an empty registry. */
export function parseRegistry(raw: unknown): Registry {
  if (typeof raw !== "object" || raw === null) return emptyRegistry();
  const source = raw as Partial<Registry>;
  if (source.version !== 2) return emptyRegistry();
  const records: Record<string, IdentityRecord> = {};
  const rawRecords = typeof source.records === "object" && source.records !== null ? (source.records as Record<string, unknown>) : {};
  for (const [identity, value] of Object.entries(rawRecords)) {
    const record = parseRecord(identity, value);
    if (record !== null) records[identity] = record;
  }
  return {
    version: 2,
    initialized: source.initialized === true,
    layoutMigrated: source.layoutMigrated === true,
    records,
    byKey: strRecord(source.byKey),
    bySourceId: strRecord(source.bySourceId),
  };
}

function parseRecord(identity: string, raw: unknown): IdentityRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Partial<IdentityRecord>;
  if (typeof value.lastId !== "string" || value.lastId === "") return null;
  const source = parseSource(value.source);
  return {
    identity,
    confirmedKey: typeof value.confirmedKey === "string" && value.confirmedKey !== "" ? value.confirmedKey : null,
    lastId: value.lastId,
    source,
    providerLabel: typeof value.providerLabel === "string" && value.providerLabel !== "" ? value.providerLabel : value.lastId,
    firstSeenAt: typeof value.firstSeenAt === "number" && Number.isFinite(value.firstSeenAt) ? value.firstSeenAt : 0,
    isNew: value.isNew === true,
  };
}

function parseSource(raw: unknown): SourceRef | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Partial<SourceRef>;
  if (value.kind !== "bb" && value.kind !== "plugin") return null;
  if (typeof value.providerId !== "string" || value.providerId === "") return null;
  return {
    kind: value.kind,
    pluginId: typeof value.pluginId === "string" && value.pluginId !== "" ? value.pluginId : null,
    providerId: value.providerId,
    resourceId: typeof value.resourceId === "string" && value.resourceId !== "" ? value.resourceId : null,
  };
}

/** Source of an indicator, derived from the account itself. */
export function sourceRefOf(account: QuotaAccount): SourceRef {
  if (account.source === "bb" || account.pluginId === null) {
    return { kind: "bb", pluginId: null, providerId: account.providerId, resourceId: null };
  }
  const prefix = `plugin:${account.pluginId}:`;
  const suffix = `:${poolOf(account) ?? "-"}`;
  const derived =
    account.id.startsWith(prefix) && account.id.length > prefix.length + suffix.length && account.id.endsWith(suffix)
      ? account.id.slice(prefix.length, account.id.length - suffix.length)
      : null;
  return { kind: "plugin", pluginId: account.pluginId, providerId: account.providerId, resourceId: derived };
}

export interface MatchResult {
  identity: string;
  /** A new row was created for this account. */
  created: boolean;
  /**
   * Another row already holds the key of this account and must be absorbed into the returned
   * identity: the migrated row of this very source id carries the saved position and visibility.
   */
  absorbed?: string;
}

/**
 * Identity of an account: by key first, then by the source id of a known resource.
 * A source id matches only when the keys do not contradict each other: a row without a confirmed
 * key may be confirmed now, a row with a different non-empty key is a different account.
 *
 * A migrated row that has not been matched to a source yet wins over a row another source created
 * for the same key: the match is confirmed by the source id of that very resource and by the shared
 * key — never by a name or a provider. No heuristic is applied while the key of the previous
 * resource is unknown.
 */
export function matchIdentity(registry: Registry, account: QuotaAccount): MatchResult {
  const key = identityKey(account);
  const keyOfAccount = account.accountKey !== null && account.accountKey !== "" ? account.accountKey : null;
  const byKeyId = registry.byKey[key];
  const byKey = byKeyId === undefined ? undefined : registry.records[byKeyId];
  const sourceId = registry.bySourceId[account.id];
  const candidate = sourceId === undefined ? undefined : registry.records[sourceId];

  if (candidate !== undefined && candidate.source === null) {
    // a migrated row of this source id: it keeps its saved order and visibility
    if (byKey !== undefined && byKey.identity !== candidate.identity) {
      return { identity: candidate.identity, created: false, absorbed: byKey.identity };
    }
    return { identity: candidate.identity, created: false };
  }
  if (byKey !== undefined) return { identity: byKey.identity, created: false };
  if (candidate !== undefined) {
    const compatible = keyOfAccount === null || candidate.confirmedKey === null || candidate.confirmedKey === keyOfAccount;
    if (compatible) return { identity: candidate.identity, created: false };
  }
  return { identity: stableId(key), created: true };
}

/**
 * Merge `sourceId` into `targetId`: the target keeps its identity (and with it its place in the
 * layout and its visibility) and takes over the indexes, the confirmed key and the source of the
 * absorbed row. The mark of the absorbed row does not survive.
 */
export function absorbRecord(registry: Registry, targetId: string, sourceId: string): void {
  const target = registry.records[targetId];
  const source = registry.records[sourceId];
  if (target === undefined || source === undefined || targetId === sourceId) return;
  for (const [key, identity] of Object.entries(registry.byKey)) {
    if (identity === sourceId) registry.byKey[key] = targetId;
  }
  for (const [id, identity] of Object.entries(registry.bySourceId)) {
    if (identity === sourceId) registry.bySourceId[id] = targetId;
  }
  if (target.confirmedKey === null) target.confirmedKey = source.confirmedKey;
  if (target.source === null) target.source = source.source;
  target.firstSeenAt = Math.min(target.firstSeenAt, source.firstSeenAt);
  delete registry.records[sourceId];
}

/** Layout after an absorbed identity: its entries become entries of the target, without duplicates. */
export function remapLayout(layout: Layout, from: string, to: string): Layout {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const id of layout.order) {
    const next = id === from ? to : id;
    if (seen.has(next)) continue;
    seen.add(next);
    order.push(next);
  }
  const hidden = [...new Set(layout.hidden.map((id) => (id === from ? to : id)))];
  return { order, hidden };
}

/** Forget a row that turned out never to have been an account (a placeholder of a first failure). */
export function retireRecord(registry: Registry, identity: string): void {
  delete registry.records[identity];
  for (const [key, id] of Object.entries(registry.byKey)) {
    if (id === identity) delete registry.byKey[key];
  }
  for (const [id, mapped] of Object.entries(registry.bySourceId)) {
    if (mapped === identity) delete registry.bySourceId[id];
  }
}

/** Layout without an identity that no longer exists. */
export function dropFromLayout(layout: Layout, identity: string): Layout {
  return { order: layout.order.filter((id) => id !== identity), hidden: layout.hidden.filter((id) => id !== identity) };
}

/**
 * Layout after a row is replaced by the rows that take its place (a placeholder of a first failure
 * replaced by the confirmed rows of the same resource): they stand where it stood, and they
 * inherit its visibility.
 */
export function inheritLayout(layout: Layout, from: string, to: readonly string[]): Layout {
  const targets = to.filter((id) => id !== from);
  if (targets.length === 0) return layout;
  const order: string[] = [];
  const seen = new Set<string>();
  const placed = layout.order.includes(from);
  for (const id of layout.order) {
    if (id === from) {
      for (const target of targets) {
        if (seen.has(target)) continue;
        seen.add(target);
        order.push(target);
      }
      continue;
    }
    if (targets.includes(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  if (!placed) {
    for (const target of targets) {
      if (seen.has(target)) continue;
      seen.add(target);
      order.push(target);
    }
  }
  const hidden = new Set(layout.hidden);
  const wasHidden = hidden.delete(from);
  if (wasHidden) for (const target of targets) hidden.add(target);
  return { order, hidden: [...hidden] };
}

/** Identity behind a value a caller sent: an identity itself or a source id (`account.id`). */
export function identityOfValue(registry: Registry, value: string): string | null {
  if (registry.records[value] !== undefined) return value;
  const bySource = registry.bySourceId[value];
  return bySource !== undefined && registry.records[bySource] !== undefined ? bySource : null;
}

/**
 * Stored layout with every entry that is a source id replaced by the identity behind it, so a
 * save that arrived before the row was known still applies once the row appears.
 */
export function normalizeLayout(registry: Registry, layout: Layout): Layout {
  const map = (value: string): string => identityOfValue(registry, value) ?? value;
  const order: string[] = [];
  const seen = new Set<string>();
  for (const value of layout.order) {
    const next = map(value);
    if (seen.has(next)) continue;
    seen.add(next);
    order.push(next);
  }
  return { order, hidden: [...new Set(layout.hidden.map(map))] };
}

/** Register an account under its identity: source, label and the reverse indexes. */
export function bindAccount(registry: Registry, account: QuotaAccount, identity: string, nowMs: number): void {
  const key = identityKey(account);
  const confirmed = account.accountKey !== null && account.accountKey !== "" ? account.accountKey : null;
  const existing = registry.records[identity];
  const record: IdentityRecord =
    existing ??
    ({
      identity,
      confirmedKey: null,
      lastId: account.id,
      source: null,
      providerLabel: account.providerLabel,
      firstSeenAt: nowMs,
      isNew: registry.initialized,
    } satisfies IdentityRecord);
  record.lastId = account.id;
  record.source = sourceRefOf(account);
  record.providerLabel = account.providerLabel;
  // a key never disappears from a confirmed row: the source may stop sending it
  if (confirmed !== null) record.confirmedKey = confirmed;
  registry.records[identity] = record;
  registry.byKey[key] = identity;
  registry.bySourceId[account.id] = identity;
}

/** Clear the "new" mark of the rows the user has explicitly acted on. */
export function clearNew(registry: Registry, identities: readonly string[]): number {
  let cleared = 0;
  for (const identity of identities) {
    const record = registry.records[identity];
    if (record !== undefined && record.isNew) {
      record.isNew = false;
      cleared += 1;
    }
  }
  return cleared;
}

/** Last known good values of an indicator: only what the rings draw. */
export interface LastGood {
  providerId: string;
  providerLabel: string;
  accountLabel: string | null;
  mnemonic: string | null;
  windows: QuotaWindow[];
  observedAt: number | null;
}

export function lastGoodOf(account: QuotaAccount): LastGood {
  return {
    providerId: account.providerId,
    providerLabel: account.providerLabel,
    accountLabel: account.accountLabel,
    mnemonic: account.mnemonic,
    windows: account.windows,
    observedAt: account.observedAt,
  };
}

export function parseLastGood(raw: unknown): LastGood | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Partial<LastGood>;
  if (!Array.isArray(value.windows)) return null;
  return {
    providerId: typeof value.providerId === "string" ? value.providerId : "",
    providerLabel: typeof value.providerLabel === "string" && value.providerLabel !== "" ? value.providerLabel : "",
    accountLabel: typeof value.accountLabel === "string" ? value.accountLabel : null,
    mnemonic: typeof value.mnemonic === "string" ? value.mnemonic : null,
    windows: value.windows as QuotaWindow[],
    observedAt: typeof value.observedAt === "number" && Number.isFinite(value.observedAt) ? value.observedAt : null,
  };
}

/**
 * A later snapshot must not roll the last known good state back: an older observation does not
 * replace a newer one. Values without an observation time are always accepted.
 */
export function shouldStoreLastGood(stored: LastGood | null, incoming: LastGood): boolean {
  if (stored === null) return true;
  if (stored.observedAt === null || incoming.observedAt === null) return true;
  return incoming.observedAt >= stored.observedAt;
}

/**
 * Layout after a settings-page save. The rows the page sent keep the order it sent; rows that are
 * in the stored layout but absent from the input (a source failed between the snapshot and the
 * save, or an unmatched legacy row) stay where they were, right after the row they followed.
 */
export function mergeLayout(stored: Layout, input: Layout): Layout {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const id of input.order) {
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  const inputSet = new Set(order);
  const groups = new Map<string | null, string[]>();
  let anchor: string | null = null;
  for (const id of stored.order) {
    if (id === "" || seen.has(id)) {
      if (inputSet.has(id)) anchor = id;
      continue;
    }
    seen.add(id);
    const group = groups.get(anchor);
    if (group === undefined) groups.set(anchor, [id]);
    else group.push(id);
  }
  const merged: string[] = [...(groups.get(null) ?? [])];
  for (const id of order) {
    merged.push(id);
    const group = groups.get(id);
    if (group !== undefined) merged.push(...group);
  }
  // A row the caller listed in `hidden` is hidden even when it sent no order for it; a row the
  // caller did not mention at all keeps the visibility it had.
  const hiddenInput = new Set(input.hidden);
  const hidden: string[] = [];
  const hiddenSeen = new Set<string>();
  const addHidden = (id: string): void => {
    if (hiddenSeen.has(id)) return;
    hiddenSeen.add(id);
    hidden.push(id);
  };
  for (const id of merged) {
    if (hiddenInput.has(id)) addHidden(id);
    else if (!inputSet.has(id) && stored.hidden.includes(id)) addHidden(id);
  }
  for (const id of input.hidden) addHidden(id);
  return { order: merged, hidden };
}

/**
 * One-time conversion of a layout stored with source ids into identities. Ids that cannot be
 * matched to a source yet become rows of their own — shown as "no data" until a reliable match —
 * and are never marked as new.
 */
export function migrateLayout(registry: Registry, layout: Layout, nowMs: number): Layout {
  const convert = (id: string): string => {
    const known = registry.bySourceId[id];
    if (known !== undefined && registry.records[known] !== undefined) return known;
    const identity = stableId(`legacy:${id}`);
    if (registry.records[identity] === undefined) {
      registry.records[identity] = {
        identity,
        confirmedKey: null,
        lastId: id,
        source: null,
        providerLabel: id,
        firstSeenAt: nowMs,
        isNew: false,
      };
    }
    registry.bySourceId[id] = identity;
    return identity;
  };
  const order: string[] = [];
  const seen = new Set<string>();
  for (const id of [...layout.order, ...layout.hidden]) {
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    order.push(convert(id));
  }
  const hidden = layout.hidden.filter((id) => id !== "").map(convert);
  registry.layoutMigrated = true;
  return { order: [...new Set(order)], hidden: [...new Set(hidden)] };
}
