import test from "node:test";
import assert from "node:assert/strict";
import {
  absorbRecord,
  bindAccount,
  clearNew,
  dropFromLayout,
  emptyRegistry,
  identityOfValue,
  matchIdentity,
  mergeLayout,
  migrateLayout,
  parseRegistry,
  remapLayout,
  retireRecord,
  shouldStoreLastGood,
  type LastGood,
} from "../src/registry.ts";
import { stableId } from "../src/stableId.ts";
import { identityKey } from "../src/identity.ts";
import type { QuotaAccount, QuotaWindow } from "../src/model.ts";

function windowOf(pool: string | null = null): QuotaWindow {
  return { id: "w", kind: "weekly", label: "week", usedPercent: 10, resetsAt: null, lengthMs: null, pool };
}

function account(partial: Partial<QuotaAccount> & { id: string }): QuotaAccount {
  return {
    source: "plugin",
    pluginId: "src",
    providerId: "zai",
    providerLabel: "z.ai",
    accountLabel: null,
    accountKey: null,
    mnemonic: null,
    status: "ok",
    statusText: null,
    windows: [windowOf()],
    observedAt: null,
    ...partial,
  };
}

test("identity key: the opaque key, then the provider for bb, then the source id", () => {
  assert.equal(identityKey(account({ id: "plugin:src:r1:-", accountKey: "k1" })), "key:k1:-");
  assert.equal(identityKey(account({ id: "plugin:src:r1:-", accountKey: "k1", windows: [windowOf("Gemini")] })), "key:k1:Gemini");
  assert.equal(identityKey(account({ id: "bb:codex:-", source: "bb", pluginId: null, providerId: "codex" })), "provider:codex:-");
  assert.equal(identityKey(account({ id: "plugin:src:r1:-" })), "id:plugin:src:r1:-");
  assert.equal(identityKey(account({ id: "plugin:src:r1:-", accountKey: "" })), "id:plugin:src:r1:-", "an empty key is not a key");
});

test("the stable id is opaque and deterministic", () => {
  const id = stableId("key:sha256:0000000000a1:-");
  assert.equal(id, stableId("key:sha256:0000000000a1:-"));
  assert.notEqual(id, stableId("key:sha256:0000000000a2:-"));
  assert.match(id, /^q[0-9a-f]{20}$/);
  assert.equal(id.includes("sha256"), false, "the key of the source is not part of the identity");
});

test("a known resource that starts sending a key keeps its identity", () => {
  const registry = emptyRegistry();
  const keyless = account({ id: "plugin:src:r1:-" });
  const first = matchIdentity(registry, keyless);
  assert.equal(first.created, true);
  bindAccount(registry, keyless, first.identity, 1_000);
  const keyed = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const second = matchIdentity(registry, keyed);
  assert.equal(second.created, false, "the row is not replaced");
  assert.equal(second.identity, first.identity);
  bindAccount(registry, keyed, second.identity, 2_000);
  assert.equal(registry.records[first.identity]?.confirmedKey, "k1");
  assert.equal(registry.byKey["key:k1:-"], first.identity);
});

test("two explicitly different non-empty keys are two accounts", () => {
  const registry = emptyRegistry();
  const first = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const a = matchIdentity(registry, first);
  bindAccount(registry, first, a.identity, 1_000);
  const second = account({ id: "plugin:src:r1:-", accountKey: "k2" });
  const b = matchIdentity(registry, second);
  assert.equal(b.created, true, "a different key is a different account");
  assert.notEqual(b.identity, a.identity);
  bindAccount(registry, second, b.identity, 2_000);
  assert.equal(registry.bySourceId["plugin:src:r1:-"], b.identity, "the source id now belongs to the new row");
  assert.equal(registry.records[a.identity]?.confirmedKey, "k1", "the previous row keeps its own key");
});

test("a source that stops sending its key stays the same row", () => {
  const registry = emptyRegistry();
  const keyed = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const a = matchIdentity(registry, keyed);
  bindAccount(registry, keyed, a.identity, 1_000);
  const keyless = account({ id: "plugin:src:r1:-" });
  const b = matchIdentity(registry, keyless);
  assert.equal(b.identity, a.identity);
  bindAccount(registry, keyless, b.identity, 2_000);
  assert.equal(registry.records[a.identity]?.confirmedKey, "k1", "a confirmed key is not forgotten");
});

test("the same key from another source is the same row", () => {
  const registry = emptyRegistry();
  const first = account({ id: "plugin:src-a:r1:-", pluginId: "src-a", accountKey: "k1" });
  const a = matchIdentity(registry, first);
  bindAccount(registry, first, a.identity, 1_000);
  const second = account({ id: "plugin:src-b:r7:-", pluginId: "src-b", accountKey: "k1" });
  assert.equal(matchIdentity(registry, second).identity, a.identity);
  // without a key the sources are never merged
  const keylessA = account({ id: "plugin:src-a:r1:-", pluginId: "src-a" });
  const keylessB = account({ id: "plugin:src-b:r7:-", pluginId: "src-b" });
  const other = emptyRegistry();
  const first2 = matchIdentity(other, keylessA);
  bindAccount(other, keylessA, first2.identity, 1_000);
  assert.notEqual(matchIdentity(other, keylessB).identity, first2.identity);
});

test("clearNew clears only the rows it is given", () => {
  const registry = emptyRegistry();
  const one = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const two = account({ id: "plugin:src:r2:-", accountKey: "k2" });
  const a = matchIdentity(registry, one);
  bindAccount(registry, one, a.identity, 1_000);
  const b = matchIdentity(registry, two);
  bindAccount(registry, two, b.identity, 1_000);
  registry.records[a.identity]!.isNew = true;
  registry.records[b.identity]!.isNew = true;
  assert.equal(clearNew(registry, [a.identity, "no-such-identity"]), 1);
  assert.equal(registry.records[a.identity]?.isNew, false);
  assert.equal(registry.records[b.identity]?.isNew, true);
});

test("mergeLayout: the sent order wins, rows absent from the input stay after the row they followed", () => {
  const stored = { order: ["a", "b", "c"], hidden: ["b"] };
  assert.deepEqual(mergeLayout(stored, { order: ["c", "a"], hidden: [] }), { order: ["c", "a", "b"], hidden: ["b"] });
  assert.deepEqual(mergeLayout(stored, { order: [], hidden: [] }), { order: ["a", "b", "c"], hidden: ["b"] }, "nothing sent — nothing changes");
  assert.deepEqual(mergeLayout({ order: [], hidden: [] }, { order: ["x", "x", "y"], hidden: ["y"] }), { order: ["x", "y"], hidden: ["y"] });
});

test("mergeLayout: a row that was first in the stored order and absent from the input stays first", () => {
  assert.deepEqual(mergeLayout({ order: ["gone", "a", "b"], hidden: [] }, { order: ["b", "a"], hidden: [] }), { order: ["gone", "b", "a"], hidden: [] });
});

test("mergeLayout: hidden follows the input for the rows it sent", () => {
  const stored = { order: ["a", "b"], hidden: ["a", "b"] };
  assert.deepEqual(mergeLayout(stored, { order: ["a", "b"], hidden: [] }).hidden, []);
  assert.deepEqual(mergeLayout(stored, { order: ["a"], hidden: ["a"] }).hidden, ["a", "b"], "b was not sent: its hidden state is kept");
});

test("migrateLayout: unmatched ids become rows of their own and are never new", () => {
  const registry = emptyRegistry();
  const layout = migrateLayout(registry, { order: ["plugin:src:r1:-", "bb:codex:-"], hidden: ["bb:codex:-"] }, 5_000);
  assert.equal(registry.layoutMigrated, true);
  assert.equal(layout.order.length, 2);
  assert.equal(layout.hidden.length, 1);
  for (const identity of layout.order) {
    assert.match(identity, /^q[0-9a-f]{20}$/);
    assert.equal(registry.records[identity]?.isNew, false);
    assert.equal(registry.records[identity]?.source, null, "not matched to a source yet");
  }
  assert.equal(registry.bySourceId["plugin:src:r1:-"], layout.order[0]);
  assert.equal(layout.hidden[0], layout.order[1]);
});

test("migrateLayout: an id that is already known maps to its identity", () => {
  const registry = emptyRegistry();
  const known = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const match = matchIdentity(registry, known);
  bindAccount(registry, known, match.identity, 1_000);
  const layout = migrateLayout(registry, { order: ["plugin:src:r1:-"], hidden: [] }, 5_000);
  assert.deepEqual(layout.order, [match.identity]);
  assert.equal(Object.keys(registry.records).length, 1, "no extra row for a known id");
});

test("a later snapshot does not roll the last known good state back", () => {
  const older: LastGood = { providerId: "zai", providerLabel: "z.ai", accountLabel: null, mnemonic: null, windows: [], observedAt: 1_000 };
  const newer: LastGood = { ...older, observedAt: 2_000 };
  assert.equal(shouldStoreLastGood(null, older), true);
  assert.equal(shouldStoreLastGood(older, newer), true);
  assert.equal(shouldStoreLastGood(newer, older), false, "an older observation does not replace a newer one");
  assert.equal(shouldStoreLastGood(newer, { ...older, observedAt: null }), true, "without an observation time the value is accepted");
});

test("parseRegistry: anything unexpected is an empty registry", () => {
  assert.deepEqual(parseRegistry(undefined).records, {});
  assert.deepEqual(parseRegistry({ version: 1, records: { q: {} } }).records, {});
  const parsed = parseRegistry({
    version: 2,
    initialized: true,
    layoutMigrated: true,
    records: { q1: { identity: "q1", confirmedKey: "k1", lastId: "plugin:src:r1:-", source: { kind: "plugin", pluginId: "src", providerId: "zai", resourceId: "r1" }, providerLabel: "z.ai", firstSeenAt: 5, isNew: true } },
    byKey: { "key:k1:-": "q1" },
    bySourceId: { "plugin:src:r1:-": "q1" },
  });
  assert.equal(parsed.records.q1?.isNew, true);
  assert.equal(parsed.records.q1?.source?.resourceId, "r1");
  assert.equal(parsed.byKey["key:k1:-"], "q1");
});

test("a migrated row of this very source id wins over a row another source created for the key", () => {
  const registry = emptyRegistry();
  const migrated = migrateLayout(registry, { order: ["plugin:configured:one:-"], hidden: ["plugin:configured:one:-"] }, 1_000);
  const legacy = migrated.order[0]!;
  const fallback = account({ id: "plugin:fallback:one:-", pluginId: "fallback", accountKey: "shared" });
  const first = matchIdentity(registry, fallback);
  bindAccount(registry, fallback, first.identity, 2_000);

  const configured = account({ id: "plugin:configured:one:-", pluginId: "configured", accountKey: "shared" });
  const match = matchIdentity(registry, configured);
  assert.equal(match.identity, legacy, "the saved row wins");
  assert.equal(match.absorbed, first.identity, "the row of the other source is absorbed");
  absorbRecord(registry, match.identity, match.absorbed!);
  bindAccount(registry, configured, match.identity, 3_000);
  assert.equal(registry.records[legacy]?.confirmedKey, "shared");
  assert.equal(registry.byKey["key:shared:-"], legacy);
  assert.equal(registry.bySourceId["plugin:fallback:one:-"], legacy, "the index of the absorbed row points at the survivor");
  assert.equal(registry.records[first.identity], undefined);
  assert.deepEqual(remapLayout({ order: [legacy, first.identity], hidden: [legacy] }, first.identity, legacy), { order: [legacy], hidden: [legacy] });
});

test("a migrated row is matched only by its own source id: no heuristic on names", () => {
  const registry = emptyRegistry();
  const migrated = migrateLayout(registry, { order: ["plugin:configured:one:-"], hidden: [] }, 1_000);
  const legacy = migrated.order[0]!;
  // another resource with the same provider and label, without a key
  const other = account({ id: "plugin:fallback:one:-", pluginId: "fallback", providerId: "zai", providerLabel: "z.ai" });
  const match = matchIdentity(registry, other);
  assert.notEqual(match.identity, legacy, "a different source id is a different row");
  assert.equal(match.created, true);
});

test("retireRecord forgets a row and its indexes; dropFromLayout removes it from the layout", () => {
  const registry = emptyRegistry();
  const one = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const a = matchIdentity(registry, one);
  bindAccount(registry, one, a.identity, 1_000);
  const layout = { order: [a.identity, "other"], hidden: [a.identity] };
  retireRecord(registry, a.identity);
  assert.equal(registry.records[a.identity], undefined);
  assert.equal(registry.byKey["key:k1:-"], undefined);
  assert.equal(registry.bySourceId["plugin:src:r1:-"], undefined);
  assert.deepEqual(dropFromLayout(layout, a.identity), { order: ["other"], hidden: [] });
});

test("identityOfValue resolves an identity and a source id", () => {
  const registry = emptyRegistry();
  const one = account({ id: "plugin:src:r1:-", accountKey: "k1" });
  const a = matchIdentity(registry, one);
  bindAccount(registry, one, a.identity, 1_000);
  assert.equal(identityOfValue(registry, a.identity), a.identity);
  assert.equal(identityOfValue(registry, "plugin:src:r1:-"), a.identity);
  assert.equal(identityOfValue(registry, "no-such-row"), null);
});
