// Sanitizing SVG downloaded from the configured icon source. Pure module.
// The marks belong to their owners: the plugin neither stores them in the
// package nor distributes them — the user picks the source themselves (a
// setting) and is responsible for following the rules. In the UI the icon is
// rendered via <img> with a data URL, so even an unaccounted bypass does not
// execute; the sanitizer still cuts out what is known.

/** Maximum size of a downloaded SVG, bytes. */
export const MAX_ICON_BYTES = 64 * 1024;

/** Executable and embeddable content, including with a namespace prefix. */
const EXECUTABLE = /<\s*(?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|style|set|animate)\b/i;
const EXECUTABLE_CLOSED = /<\s*\/\s*(?:[\w.-]+:)?(?:script|foreignObject|iframe|object|embed|style|set|animate)\b/i;
/** Other elements an icon does not need that could pull external resources. */
const DROP_TAGS = ["a", "image", "video", "audio", "link", "meta", "use"];

/** Inside a tag: event handlers, links not pointing to a fragment, external url(). */
function cleanTag(tag: string): string {
  return tag
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(?:[\w.-]+:)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, d?: string, s?: string, u?: string) => {
      const value = d ?? s ?? u ?? "";
      return value.startsWith("#") ? match : "";
    })
    .replace(/url\(([^)]*)\)/gi, (match, inner: string) => {
      const value = inner.trim().replace(/^(['"])#/, "#").replace(/(['"])$/, "");
      return value.startsWith("#") ? `url(${value})` : "none";
    })
    .replace(/javascript\s*:/gi, "");
}

/**
 * Brings an SVG to a safe shape: no scripts, event handlers, external links,
 * or entity declarations. null — this is not an SVG, the file is too big, or
 * it contains executable content.
 */
export function sanitizeSvg(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text.length === 0 || new TextEncoder().encode(text).length > MAX_ICON_BYTES) return null;
  const stripped = text
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!ENTITY[\s\S]*?>/gi, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!/^<svg[\s>]/i.test(stripped) || !/<\/svg>\s*$/i.test(stripped)) return null;
  if (EXECUTABLE.test(stripped) || EXECUTABLE_CLOSED.test(stripped)) return null;

  let out = stripped;
  for (const tag of DROP_TAGS) {
    out = out.replace(new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[\\s\\S]*?<\\/(?:[\\w.-]+:)?${tag}\\s*>`, "gi"), "");
    out = out.replace(new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*\\/?>`, "gi"), "");
  }
  // clean attributes only inside tags — text is left alone
  out = out.replace(/<[^>]*>/g, (tag) => cleanTag(tag));
  if (EXECUTABLE.test(out) || EXECUTABLE_CLOSED.test(out)) return null;
  if (!/^<svg[\s>]/i.test(out) || !/<\/svg>\s*$/i.test(out)) return null;
  return out;
}

/** data URL for <img>: inside an image, SVG scripts do not run and external resources do not load. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
