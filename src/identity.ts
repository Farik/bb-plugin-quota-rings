// Identity of an indicator: the key that survives a change of source.
// Pure module. The accountKey of a source is opaque: its format is not parsed.

export interface IdentityInput {
  accountKey: string | null;
  source: "bb" | "plugin";
  providerId: string;
  /** Source id of the indicator (`plugin:<pluginId>:<resourceId>:<pool>` or `bb:<providerId>:<pool>`). */
  id: string;
  windows: readonly { pool: string | null }[];
}

/** Pool of the indicator: pools of one account are separate indicators. */
export function poolOf(account: IdentityInput): string | null {
  return account.windows[0]?.pool ?? null;
}

/**
 * Identity key:
 * - the opaque accountKey of the source — the same account from different sources is one indicator;
 * - a built-in bb record without an accountKey — by provider;
 * - a plugin resource without an accountKey — by its own source id: different resources of a plugin
 *   are different accounts, and two sources are never merged by name or provider.
 * The pool is part of the key: pools of one account stay separate indicators.
 */
export function identityKey(account: IdentityInput): string {
  const pool = poolOf(account);
  if (account.accountKey !== null && account.accountKey !== "") return `key:${account.accountKey}:${pool ?? "-"}`;
  if (account.source === "bb") return `provider:${account.providerId}:${pool ?? "-"}`;
  return `id:${account.id}`;
}
