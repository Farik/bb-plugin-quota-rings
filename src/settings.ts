// Plugin settings: defaults, parsing and merging. Pure module.
// Stored in the plugin's storage and drawn on the plugin page in three groups;
// the plugin has no declarative bb settings.

export type IconStyle = "mono-tint" | "mono-plate" | "color";

export interface Settings {
  /** Red threshold: r ≥ threshold — the window will run out before the reset. */
  redRatio: number;
  /** Red threshold at the very start of a window (10 = 1000% of the norm); eases to redRatio. */
  warmupRatio: number;
  /** Percent of the window's time over which the threshold eases; 0 — no warm-up. */
  warmupPercent: number;
  /** Color by position relative to the current segment on the week and month rings. */
  segmentSplit: boolean;
  /** Show the arc of the current segment. */
  segmentMark: boolean;
  /** Icon size: 1 or 2. */
  scale: 1 | 2;
  /** Maximum number of rows, 1–4. */
  maxRows: number;
  /** Number of segments on the weekly ring, 1–7. */
  workdaysPerWeek: number;
  /** Number of segments on the monthly ring, 1–31. */
  workdaysPerMonth: number;
  /** HTTPS icon URL template with {name}. */
  iconSource: string;
  /** Line-by-line provider-id = icon-name mapping. */
  iconMap: string;
  iconStyle: IconStyle;
}

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  redRatio: 1.25,
  warmupRatio: 10,
  warmupPercent: 10,
  segmentSplit: true,
  segmentMark: false,
  scale: 2,
  maxRows: 1,
  workdaysPerWeek: 5,
  workdaysPerMonth: 22,
  iconSource: "",
  iconMap: "",
  iconStyle: "mono-tint",
};

export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[];

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function workdays(value: unknown, fallback: number, maximum: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= maximum ? value : fallback;
}

function percent(value: unknown, fallback: number, maximum: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= maximum ? Math.round(value) : fallback;
}

/** Values from storage → a full set with type and bounds checking. */
export function parseSettings(raw: unknown): Settings {
  const source = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  const ratio = typeof source.redRatio === "number" && Number.isFinite(source.redRatio) && source.redRatio > 1 && source.redRatio <= 10 ? source.redRatio : d.redRatio;
  const warmupRatio = typeof source.warmupRatio === "number" && Number.isFinite(source.warmupRatio) && source.warmupRatio > 1 && source.warmupRatio <= 20 ? source.warmupRatio : d.warmupRatio;
  const warmupPercent = percent(source.warmupPercent, d.warmupPercent, 50);
  const rows = typeof source.maxRows === "number" && Number.isFinite(source.maxRows) ? Math.max(1, Math.min(4, Math.floor(source.maxRows))) : d.maxRows;
  const scale = source.scale === 2 || source.scale === "2" ? 2 : source.scale === 1 || source.scale === "1" ? 1 : d.scale;
  const style = source.iconStyle === "color" || source.iconStyle === "mono-plate" ? source.iconStyle : d.iconStyle;
  return {
    redRatio: ratio,
    warmupRatio,
    warmupPercent,
    segmentSplit: bool(source.segmentSplit, d.segmentSplit),
    segmentMark: bool(source.segmentMark, d.segmentMark),
    scale,
    maxRows: rows,
    workdaysPerWeek: workdays(source.workdaysPerWeek, d.workdaysPerWeek, 7),
    workdaysPerMonth: workdays(source.workdaysPerMonth, d.workdaysPerMonth, 31),
    iconSource: str(source.iconSource, d.iconSource),
    iconMap: str(source.iconMap, d.iconMap),
    iconStyle: style,
  };
}

/** Partial update: unknown keys are ignored, values are validated. */
export function mergeSettings(current: Settings, patch: unknown): Settings {
  const source = typeof patch === "object" && patch !== null ? (patch as Record<string, unknown>) : {};
  const picked: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    if (key in source) picked[key] = source[key];
  }
  return parseSettings({ ...current, ...picked });
}

/**
 * Migrating previous declarative bb settings into the plugin's storage: values
 * arrive as strings ("2", "true"); unknown keys (for example, disabled sources)
 * are dropped.
 */
export function migrateSettings(raw: unknown): Settings {
  const source = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const picked: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const value = source[key];
    if (value === undefined) continue;
    if (["scale", "maxRows", "redRatio", "warmupRatio", "warmupPercent", "workdaysPerWeek", "workdaysPerMonth"].includes(key)) {
      const numeric = typeof value === "number" ? value : Number(value);
      picked[key] = Number.isFinite(numeric) ? numeric : value;
    } else if (key === "segmentSplit" || key === "segmentMark") {
      picked[key] = value === true || value === "true" || value === "1" ? true : value === false || value === "false" || value === "0" ? false : value;
    } else {
      picked[key] = value;
    }
  }
  return parseSettings(picked);
}

/** Value from the CLI: a number, true/false, or a string. */
export function parseSettingValue(key: keyof Settings, raw: string): unknown {
  if (["redRatio", "warmupRatio", "warmupPercent", "maxRows", "scale", "workdaysPerWeek", "workdaysPerMonth"].includes(key)) {
    const value = Number(raw);
    return Number.isFinite(value) ? value : raw;
  }
  if (key === "segmentSplit" || key === "segmentMark") {
    return raw === "true" || raw === "1" ? true : raw === "false" || raw === "0" ? false : raw;
  }
  return raw;
}
