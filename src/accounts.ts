// Building indicators from raw source responses. Pure module (no bb).
import type { QuotaAccount, QuotaWindow } from "./model.ts";
import { normalizeWindows } from "./windows.ts";

/**
 * Provider id without the source prefix: "gateway:claude-code" → "claude-code"
 * (for the icon and grouping). The accountKey format is not parsed.
 */
export function normalizeProviderId(providerId: string): string {
  const cut = providerId.lastIndexOf(":");
  return cut >= 0 && cut < providerId.length - 1 ? providerId.slice(cut + 1) : providerId;
}

/**
 * Human label of a plugin provider: the resource label the source itself
 * provides, cut at the first " (" or " — "; without a label — the provider id
 * without the source prefix.
 */
export function providerLabelOf(resourceLabel: string | null, providerId: string): string {
  const label = resourceLabel ?? "";
  const cuts = [label.indexOf(" ("), label.indexOf(" — ")].filter((i) => i >= 0);
  const head = cuts.length > 0 ? label.slice(0, Math.min(...cuts)) : label;
  return head !== "" ? head : normalizeProviderId(providerId);
}

interface RawEntry {
  status?: unknown;
  accountEmail?: unknown;
  planLabel?: unknown;
  accountKey?: unknown;
  observedAt?: unknown;
  message?: unknown;
  windows?: unknown;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

export function parseObservedAt(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/** Mnemonic letter: first letter/digit of the key or label, uppercased. */
export function mnemonicOf(...candidates: readonly (string | null)[]): string | null {
  for (const candidate of candidates) {
    const match = /[\p{L}\p{N}]/u.exec(candidate ?? "");
    if (match) return match[0].toUpperCase();
  }
  return null;
}

/**
 * Resource mnemonic letter. A short opaque key without separators ("reserve") —
 * the first letter of the key; a long one or one with separators (sha256:…,
 * account:…) — the last parenthesized group of the label, else the first letter
 * of the label.
 */
export function mnemonicFor(accountKey: string | null, label: string | null): string | null {
  if (accountKey !== null && accountKey !== "" && accountKey.length <= 16 && !/[:/=]/.test(accountKey)) {
    return mnemonicOf(accountKey);
  }
  let last: string | null = null;
  for (const match of (label ?? "").matchAll(/\(([^)]*)\)/gu)) last = match[1] ?? null;
  return mnemonicOf(last, label);
}

/** Account windows grouped by pool (the model field). */
function groupByPool(windows: readonly QuotaWindow[]): Map<string | null, QuotaWindow[]> {
  const groups = new Map<string | null, QuotaWindow[]>();
  for (const w of windows) {
    const key = w.pool;
    const list = groups.get(key);
    if (list) list.push(w);
    else groups.set(key, [w]);
  }
  return groups;
}

interface AccountBase {
  source: "bb" | "plugin";
  pluginId: string | null;
  providerId: string;
  providerLabel: string;
  accountLabel: string | null;
  /** Mnemonic for the resource, if it is not the first one in the plugin. */
  resourceMnemonic: string | null;
  /** Opaque account key from the source. */
  accountKey: string | null;
  status: "ok" | "no-data";
  statusText: string | null;
  windows: QuotaWindow[];
  observedAt: number | null;
}

/** One indicator per account; pools within an account are separate indicators with a badge. */
function accountsFrom(base: AccountBase, idPrefix: string): QuotaAccount[] {
  // a label identical to the provider name adds nothing
  const baseLabel = base.accountLabel === base.providerLabel ? null : base.accountLabel;
  if (base.status === "ok") {
    const groups = groupByPool(base.windows);
    if (groups.size === 0) return [];
    const multi = groups.size > 1;
    return [...groups.entries()].map(([pool, windows]) => ({
      id: `${idPrefix}:${pool ?? "-"}`,
      source: base.source,
      pluginId: base.pluginId,
      providerId: base.providerId,
      providerLabel: base.providerLabel,
      accountLabel: pool === null ? baseLabel : `${baseLabel ?? ""}${baseLabel ? " · " : ""}${pool}`,
      accountKey: base.accountKey,
      mnemonic: multi ? mnemonicOf(pool, base.resourceMnemonic) : base.resourceMnemonic,
      status: "ok" as const,
      statusText: null,
      windows,
      observedAt: base.observedAt,
    }));
  }
  return [
    {
      id: `${idPrefix}:-`,
      source: base.source,
      pluginId: base.pluginId,
      providerId: base.providerId,
      providerLabel: base.providerLabel,
      accountLabel: baseLabel,
      accountKey: base.accountKey,
      mnemonic: base.resourceMnemonic,
      status: "no-data" as const,
      statusText: base.statusText,
      windows: [],
      observedAt: base.observedAt,
    },
  ];
}

/** Built-in bb provider: the usageLimits entry by providerId. */
export function builtinAccounts(providerId: string, raw: RawEntry): QuotaAccount[] {
  if (raw?.status !== "ok") return [];
  const windows = normalizeWindows(Array.isArray(raw.windows) ? (raw.windows as never[]) : undefined);
  if (windows.length === 0) return [];
  return accountsFrom(
    {
      source: "bb",
      pluginId: null,
      providerId,
      providerLabel: providerId,
      accountLabel: str(raw.accountEmail) ?? str(raw.planLabel),
      accountKey: str(raw.accountKey),
      resourceMnemonic: null,
      status: "ok",
      statusText: null,
      windows,
      observedAt: parseObservedAt(raw.observedAt),
    },
    `bb:${providerId}`,
  );
}

/** Resource of an external plugin (provider-usage.v1.getResource). */
export function resourceAccounts(input: {
  pluginId: string;
  resourceId: string;
  resourceLabel: string | null;
  providerId: string;
  accountKey: string | null;
  isPrimary: boolean;
  /** The usage field of the getResource response. */
  raw: RawEntry;
  /** The observedAt field of the getResource response. */
  observedAt: unknown;
}): QuotaAccount[] {
  const label = providerLabelOf(input.resourceLabel, input.providerId);
  const ok = input.raw?.status === "ok";
  // for plugins a "0% with no reset" window is not a stub but a window not started yet
  const windows = ok ? normalizeWindows(Array.isArray(input.raw.windows) ? (input.raw.windows as never[]) : undefined, false) : [];
  const rawLabel = input.resourceLabel ?? input.accountKey ?? str(input.raw.planLabel);
  // a resource label identical to the provider name adds nothing
  const candidate = rawLabel === label ? (input.accountKey ?? str(input.raw.planLabel)) : rawLabel;
  // a key fingerprint (sha256:…) is not an account name: there is no label, show the provider
  const accountLabel = /^sha256:[0-9a-f]{6,}$/i.test(candidate ?? "") ? null : candidate;
  const base: AccountBase = {
    source: "plugin",
    pluginId: input.pluginId,
    providerId: input.providerId,
    providerLabel: label,
    accountLabel,
    accountKey: input.accountKey,
    resourceMnemonic: input.isPrimary ? null : mnemonicFor(input.accountKey, input.resourceLabel),
    status: ok ? "ok" : "no-data",
    statusText: ok ? null : (str(input.raw.message) ?? str(input.raw.status) ?? "no data"),
    windows,
    observedAt: parseObservedAt(input.observedAt),
  };
  return accountsFrom(base, `plugin:${input.pluginId}:${input.resourceId}`);
}
