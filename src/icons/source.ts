// Icon source configuration: URL template and the providerId → icon name mapping.
// Pure module.

/** Parses the mapping: one entry per line, `providerId = name` (or `providerId: name`, `providerId name`). */
export function parseIconMap(text: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (text ?? "").split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const match = /^([^\s=:]+)\s*[=:]?\s+([^\s=:]+)$/u.exec(trimmed) ?? /^([^\s=:]+)\s*[=:]\s*([^\s=:]+)$/u.exec(trimmed);
    if (match === null) continue;
    out[match[1]] = match[2];
  }
  return out;
}

export type IconStyle = "mono-tint" | "mono-plate" | "color";

/** Variant suffix at the source: monochrome — no suffix, colored — `-color`. */
export function iconVariant(style: IconStyle): string {
  return style === "color" ? "-color" : "";
}

/**
 * Icon URL from a template. `{name}` is replaced with the icon name, `{variant}`
 * with the variant suffix; if the template has no `{variant}`, the suffix is
 * appended to the name (`{name}.svg` → `claudecode-color.svg`).
 */
export function iconUrl(template: string, name: string, variant = ""): string {
  if (template.includes("{variant}")) {
    return template.replaceAll("{variant}", variant).replaceAll("{name}", encodeURIComponent(name));
  }
  return template.replaceAll("{name}", encodeURIComponent(name) + variant);
}

/** Style from the setting; an unknown value means monochrome with recoloring. */
export function iconStyleOf(value: string | number | boolean | undefined): IconStyle {
  return value === "color" || value === "mono-plate" ? value : "mono-tint";
}

/** A template is usable: https and it contains `{name}`. */
export function isUsableTemplate(template: string | undefined): boolean {
  if (typeof template !== "string") return false;
  const trimmed = template.trim();
  return /^https:\/\//i.test(trimmed) && trimmed.includes("{name}");
}

/** Icons are downloaded at most once a day. */
export const ICON_REFRESH_MS = 24 * 3_600_000;

export function shouldRefresh(fetchedAt: number | null, nowMs: number, force = false): boolean {
  if (force) return true;
  if (fetchedAt === null) return true;
  return nowMs - fetchedAt >= ICON_REFRESH_MS;
}
