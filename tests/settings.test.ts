import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, mergeSettings, migrateSettings, parseSettings, parseSettingValue, SETTING_KEYS } from "../src/settings.ts";

test("empty storage — the defaults", () => {
  assert.deepEqual(parseSettings(undefined), { ...DEFAULT_SETTINGS });
  assert.deepEqual(parseSettings({}), { ...DEFAULT_SETTINGS });
  assert.deepEqual(parseSettings("junk"), { ...DEFAULT_SETTINGS });
});

test("values from storage are validated", () => {
  const s = parseSettings({ redRatio: 0.5, maxRows: 9, workdaysPerWeek: 7, workdaysPerMonth: 31, scale: "2", iconStyle: "color", segmentMark: true, iconSource: "https://x/{name}.svg" });
  assert.equal(s.redRatio, 1.25, "a threshold below 1 falls back to the default");
  assert.equal(s.maxRows, 4, "rows are clamped to 1..4");
  assert.equal(s.workdaysPerWeek, 7);
  assert.equal(s.workdaysPerMonth, 31);
  assert.equal(s.scale, 2);
  assert.equal(s.iconStyle, "color");
  assert.equal(s.segmentMark, true);
  assert.equal(s.iconSource, "https://x/{name}.svg");
  assert.equal(DEFAULT_SETTINGS.scale, 2, "2× by default");
  assert.equal(parseSettings({ scale: 3 }).scale, 2, "an unknown size — the default 2×");
  assert.equal(parseSettings({ scale: 1 }).scale, 1, "an explicit 1× is kept");
  assert.equal(parseSettings({ scale: "1" }).scale, 1);
  assert.equal(parseSettings({ maxRows: 2.7 }).maxRows, 2);
});

test("warm-up settings have defaults and are validated", () => {
  assert.equal(DEFAULT_SETTINGS.warmupRatio, 10, "1000% of the norm at the start of a window");
  assert.equal(DEFAULT_SETTINGS.warmupPercent, 10, "the first 10% of the window");
  assert.equal(parseSettings({ warmupRatio: 2.5, warmupPercent: 25 }).warmupRatio, 2.5);
  assert.equal(parseSettings({ warmupRatio: 2.5, warmupPercent: 25 }).warmupPercent, 25);
  assert.equal(parseSettings({ warmupPercent: 0 }).warmupPercent, 0, "0 turns the warm-up off");
  assert.equal(parseSettings({ warmupPercent: 12.6 }).warmupPercent, 13, "percent is rounded");
  for (const value of [1, 0.5, 21, Number.NaN, "10", null]) {
    assert.equal(parseSettings({ warmupRatio: value }).warmupRatio, 10, `ratio: ${String(value)}`);
  }
  for (const value of [-1, 51, Number.POSITIVE_INFINITY, "10", null]) {
    assert.equal(parseSettings({ warmupPercent: value }).warmupPercent, 10, `percent: ${String(value)}`);
  }
});

test("warm-up keys go through config set, migration and partial updates", () => {
  assert.equal(parseSettingValue("warmupRatio", "8"), 8);
  assert.equal(parseSettingValue("warmupPercent", "0"), 0);
  const migrated = migrateSettings({ warmupRatio: "8", warmupPercent: "20" });
  assert.equal(migrated.warmupRatio, 8);
  assert.equal(migrated.warmupPercent, 20);
  const next = mergeSettings(DEFAULT_SETTINGS, { warmupPercent: 0 });
  assert.equal(next.warmupPercent, 0);
  assert.equal(next.warmupRatio, 10, "the other warm-up setting is untouched");
  assert.ok(SETTING_KEYS.includes("warmupRatio") && SETTING_KEYS.includes("warmupPercent"), "CLI config lists both");
});

test("workday counts are integers within their bounds; anything else restores the default", () => {
  for (const value of [0, 8, 2.5, Number.NaN, Number.POSITIVE_INFINITY, "6", null]) {
    assert.equal(parseSettings({ workdaysPerWeek: value }).workdaysPerWeek, 5, `week: ${String(value)}`);
  }
  for (const value of [0, 32, 20.5, Number.NaN, Number.POSITIVE_INFINITY, "20", null]) {
    assert.equal(parseSettings({ workdaysPerMonth: value }).workdaysPerMonth, 22, `month: ${String(value)}`);
  }
  assert.equal(parseSettings({ workdaysPerWeek: 1 }).workdaysPerWeek, 1);
  assert.equal(parseSettings({ workdaysPerMonth: 1 }).workdaysPerMonth, 1);
});

test("a partial update leaves other settings alone and ignores unknown keys", () => {
  const current = parseSettings({ redRatio: 1.5, maxRows: 3, workdaysPerWeek: 6 });
  const next = mergeSettings(current, { maxRows: 2, workdaysPerMonth: 20, disabledSources: "acp-grok", scale: 2 });
  assert.equal(next.maxRows, 2);
  assert.equal(next.scale, 2);
  assert.equal(next.workdaysPerWeek, 6, "the other workday count is unchanged");
  assert.equal(next.workdaysPerMonth, 20);
  assert.equal(next.redRatio, 1.5, "the rest is unchanged");
  assert.equal("disabledSources" in next, false, "an unknown key does not get in");
  assert.deepEqual(mergeSettings(current, "junk"), current);
});

test("every key is covered by parsing", () => {
  for (const key of SETTING_KEYS) {
    const merged = mergeSettings(DEFAULT_SETTINGS, { [key]: DEFAULT_SETTINGS[key] });
    assert.deepEqual(merged, { ...DEFAULT_SETTINGS }, key);
  }
});

test("value from the CLI: number, boolean, string", () => {
  assert.equal(parseSettingValue("redRatio", "1.5"), 1.5);
  assert.equal(parseSettingValue("maxRows", "3"), 3);
  assert.equal(parseSettingValue("scale", "2"), 2);
  assert.equal(parseSettingValue("workdaysPerWeek", "6"), 6);
  assert.equal(parseSettingValue("workdaysPerMonth", "20"), 20);
  assert.equal(parseSettingValue("segmentMark", "true"), true);
  assert.equal(parseSettingValue("segmentSplit", "false"), false);
  assert.equal(parseSettingValue("iconSource", "https://x/{name}.svg"), "https://x/{name}.svg");
  assert.equal(parseSettingValue("maxRows", "abc"), "abc", "not a number — a string, parsing will reject it");
});

test("migrating previous declarative settings: strings become numbers and booleans", () => {
  const migrated = migrateSettings({ scale: "2", maxRows: "2", workdaysPerWeek: "6", workdaysPerMonth: "20", segmentMark: "true", segmentSplit: "false", redRatio: "1.5", iconSource: "https://x/{name}.svg", iconStyle: "color", disabledSources: "acp-grok" });
  assert.equal(migrated.scale, 2);
  assert.equal(migrated.maxRows, 2);
  assert.equal(migrated.workdaysPerWeek, 6);
  assert.equal(migrated.workdaysPerMonth, 20);
  assert.equal(migrated.segmentMark, true);
  assert.equal(migrated.segmentSplit, false);
  assert.equal(migrated.redRatio, 1.5);
  assert.equal(migrated.iconSource, "https://x/{name}.svg");
  assert.equal(migrated.iconStyle, "color");
  assert.equal("disabledSources" in migrated, false, "a legacy field without a replacement is not migrated");
});

test("migration: an empty or junk value falls back to the default", () => {
  assert.deepEqual(migrateSettings(undefined), { ...DEFAULT_SETTINGS });
  assert.deepEqual(migrateSettings({ scale: "abc" }).scale, 2);
});
