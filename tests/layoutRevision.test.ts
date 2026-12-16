// The decision "may this layout be drawn", driven by the answers the overlay can observe:
// a late old snapshot, a snapshot that commits a newer pair while a save is on screen, two quick
// saves whose answers arrive out of order, and an older answer at the first mount.
import test from "node:test";
import assert from "node:assert/strict";
import { createDrawnLayout } from "../src/ui/layoutRevision.ts";
import type { Layout } from "../src/model.ts";

const layout = (order: string[], hidden: string[] = []): Layout => ({ order, hidden });

test("a snapshot computed before a confirmed save does not roll the new layout back", () => {
  const drawn = createDrawnLayout();
  assert.equal(drawn.accepts(0), true, "the first snapshot is drawn");
  drawn.apply({ layout: layout(["a"]), revision: 0, identities: ["a"] });
  assert.equal(drawn.accepts(4), true, "a confirmed save is drawn at once");
  drawn.apply({ layout: layout(["b"]), revision: 4, identities: ["b"] });
  assert.deepEqual(drawn.layout, layout(["b"]), "the drawn pair is remembered");
  assert.equal(drawn.accepts(0), false, "the snapshot that was already on its way is older");
  assert.equal(drawn.accepts(3), false, "and so is any answer computed before the save");
});

test("one revision is one pair: the answer of an earlier quick save is not drawn", () => {
  const drawn = createDrawnLayout();
  drawn.apply({ layout: layout(["pool"]), revision: 7, identities: ["pool"] });
  assert.equal(drawn.accepts(7), true, "the same revision means the same state");
  assert.equal(drawn.accepts(6), false, "the earlier save that answers later is dropped");
  assert.equal(drawn.accepts(8), true);
});

test("the known rows are the identities of the state, not the entries of the layout", () => {
  const drawn = createDrawnLayout();
  assert.deepEqual(drawn.known([{ identity: "a" }]), [], "nothing is known before a pair is drawn");

  // an explicit reset: the order is empty while the rows are still confirmed
  drawn.apply({ layout: layout([], []), revision: 9, identities: ["other", "pool", "beyond"] });
  assert.deepEqual(
    drawn.known([{ identity: "placeholder" }, { identity: "other" }, { identity: "pool" }, { identity: "beyond" }]).map((row) => row.identity),
    ["other", "pool", "beyond"],
    "a removed row does not come back; known rows are kept even outside the order",
  );
});
