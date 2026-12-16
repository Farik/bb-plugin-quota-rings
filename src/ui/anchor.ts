// Overlay anchor: the top of the bb sidebar footer (or above the plugin card,
// if one is open). Read-only access to the bb DOM: the markup is not changed.
import { useEffect, useState } from "react";

export interface Anchor {
  /** Left edge of the footer, px. */
  left: number;
  /** Footer width, px. */
  width: number;
  /** Distance from the bottom of the window to the top edge of the anchor, px. */
  bottom: number;
  /** Free strip above the anchor down to the lowest list row, px; null — could not be measured. */
  free: number | null;
}

const FOOTER = '[data-sidebar="footer"]';
const DISCLOSURE = 'section[id^="plugin-sidebar-footer-disclosure-"]';
/** Any visible element of the column: list rows, collapsed groups, headings. */
const CONTENT = "*";

function visible(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Free strip above the anchor: from its top to the bottom of the lowest
 * visible list row. null — no rows found (the markup is not what we expected).
 */
function measureFree(panel: Element | null, footer: HTMLElement, anchorTop: number): number | null {
  if (panel === null) return null;
  const fr = footer.getBoundingClientRect();
  let lowest = Number.NEGATIVE_INFINITY;
  for (const el of panel.querySelectorAll(CONTENT)) {
    if (el.closest(FOOTER) !== null || el.closest(DISCLOSURE) !== null) continue;
    if (el.contains(footer)) continue; // panel wrappers reach down to the footer
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.width <= 0) continue;
    if (r.right <= fr.left || r.left >= fr.right) continue; // not our column (for example, the rail)
    if (r.bottom >= anchorTop - 1 || r.bottom <= 0) continue; // not visible above the anchor
    const overflow = getComputedStyle(el).overflowY;
    if (overflow === "auto" || overflow === "scroll") continue; // the scroller, not the content
    if (r.bottom > lowest) lowest = r.bottom;
  }
  if (lowest === Number.NEGATIVE_INFINITY) return null;
  return Math.max(0, Math.round(anchorTop - lowest));
}

/**
 * The thread-sidebar footer, not the settings page one: on settings pages bb
 * draws its own panel (`settings-sidebar-body`) on top of the same markup.
 */
function inAppSidebar(footer: HTMLElement): boolean {
  const panel = footer.closest('[data-sidebar="panel"]');
  if (panel === null) return true;
  return !visible(panel.querySelector('[data-testid="settings-sidebar-body"]'));
}

/** Anchor of the current window; null — no footer, it is hidden or off screen. */
export function measureAnchor(): Anchor | null {
  const footers = [...document.querySelectorAll(FOOTER)].filter(visible).filter(inAppSidebar);
  const footer = footers[0];
  if (footer === undefined) return null;
  const rect = footer.getBoundingClientRect();
  let top = rect.top;
  const panel = footer.closest('[data-sidebar="panel"]');
  const disclosure = panel?.querySelector(DISCLOSURE) ?? null;
  if (visible(disclosure)) {
    top = Math.min(top, disclosure.getBoundingClientRect().top);
  }
  if (top <= 0 || top >= window.innerHeight) return null;
  return {
    left: rect.left,
    width: rect.width,
    bottom: window.innerHeight - top,
    free: measureFree(panel, footer, top),
  };
}

/** An anchor that lives with the window: recomputed on resize and markup changes. */
export function useFooterAnchor(): Anchor | null {
  const [anchor, setAnchor] = useState<Anchor | null>(() => (typeof document === "undefined" ? null : measureAnchor()));

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      setAnchor(measureAnchor());
    };
    const schedule = () => {
      if (frame === 0) frame = window.requestAnimationFrame(update);
    };
    update();

    const observer = new ResizeObserver(schedule);
    observer.observe(document.documentElement);
    for (const footer of document.querySelectorAll(FOOTER)) observer.observe(footer);

    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "data-state"] });

    window.addEventListener("resize", schedule);
    document.addEventListener("visibilitychange", schedule);
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, []);

  return anchor;
}
