// Opaque stable id of an indicator. Server side only (node:crypto).
// The public identity never carries the accountKey of a source: order, visibility and the
// last known good state are addressed by this digest.
import { createHash } from "node:crypto";

/** 20 hex characters of sha256: stable across restarts, opaque to readers. */
export function stableId(key: string): string {
  return `q${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;
}
