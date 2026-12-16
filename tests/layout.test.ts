import test from "node:test";
import assert from "node:assert/strict";
import { CHIP_WIDTH, fitCount, ITEM_WIDTH, ROW_PADDING, sortByUrgency, urgencyOf, type IndicatorItem } from "../src/ui/layout.ts";
import type { QuotaIndicator } from "../src/model.ts";
import type { Ring } from "../src/rings.ts";

function account(id: string, status: QuotaIndicator["status"] = "ok"): QuotaIndicator {
  return {
    id,
    identity: id,
    source: "bb",
    pluginId: null,
    providerId: id,
    providerLabel: id,
    accountLabel: null,
    accountKey: null,
    mnemonic: null,
    status,
    statusText: null,
    windows: [],
    observedAt: null,
    stale: false,
    staleReason: null,
    isNew: false,
  };
}

function item(id: string, ratio: number | null, status: QuotaIndicator["status"] = "ok"): IndicatorItem {
  const rings: Ring[] =
    ratio === null
      ? []
      : [
          {
            window: { id: "w", kind: "weekly", label: "week", usedPercent: 50, resetsAt: null, lengthMs: null, pool: null },
            kind: "weekly",
            segments: 5,
            fill: 0.5,
            fills: [1, 1, 0.5, 0, 0],
            currentSegment: 2,
            ratio,
            state: "warn",
            segmentStates: ["warn", "warn", "warn", "warn", "warn"],
            split: false,
          },
        ];
  const acc = account(id, status);
  return { account: acc, rings, urgency: urgencyOf(acc, rings) };
}

test("urgency: the maximum r across rings; no data and no norm — last", () => {
  assert.equal(item("a", 1.4).urgency, 1.4);
  assert.equal(item("b", null).urgency, Number.NEGATIVE_INFINITY);
  assert.equal(item("c", 2, "no-data").urgency, Number.NEGATIVE_INFINITY);
});

test("order by descending urgency, ties broken by identity", () => {
  const sorted = sortByUrgency([item("zeta", 1), item("alpha", 1), item("hot", 2), item("cold", null)]);
  assert.deepEqual(sorted.map((i) => i.account.id), ["hot", "alpha", "zeta", "cold"]);
});

test("everything fits in the row — no chip", () => {
  const width = ROW_PADDING + ITEM_WIDTH * 3 + 4;
  assert.deepEqual(fitCount(width, 3), { shown: 3, hidden: 0 });
  assert.deepEqual(fitCount(width, 2), { shown: 2, hidden: 0 });
});

test("not everything fits — the last slot goes to the \"+N\" chip", () => {
  const width = ROW_PADDING + ITEM_WIDTH * 4; // 4 slots
  assert.deepEqual(fitCount(width, 6), { shown: 3, hidden: 3 });
  const tight = ROW_PADDING + CHIP_WIDTH + ITEM_WIDTH; // 1 slot + chip
  assert.deepEqual(fitCount(tight, 5), { shown: 1, hidden: 4 });
});

test("edge cases: zero width, a single indicator", () => {
  assert.deepEqual(fitCount(0, 7), { shown: 1, hidden: 6 });
  assert.deepEqual(fitCount(10, 1), { shown: 1, hidden: 0 });
  assert.deepEqual(fitCount(300, 0), { shown: 0, hidden: 0 });
});

import { ambiguousKeys, fitRows, perRow, providerKey } from "../src/ui/layout.ts";

test("a row holds as many indicators as fit by width", () => {
  // 271 px − 16 px padding = 255; at 1× a slot is 32 px → 7
  assert.equal(perRow(271, 1), 7);
  // at 2× a slot is 64 px → 3
  assert.equal(perRow(271, 2), 3);
  assert.equal(perRow(0, 1), 1);
});

test("rows: everything fits — no chip; otherwise the last slot goes to the chip", () => {
  assert.deepEqual(fitRows(271, 1, 2, 14), { shown: 14, hidden: 0 });
  assert.deepEqual(fitRows(271, 1, 1, 11), { shown: 6, hidden: 5 });
  assert.deepEqual(fitRows(271, 2, 1, 11), { shown: 2, hidden: 9 });
  assert.deepEqual(fitRows(271, 1, 1, 0), { shown: 0, hidden: 0 });
  // a single slot in the row: the chip does not eat the last indicator
  assert.deepEqual(fitRows(40, 1, 1, 5), { shown: 1, hidden: 4 });
});

test("a badge only on ambiguity: two indicators of one provider on screen", () => {
  const pool = (id: string, pluginId: string | null, providerId: string, providerLabel: string) => ({
    ...item(id, 1),
    account: {
      ...item(id, 1).account,
      source: pluginId === null ? ("bb" as const) : ("plugin" as const),
      pluginId,
      providerId,
      providerLabel,
    },
  });
  const items = [
    pool("antigravity-gemini", "quota-source-f", "acp-antigravity", "Antigravity"),
    pool("antigravity-claude", "quota-source-f", "acp-antigravity", "Antigravity"),
    pool("zai-main", "quota-source-a", "zai", "z.ai"),
    pool("zai-reserve", "quota-source-a", "my-proxy", "z.ai"),
    pool("claude-code", null, "claude-code", "claude-code"),
  ];
  // grouping by the provider label: the Antigravity pools and both z.ai accounts
  assert.deepEqual([...ambiguousKeys(items)].sort(), ["Antigravity", "z.ai"]);
  // the second z.ai account hidden — the remaining one has no badge
  const withoutReserve = [pool("zai-main", "quota-source-a", "zai", "z.ai")];
  assert.equal(ambiguousKeys(withoutReserve).size, 0);
  assert.equal(providerKey(items[0].account), "Antigravity");
  assert.equal(providerKey(items[4].account), "claude-code");
});

import { arcPaddingOf, arcRadius, arcStrokeOf, gapOf, iconSize, ringRadii, sideOf, strokeOf } from "../src/ui/ringLayout.ts";

const close = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

test("gap between rings: at 1× half of what it is at 2×", () => {
  const [outer1, inner1] = ringRadii(1, 2);
  const [outer2, inner2] = ringRadii(2, 2);
  assert.ok(close(outer1 - inner1 - strokeOf(1), gapOf(1)));
  assert.ok(close(outer2 - inner2 - strokeOf(2), gapOf(2)));
  assert.equal(gapOf(1), 1.5);
  assert.equal(gapOf(2), 3);
  assert.equal(sideOf(2), 52);
  assert.equal(strokeOf(2), strokeOf(1) * 2, "ring thickness grows with the size");
});

test("the current-segment arc fits in the gap between the rings", () => {
  for (const scale of [1, 2]) {
    const [outer, inner] = ringRadii(scale, 2);
    const arc = arcRadius(outer, scale);
    const arcHalf = arcStrokeOf(scale) / 2;
    assert.ok(arc + arcHalf < outer - strokeOf(scale) / 2, `${scale}×: the arc does not touch the outer ring`);
    assert.ok(arc - arcHalf > inner + strokeOf(scale) / 2, `${scale}×: the arc does not touch the inner ring`);
    assert.ok(close(outer - strokeOf(scale) / 2 - (arc + arcHalf), arcPaddingOf(scale)), `${scale}×: padding from the ring`);
  }
  assert.equal(arcStrokeOf(1), 0.9);
  assert.equal(arcStrokeOf(2), 1.4);
});

test("glyph size: up to the ring, and with an arc — up to the arc", () => {
  assert.ok(iconSize(1, 1, false) > iconSize(1, 1, true), "the current-segment arc shrinks the glyph");
  assert.ok(iconSize(2, 1, false) > iconSize(1, 1, false));
  assert.ok(iconSize(1, 1, false) >= 6);
});

import { glyphSize } from "../src/ui/ringLayout.ts";

test("glyph size does not depend on the ring count — always as if there were two", () => {
  assert.ok(glyphSize(1, false) < iconSize(1, 1, false), "smaller than what would fit in one ring");
  assert.ok(glyphSize(2, false) > glyphSize(1, false));
});

test("the glyph is inscribed by the diagonal: it covers neither the ring nor the current-segment arc", () => {
  for (const scale of [1, 2]) {
    const inner = ringRadii(scale, 2)[1];
    const half = glyphSize(scale, true) / 2;
    const corner = half * Math.SQRT2;
    const arcInnerEdge = arcRadius(inner, scale) - arcStrokeOf(scale) / 2;
    assert.ok(corner <= arcInnerEdge, `${scale}×: the glyph corner does not reach the arc (${corner} ≤ ${arcInnerEdge})`);
    const plainCorner = (glyphSize(scale, false) / 2) * Math.SQRT2;
    assert.ok(plainCorner <= inner - strokeOf(scale) / 2, `${scale}×: without the mark the glyph corner does not reach the ring`);
    assert.ok(glyphSize(scale, true) < glyphSize(scale, false), `${scale}×: with the mark the glyph is smaller`);
  }
});
