import test from "node:test";
import assert from "node:assert/strict";
import { arcPath, polar, segmentMid, segmentSpans } from "../src/geometry.ts";

test("0° is 12 o'clock, measured clockwise", () => {
  const top = polar(50, 50, 10, 0);
  assert.ok(Math.abs(top.x - 50) < 1e-9 && Math.abs(top.y - 40) < 1e-9);
  const right = polar(50, 50, 10, 90);
  assert.ok(Math.abs(right.x - 60) < 1e-9 && Math.abs(right.y - 50) < 1e-9);
  const bottom = polar(50, 50, 10, 180);
  assert.ok(Math.abs(bottom.x - 50) < 1e-9 && Math.abs(bottom.y - 60) < 1e-9);
});

test("arc: clockwise, a large sector gets the flag", () => {
  const small = arcPath(50, 50, 10, 0, 90);
  assert.match(small, /^M 50 40 A 10 10 0 0 1 60 50$/);
  const large = arcPath(50, 50, 10, 0, 270);
  assert.match(large, /A 10 10 0 1 1 /);
  assert.equal(arcPath(50, 50, 10, 10, 10), "");
  assert.equal(arcPath(50, 50, 10, 10, 5), "");
});

test("a full circle — two half arcs, closed", () => {
  const full = arcPath(50, 50, 10, 0, 360);
  assert.match(full, /Z$/);
  assert.equal(full.split(" A ").length - 1, 2);
});

test("ring segments: equal sectors from 12 o'clock with a gap", () => {
  const spans = segmentSpans(5, 6);
  assert.equal(spans.length, 5);
  assert.equal(spans[0].from, 3);
  assert.equal(spans[0].to, 69);
  assert.equal(spans[4].from, 291);
  assert.equal(spans[4].to, 357);
  for (let i = 1; i < spans.length; i++) {
    assert.ok(Math.abs(spans[i].from - spans[i - 1].to - 6) < 1e-9, "the gap between neighbours");
  }
});

test("the gap does not eat more than half a sector and is not applied to a solid arc", () => {
  const tight = segmentSpans(30, 100);
  assert.ok(tight.every((s) => s.to - s.from > 5.9), "the sector stays positive");
  const single = segmentSpans(1, 8);
  assert.deepEqual(single, [{ from: 0, to: 360 }]);
  assert.deepEqual(segmentSpans(0, 8), []);
});

test("the middle of a segment — for underlining the current day", () => {
  assert.equal(segmentMid(5, 6, 0), 36);
  assert.equal(segmentMid(30, 4, 0), 6);
  assert.equal(segmentMid(5, 6, 99), 0);
});
