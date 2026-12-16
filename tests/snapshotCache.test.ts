import test from "node:test";
import assert from "node:assert/strict";
import { SnapshotCache } from "../src/snapshotCache.ts";

interface Snap {
  layout: string;
}

test("the snapshot is served from the cache until the TTL expires", () => {
  const cache = new SnapshotCache<Snap>();
  assert.equal(cache.get(0, 1000), null);
  assert.equal(cache.store({ layout: "a" }, cache.currentEpoch(), 100), true);
  assert.deepEqual(cache.get(500, 1000), { layout: "a" });
  assert.equal(cache.get(1200, 1000), null, "the TTL has expired");
});

test("regression of 07-12: a snapshot started before a cache reset does not overwrite the new order", () => {
  const cache = new SnapshotCache<Snap>();
  // the collection starts at epoch 0 and reads the old order
  const started = cache.currentEpoch();
  // while it ran, the user toggled an indicator — the cache was reset
  cache.invalidate();
  // the collection finished with the old order: it must not be stored
  assert.equal(cache.store({ layout: "old" }, started, 200), false);
  assert.equal(cache.get(300, 1000), null, "there is no stale snapshot in the cache");
  // the next collection reads the new order and is stored
  const next = cache.currentEpoch();
  assert.equal(cache.store({ layout: "new" }, next, 400), true);
  assert.deepEqual(cache.get(500, 1000), { layout: "new" });
});

test("a cache reset immediately makes the snapshot stale", () => {
  const cache = new SnapshotCache<Snap>();
  cache.store({ layout: "a" }, cache.currentEpoch(), 100);
  cache.invalidate();
  assert.equal(cache.get(150, 1000), null);
});

test("clear empties the value without changing the epoch", () => {
  const cache = new SnapshotCache<Snap>();
  const epoch = cache.currentEpoch();
  cache.store({ layout: "a" }, epoch, 100);
  cache.clear();
  assert.equal(cache.get(150, 1000), null);
  assert.equal(cache.currentEpoch(), epoch);
});
