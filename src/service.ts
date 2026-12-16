// Snapshot service: collection, stable identities, last known good state, layout and settings.
// Server side. Every dependency is injected, so the normal path and a restart on the same storage
// can be exercised without bb (tests/service.test.ts).
//
// Invariants:
// - order and visibility are addressed by the stable identity, never by the source id; the public
//   layout (snapshot, CLI, layout_set) is expressed in source ids for existing consumers;
// - the registry and the layout live in ONE value, so a write is atomic: a failed write leaves the
//   previous state untouched and the one-time migration of a previous layout is simply repeated;
// - a new account is pinned at the end of the saved order in the same write; with an empty order
//   the first snapshot fixes the base order;
// - a failure keeps the pinned row in place with its last known good values and a stale mark;
//   a row without history shows "no data";
// - the history of an absorbed row reaches the surviving identity before the state that forgets
//   the old row is stored; the old entry is deleted only after both steps succeeded, so a failed
//   move leaves the previous state and the previous entry readable and the merge is repeated;
// - only a successful answer is stored as the last known good state, never an older one, and an
//   answer older than the stored one is not drawn over it;
// - every read-modify-write runs under one lock: two parallel snapshots, a late answer after a
//   deadline and a layout edit during discovery cannot roll state or visibility back;
// - a deadline applies to every call on its own: a slow resource does not discard the answers of
//   the other resources of the same plugin, and a late answer changes nothing.
import {
  builtinFromRaw,
  discoverSourcesDetailed,
  listPluginResources,
  readResourceOutcome,
  type Discovery,
  type ResourceInfo,
  type UsageApi,
} from "./collect.ts";
import { dedupeAccounts } from "./dedupe.ts";
import { resourceAccounts } from "./accounts.ts";
import { selectRings } from "./rings.ts";
import { sortByUrgency, urgencyOf, type IndicatorItem } from "./ui/layout.ts";
import { SnapshotCache } from "./snapshotCache.ts";
import { mergeSettings, migrateSettings, parseSettings, type Settings } from "./settings.ts";
import type { Layout, QuotaAccount, QuotaIndicator, Snapshot, StaleReason } from "./model.ts";
import {
  absorbRecord,
  bindAccount,
  clearNew,
  dropFromLayout,
  identityOfValue,
  inheritLayout,
  LAST_GOOD_PREFIX,
  lastGoodOf,
  matchIdentity,
  mergeLayout,
  migrateLayout,
  normalizeLayout,
  parseLastGood,
  parseRegistry,
  REGISTRY_KEY,
  remapLayout,
  retireRecord,
  shouldStoreLastGood,
  sourceRefOf,
  type IdentityRecord,
  type LastGood,
  type Registry,
} from "./registry.ts";

export const SETTINGS_KEY = "settings";
/** Previous keys: read once, when the single state value does not exist yet. */
export const LAYOUT_KEY = "layout";
export const STATE_KEY = "state";
/** Snapshot cache: slightly less than the frontend interval (5 minutes). */
export const SNAPSHOT_TTL_MS = 270_000;
/** Deadline of a single call to a source plugin: a hung call must not delay the others. */
export const PLUGIN_TIMEOUT_MS = 5_000;
/**
 * The layout is bounded by the wire contract (IDS_MAX in server.ts). The service pins new rows
 * only up to this boundary and refuses a save that would exceed it, instead of dropping rows.
 */
export const LAYOUT_MAX = 200;
/**
 * A value in the plugin storage is limited to 256 KB (SDK: "values ≤256KB each"). The state and
 * the last known good values are written whole, so they are skipped — with a warning — above this
 * size instead of failing the write.
 */
export const VALUE_SOFT_LIMIT_BYTES = 200_000;

const STATE_VERSION = 3;

interface State {
  version: number;
  registry: Registry;
  layout: Layout;
  /**
   * Monotonic revision of the stored layout: it grows with every confirmed layout change, so a
   * snapshot and a signal answer can be ordered. A state written before the field existed is 0.
   */
  layoutRevision: number;
}

function tooLarge(value: unknown): boolean {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "", "utf8") > VALUE_SOFT_LIMIT_BYTES;
  } catch {
    return true;
  }
}

function parseLayout(raw: unknown): Layout {
  const value = typeof raw === "object" && raw !== null ? (raw as Partial<Layout>) : {};
  const strings = (list: unknown): string[] =>
    Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && id !== "") : [];
  return { order: strings(value.order), hidden: strings(value.hidden) };
}

function parseState(raw: unknown): State | null {
  if (typeof raw !== "object" || raw === null) return null;
  const value = raw as Partial<State>;
  if (value.version !== STATE_VERSION) return null;
  return {
    version: STATE_VERSION,
    registry: parseRegistry(value.registry),
    layout: parseLayout(value.layout),
    layoutRevision:
      typeof value.layoutRevision === "number" && Number.isFinite(value.layoutRevision) && value.layoutRevision >= 0 ? value.layoutRevision : 0,
  };
}

export interface KvLike {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ServiceOptions {
  api: UsageApi;
  kv: KvLike;
  now?: () => number;
  ttlMs?: number;
  pluginTimeoutMs?: number;
  /** Source plugins that must not be read (kept for callers that disable sources). */
  disabled?: readonly string[];
  /** Previous declarative bb settings, read once on the first run. */
  readLegacySettings?: () => Promise<unknown>;
  log?: { warn(message: string): void };
  /** Called after a settings change that was written successfully. */
  onSettingsChanged?: (next: Settings, previous: Settings) => void;
}

export interface LayoutInput {
  order: string[];
  hidden: string[];
  /** Rows the user acted on in this save (source ids or identities); absent — a full save. */
  touched?: readonly string[];
  /** The operation moved a row: the order is applied for the touched rows only. */
  reorder?: boolean;
}

export interface QuotaService {
  snapshot(): Promise<Snapshot>;
  readLayout(): Promise<Layout>;
  /**
   * One confirmed state, read from the single state value and never from a source: the layout by
   * identity, its revision, and the identities that state knows (not only the ones in the order).
   */
  readIdentityLayout(): Promise<{ layout: Layout; revision: number; identities: string[] }>;
  setLayout(input: LayoutInput): Promise<Layout>;
  resetLayout(): Promise<void>;
  readSettings(): Promise<Settings>;
  setSettings(patch: unknown): Promise<Settings>;
  clear(): void;
}

interface ResourceCollection {
  info: ResourceInfo;
  /** getResource answered (with data or with "no data"). */
  answered: boolean;
  /** The call did not finish within the deadline. */
  timedOut: boolean;
  accounts: QuotaAccount[];
}

interface PluginCollection {
  pluginId: string;
  /** listResources answered with a list. */
  listed: boolean;
  /** Why the plugin listed nothing: the call failed or did not finish in time. */
  failure: StaleReason | null;
  resources: ResourceCollection[];
}

interface Collection {
  discovery: Discovery;
  plugins: Map<string, PluginCollection>;
  builtin: { ok: boolean; accounts: QuotaAccount[]; providers: Set<string> };
}

const NO_DATA_TEXT: Record<string, string> = {
  timeout: "the source did not answer in time",
  "list-error": "the source did not list its resources",
  "resource-error": "the source did not answer for this account",
  "source-missing": "the source is not in the current answer",
  "builtin-error": "built-in usage did not answer",
  unmatched: "not matched to a source yet",
};

/**
 * The answer that comes after the deadline is ignored: the outcome is fixed at the first
 * settlement, so a late answer can change neither the snapshot nor the stored state.
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<{ ok: true; value: T } | { ok: false }> {
  const guarded = work.then(
    (value) => ({ ok: true as const, value }),
    () => ({ ok: false as const }),
  );
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false }), ms);
    guarded.then((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

export function createQuotaService(options: ServiceOptions): QuotaService {
  const { api, kv } = options;
  const nowMs = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? SNAPSHOT_TTL_MS;
  const pluginTimeoutMs = options.pluginTimeoutMs ?? PLUGIN_TIMEOUT_MS;
  const disabled = options.disabled ?? [];
  const warn = (message: string) => options.log?.warn(message);

  const cache = new SnapshotCache<Snapshot>();
  let inflight: Promise<Snapshot> | null = null;
  let settingsReady: Promise<void> | null = null;
  /** One lock for every read-modify-write of the state and the settings. */
  let lock: Promise<unknown> = Promise.resolve();

  function withLock<T>(work: () => Promise<T>): Promise<T> {
    const run = lock.then(work, work);
    lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  // --- state: registry + layout in one value ---

  async function readState(): Promise<State> {
    const parsed = parseState(await kv.get(STATE_KEY));
    if (parsed !== null) return parsed;
    // Previous keys. The conversion of source ids happens in memory only: nothing is written
    // until the whole state is stored at once, so a failed write leaves the previous layout
    // untouched and the conversion is repeated on the next run.
    const registry = parseRegistry(await kv.get(REGISTRY_KEY));
    const layout = parseLayout(await kv.get(LAYOUT_KEY));
    return { version: STATE_VERSION, registry, layout: registry.layoutMigrated ? layout : migrateLayout(registry, layout, nowMs()), layoutRevision: 0 };
  }

  async function saveState(state: State): Promise<boolean> {
    if (tooLarge(state)) {
      warn("state was not stored: the value exceeds the storage limit");
      return false;
    }
    try {
      await kv.set(STATE_KEY, state);
      return true;
    } catch (cause) {
      warn(`state was not stored: ${cause instanceof Error ? cause.message : "unknown error"}`);
      return false;
    }
  }

  /**
   * The layout as existing consumers see it: the source id of the row this snapshot actually
   * returns for an identity — not the id of whichever source was processed last.
   */
  function publicLayout(state: State): Layout {
    const idOf = (value: string): string | null => {
      const identity = identityOfValue(state.registry, value);
      if (identity === null) return null;
      return lastRowIds.get(identity) ?? state.registry.records[identity]?.lastId ?? null;
    };
    const map = (list: readonly string[]): string[] => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const value of list) {
        const id = idOf(value);
        if (id === null || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
      // the wire contract bounds the list; the stored order keeps every entry
      return out.slice(0, LAYOUT_MAX);
    };
    return { order: map(state.layout.order), hidden: map(state.layout.hidden) };
  }

  /** identity → source id of the row returned by the last snapshot. */
  const lastRowIds = new Map<string, string>();

  /** The stored order and visibility by identity — what the plugin's own UI reads. */
  function identityLayout(state: State): Layout {
    return { order: state.layout.order.slice(0, LAYOUT_MAX), hidden: state.layout.hidden.slice(0, LAYOUT_MAX) };
  }

  async function migrateOnce(): Promise<void> {
    const stored = await kv.get(SETTINGS_KEY);
    if (stored !== null && stored !== undefined) return;
    let previous: unknown = {};
    try {
      previous = options.readLegacySettings ? await options.readLegacySettings() : {};
    } catch {
      previous = {};
    }
    const record = typeof previous === "object" && previous !== null ? ((previous as { settings?: unknown }).settings ?? previous) : {};
    await kv.set(SETTINGS_KEY, migrateSettings(record));
  }

  async function readSettings(): Promise<Settings> {
    if (settingsReady === null) settingsReady = migrateOnce();
    await settingsReady;
    return parseSettings(await kv.get(SETTINGS_KEY));
  }

  /**
   * History moves that wait for the state to be committed. Nothing is deleted while the entries
   * are being prepared, so a failed write leaves the previous reading where it was.
   */
  const pendingHistory = new Map<string, string[]>();

  /**
   * The best history known for an identity: its own entry plus the entries of the rows absorbed
   * into it — including a chain of absorptions made within one snapshot, where the first source
   * is only reachable through the intermediate identity.
   */
  async function readLastGood(identity: string): Promise<LastGood | null> {
    return bestHistory(identity, new Set());
  }

  async function bestHistory(identity: string, seen: Set<string>): Promise<LastGood | null> {
    if (seen.has(identity)) return null;
    seen.add(identity);
    let best = parseLastGood(await kv.get(LAST_GOOD_PREFIX + identity));
    for (const source of pendingHistory.get(identity) ?? []) {
      const candidate = await bestHistory(source, seen);
      if (candidate !== null && shouldStoreLastGood(best, candidate)) best = candidate;
    }
    return best;
  }

  /**
   * Put the history of the absorbed rows under the surviving identities before the state that
   * forgets the old rows is stored. The step is additive: no entry is deleted here. A false
   * result means the state must not be committed — it would drop the old rows while their history
   * still lives only under the old keys.
   */
  async function prepareHistory(): Promise<boolean> {
    let prepared = true;
    for (const to of pendingHistory.keys()) {
      const incoming = await bestHistory(to, new Set());
      if (incoming === null) continue;
      if (tooLarge(incoming)) {
        warn("last known good state was not moved: the value exceeds the storage limit");
        prepared = false;
        continue;
      }
      try {
        const existing = parseLastGood(await kv.get(LAST_GOOD_PREFIX + to));
        if (shouldStoreLastGood(existing, incoming)) await kv.set(LAST_GOOD_PREFIX + to, incoming);
      } catch (cause) {
        warn(`last known good state was not moved: ${cause instanceof Error ? cause.message : "unknown error"}`);
        prepared = false;
      }
    }
    return prepared;
  }

  /**
   * Delete the entries of the absorbed rows: only once their history reached the surviving
   * identity and the state that forgets them is stored. A failed delete leaves an unreferenced
   * entry, never a lost reading.
   */
  async function commitHistory(): Promise<void> {
    for (const sources of pendingHistory.values()) {
      for (const from of sources) {
        try {
          await kv.delete(LAST_GOOD_PREFIX + from);
        } catch (cause) {
          warn(`last known good state was not deleted: ${cause instanceof Error ? cause.message : "unknown error"}`);
        }
      }
    }
    pendingHistory.clear();
  }

  // --- collection: outside the lock, so a slow source never blocks a settings edit ---

  async function collectResource(pluginId: string, info: ResourceInfo, isPrimary: boolean): Promise<ResourceCollection> {
    const result = await withDeadline(readResourceOutcome(api, pluginId, info, isPrimary), pluginTimeoutMs);
    if (!result.ok) return { info, answered: false, timedOut: true, accounts: [] };
    return { info, answered: result.value.answered, timedOut: false, accounts: result.value.accounts };
  }

  async function collectPlugin(pluginId: string): Promise<PluginCollection> {
    const listed = await withDeadline(listPluginResources(api, pluginId), pluginTimeoutMs);
    if (!listed.ok) return { pluginId, listed: false, failure: "timeout", resources: [] };
    if (!listed.value.listed) return { pluginId, listed: false, failure: "list-error", resources: [] };
    // every resource has its own deadline: a slow one does not discard the answers of the others
    const resources = await Promise.all(listed.value.resources.map((info, index) => collectResource(pluginId, info, index === 0)));
    return { pluginId, listed: true, failure: null, resources };
  }

  async function collect(): Promise<Collection> {
    const discovery = await discoverSourcesDetailed(api, disabled);
    const [builtin, plugins] = await Promise.all([
      api
        .usageLimits({ refresh: false })
        .then((value) => ({ ok: true, value }))
        .catch(() => ({ ok: false, value: {} as unknown })),
      Promise.all(discovery.ids.map((pluginId) => collectPlugin(pluginId))),
    ]);
    const raw = builtin.ok ? builtin.value : {};
    const entries = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const map = new Map<string, PluginCollection>();
    discovery.ids.forEach((pluginId, index) => {
      const outcome = plugins[index];
      if (outcome !== undefined) map.set(pluginId, outcome);
    });
    return {
      discovery,
      plugins: map,
      builtin: { ok: builtin.ok, accounts: builtin.ok ? builtinFromRaw(raw) : [], providers: new Set(Object.keys(entries)) },
    };
  }

  // --- reconciliation: inside the lock ---

  function failureOf(record: IdentityRecord, registry: Registry, collection: Collection): { reason: StaleReason | null; unmatched: boolean } {
    const source = record.source;
    if (source === null) return { reason: null, unmatched: true };
    // the source id now belongs to another row: this row keeps its place and its last state
    if (registry.bySourceId[record.lastId] !== record.identity) return { reason: "source-missing", unmatched: false };
    if (source.kind === "bb") {
      if (!collection.builtin.ok) return { reason: "builtin-error", unmatched: false };
      if (!collection.builtin.providers.has(source.providerId)) return { reason: "source-missing", unmatched: false };
      return { reason: null, unmatched: false };
    }
    const pluginId = source.pluginId;
    if (pluginId === null || !collection.discovery.ok || !collection.discovery.ids.includes(pluginId)) {
      return { reason: "source-missing", unmatched: false };
    }
    const plugin = collection.plugins.get(pluginId);
    if (plugin === undefined) return { reason: "source-missing", unmatched: false };
    if (!plugin.listed) return { reason: plugin.failure ?? "list-error", unmatched: false };
    const resource = source.resourceId === null ? undefined : plugin.resources.find((entry) => entry.info.id === source.resourceId);
    if (resource === undefined) return { reason: "source-missing", unmatched: false };
    if (!resource.answered) return { reason: resource.timedOut ? "timeout" : "resource-error", unmatched: false };
    return { reason: null, unmatched: false };
  }

  function freshRow(account: QuotaAccount, record: IdentityRecord): QuotaIndicator {
    return { ...account, identity: record.identity, stale: false, staleReason: null, isNew: record.isNew };
  }

  function staleRow(record: IdentityRecord, lastGood: LastGood, reason: StaleReason): QuotaIndicator {
    return {
      id: record.lastId,
      identity: record.identity,
      source: record.source?.kind ?? (record.lastId.startsWith("bb:") ? "bb" : "plugin"),
      pluginId: record.source?.pluginId ?? null,
      providerId: lastGood.providerId,
      providerLabel: lastGood.providerLabel === "" ? record.providerLabel : lastGood.providerLabel,
      accountLabel: lastGood.accountLabel,
      // the key of the source is not republished from the stored state
      accountKey: null,
      mnemonic: lastGood.mnemonic,
      status: "ok",
      statusText: null,
      windows: lastGood.windows,
      observedAt: lastGood.observedAt,
      stale: true,
      staleReason: reason,
      isNew: record.isNew,
    };
  }

  function noDataRow(record: IdentityRecord, account: QuotaAccount | null, text: string): QuotaIndicator {
    if (account !== null) {
      return { ...account, identity: record.identity, stale: false, staleReason: null, isNew: record.isNew };
    }
    return {
      id: record.lastId,
      identity: record.identity,
      source: record.source?.kind ?? (record.lastId.startsWith("bb:") ? "bb" : "plugin"),
      pluginId: record.source?.pluginId ?? null,
      providerId: record.source?.providerId ?? record.lastId,
      providerLabel: record.providerLabel,
      accountLabel: null,
      accountKey: null,
      mnemonic: null,
      status: "no-data",
      statusText: text,
      windows: [],
      observedAt: null,
      stale: false,
      staleReason: null,
      isNew: record.isNew,
    };
  }

  /** Better of two fresh accounts of one identity: data beats "no data", then the freshest. */
  function betterFresh(a: QuotaAccount, b: QuotaAccount): QuotaAccount {
    const aOk = a.status === "ok";
    const bOk = b.status === "ok";
    if (aOk !== bOk) return aOk ? a : b;
    const ta = a.observedAt ?? Number.NEGATIVE_INFINITY;
    const tb = b.observedAt ?? Number.NEGATIVE_INFINITY;
    return ta >= tb ? a : b;
  }

  /** A fresh answer for a known row: an older answer is not drawn over the last known good one. */
  async function freshOrStale(record: IdentityRecord, account: QuotaAccount): Promise<QuotaIndicator> {
    const lastGood = await readLastGood(record.identity);
    if (account.status !== "ok") {
      // the source answered without data for this account: the last known values stay, marked
      return lastGood !== null ? staleRow(record, lastGood, "source-no-data") : freshRow(account, record);
    }
    // an answer older than the last successful one is not drawn over it
    if (lastGood !== null && lastGood.observedAt !== null && account.observedAt !== null && account.observedAt < lastGood.observedAt) {
      return staleRow(record, lastGood, "older-observation");
    }
    return freshRow(account, record);
  }

  /** Why a stored row has no fresh answer on screen. */
  function missingText(failure: { reason: StaleReason | null; unmatched: boolean }): string {
    if (failure.unmatched) return NO_DATA_TEXT.unmatched as string;
    return failure.reason !== null ? (NO_DATA_TEXT[failure.reason] as string) : "the source has no data for this account";
  }

  /**
   * The pair that is still confirmed when the state could not be stored: the identities and the
   * layout of the stored state, with the fresh answers that map to them directly. A row that
   * exists only in the refused attempt is not published, and a merge it wanted is not applied; a
   * confirmed row without a fresh answer keeps its last known good values with a stale mark.
   */
  async function confirmedPair(committed: State, collected: readonly QuotaAccount[], collection: Collection): Promise<{ rows: QuotaIndicator[]; layout: Layout }> {
    const fresh = new Map<string, QuotaAccount>();
    for (const account of dedupeAccounts(collected)) {
      const match = matchIdentity(committed.registry, account);
      if (match.absorbed !== undefined) continue;
      if (committed.registry.records[match.identity] === undefined) continue;
      const current = fresh.get(match.identity);
      fresh.set(match.identity, current === undefined ? account : betterFresh(current, account));
    }
    const rows: QuotaIndicator[] = [];
    const ids = new Map<string, string>();
    for (const record of Object.values(committed.registry.records)) {
      const account = fresh.get(record.identity);
      let row: QuotaIndicator;
      if (account !== undefined) {
        row = await freshOrStale(record, account);
      } else {
        const failure = failureOf(record, committed.registry, collection);
        const lastGood = await readLastGood(record.identity);
        row =
          lastGood !== null && !failure.unmatched
            ? staleRow(record, lastGood, failure.reason ?? "source-no-data")
            : noDataRow(record, null, missingText(failure));
      }
      rows.push(row);
      ids.set(record.identity, row.id);
    }
    const project = (list: readonly string[]): string[] => {
      const out: string[] = [];
      const seen = new Set<string>();
      for (const value of list) {
        const identity = identityOfValue(committed.registry, value);
        if (identity === null) continue;
        const id = ids.get(identity) ?? committed.registry.records[identity]?.lastId ?? null;
        if (id === null || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
      return out.slice(0, LAYOUT_MAX);
    };
    return { rows, layout: { order: project(committed.layout.order), hidden: project(committed.layout.hidden) } };
  }

  function knownResource(registry: Registry, pluginId: string, resourceId: string): boolean {
    return Object.values(registry.records).some(
      (record) => record.source?.kind === "plugin" && record.source.pluginId === pluginId && record.source.resourceId === resourceId,
    );
  }

  /** A listed resource that did not answer and has no rows yet: one "no data" row, no pools. */
  function placeholderAccounts(pluginId: string, info: ResourceInfo, isPrimary: boolean, timedOut: boolean): QuotaAccount[] {
    return resourceAccounts({
      pluginId,
      resourceId: info.id,
      resourceLabel: info.label,
      providerId: info.providerId ?? pluginId,
      accountKey: info.accountKey,
      isPrimary,
      raw: { status: "error", message: timedOut ? NO_DATA_TEXT.timeout : NO_DATA_TEXT["resource-error"] },
      observedAt: null,
    });
  }

  function scheduleHistory(from: string, to: string): void {
    const sources = pendingHistory.get(to);
    if (sources === undefined) pendingHistory.set(to, [from]);
    else sources.push(from);
  }

  async function reconcile(collection: Collection): Promise<{ rows: QuotaIndicator[]; layout: Layout; identityLayout: Layout; settings: Settings; layoutRevision: number }> {
    pendingHistory.clear();
    const state = await readState();
    const registry = state.registry;
    const before = JSON.stringify(state);
    const storedLayout = JSON.stringify(state.layout);
    const storedRevision = state.layoutRevision;
    const now = nowMs();
    const settings = await readSettings();

    // Every account of every source gets its identity. A source id that now carries a different
    // non-empty key is rebound to a new row, and the previous row stays where it was. A resource
    // that did not answer contributes no account: its rows come from the stored state.
    const collected: QuotaAccount[] = [...collection.builtin.accounts];
    for (const plugin of collection.plugins.values()) {
      for (const resource of plugin.resources) {
        if (!resource.answered) continue;
        // an answered "no data" for a resource whose rows are already known adds no row: the
        // known rows keep their place, with their last values marked as stale
        const answeredWithoutData = resource.accounts.every((account) => account.status !== "ok");
        if (answeredWithoutData && knownResource(registry, plugin.pluginId, resource.info.id)) continue;
        collected.push(...resource.accounts);
      }
    }
    for (const plugin of collection.plugins.values()) {
      for (const [index, resource] of plugin.resources.entries()) {
        if (resource.answered || knownResource(registry, plugin.pluginId, resource.info.id)) continue;
        collected.push(...placeholderAccounts(plugin.pluginId, resource.info, index === 0, resource.timedOut));
      }
    }

    const identityOf = new Map<QuotaAccount, string>();
    const absorbed: Array<[string, string]> = [];
    for (const account of collected) {
      const match = matchIdentity(registry, account);
      if (match.absorbed !== undefined) {
        // the migrated row of this source id keeps its saved place and visibility
        const fromKey = registry.records[match.absorbed]?.confirmedKey ?? null;
        const toKey = registry.records[match.identity]?.confirmedKey ?? null;
        absorbRecord(registry, match.identity, match.absorbed);
        absorbed.push([match.absorbed, match.identity]);
        // two explicitly different keys never share a history
        if (fromKey === null || toKey === null || fromKey === toKey) scheduleHistory(match.absorbed, match.identity);
      }
      bindAccount(registry, account, match.identity, now);
      identityOf.set(account, match.identity);
    }
    for (const [from, to] of absorbed) {
      state.layout = remapLayout(state.layout, from, to);
    }
    // An answer that was bound before its row was absorbed follows the surviving identity; without
    // this the row and its setting would be lost together with the absorbed record.
    if (absorbed.length > 0) {
      const alias = new Map<string, string>(absorbed);
      const survivorOf = (identity: string): string => {
        let current = identity;
        for (let step = 0; step < alias.size; step += 1) {
          const next = alias.get(current);
          if (next === undefined || next === current) break;
          current = next;
        }
        return current;
      };
      for (const account of collected) {
        const identity = identityOf.get(account);
        if (identity === undefined) continue;
        const survivor = survivorOf(identity);
        if (survivor === identity) continue;
        identityOf.set(account, survivor);
        bindAccount(registry, account, survivor, now);
      }
    }
    // a save that arrived before the row was known is now applied to its identity
    state.layout = normalizeLayout(registry, state.layout);

    // Every source that provided a surviving identity in this snapshot — not only the one bound
    // last: a placeholder hands its choice to the pools by the whole set, so the result does not
    // depend on the discovery order or on which answer won by freshness.
    const providersByIdentity = new Map<string, Array<{ pluginId: string | null; resourceId: string | null }>>();
    for (const account of collected) {
      const identity = identityOf.get(account);
      if (identity === undefined) continue;
      const ref = sourceRefOf(account);
      if (ref.kind !== "plugin") continue;
      const entry = { pluginId: ref.pluginId, resourceId: ref.resourceId };
      const providers = providersByIdentity.get(identity);
      if (providers === undefined) providersByIdentity.set(identity, [entry]);
      else if (!providers.some((known) => known.pluginId === entry.pluginId && known.resourceId === entry.resourceId)) providers.push(entry);
    }

    // No suppression by provider without a shared key: every identity is a row of its own.
    const freshByIdentity = new Map<string, QuotaAccount>();
    for (const account of dedupeAccounts(collected)) {
      const identity = identityOf.get(account);
      if (identity === undefined) continue;
      const current = freshByIdentity.get(identity);
      freshByIdentity.set(identity, current === undefined ? account : betterFresh(current, account));
    }
    const noDataByIdentity = new Map<string, QuotaAccount>();
    for (const account of collected) {
      const identity = identityOf.get(account);
      if (identity === undefined || account.status === "ok") continue;
      if (!noDataByIdentity.has(identity)) noDataByIdentity.set(identity, account);
    }

    const rows: QuotaIndicator[] = [];
    const emitted = new Set<string>();
    for (const [identity, account] of freshByIdentity) {
      const record = registry.records[identity];
      if (record === undefined) continue;
      emitted.add(identity);
      rows.push(await freshOrStale(record, account));
    }

    // urgency of the rows that are on screen: the replacements of a placeholder keep its place
    const options = {
      redRatio: settings.redRatio,
      warmupRatio: settings.warmupRatio,
      warmupPercent: settings.warmupPercent,
      segmentSplit: settings.segmentSplit !== false,
      workdaysPerWeek: settings.workdaysPerWeek,
      workdaysPerMonth: settings.workdaysPerMonth,
    };
    const items: IndicatorItem[] = rows.map((row) => {
      const rings = row.status === "ok" ? selectRings(row.windows, now, { ...options, keepExpiredFill: row.stale }) : [];
      return { account: row, rings, urgency: urgencyOf(row, rings) };
    });
    const ranked = sortByUrgency(items).map((item) => item.account.identity);

    // A placeholder of a first failure was never an account: once its resource answers with real
    // rows it disappears instead of lingering as an extra ring. An explicitly set place and
    // visibility are handed over to the rows that replace it — never to another account key.
    for (const record of Object.values(registry.records)) {
      if (emitted.has(record.identity)) continue;
      const source = record.source;
      if (source === null || source.kind !== "plugin" || source.pluginId === null || source.resourceId === null) continue;
      const plugin = collection.plugins.get(source.pluginId);
      const resource = plugin?.resources.find((entry) => entry.info.id === source.resourceId);
      if (resource === undefined || !resource.answered) continue;
      if ((await readLastGood(record.identity)) !== null) continue;
      const replacements = ranked.filter((identity) => {
        const candidate = registry.records[identity];
        const key = candidate?.confirmedKey ?? null;
        if (!(record.confirmedKey === null || key === null || key === record.confirmedKey)) return false;
        // the row carries an answer of the very resource that failed, whatever source was bound
        // last and whichever answer won by freshness
        return (providersByIdentity.get(identity) ?? []).some((ref) => ref.pluginId === source.pluginId && ref.resourceId === source.resourceId);
      });
      if (replacements.length > 0) state.layout = inheritLayout(state.layout, record.identity, replacements);
      retireRecord(registry, record.identity);
      state.layout = dropFromLayout(state.layout, record.identity);
    }

    for (const record of Object.values(registry.records)) {
      if (emitted.has(record.identity)) continue;
      const failure = failureOf(record, registry, collection);
      const lastGood = await readLastGood(record.identity);
      if (lastGood !== null && !failure.unmatched) {
        rows.push(staleRow(record, lastGood, failure.reason ?? "source-no-data"));
        continue;
      }
      const text = missingText(failure);
      rows.push(noDataRow(record, noDataByIdentity.get(record.identity) ?? null, text));
    }

    // last known good: only a successful answer, never an older observation
    for (const row of rows) {
      if (row.stale || row.status !== "ok") continue;
      const incoming = lastGoodOf(row);
      const stored = await readLastGood(row.identity);
      if (!shouldStoreLastGood(stored, incoming)) continue;
      if (tooLarge(incoming)) {
        warn("last known good state was not stored: the value exceeds the storage limit");
        continue;
      }
      try {
        await kv.set(LAST_GOOD_PREFIX + row.identity, incoming);
      } catch (cause) {
        warn(`last known good state was not stored: ${cause instanceof Error ? cause.message : "unknown error"}`);
      }
    }

    // A new account is pinned at the end of the saved order in the same write; with an empty
    // order the first snapshot fixes the base order. Existing entries are never dropped here.
    const order = [...state.layout.order];
    const known = new Set(order);
    for (const identity of ranked) {
      if (known.has(identity)) continue;
      if (order.length >= LAYOUT_MAX) break;
      known.add(identity);
      order.push(identity);
    }
    state.layout = { order, hidden: state.layout.hidden };

    lastRowIds.clear();
    for (const row of rows) lastRowIds.set(row.identity, row.id);

    registry.initialized = true;
    let stored = true;
    if (JSON.stringify(state) !== before) {
      // a retired placeholder hands its place and visibility to the rows that replaced it: that
      // committed layout is a new revision, so a snapshot taken while an older save was on screen
      // can still be recognised as the newer one
      const layoutChanged = JSON.stringify(state.layout) !== storedLayout;
      // the history of an absorbed row must exist under the surviving identity before the state
      // that forgets the old row is stored; a failed preparation leaves the previous state and the
      // previous entries readable, and the next collection repeats the merge
      const prepared = await prepareHistory();
      if (prepared && layoutChanged) state.layoutRevision = storedRevision + 1;
      stored = prepared ? await saveState(state) : false;
      if (stored) await commitHistory();
      else pendingHistory.clear();
    } else {
      pendingHistory.clear();
    }
    if (!stored) {
      // the state was refused: publish the pair that is still stored. New or rebound identities
      // are never shown under the old revision — one revision describes one accounts/layout pair.
      const committed = await readState();
      const pair = await confirmedPair(committed, collected, collection);
      lastRowIds.clear();
      for (const row of pair.rows) lastRowIds.set(row.identity, row.id);
      return { rows: pair.rows, layout: pair.layout, identityLayout: identityLayout(committed), settings, layoutRevision: committed.layoutRevision };
    }
    return { rows, layout: publicLayout(state), identityLayout: identityLayout(state), settings, layoutRevision: state.layoutRevision };
  }

  async function snapshot(): Promise<Snapshot> {
    const started = nowMs();
    const hit = cache.get(started, ttlMs);
    if (hit !== null) return hit;
    if (inflight !== null) return inflight;
    const startedEpoch = cache.currentEpoch();
    inflight = (async () => {
      try {
        const collection = await collect();
        const { rows, layout, identityLayout: byIdentity, settings, layoutRevision } = await withLock(() => reconcile(collection));
        const value: Snapshot = { accounts: rows, layout, identityLayout: byIdentity, settings: { ...settings }, layoutRevision, fetchedAt: nowMs() };
        // a snapshot started before a cache reset (settings or layout changed) is not stored
        cache.store(value, startedEpoch, value.fetchedAt);
        return value;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  /** Rows a caller addressed: source ids and identities both resolve to identities. */
  function resolveInput(registry: Registry, input: LayoutInput): { order: string[]; hidden: string[]; touched: string[] } {
    const map = (value: string): string => identityOfValue(registry, value) ?? value;
    return {
      order: input.order.map(map),
      hidden: input.hidden.map(map),
      touched: (input.touched ?? []).map(map),
    };
  }

  /** Order after a move: only the touched rows change their place, the others keep theirs. */
  function moveTouched(storedOrder: readonly string[], inputOrder: readonly string[], touched: ReadonlySet<string>): string[] {
    const order = storedOrder.filter((id) => !touched.has(id));
    for (const [index, id] of inputOrder.entries()) {
      if (!touched.has(id)) continue;
      let at = order.length;
      for (let next = index + 1; next < inputOrder.length; next += 1) {
        const candidate = inputOrder[next];
        if (candidate === undefined || touched.has(candidate)) continue;
        const found = order.indexOf(candidate);
        if (found >= 0) {
          at = found;
          break;
        }
      }
      order.splice(at, 0, id);
    }
    return order;
  }

  return {
    snapshot,
    readLayout: () => withLock(async () => publicLayout(await readState())),
    readIdentityLayout: () =>
      withLock(async () => {
        const state = await readState();
        return { layout: identityLayout(state), revision: state.layoutRevision, identities: Object.keys(state.registry.records) };
      }),
    setLayout: (input) =>
      withLock(async () => {
        const state = await readState();
        const resolved = resolveInput(state.registry, input);
        let next: Layout;
        if (input.touched === undefined) {
          // an older caller: the whole list is authoritative
          next = mergeLayout(state.layout, { order: resolved.order, hidden: resolved.hidden });
        } else {
          // only the addressed rows change: a toggle changes their visibility flag, a move changes
          // their place. A move never copies the visibility of a page that may be out of date.
          const touched = new Set(resolved.touched);
          const hidden = new Set(state.layout.hidden);
          if (input.reorder !== true) {
            const inputHidden = new Set(resolved.hidden);
            for (const identity of touched) {
              if (inputHidden.has(identity)) hidden.add(identity);
              else hidden.delete(identity);
            }
          }
          const order = input.reorder === true ? moveTouched(state.layout.order, resolved.order, touched) : [...state.layout.order];
          next = { order, hidden: [...hidden] };
        }
        if (next.order.length > LAYOUT_MAX || next.hidden.length > LAYOUT_MAX) {
          throw new Error(`The list of indicators is limited to ${LAYOUT_MAX} rows; nothing was changed.`);
        }
        state.layout = next;
        // the mark is cleared only together with a layout that was actually stored
        if (resolved.touched.length > 0) clearNew(state.registry, resolved.touched);
        // every confirmed save gets its own revision: quick saves are ordered by it on the screen
        state.layoutRevision += 1;
        if (!(await saveState(state))) throw new Error("The order could not be saved; nothing was changed.");
        cache.invalidate();
        return publicLayout(state);
      }),
    resetLayout: () =>
      withLock(async () => {
        const state = await readState();
        state.layout = { order: [], hidden: [] };
        state.layoutRevision += 1;
        if (!(await saveState(state))) throw new Error("The order could not be reset; nothing was changed.");
        cache.invalidate();
      }),
    readSettings: () => withLock(readSettings),
    setSettings: (patch) =>
      withLock(async () => {
        const current = await readSettings();
        const next = mergeSettings(current, patch);
        await kv.set(SETTINGS_KEY, next);
        cache.invalidate();
        options.onSettingsChanged?.(next, current);
        return next;
      }),
    clear: () => {
      cache.clear();
    },
  };
}
