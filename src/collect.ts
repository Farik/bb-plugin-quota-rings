// Quota collection: built-in bb usage + the provider-usage.v1 RPC of external
// plugins. No provider polling of our own: refresh:false everywhere. Caveat:
// some plugins ignore refresh and go to the network themselves when their
// cache is stale — so the snapshot is taken at most once per 5 minutes and
// only while the tab is visible.
import { z } from "zod";
import type { QuotaAccount } from "./model.ts";
import { builtinAccounts, resourceAccounts } from "./accounts.ts";
import { mergeAccounts } from "./dedupe.ts";

export interface UsageApi {
  usageLimits(args?: { refresh?: boolean }): Promise<unknown>;
  callRpc(args: {
    pluginId: string;
    method: string;
    input: unknown;
    outputSchema: { parse(v: unknown): unknown };
  }): Promise<unknown>;
  /** Directory of plugins' published RPC methods (bb.sdk.plugins.experimental_discoverRpc). */
  discoverRpc(args?: { method?: string; pluginId?: string }): Promise<unknown>;
}

export const LIST_RESOURCES = "provider-usage.v1.listResources";
export const GET_RESOURCE = "provider-usage.v1.getResource";

/**
 * Sources from the directory of published RPC methods, minus the ones disabled by a setting.
 * `ok: false` — the directory itself did not answer: every plugin source is then missing.
 */
export interface Discovery {
  ids: string[];
  ok: boolean;
}

export async function discoverSourcesDetailed(api: UsageApi, disabled: readonly string[] = []): Promise<Discovery> {
  let listed: unknown;
  try {
    listed = await api.discoverRpc({ method: LIST_RESOURCES });
  } catch {
    return { ids: [], ok: false };
  }
  if (!Array.isArray(listed)) return { ids: [], ok: false };
  const off = new Set(disabled);
  const out: string[] = [];
  for (const item of listed) {
    const entry = asRecord(item);
    const pluginId = typeof entry?.pluginId === "string" ? entry.pluginId : null;
    if (pluginId === null || pluginId === "" || off.has(pluginId) || out.includes(pluginId)) continue;
    out.push(pluginId);
  }
  return { ids: out, ok: true };
}

/**
 * Source plugins: those publishing provider-usage.v1.listResources in the
 * directory of published RPC methods, minus the ones disabled by a setting.
 * There is no hardcoded list of source plugins in the code.
 */
export async function discoverSources(api: UsageApi, disabled: readonly string[] = []): Promise<string[]> {
  return (await discoverSourcesDetailed(api, disabled)).ids;
}

const unknownSchema = z.unknown();

export interface ResourceOutcome {
  resourceId: string;
  /** getResource answered (with data or with "no data"); false — the call failed. */
  answered: boolean;
  accounts: QuotaAccount[];
}

export interface PluginResult {
  pluginId: string;
  accounts: QuotaAccount[];
  /** The plugin answered: listResources returned resources and at least one getResource replied. Only then is the result cached. */
  ok: boolean;
  /** listResources answered with a list (possibly empty). */
  listed: boolean;
  /** Per-resource outcomes, in list order. */
  resources: ResourceOutcome[];
}

export interface ResourceInfo {
  id: string;
  label: string | null;
  providerId: string | null;
  accountKey: string | null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

function readResources(listed: unknown): ResourceInfo[] {
  const resources = asRecord(listed)?.resources;
  if (!Array.isArray(resources)) return [];
  const out: ResourceInfo[] = [];
  for (const item of resources) {
    const r = asRecord(item);
    const id = typeof r?.id === "string" && r.id !== "" ? r.id : null;
    if (id === null) continue;
    out.push({
      id,
      label: typeof r?.label === "string" ? r.label : null,
      providerId: typeof r?.providerId === "string" ? r.providerId : null,
      accountKey: typeof r?.accountKey === "string" ? r.accountKey : null,
    });
  }
  return out;
}

/** listResources of one plugin: whether it answered and what it listed. */
export async function listPluginResources(api: UsageApi, pluginId: string): Promise<{ listed: boolean; resources: ResourceInfo[] }> {
  let listed: unknown;
  try {
    listed = await api.callRpc({ pluginId, method: LIST_RESOURCES, input: {}, outputSchema: unknownSchema });
  } catch {
    return { listed: false, resources: [] };
  }
  return { listed: true, resources: readResources(listed) };
}

/** What a single resource returned: the indicators and whether getResource answered. */
export async function readResourceOutcome(
  api: UsageApi,
  pluginId: string,
  resource: ResourceInfo,
  isPrimary: boolean,
): Promise<{ accounts: QuotaAccount[]; answered: boolean }> {
  let response: unknown;
  try {
    response = await api.callRpc({
      pluginId,
      method: GET_RESOURCE,
      input: { resourceId: resource.id, refresh: false },
      outputSchema: unknownSchema,
    });
  } catch (cause) {
    // the resource did not answer: a grey "no data" ring, not a vanished indicator
    return {
      accounts: resourceAccounts({
        pluginId,
        resourceId: resource.id,
        resourceLabel: resource.label,
        providerId: resource.providerId ?? pluginId,
        accountKey: resource.accountKey,
        isPrimary,
        raw: { status: "error", message: cause instanceof Error ? cause.message : "the source did not answer" },
        observedAt: null,
      }),
      answered: false,
    };
  }
  const body = asRecord(response);
  return {
    accounts: resourceAccounts({
      pluginId,
      resourceId: resource.id,
      resourceLabel: resource.label,
      providerId: resource.providerId ?? pluginId,
      accountKey: resource.accountKey ?? (typeof body?.accountKey === "string" ? body.accountKey : null),
      isPrimary,
      raw: asRecord(body?.usage) ?? {},
      observedAt: body?.observedAt,
    }),
    answered: true,
  };
}

/** One plugin: resources are read in parallel; coverage counts only those that answered. */
export async function collectPlugin(api: UsageApi, pluginId: string): Promise<PluginResult> {
  const listed = await listPluginResources(api, pluginId);
  const resources = listed.resources;
  if (!listed.listed) return { pluginId, accounts: [], ok: false, listed: false, resources: [] };
  if (resources.length === 0) return { pluginId, accounts: [], ok: false, listed: true, resources: [] };
  const settled = await Promise.allSettled(resources.map((resource, index) => readResourceOutcome(api, pluginId, resource, index === 0)));
  const accounts: QuotaAccount[] = [];
  const outcomes: ResourceOutcome[] = [];
  let answered = 0;
  for (const [index, result] of settled.entries()) {
    const resourceId = resources[index]?.id ?? "";
    if (result.status === "fulfilled") {
      accounts.push(...result.value.accounts);
      outcomes.push({ resourceId, answered: result.value.answered, accounts: result.value.accounts });
      if (result.value.answered) answered += 1;
    } else {
      outcomes.push({ resourceId, answered: false, accounts: [] });
    }
  }
  return { pluginId, accounts, ok: answered > 0, listed: true, resources: outcomes };
}

/** Built-in bb providers from the raw usageLimits response. */
export function builtinFromRaw(raw: unknown): QuotaAccount[] {
  const entries = asRecord(raw) ?? {};
  const out: QuotaAccount[] = [];
  for (const providerId of Object.keys(entries).sort()) {
    const entry = asRecord(entries[providerId]);
    if (entry === null) continue;
    out.push(...builtinAccounts(providerId, entry));
  }
  return out;
}

/** All indicators of the machine: plugins and bb usage — in parallel. */
export async function collectAccounts(api: UsageApi, options?: { disabled?: readonly string[] }): Promise<QuotaAccount[]> {
  const sources = await discoverSources(api, options?.disabled ?? []);
  const [raw, plugins] = await Promise.all([
    api.usageLimits({ refresh: false }).catch(() => ({})),
    Promise.all(sources.map((pluginId) => collectPlugin(api, pluginId))),
  ]);
  return mergeAccounts([...builtinFromRaw(raw), ...plugins.flatMap((result) => result.accounts)]);
}
