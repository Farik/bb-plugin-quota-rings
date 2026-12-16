// Merging indicators: one account from several sources — one indicator.
// Pure module. The source's accountKey is opaque: its format is not parsed.
import type { QuotaAccount } from "./model.ts";
import { identityKey } from "./identity.ts";

/** Merge key — the same key as the identity of the indicator (src/identity.ts). */
export const dedupeKey = identityKey;

function observed(account: QuotaAccount): number {
  return account.observedAt ?? Number.NEGATIVE_INFINITY;
}

/**
 * Who survives the merge: data beats "no data" (even if "no data" is fresher —
 * review 2.2); among records with data — the freshest observation; on a tie, a
 * plugin is more precise than a built-in record.
 */
function better(a: QuotaAccount, b: QuotaAccount): boolean {
  const aOk = a.status === "ok";
  const bOk = b.status === "ok";
  if (aOk !== bOk) return aOk;
  const ta = observed(a);
  const tb = observed(b);
  if (ta !== tb) return ta > tb;
  return a.source === "plugin" && b.source !== "plugin";
}

/** One indicator per key; first-appearance order is preserved. */
export function dedupeAccounts(accounts: readonly QuotaAccount[]): QuotaAccount[] {
  const best = new Map<string, QuotaAccount>();
  for (const account of accounts) {
    const key = dedupeKey(account);
    const current = best.get(key);
    if (current === undefined || better(account, current)) best.set(key, account);
  }
  return [...best.values()];
}

/**
 * Merging all sources: dedupe by key, then rules for records without an accountKey:
 * - a built-in record without a key yields to a plugin with data for the same provider
 *   (the plugin exposes the same quotas more fully);
 * - a plugin without data and without a key yields to a built-in record with data for the same provider
 *   (otherwise a grey ring would hide working data).
 * Records with an accountKey are never dropped: a different key means a different account.
 */
export function mergeAccounts(accounts: readonly QuotaAccount[]): QuotaAccount[] {
  const deduped = dedupeAccounts(accounts);
  const pluginWithData = new Set(deduped.filter((a) => a.source === "plugin" && a.status === "ok").map((a) => a.providerId));
  const withoutCoveredBuiltin = deduped.filter(
    (a) => !(a.source === "bb" && a.accountKey === null && pluginWithData.has(a.providerId)),
  );
  const builtinWithData = new Set(
    withoutCoveredBuiltin.filter((a) => a.source === "bb" && a.status === "ok" && a.accountKey === null).map((a) => a.providerId),
  );
  return withoutCoveredBuiltin.filter(
    (a) => !(a.source === "plugin" && a.status !== "ok" && a.accountKey === null && builtinWithData.has(a.providerId)),
  );
}
