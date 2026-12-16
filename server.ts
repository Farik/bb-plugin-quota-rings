// bb-plugin-quota-rings — server side: quota snapshot for the overlay and CLI.
//
// Quotas are read passively only: built-in bb usage with refresh:false and the
// provider-usage.v1 RPC of external plugins with refresh:false (the z.ai fallback
// does not touch the network — it returns the last cache or not_polled). There is
// no provider polling of our own and no timers: the snapshot is built on request
// and cached for a minute.
//
// Identities, the last known good state, the layout and the settings live in
// src/service.ts; this file wires them to bb and adds the icon downloader and the CLI.
import { createHash } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { UsageApi } from "./src/collect.ts";
import { createQuotaService, LAYOUT_KEY, SETTINGS_KEY } from "./src/service.ts";
import { parseSettingValue, SETTING_KEYS, type Settings } from "./src/settings.ts";
import { LAYOUT_CHANNEL, SETTINGS_CHANNEL, type Layout, type QuotaIndicator, type ScaleState } from "./src/model.ts";
import { notStarted } from "./src/windows.ts";
import { MAX_ICON_BYTES, sanitizeSvg } from "./src/icons/sanitize.ts";
import { iconStyleOf, iconUrl, iconVariant, isUsableTemplate, parseIconMap, shouldRefresh } from "./src/icons/source.ts";

export { LAYOUT_KEY, SETTINGS_KEY };

const SETTING_RED_RATIO = "redRatio";
const SETTING_SEGMENT_SPLIT = "segmentSplit";
const SETTING_SEGMENT_MARK = "segmentMark";
const SETTING_SCALE = "scale";
const SETTING_MAX_ROWS = "maxRows";
const SETTING_DISABLED_SOURCES = "disabledSources";
const SETTING_ICON_SOURCE = "iconSource";
const SETTING_ICON_MAP = "iconMap";
const SETTING_ICON_STYLE = "iconStyle";

/** Storage key holding the last scale decision (for the settings page). */
export const SCALE_STATE_KEY = "scaleState";
/** A source id comes from the source: its length is not ours to bound. */
const ID_MAX = 4_096;
/** The list is bounded by the number of entries (unchanged boundary). */
const IDS_MAX = 200;

const windowSchema = z.object({
  id: z.string(),
  kind: z.enum(["five-hour", "weekly", "monthly", "unknown"]),
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
  lengthMs: z.number().nullable(),
  pool: z.string().nullable(),
});

const staleReasonSchema = z.enum([
  "timeout",
  "list-error",
  "resource-error",
  "source-missing",
  "builtin-error",
  "source-no-data",
  "older-observation",
]);

const accountSchema = z.object({
  id: z.string(),
  identity: z.string(),
  source: z.enum(["bb", "plugin"]),
  pluginId: z.string().nullable(),
  providerId: z.string(),
  providerLabel: z.string(),
  accountLabel: z.string().nullable(),
  accountKey: z.string().nullable(),
  mnemonic: z.string().nullable(),
  status: z.enum(["ok", "no-data"]),
  statusText: z.string().nullable(),
  windows: z.array(windowSchema),
  observedAt: z.number().nullable(),
  stale: z.boolean(),
  staleReason: staleReasonSchema.nullable(),
  isNew: z.boolean(),
});

const layoutSchema = z.object({
  order: z.array(z.string().min(1).max(ID_MAX)).max(IDS_MAX),
  hidden: z.array(z.string().min(1).max(ID_MAX)).max(IDS_MAX),
});

const layoutInputSchema = layoutSchema.extend({
  /** Rows the user acted on in this save (source ids or identities); absent — a full save. */
  touched: z.array(z.string().min(1).max(ID_MAX)).max(IDS_MAX).optional(),
  /** The operation moved a row: the order is applied for the touched rows only. */
  reorder: z.boolean().optional(),
});

const scaleStateSchema = z.object({
  requested: z.number().int().min(1).max(2),
  scale: z.number().int().min(1).max(2),
  requestedRows: z.number().int().min(1).max(4),
  rows: z.number().int().min(1).max(4),
  free: z.number().int().nonnegative().nullable(),
  downgraded: z.boolean(),
  at: z.number(),
});

// Schemas operate at the wire boundary; app.tsx imports only the contract type.
export const rpcContract = defineRpcContract({
  snapshot: {
    input: z.null(),
    output: z.object({
      accounts: z.array(accountSchema),
      fetchedAt: z.number(),
      layout: layoutSchema,
      /** The same order and visibility by identity: what the plugin's own overlay and page use. */
      identityLayout: layoutSchema,
      /** Revision of the stored layout: orders a snapshot answer against a confirmed save. */
      layoutRevision: z.number().int().nonnegative(),
      settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
    }),
  },
  settings_set: {
    input: z.record(z.string(), z.unknown()),
    output: z.object({ settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }),
  },
  layout_set: {
    input: layoutInputSchema,
    output: z.object({ layout: layoutSchema }),
  },
  scale_report: {
    input: scaleStateSchema.omit({ at: true }),
    output: z.object({ ok: z.literal(true) }),
  },
  scale_state: {
    input: z.null(),
    output: z.object({ state: scaleStateSchema.nullable() }),
  },
});

/** Internal contract: downloaded icons and the stored layout are not published to the outside. */
export const internalContract = defineRpcContract({
  icons_get: {
    input: z.null(),
    output: z.object({ icons: z.record(z.string(), z.string().nullable()), fetchedAt: z.number().nullable() }),
  },
  /**
   * One confirmed state: the layout by identity with its revision and the identities that state
   * knows. Storage only, so a signal never reaches a source; the identity set is the registry, not
   * the order (a reset empties the order while the rows remain).
   */
  layout_get: {
    input: z.null(),
    output: z.object({
      layout: layoutSchema,
      revision: z.number().int().nonnegative(),
      identities: z.array(z.string().min(1).max(ID_MAX)),
    }),
  },
});

export default function plugin(bb: BbPluginApi): void {
  bb.log.info("loaded");

  const api: UsageApi = {
    usageLimits: (args) => bb.sdk.system.usageLimits(args),
    callRpc: (args) => bb.sdk.plugins.callRpc(args as Parameters<typeof bb.sdk.plugins.callRpc>[0]),
    discoverRpc: (args) => bb.sdk.plugins.experimental_discoverRpc(args),
  };

  // --- provider icons: the user picks the source, we download and cache them locally ---
  const ICON_STATE_KEY = "icons:state";
  const ICON_FETCH_TIMEOUT_MS = 5_000;
  /** Download queue: a single stream; a forced refresh never runs in parallel with a regular one. */
  let iconsChain: Promise<void> = Promise.resolve();

  function scheduleIconRefresh(force: boolean): Promise<void> {
    const run = iconsChain.then(() => refreshIcons(force));
    iconsChain = run.catch(() => {});
    return run;
  }

  const service = createQuotaService({
    api,
    kv: bb.storage.kv,
    readLegacySettings: async () => (await bb.sdk.plugins.getSettings({ pluginId: bb.pluginId })) as unknown,
    log: { warn: (message) => bb.log.warn(message) },
    onSettingsChanged: (next, previous) => {
      // changed icon settings are a reason to re-download them, in the shared queue
      if (next.iconSource !== previous.iconSource || next.iconMap !== previous.iconMap || next.iconStyle !== previous.iconStyle) {
        void scheduleIconRefresh(true).catch(() => {
          // an icon download failure must not break the plugin
        });
      }
      // The write is already confirmed. Open overlays apply the values and re-read their icons
      // without collecting quotas; a signal failure cannot turn the stored settings into a failure.
      try {
        bb.realtime.publish(SETTINGS_CHANNEL, { settings: next });
      } catch (cause) {
        bb.log.warn(`the settings signal was not published: ${cause instanceof Error ? cause.message : "unknown error"}`);
      }
    },
  });

  const settings = { get: () => service.readSettings(), set: (patch: unknown) => service.setSettings(patch) };

  /**
   * Announce a confirmed layout save to every open window. The signal tells the overlay to read
   * the stored layout; it is published only after the write succeeded, so a failed save is silent.
   */
  function announceLayout(): void {
    try {
      bb.realtime.publish(LAYOUT_CHANNEL, {});
    } catch (cause) {
      // a notification must never turn a stored layout into a failed save
      bb.log.warn(`the layout signal was not published: ${cause instanceof Error ? cause.message : "unknown error"}`);
    }
  }

  async function fetchIcon(url: string): Promise<string | null> {
    if (!/^https:\/\//i.test(url)) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ICON_FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { signal: controller.signal });
      // 404/403/500 — no variant: a letter, not a substitute SVG
      if (!response.ok) return null;
      // a redirect to http is not allowed
      if (!/^https:\/\//i.test(response.url)) return null;
      const type = response.headers.get("content-type") ?? "";
      if (!/svg|xml/i.test(type)) return null;
      const length = Number(response.headers.get("content-length") ?? "");
      if (Number.isFinite(length) && length > MAX_ICON_BYTES) return null;
      const body = await response.arrayBuffer();
      if (body.byteLength > MAX_ICON_BYTES) return null;
      return sanitizeSvg(new TextDecoder().decode(body));
    } catch {
      return null; // download failure — a letter, no error in the UI
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshIcons(force: boolean): Promise<void> {
    const values = await settings.get();
    const template = values.iconSource;
    const map = parseIconMap(values.iconMap);
    if (!isUsableTemplate(template) || Object.keys(map).length === 0) return;
    // the cache is bound to the source: template or mapping changed — download again
    const variant = iconVariant(values.iconStyle);
    const sourceKey = iconSourceKey(template, map, variant);
    const state = (await bb.storage.kv.get<{ fetchedAt?: number; sourceKey?: string }>(ICON_STATE_KEY)) ?? {};
    if (state.sourceKey === sourceKey && !shouldRefresh(typeof state.fetchedAt === "number" ? state.fetchedAt : null, Date.now(), force)) {
      return;
    }
    const names = [...new Set(Object.values(map))];
    const downloaded = await Promise.all(names.map((name) => fetchIcon(iconUrl(template, name, variant))));
    let stored = 0;
    for (const [index, name] of names.entries()) {
      const svg = downloaded[index];
      if (svg === null) continue;
      await bb.storage.kv.set(`icons:svg:${sourceKey}:${name}`, svg);
      stored += 1;
    }
    // on a total failure we do not set the marker — icons can be downloaded again
    if (stored === 0 && state.sourceKey !== sourceKey) return;
    await bb.storage.kv.set(ICON_STATE_KEY, {
      sourceKey,
      fetchedAt: stored > 0 ? Date.now() : (state.fetchedAt ?? null),
      names,
    });
  }

  /** providerId → sanitized SVG (or null — then a letter is drawn). */
  async function iconsFor(): Promise<{ icons: Record<string, string | null>; fetchedAt: number | null }> {
    const values = await settings.get();
    const template = values.iconSource;
    const map = parseIconMap(values.iconMap);
    // wait for both the forced refresh after a setting save and the regular one
    await scheduleIconRefresh(false);
    // settings may have changed while the download ran — read them again
    const current = await settings.get();
    const currentTemplate = current.iconSource;
    const currentMap = parseIconMap(current.iconMap);
    const state = (await bb.storage.kv.get<{ fetchedAt?: number; sourceKey?: string }>(ICON_STATE_KEY)) ?? {};
    const sourceKey = iconSourceKey(currentTemplate, currentMap, iconVariant(current.iconStyle));
    const icons: Record<string, string | null> = {};
    for (const [providerId, name] of Object.entries(currentMap)) {
      const key = state.sourceKey === sourceKey ? `icons:svg:${sourceKey}:${name}` : null;
      icons[providerId] = key === null ? null : ((await bb.storage.kv.get<string>(key)) ?? null);
    }
    return { icons, fetchedAt: typeof state.fetchedAt === "number" ? state.fetchedAt : null };
  }

  bb.rpc.register(
    rpcContract,
    {
      snapshot: () => service.snapshot(),
      settings_set: async (input) => ({ settings: (await settings.set(input)) as unknown as Record<string, string | number | boolean> }),
      layout_set: async (input) => {
        const layout: Layout = await service.setLayout({ order: input.order, hidden: input.hidden, touched: input.touched, reorder: input.reorder });
        announceLayout();
        return { layout };
      },
      // the overlay reports what it actually drew; the settings page reads this
      scale_report: async (input) => {
        await bb.storage.kv.set(SCALE_STATE_KEY, { ...input, at: Date.now() });
        return { ok: true as const };
      },
      scale_state: async () => {
        const stored = await bb.storage.kv.get<ScaleState>(SCALE_STATE_KEY);
        return { state: stored ?? null };
      },
    },
    {
      experimental_discoverable: true,
      experimental_description: "Quota rings snapshot: built-in bb provider usage plus provider-usage.v1 plugin resources (passive reads).",
    },
  );
  // downloaded icons are for the plugin UI only; the stored layout is read without a collection
  bb.rpc.register(internalContract, { icons_get: () => iconsFor(), layout_get: () => service.readIdentityLayout() }, { experimental_discoverable: false });

  const usage = [
    "Usage:",
    "  bb quota-rings snapshot [--json]",
    "  bb quota-rings layout [--reset] [--json]",
    "  bb quota-rings config [--json]",
    "  bb quota-rings config set <key> <value>",
  ].join("\n");
  bb.cli.register({
    name: "quota-rings",
    summary: "Quota rings: indicator snapshot, order and settings",
    commands: [
      { name: "snapshot", summary: "Show indicators and their windows", usage: "bb quota-rings snapshot [--json]" },
      { name: "layout", summary: "Show order and hidden indicators; --reset restores the default", usage: "bb quota-rings layout [--reset] [--json]" },
      { name: "config", summary: "Show settings; set <key> <value> changes one", usage: "bb quota-rings config [--json] | config set <key> <value>" },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const [command] = argv.filter((arg) => arg !== "--json" && arg !== "--reset");
      if (command === "help" || command === "--help") return { exitCode: 0, stdout: usage };
      if (command === "config") {
        const args = argv.filter((arg) => arg !== "--json");
        if (args[1] === "set") {
          const key = args[2] as keyof Settings | undefined;
          const raw = args[3];
          if (key === undefined || raw === undefined || !SETTING_KEYS.includes(key)) {
            return { exitCode: 1, stderr: `Unknown setting. Available: ${SETTING_KEYS.join(", ")}\n` };
          }
          const next = await settings.set({ [key]: parseSettingValue(key, raw) });
          return { exitCode: 0, stdout: json ? JSON.stringify(next, null, 2) + "\n" : `${key} = ${JSON.stringify(next[key])}\n` };
        }
        const current = await settings.get();
        return { exitCode: 0, stdout: json ? JSON.stringify(current, null, 2) + "\n" : renderSettings(current) };
      }
      if (command === "layout") {
        if (argv.includes("--reset")) {
          await service.resetLayout();
          announceLayout();
          return { exitCode: 0, stdout: "Order reset: indicators are back to urgency order, nothing is hidden.\n" };
        }
        const layout = await service.readLayout();
        return { exitCode: 0, stdout: json ? JSON.stringify(layout, null, 2) + "\n" : renderLayout(layout) };
      }
      if (command !== undefined && command !== "snapshot") return { exitCode: 1, stderr: usage };
      const result = await service.snapshot();
      return { exitCode: 0, stdout: json ? JSON.stringify(result, null, 2) + "\n" : renderAccounts(result.accounts) };
    },
  });

  bb.onDispose(() => {
    service.clear();
    bb.log.info("disposed");
  });
}

/** Text view of the snapshot for the CLI. */
function renderAccounts(accounts: readonly QuotaIndicator[]): string {
  if (accounts.length === 0) return "No indicators: quota sources did not answer.\n";
  const lines: string[] = [];
  for (const account of accounts) {
    const head = [account.providerLabel, account.accountLabel].filter((part) => part !== null && part !== "").join(" · ");
    const badge = account.mnemonic === null ? "" : ` [${account.mnemonic}]`;
    const mark = account.isNew ? " (new)" : "";
    if (account.status !== "ok") {
      lines.push(`${head}${badge}${mark}: no data (${account.statusText ?? "the source did not answer"})`);
      continue;
    }
    const stale = account.stale ? ` — stale (${account.staleReason ?? "source did not answer"})` : "";
    lines.push(`${head}${badge}${mark}${stale}:`);
    for (const w of account.windows) {
      const reset = notStarted(w) ? "window not started" : w.resetsAt === null ? "reset unknown" : `reset ${w.resetsAt}`;
      lines.push(`  • ${w.label}: ${Math.round(w.usedPercent)}% (${reset})`);
    }
  }
  return lines.join("\n") + "\n";
}

/** Icon source key: template + mapping + variant (monochrome and colored are different files). */
function iconSourceKey(template: string, map: Record<string, string>, variant: string): string {
  return createHash("sha256").update(`${template}\u0000${JSON.stringify(map)}\u0000${variant}`).digest("hex").slice(0, 12);
}

/** Settings as text. */
function renderSettings(settings: Settings): string {
  return SETTING_KEYS.map((key) => `${key} = ${JSON.stringify(settings[key])}`).join("\n") + "\n";
}

/** Order and hidden indicators as text. */
function renderLayout(layout: Layout): string {
  const lines = [`Order: ${layout.order.length === 0 ? "not set (by urgency)" : layout.order.join(", ")}`];
  lines.push(`Hidden: ${layout.hidden.length === 0 ? "none" : layout.hidden.join(", ")}`);
  return lines.join("\n") + "\n";
}
