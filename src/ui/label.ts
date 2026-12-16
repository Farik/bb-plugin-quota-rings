// Indicator label "provider · account" without repetitions. Pure module.

/**
 * Provider name and account label in one line. A label identical to the
 * provider name or starting with it ("z.ai Coding Plan (main)" for provider
 * "z.ai") is not repeated.
 */
export function joinLabels(providerName: string, accountLabel: string | null): string {
  const name = providerName.trim();
  const label = (accountLabel ?? "").trim();
  if (label === "" || label === name) return name;
  if (label.startsWith(`${name} `)) return label;
  return `${name} · ${label}`;
}
