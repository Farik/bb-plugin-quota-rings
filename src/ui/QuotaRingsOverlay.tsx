// Overlay: indicators above the sidebar footer, in one or more rows.
// Data — a passive server snapshot (every 5 minutes while the tab is visible and on focus);
// a confirmed layout save arrives as a signal and is applied at once, without a snapshot.
// Rings are computed on the client from pure modules.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { experimental_useProviders, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { internalContract, rpcContract } from "../../server";
import { LAYOUT_CHANNEL, SETTINGS_CHANNEL, type Layout, type QuotaIndicator } from "../model.ts";
import { DEFAULT_RED_RATIO, DEFAULT_WARMUP_PERCENT, DEFAULT_WARMUP_RATIO, type PaceOptions } from "../pacing.ts";
import { selectRings } from "../rings.ts";
import { DEFAULT_SETTINGS } from "../settings.ts";
import { normalizeProviderId } from "../accounts.ts";
import { iconStyleOf } from "../icons/source.ts";
import { useFooterAnchor } from "./anchor.ts";
import { Indicator, type IconProvider } from "./Indicator.tsx";
import { InfoBanner } from "./InfoBanner.tsx";
import { ambiguousKeys, CHIP_WIDTH, fitRows, providerKey, sortByUrgency, urgencyOf, type IndicatorItem } from "./layout.ts";
import { MoreChip } from "./MoreChip.tsx";
import { createDrawnLayout } from "./layoutRevision.ts";
import { visibleItems } from "./order.ts";
import { ScaleNote } from "./ScaleNote.tsx";
import { blockHeight, decideLayout, layoutNote, requestedRows, requestedScale, ROW_GAP_PX } from "./space.ts";

/**
 * Snapshot — at most once per 5 minutes and only while the tab is visible: a
 * read may trigger polling in plugins that ignore refresh (Opus review, item 4).
 */
export const POLL_MS = 5 * 60_000;
/** Local "now" refresh (no network), ms. */
export const NOW_TICK_MS = 60_000;
const EMPTY_LAYOUT: Layout = { order: [], hidden: [] };

function numberSetting(value: string | number | boolean | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 1 ? value : fallback;
}

export function QuotaRingsOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const internalRpc = useRpc<typeof internalContract>();
  const { providers } = experimental_useProviders();
  const anchor = useFooterAnchor();
  /** The layout pair on screen: an answer with an older revision is never drawn over it. */
  const drawnLayout = useMemo(createDrawnLayout, []);
  const [accounts, setAccounts] = useState<QuotaIndicator[] | null>(null);
  const [layout, setLayout] = useState<Layout>(EMPTY_LAYOUT);
  /** Effective settings — arrive with the snapshot, and at once after a confirmed save. */
  const [settings, setSettings] = useState<Record<string, string | number | boolean>>({});
  /** Changes with every passive snapshot: a failed icon read is retried with the next one. */
  const [snapshotFetchedAt, setSnapshotFetchedAt] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  /** Indicator under the cursor or focused: for the shared banner above the rings. */
  const [activeId, setActiveId] = useState<string | null>(null);
  /** Sanitized icon SVGs together with the settings key they were downloaded for. */
  const [iconsState, setIconsState] = useState<{ key: string; icons: Record<string, string | null> } | null>(null);
  const iconsKey = JSON.stringify([settings.iconSource ?? "", settings.iconMap ?? "", settings.iconStyle ?? ""]);
  // icons of a different variant are not shown: while loading — a letter
  const icons = iconsState !== null && iconsState.key === iconsKey ? iconsState.icons : {};

  const lastFetch = useRef(0);
  /** Whether an account list has ever been drawn: only an empty overlay may take rows from an
   * older answer, and even then only the rows its drawn layout knows. */
  const accountsDrawn = useRef(false);
  const refresh = useCallback(() => {
    rpc
      .call("snapshot")
      .then((result) => {
        if (drawnLayout.accepts(result.layoutRevision)) {
          // one revision, one confirmed state: its accounts (exactly the confirmed rows) and its
          // layout are applied in one update
          drawnLayout.apply({
            layout: result.identityLayout,
            revision: result.layoutRevision,
            identities: result.accounts.map((row) => row.identity),
          });
          accountsDrawn.current = true;
          setAccounts(result.accounts);
          setLayout(result.identityLayout);
        } else {
          // the confirmed state on screen is newer than this answer: replacing the rows alone would
          // bring back a row that state removed (a retired placeholder). Only an empty overlay may
          // show the rows the state still has, instead of staying blank until the next poll.
          const known = accountsDrawn.current ? null : drawnLayout.known(result.accounts);
          if (known !== null && known.length > 0) {
            accountsDrawn.current = true;
            setAccounts(known);
          }
        }
        setSettings(result.settings);
        setSnapshotFetchedAt(result.fetchedAt);
        setNowMs(Date.now());
        lastFetch.current = Date.now();
      })
      .catch(() => {
        // snapshot failed — keep the previous rings, the next poll will retry
      });
  }, [rpc, drawnLayout]);

  // A confirmed layout save: the server announces it after the write. Read the stored layout —
  // storage only, no snapshot and no source is touched, and the 5-minute interval is unchanged.
  const onLayoutSignal = useCallback(() => {
    internalRpc
      .call("layout_get")
      .then((result) => {
        if (!drawnLayout.accepts(result.revision)) return;
        // the state of this revision: the layout and the identities it knows. A row the confirmed
        // state no longer has (a retired placeholder) goes at once; the rows it still knows keep
        // their marks and readings, and the pools it does not know yet wait for the snapshot.
        drawnLayout.apply({ layout: result.layout, revision: result.revision, identities: result.identities });
        setAccounts((current) => (current === null ? current : drawnLayout.known(current)));
        setLayout(result.layout);
      })
      .catch(() => {
        // the next snapshot brings the stored layout anyway
      });
  }, [internalRpc, drawnLayout]);
  useRealtime(LAYOUT_CHANNEL, onLayoutSignal);

  // A confirmed settings save carries the full stored values. Updating settings changes iconsKey,
  // so the effect below re-reads the icons without a quota collection or a window reload.
  const onSettingsSignal = useCallback((payload: unknown) => {
    const body = typeof payload === "object" && payload !== null ? (payload as { settings?: Record<string, string | number | boolean> }) : null;
    if (body?.settings === undefined) return;
    setSettings(body.settings);
    setNowMs(Date.now());
  }, []);
  useRealtime(SETTINGS_CHANNEL, onSettingsSignal);

  // Provider icons: on mount, when the source settings change, and with each passive snapshot.
  // The last part retries a failed/empty read instead of keeping a letter until a window reload.
  useEffect(() => {
    let cancelled = false;
    internalRpc
      .call("icons_get")
      .then((result) => {
        if (!cancelled) setIconsState({ key: iconsKey, icons: result.icons });
      })
      .catch(() => {
        if (!cancelled) setIconsState({ key: iconsKey, icons: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [internalRpc, iconsKey, snapshotFetchedAt]);

  // "now" refreshes once a minute without network: pace color, "resets in …",
  // and expired windows do not freeze for 5 minutes (Opus review, item V)
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), NOW_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const stale = () => Date.now() - lastFetch.current >= POLL_MS;
    const tick = () => {
      if (document.visibilityState === "visible" && stale()) refresh();
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, [refresh]);

  const redRatio = numberSetting(settings.redRatio, DEFAULT_RED_RATIO);
  const warmupRatio = numberSetting(settings.warmupRatio, DEFAULT_WARMUP_RATIO);
  const warmupPercent = typeof settings.warmupPercent === "number" && Number.isFinite(settings.warmupPercent) ? settings.warmupPercent : DEFAULT_WARMUP_PERCENT;
  const pace: PaceOptions = { redRatio, warmupRatio, warmupPercent };
  const segmentSplit = settings.segmentSplit !== false;
  const workdaysPerWeek = typeof settings.workdaysPerWeek === "number" ? settings.workdaysPerWeek : DEFAULT_SETTINGS.workdaysPerWeek;
  const workdaysPerMonth = typeof settings.workdaysPerMonth === "number" ? settings.workdaysPerMonth : DEFAULT_SETTINGS.workdaysPerMonth;
  const showSegmentMark = settings.segmentMark === true;
  const iconStyle = iconStyleOf(settings.iconStyle);
  const decision = decideLayout(requestedScale(settings.scale), requestedRows(settings.maxRows), anchor?.free ?? null);
  const scale = decision.scale;
  const note = layoutNote(decision);

  // the settings page shows what is actually drawn in the sidebar window
  const reported = useRef("");
  useEffect(() => {
    if (anchor === null) return;
    const key = `${decision.requestedScale}:${decision.scale}:${decision.requestedRows}:${decision.rows}:${decision.free ?? "null"}`;
    if (reported.current === key) return;
    reported.current = key;
    rpc
      .call("scale_report", {
        requested: decision.requestedScale,
        scale: decision.scale,
        requestedRows: decision.requestedRows,
        rows: decision.rows,
        free: decision.free === null ? null : Math.round(decision.free),
        downgraded: decision.downgraded,
      })
      .catch(() => {
        // the report is not critical: the settings page will show "no data"
      });
  }, [rpc, anchor, decision]);

  const byProvider = useMemo(() => {
    const map = new Map<string, IconProvider>();
    for (const provider of providers) {
      map.set(provider.id, provider as IconProvider);
    }
    return map;
  }, [providers]);

  const visible = useMemo(() => {
    if (accounts === null) return [];
    const options = { redRatio, warmupRatio, warmupPercent, segmentSplit, workdaysPerWeek, workdaysPerMonth };
    const items: IndicatorItem[] = accounts.map((account) => {
      // a stale row keeps its last fill even after the reset time has passed
      const rings = account.status === "ok" ? selectRings(account.windows, nowMs, { ...options, keepExpiredFill: account.stale }) : [];
      return { account, rings, urgency: urgencyOf(account, rings) };
    });
    return visibleItems(sortByUrgency(items), layout);
  }, [accounts, layout, nowMs, redRatio, warmupRatio, warmupPercent, segmentSplit, workdaysPerWeek, workdaysPerMonth]);

  const active = activeId === null ? null : (visible.find((item) => item.account.identity === activeId)?.account ?? null);

  // The SDK does not let us reserve a strip for the rings (no slot that would
  // shift the list or the footer), so when space is short the row is drawn over
  // the bottom lines of the list — overlap beats invisibility (staff decision
  // 07-12). It stays click-through.
  if (anchor === null || visible.length === 0) return null;

  // extra indicators go into the "+N" chip; the lack-of-space note also takes a slot
  const width = anchor.width - (note === null ? 0 : CHIP_WIDTH);
  const { shown, hidden } = fitRows(width, scale, decision.rows, visible.length);
  const row = visible.slice(0, shown);
  const rest = visible.slice(shown);
  const badges = ambiguousKeys(row);

  return (
    <div
      className="pointer-events-none fixed z-40 flex flex-wrap items-center content-end px-2"
      data-quota-rings-root=""
      style={{
        left: anchor.left,
        width: anchor.width,
        bottom: anchor.bottom + ROW_GAP_PX,
        columnGap: 6 * scale,
        rowGap: ROW_GAP_PX,
      }}
      data-quota-rings=""
      data-scale={scale}
      data-rows={decision.rows}
      data-free={decision.free === null ? "" : Math.round(decision.free)}
    >
      {active === null ? null : <InfoBanner account={active} nowMs={nowMs} pace={pace} />}
      {row.map((item) => (
        <Indicator
          key={item.account.identity}
          account={item.account}
          rings={item.rings}
          provider={byProvider.get(normalizeProviderId(item.account.providerId)) ?? null}
          scale={scale}
          showSegmentMark={showSegmentMark}
          icon={icons[normalizeProviderId(item.account.providerId)] ?? null}
          iconStyle={iconStyle}
          showBadge={badges.has(providerKey(item.account))}
          onActiveChange={(isActive) => setActiveId(isActive ? item.account.identity : null)}
        />
      ))}
      {hidden > 0 ? <MoreChip items={rest} /> : null}
      {note === null ? null : <ScaleNote text={note} />}
    </div>
  );
}
