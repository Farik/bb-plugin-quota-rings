// Plugin settings page: three groups — indicator appearance, provider icons,
// providers and data. Settings are stored in the plugin's storage (rpc
// settings_set); the plugin has no declarative bb settings.
import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_useProviders, useRpc } from "@get-bb/plugin-sdk/app";
import type { internalContract, rpcContract } from "../../server";
import type { Layout, QuotaIndicator, ScaleState } from "../model.ts";
import { DEFAULT_RED_RATIO, DEFAULT_WARMUP_PERCENT, DEFAULT_WARMUP_RATIO, warmupDescription, type PaceOptions } from "../pacing.ts";
import { selectRings } from "../rings.ts";
import { DEFAULT_SETTINGS } from "../settings.ts";
import { normalizeProviderId } from "../accounts.ts";
import { iconStyleOf } from "../icons/source.ts";
import { canSaveIconMap, draftAfterSave } from "./iconMapDraft.ts";
import { urgencyOf, type IndicatorItem } from "./layout.ts";
import { joinLabels } from "./label.ts";
import { editableList, layoutOf, moveEntry } from "./order.ts";
import { blockHeight, requestedRows, requestedScale } from "./space.ts";
import { ProviderGlyph } from "./providerIcon.tsx";

type Settings = Record<string, string | number | boolean>;

interface Entry {
  /** Stable identity of the indicator: order and visibility are kept by it. */
  identity: string;
  providerId: string;
  sourceLabel: string;
  label: string;
  mnemonic: string | null;
  hidden: boolean;
  /** Discovered after the initial migration and not acted on yet. */
  isNew: boolean;
  /** The values are the last known good state, not the current answer of the source. */
  stale: boolean;
}

function ageText(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ago`;
}

/** Hint about the space under the footer: what is actually drawn in the last sidebar window. */
function SpaceHint({ settings }: { settings: Settings }) {
  const rpc = useRpc<typeof rpcContract>();
  const [state, setState] = useState<ScaleState | null>(null);
  const requested = requestedScale(settings.scale);
  const rows = requestedRows(settings.maxRows);

  useEffect(() => {
    rpc
      .call("scale_state")
      .then((result) => setState(result.state))
      .catch(() => setState(null));
  }, [rpc, requested, rows]);

  if (state === null) {
    return (
      <p className="text-[11px] text-muted-foreground">
        The actual size is visible in a window with the thread sidebar. The plugin cannot reserve a strip under the footer, so a row that does not fit is drawn over the bottom list rows.
      </p>
    );
  }
  if (state.free !== null && state.free < blockHeight(1, 1)) {
    return (
      <p className="text-[11px] text-amber-600">
        {state.free} px are free under the sidebar footer, a 1× row needs {blockHeight(1, 1)} px — the rings are drawn over the bottom list rows (clicks pass through). Observed {ageText(state.at)}.
      </p>
    );
  }
  if (state.requested === requested && state.requestedRows === rows && state.downgraded) {
    const parts: string[] = [];
    if (state.scale < requested) parts.push(`${requested}× does not fit — showing 1×`);
    if (state.rows < rows) parts.push(`showing ${state.rows} of ${rows} rows`);
    return (
      <p className="text-[11px] text-amber-600">
        {parts.join("; ")}
        {state.free === null ? "" : ` (${state.free} px free, ${blockHeight(requested, rows)} px needed)`}. Observed {ageText(state.at)}.
      </p>
    );
  }
  return (
    <p className="text-[11px] text-muted-foreground">
      Last seen in the sidebar: {state.scale}×, {state.rows} row(s)
      {state.free === null ? "" : `, ${state.free} px free`}. Observed {ageText(state.at)}.
    </p>
  );
}

/** The effective warning curve: what the warm-up settings mean for the user. */
function WarmupHint({ settings }: { settings: Settings }) {
  const pace: PaceOptions = {
    redRatio: typeof settings.redRatio === "number" ? settings.redRatio : DEFAULT_RED_RATIO,
    warmupRatio: typeof settings.warmupRatio === "number" ? settings.warmupRatio : DEFAULT_WARMUP_RATIO,
    warmupPercent: typeof settings.warmupPercent === "number" ? settings.warmupPercent : DEFAULT_WARMUP_PERCENT,
  };
  return <p className="px-2 text-[11px] text-muted-foreground">{warmupDescription(pace)}</p>;
}

function Row({
  entry,
  index,
  total,
  icon,
  iconStyle,
  onMove,
  onToggle,
  onDragStart,
  onDrop,
}: {
  entry: Entry;
  index: number;
  total: number;
  icon: string | null;
  iconStyle: "mono-tint" | "mono-plate" | "color";
  onMove: (from: number, to: number) => void;
  onToggle: (index: number) => void;
  onDragStart: (index: number) => void;
  onDrop: (index: number) => void;
}) {
  const visible = !entry.hidden;
  return (
    <li
      className="flex items-center gap-2 px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      draggable
      tabIndex={0}
      aria-label={`${entry.label}: drag, or use the arrow keys, to reorder`}
      onKeyDown={(event) => {
        if (event.key === "ArrowUp") {
          event.preventDefault();
          onMove(index, index - 1);
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          onMove(index, index + 1);
        }
      }}
      onDragStart={() => onDragStart(index)}
      onDragOver={(event) => event.preventDefault()}
      onDrop={() => onDrop(index)}
    >
      <span className="flex size-4 shrink-0 cursor-grab items-center justify-center text-muted-foreground" aria-hidden="true">
        <svg width="8" height="14" viewBox="0 0 8 14" className="size-3.5 fill-current" aria-hidden="true">
          <circle cx="2" cy="2" r="1.2" />
          <circle cx="6" cy="2" r="1.2" />
          <circle cx="2" cy="7" r="1.2" />
          <circle cx="6" cy="7" r="1.2" />
          <circle cx="2" cy="12" r="1.2" />
          <circle cx="6" cy="12" r="1.2" />
        </svg>
      </span>
      <span className="flex size-4 shrink-0 items-center justify-center text-foreground" aria-hidden="true">
        <ProviderGlyph label={entry.label} size={16} icon={icon} style={iconStyle} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${visible ? "" : "text-muted-foreground"}`}>{entry.label}</span>
        <span className="block truncate text-[10px] text-muted-foreground">
          {entry.sourceLabel}
          {entry.mnemonic === null ? "" : ` · [${entry.mnemonic}]`}
          {entry.isNew ? " · New" : ""}
          {entry.stale ? " · Stale" : ""}
        </span>
      </span>
      <span className="w-16 shrink-0 text-right text-[11px] text-muted-foreground">{visible ? "Visible" : "Invisible"}</span>
      <button
        type="button"
        role="switch"
        aria-checked={visible}
        aria-label={`${visible ? "Hide" : "Show"}: ${entry.label}`}
        className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${visible ? "bg-foreground/80" : "bg-muted-foreground/30"}`}
        onClick={() => onToggle(index)}
      >
        <span className={`absolute top-0.5 size-3 rounded-full bg-background transition-transform ${visible ? "left-3.5" : "left-0.5"}`} aria-hidden="true" />
      </button>
    </li>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex items-start justify-between gap-3 px-2 py-1.5 text-sm">
      <span className="min-w-0">
        <span className="block">{label}</span>
        {hint === undefined ? null : <span className="block text-[11px] text-muted-foreground">{hint}</span>}
      </span>
      <span className="shrink-0">{children}</span>
    </label>
  );
}

const inputClass = "h-7 w-40 rounded-md border border-border bg-background px-2 text-sm";
const areaClass = "h-24 w-72 rounded-md border border-border bg-background p-2 font-mono text-[11px]";

export function QuotaRingsSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const iconsRpc = useRpc<typeof internalContract>();
  const { providers } = experimental_useProviders();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [settings, setSettings] = useState<Settings>({});
  const [dragged, setDragged] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [iconsState, setIconsState] = useState<{ key: string; icons: Record<string, string | null> } | null>(null);
  /** Local text of the mapping field; null — nothing typed since the last confirmed save. */
  const [iconMapDraft, setIconMapDraft] = useState<string | null>(null);
  const [iconMapSaving, setIconMapSaving] = useState(false);
  /** Synchronous guard: two clicks in a row never start two requests. */
  const iconMapSavingRef = useRef(false);
  const iconsKey = JSON.stringify([settings.iconSource ?? "", settings.iconMap ?? "", settings.iconStyle ?? ""]);
  const icons = iconsState !== null && iconsState.key === iconsKey ? iconsState.icons : {};
  const iconStyle = iconStyleOf(settings.iconStyle);

  const load = useCallback(() => {
    rpc
      .call("snapshot")
      .then((result) => {
        const now = Date.now();
        const options = {
          redRatio: typeof result.settings.redRatio === "number" ? result.settings.redRatio : DEFAULT_RED_RATIO,
          warmupRatio: typeof result.settings.warmupRatio === "number" ? result.settings.warmupRatio : DEFAULT_WARMUP_RATIO,
          warmupPercent: typeof result.settings.warmupPercent === "number" ? result.settings.warmupPercent : DEFAULT_WARMUP_PERCENT,
          segmentSplit: result.settings.segmentSplit !== false,
          workdaysPerWeek: typeof result.settings.workdaysPerWeek === "number" ? result.settings.workdaysPerWeek : DEFAULT_SETTINGS.workdaysPerWeek,
          workdaysPerMonth: typeof result.settings.workdaysPerMonth === "number" ? result.settings.workdaysPerMonth : DEFAULT_SETTINGS.workdaysPerMonth,
        };
        const items: IndicatorItem[] = result.accounts.map((account: QuotaIndicator) => {
          // a stale row keeps its last fill even after the reset time has passed
          const rings = account.status === "ok" ? selectRings(account.windows, now, { ...options, keepExpiredFill: account.stale }) : [];
          return { account, rings, urgency: urgencyOf(account, rings) };
        });
        const byProvider = new Map(providers.map((provider) => [provider.id, provider]));
        // the unambiguous layout by identity; result.layout stays the projection in source ids
        const layout: Layout = result.identityLayout;
        setEntries(
          editableList(items, layout).map(({ item, hidden }) => {
            const name = byProvider.get(normalizeProviderId(item.account.providerId))?.displayName ?? item.account.providerLabel;
            return {
              identity: item.account.identity,
              providerId: item.account.providerId,
              sourceLabel: item.account.pluginId === null ? `bb · ${item.account.providerId}` : `${item.account.pluginId} · ${item.account.providerId}`,
              label: joinLabels(name, item.account.accountLabel),
              mnemonic: item.account.mnemonic,
              hidden,
              isNew: item.account.isNew,
              stale: item.account.stale,
            };
          }),
        );
        setSettings(result.settings);
        setError(null);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [rpc, providers]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    iconsRpc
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
  }, [iconsRpc, iconsKey]);

  const update = useCallback(
    (patch: Settings) => {
      rpc
        .call("settings_set", patch)
        .then(() => load())
        .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
    },
    [rpc, load],
  );

  /**
   * The mapping is sent by an explicit Save only: typing never calls the server. The confirmed
   * answer updates the stored value and the icon preview; a failed save keeps the draft to retry.
   */
  const saveIconMap = useCallback(() => {
    if (!canSaveIconMap(iconMapDraft, iconMapSavingRef.current)) return;
    const sent = iconMapDraft as string;
    iconMapSavingRef.current = true;
    setIconMapSaving(true);
    rpc
      .call("settings_set", { iconMap: sent })
      .then((result) => {
        // the stored mapping and the preview follow the answer, without re-reading a snapshot
        setSettings(result.settings);
        setIconMapDraft((current) => draftAfterSave(current, sent));
        setError(null);
      })
      .catch((cause: unknown) => {
        // the draft is still there: the user sees the error and can save again
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        iconMapSavingRef.current = false;
        setIconMapSaving(false);
      });
  }, [rpc, iconMapDraft]);

  const save = useCallback(
    (next: Entry[], touched: string[], reorder: boolean) => {
      setEntries(next);
      // `touched` is the row the user acted on: the server changes only that row's flag, and its
      // place when the operation moved it. Everything else is confirmed by the server's answer.
      rpc
        .call("layout_set", { ...layoutOf(next.map((entry) => ({ identity: entry.identity, hidden: entry.hidden }))), touched, reorder })
        .then(() => {
          // the server cleared the new mark of the addressed row: the screen follows at once
          setEntries((current) =>
            current === null ? current : current.map((entry) => (touched.includes(entry.identity) ? { ...entry, isNew: false } : entry)),
          );
          setError(null);
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : String(cause));
          // nothing was saved: show what the server actually holds
          void load();
        });
    },
    [rpc, load],
  );

  const move = (from: number, to: number) => {
    if (entries === null) return;
    const moved = entries[from];
    // a move that changes nothing is not an action: it must not clear the new mark
    if (moved === undefined || from === to || to < 0 || to >= entries.length) return;
    save(moveEntry(entries, from, to), [moved.identity], true);
  };
  const toggle = (index: number) => {
    if (entries === null) return;
    const target = entries[index];
    if (target === undefined) return;
    save(
      entries.map((entry, i) => (i === index ? { ...entry, hidden: !entry.hidden } : entry)),
      [target.identity],
      false,
    );
  };
  const drop = (index: number) => {
    if (dragged !== null) {
      move(dragged, index);
      setDragged(null);
    }
  };

  return (
    <div className="space-y-4">
      <section className="space-y-1">
        <h4 className="px-2 text-sm font-medium">Indicator appearance</h4>
        <div className="divide-y divide-border rounded-lg border border-border">
          <Field label="Icon size" hint="2× needs room under the sidebar footer; otherwise 1× is shown.">
            <select className={inputClass} value={String(settings.scale ?? 2)} onChange={(event) => update({ scale: Number(event.target.value) })}>
              <option value="1">1×</option>
              <option value="2">2×</option>
            </select>
          </Field>
          <Field label="Maximum rows" hint="1–4. Indicators that do not fit go to the «+N» chip.">
            <input className={inputClass} type="number" min={1} max={4} value={Number(settings.maxRows ?? 1)} onChange={(event) => update({ maxRows: Number(event.target.value) })} />
          </Field>
          <Field label="Workdays per week" hint="1–7 segments on the weekly ring; default 5.">
            <input className={inputClass} type="number" min={1} max={7} step={1} value={Number(settings.workdaysPerWeek ?? DEFAULT_SETTINGS.workdaysPerWeek)} onChange={(event) => update({ workdaysPerWeek: Number(event.target.value) })} />
          </Field>
          <Field label="Workdays per month" hint="1–31 segments on the monthly ring; default 22.">
            <input className={inputClass} type="number" min={1} max={31} step={1} value={Number(settings.workdaysPerMonth ?? DEFAULT_SETTINGS.workdaysPerMonth)} onChange={(event) => update({ workdaysPerMonth: Number(event.target.value) })} />
          </Field>
          <Field label="Red threshold" hint="r = (used + 0.1) / (norm + 0.1); after warm-up a ring turns red at r ≥ threshold.">
            <input className={inputClass} type="number" step="0.05" min={1.01} max={10} value={Number(settings.redRatio ?? DEFAULT_RED_RATIO)} onChange={(event) => update({ redRatio: Number(event.target.value) })} />
          </Field>
          <Field label="Warm-up length" hint="% of window elapsed before the usual warning threshold applies; 0–50, 0 turns warm-up off.">
            <input className={inputClass} type="number" step="1" min={0} max={50} value={Number(settings.warmupPercent ?? DEFAULT_WARMUP_PERCENT)} onChange={(event) => update({ warmupPercent: Number(event.target.value) })} />
          </Field>
          <Field label="Warm-up start (× norm)" hint="Red threshold at 0% elapsed: 10 = 1000% of the norm; eases to the red threshold by the end of warm-up.">
            <input className={inputClass} type="number" step="0.5" min={1.3} max={20} value={Number(settings.warmupRatio ?? DEFAULT_WARMUP_RATIO)} onChange={(event) => update({ warmupRatio: Number(event.target.value) })} />
          </Field>
          <Field label="Colour by position" hint="Week and month rings: before the current segment by norm, after it by pace.">
            <input type="checkbox" checked={settings.segmentSplit !== false} onChange={(event) => update({ segmentSplit: event.target.checked })} />
          </Field>
          <Field label="Show current segment mark" hint="Arc on the inner side of week and month rings.">
            <input type="checkbox" checked={settings.segmentMark === true} onChange={(event) => update({ segmentMark: event.target.checked })} />
          </Field>
        </div>
        <WarmupHint settings={settings} />
        <SpaceHint settings={settings} />
      </section>

      <section className="space-y-1">
        <h4 className="px-2 text-sm font-medium">Provider icons</h4>
        <div className="divide-y divide-border rounded-lg border border-border">
          <Field label="Icon source" hint="HTTPS template with {name}; empty — letters are drawn.">
            <input className={inputClass} type="text" value={String(settings.iconSource ?? "")} onChange={(event) => update({ iconSource: event.target.value })} />
          </Field>
          <div className="flex items-start justify-between gap-3 px-2 py-1.5 text-sm">
            <label htmlFor="quota-rings-icon-map" className="min-w-0">
              <span className="block">Provider id → icon name</span>
              <span className="block text-[11px] text-muted-foreground">One mapping per line: provider-id = icon-name. The text is applied on Save.</span>
            </label>
            <span className="flex shrink-0 flex-col items-end gap-1">
              <textarea
                id="quota-rings-icon-map"
                className={areaClass}
                value={iconMapDraft ?? String(settings.iconMap ?? "")}
                // local only: typing changes the text and never calls the server
                onChange={(event) => setIconMapDraft(event.target.value)}
              />
              <button
                type="button"
                className="h-7 rounded-md border border-border bg-background px-3 text-sm disabled:opacity-50"
                disabled={!canSaveIconMap(iconMapDraft, iconMapSaving)}
                onClick={saveIconMap}
              >
                {iconMapSaving ? "Saving…" : "Save"}
              </button>
            </span>
          </div>
          <Field label="Icon style" hint="mono-tint recolours to the theme; mono-plate draws as is on a theme plate; color uses the -color variant.">
            <select className={inputClass} value={String(settings.iconStyle ?? "mono-tint")} onChange={(event) => update({ iconStyle: event.target.value })}>
              <option value="mono-tint">Monochrome, tinted to the theme</option>
              <option value="mono-plate">Monochrome on a theme plate</option>
              <option value="color">Colour variant</option>
            </select>
          </Field>
        </div>
        <p className="px-2 text-[11px] text-muted-foreground">
          Provider marks belong to their owners. The plugin neither ships nor distributes them and claims no rights to modify protected content. Recolouring happens only because you chose that style; if you are in doubt whether using or recolouring a mark is legitimate, choose another style or clear the icon source.
        </p>
      </section>

      <section className="space-y-1">
        <h4 className="px-2 text-sm font-medium">Providers and data</h4>
        {entries === null ? (
          <p className="text-sm text-muted-foreground">Loading indicators…</p>
        ) : entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No indicators: quota sources did not answer.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
            {entries.map((entry, index) => (
              <Row
                key={entry.identity}
                entry={entry}
                index={index}
                total={entries.length}
                icon={icons[normalizeProviderId(entry.providerId)] ?? null}
                iconStyle={iconStyle}
                onMove={move}
                onToggle={toggle}
                onDragStart={setDragged}
                onDrop={drop}
              />
            ))}
          </ul>
        )}
        <p className="px-2 text-[11px] text-muted-foreground">
          Drag a row by its handle or use the arrow keys to reorder. The switch turns one indicator on or off; each row shows its source (plugin · provider id). Indicators missing from this list are appended by urgency.
        </p>
      </section>

      {error === null ? null : (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
