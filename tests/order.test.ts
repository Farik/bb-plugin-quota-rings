import test from "node:test";
import assert from "node:assert/strict";
import { editableList, layoutOf, moveEntry, visibleItems } from "../src/ui/order.ts";
import type { IndicatorItem } from "../src/ui/layout.ts";
import type { QuotaIndicator } from "../src/model.ts";

function item(id: string, urgency: number): IndicatorItem {
  const account: QuotaIndicator = {
    id,
    identity: id,
    source: "bb",
    pluginId: null,
    providerId: id,
    providerLabel: id,
    accountLabel: null,
    accountKey: null,
    mnemonic: null,
    status: "ok",
    statusText: null,
    windows: [],
    observedAt: null,
    stale: false,
    staleReason: null,
    isNew: false,
  };
  return { account, rings: [], urgency };
}

const items = [item("a", 0.5), item("b", 2), item("c", 1), item("d", 3)];

test("no user order — by urgency", () => {
  assert.deepEqual(visibleItems(items, { order: [], hidden: [] }).map((i) => i.account.id), ["d", "b", "c", "a"]);
});

test("user order — as given; new ones go last, by urgency", () => {
  const layout = { order: ["c", "a"], hidden: [] };
  assert.deepEqual(visibleItems(items, layout).map((i) => i.account.id), ["c", "a", "d", "b"]);
});

test("hidden ones are not drawn", () => {
  const layout = { order: ["c", "a", "b", "d"], hidden: ["a", "d"] };
  assert.deepEqual(visibleItems(items, layout).map((i) => i.account.id), ["c", "b"]);
});

test("vanished ids are ignored, duplicate order entries do not break the list", () => {
  const layout = { order: ["no-such", "b", "b", "a"], hidden: ["no-such"] };
  assert.deepEqual(visibleItems(items, layout).map((i) => i.account.id), ["b", "a", "d", "c"]);
});

test("list for the settings page: user order, then new ones; the hidden flag", () => {
  const list = editableList(items, { order: ["a"], hidden: ["b"] });
  assert.deepEqual(list.map((e) => e.item.account.id), ["a", "d", "b", "c"]);
  assert.deepEqual(list.map((e) => e.hidden), [false, false, true, false]);
});

test("layoutOf: order as on screen, hidden separately", () => {
  assert.deepEqual(layoutOf([{ identity: "a", hidden: false }, { identity: "b", hidden: true }, { identity: "c", hidden: false }]), {
    order: ["a", "b", "c"],
    hidden: ["b"],
  });
});

test("moveEntry: swapping neighbours and the boundaries", () => {
  assert.deepEqual(moveEntry(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
  assert.deepEqual(moveEntry(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveEntry(["a", "b", "c"], 1, 1), ["a", "b", "c"]);
  assert.deepEqual(moveEntry(["a", "b", "c"], -1, 1), ["a", "b", "c"]);
  assert.deepEqual(moveEntry(["a", "b", "c"], 0, 9), ["a", "b", "c"]);
});

import { joinLabels } from "../src/ui/label.ts";

test("label: no repetition of the provider name", () => {
  assert.equal(joinLabels("z.ai", "z.ai Coding Plan (main)"), "z.ai Coding Plan (main)");
  assert.equal(joinLabels("Codex CLI", "Codex CLI"), "Codex CLI");
  assert.equal(joinLabels("Antigravity", "Claude & GPT"), "Antigravity · Claude & GPT");
  assert.equal(joinLabels("Claude Code", null), "Claude Code");
  assert.equal(joinLabels("Claude Code", "  "), "Claude Code");
});
