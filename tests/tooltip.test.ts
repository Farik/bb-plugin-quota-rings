import test from "node:test";
import assert from "node:assert/strict";
import { describeAccount, windowTitle } from "../src/ui/tooltip.ts";
import type { QuotaIndicator, QuotaWindow } from "../src/model.ts";

const NOW = Date.parse("2026-12-07T09:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function windowOf(partial: Partial<QuotaWindow>): QuotaWindow {
  return { id: "w", kind: "weekly", label: "week", usedPercent: 0, resetsAt: null, lengthMs: 7 * DAY, pool: null, ...partial };
}

function account(windows: QuotaWindow[], status: QuotaIndicator["status"] = "ok"): QuotaIndicator {
  return {
    id: "a",
    identity: "q-test",
    source: "plugin",
    pluginId: "quota-source-a",
    providerId: "zai",
    providerLabel: "z.ai",
    accountLabel: "main",
    accountKey: null,
    mnemonic: null,
    status,
    statusText: status === "ok" ? null : "reserve was not polled",
    windows,
    observedAt: null,
    stale: false,
    staleReason: null,
    isNew: false,
  };
}

test("window title by kind, otherwise the source label", () => {
  assert.equal(windowTitle("five-hour", "Current session"), "5 h");
  assert.equal(windowTitle("weekly", "Weekly limit"), "Week");
  assert.equal(windowTitle("monthly", "month"), "Month");
  assert.equal(windowTitle("unknown", "Plan usage"), "Window");
  assert.equal(windowTitle("custom", "Something"), "Something");
});

test("banner: only warnings about exceeding the norm", () => {
  const calm = describeAccount(account([windowOf({ usedPercent: 20, resetsAt: new Date(NOW + 3.5 * DAY).toISOString() })]), NOW, 1.25);
  assert.equal(calm.rows[0].warning, null, "within the norm there is no warning");
  assert.equal(calm.rows[0].state, "calm");
  const warn = describeAccount(account([windowOf({ usedPercent: 25, resetsAt: new Date(NOW + 5.6 * DAY).toISOString() })]), NOW, 1.25);
  assert.equal(warn.rows[0].warning, "ahead of the norm");
  const over = describeAccount(account([windowOf({ usedPercent: 60, resetsAt: new Date(NOW + 5.6 * DAY).toISOString() })]), NOW, 1.25);
  assert.match(over.rows[0].warning ?? "", /the week runs out before the reset/);
});

test("banner: window not started, reset passed, reset unknown", () => {
  const notStarted = describeAccount(account([windowOf({ kind: "five-hour", label: "5h", lengthMs: 5 * HOUR, usedPercent: 0, resetsAt: null })]), NOW, 1.25);
  assert.equal(notStarted.rows[0].timing, "window not started");
  assert.equal(notStarted.rows[0].warning, null);
  const passed = describeAccount(account([windowOf({ usedPercent: 100, resetsAt: new Date(NOW - HOUR).toISOString() })]), NOW, 1.25);
  assert.equal(passed.rows[0].timing, "reset passed, data is stale");
  assert.equal(passed.rows[0].state, "unknown");
  const unknown = describeAccount(account([windowOf({ usedPercent: 30, resetsAt: null })]), NOW, 1.25);
  assert.equal(unknown.rows[0].timing, "reset unknown");
});

test("banner: warm-up keeps an early window quiet, but not a real burst", () => {
  const fresh = windowOf({ usedPercent: 20, resetsAt: new Date(NOW + 7 * DAY * 0.98).toISOString() }); // e = 0.02
  assert.equal(describeAccount(account([fresh]), NOW, 1.25).rows[0].warning, null);
  assert.equal(describeAccount(account([fresh]), NOW, { redRatio: 1.25, warmupPercent: 0 }).rows[0].warning, "at this pace the week runs out before the reset");
  const burst = windowOf({ usedPercent: 60, resetsAt: new Date(NOW + 7 * DAY * 0.98).toISOString() });
  assert.equal(describeAccount(account([burst]), NOW, 1.25).rows[0].warning, "ahead of the norm");
});

test("banner: usage and time to reset, the 'provider · account' title", () => {
  const content = describeAccount(account([windowOf({ kind: "five-hour", label: "5h", lengthMs: 5 * HOUR, usedPercent: 94, resetsAt: new Date(NOW + (2 * HOUR + 15 * 60_000)).toISOString() })]), NOW, 1.25);
  assert.equal(content.title, "z.ai · main");
  assert.equal(content.rows[0].head, "5 h: 94%");
  assert.equal(content.rows[0].timing, "reset in 2 h 15 min");
  assert.equal(content.empty, null);
});

test("banner: an indicator without data — the reason, no rows", () => {
  const content = describeAccount(account([], "no-data"), NOW, 1.25);
  assert.equal(content.empty, "No data: reserve was not polled");
  assert.deepEqual(content.rows, []);
});

test("banner: a stale row shows the reason and the age, a new row says it was added", () => {
  const stale = { ...account([windowOf({ usedPercent: 40 })]), stale: true, staleReason: "older-observation" as const, observedAt: NOW - 90 * 60_000, isNew: true };
  const content = describeAccount(stale, NOW, 1.25);
  assert.equal(content.notes.length, 2);
  assert.match(content.notes[0] ?? "", /New account: added at the end of the list/);
  assert.match(content.notes[1] ?? "", /Stale: last successful reading 1 h ago — the source answered with an older reading/);
  assert.equal(content.rows[0]?.head, "Week: 40%", "the stored value is shown, not a zero");
});
