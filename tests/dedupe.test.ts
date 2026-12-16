import test from "node:test";
import assert from "node:assert/strict";
import { dedupeAccounts, dedupeKey, mergeAccounts } from "../src/dedupe.ts";
import type { QuotaAccount, QuotaWindow } from "../src/model.ts";

function windowOf(pool: string | null, usedPercent: number): QuotaWindow {
  return { id: "w", kind: "weekly", label: "week", usedPercent, resetsAt: null, lengthMs: null, pool };
}

function account(partial: Partial<QuotaAccount> & { id: string }): QuotaAccount {
  return {
    source: "plugin",
    pluginId: "src",
    providerId: "prov",
    providerLabel: "Prov",
    accountLabel: null,
    accountKey: null,
    mnemonic: null,
    status: "ok",
    statusText: null,
    windows: [windowOf(null, 10)],
    observedAt: null,
    ...partial,
  };
}

test("merge key: the opaque accountKey beats the provider, the pool is part of the key", () => {
  assert.equal(dedupeKey(account({ id: "a", accountKey: "sha256:9f2c…" })), "key:sha256:9f2c…:-");
  assert.equal(dedupeKey(account({ id: "a", accountKey: "sha256:9f2c…", windows: [windowOf("Gemini", 10)] })), "key:sha256:9f2c…:Gemini");
  assert.equal(dedupeKey(account({ id: "a", source: "bb", pluginId: null })), "provider:prov:-");
  assert.equal(dedupeKey(account({ id: "a" })), "id:a", "a plugin resource without an accountKey is on its own");
  // the key format is not parsed: any strings are equal only to themselves
  assert.equal(dedupeKey(account({ id: "a", accountKey: "{opaque}" })), dedupeKey(account({ id: "b", accountKey: "{opaque}" })));
  assert.notEqual(dedupeKey(account({ id: "a", accountKey: "k1" })), dedupeKey(account({ id: "b", accountKey: "k2" })));
});

test("one accountKey from several sources — the freshest observedAt survives", () => {
  const older = account({ id: "bb:claude-code:-", source: "bb", pluginId: null, accountKey: "opaque-1", observedAt: 1_000, windows: [windowOf(null, 20)] });
  const newer = account({ id: "plugin:src:h1:-", accountKey: "opaque-1", observedAt: 2_000, windows: [windowOf(null, 55)] });
  const result = dedupeAccounts([older, newer]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "plugin:src:h1:-");
  assert.equal(result[0].windows[0].usedPercent, 55);
  // and vice versa: input order does not matter
  assert.equal(dedupeAccounts([newer, older])[0].id, "plugin:src:h1:-");
});

test("built-in bb records without an accountKey merge by provider", () => {
  const older = account({ id: "bb:acp-grok:-", source: "bb", pluginId: null, providerId: "acp-grok", observedAt: 100, windows: [windowOf(null, 10)] });
  const newer = account({ id: "bb:acp-grok:2:-", source: "bb", pluginId: null, providerId: "acp-grok", observedAt: 500, windows: [windowOf(null, 40)] });
  const result = dedupeAccounts([older, newer]);
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "bb:acp-grok:2:-", "the fresher observation");
  // different providers do not merge
  assert.equal(dedupeAccounts([older, account({ id: "bb:codex:-", source: "bb", pluginId: null, providerId: "codex" })]).length, 2);
});

test("plugin resources without an accountKey do not merge with each other", () => {
  const first = account({ id: "plugin:src:h1:-", providerId: "zai", observedAt: 500 });
  const second = account({ id: "plugin:src:h2:-", providerId: "zai", observedAt: 600 });
  assert.equal(dedupeAccounts([first, second]).length, 2, "different resources — different accounts");
});

test("pools of one account stay separate indicators", () => {
  const gemini = account({ id: "g", accountKey: "opaque", windows: [windowOf("Gemini", 10)], observedAt: 10 });
  const claude = account({ id: "c", accountKey: "opaque", windows: [windowOf("Claude & GPT", 10)], observedAt: 20 });
  assert.equal(dedupeAccounts([gemini, claude]).length, 2);
});

test("at equal freshness: data beats 'no data', a plugin beats a built-in record", () => {
  const noData = account({ id: "nd", accountKey: "k", status: "no-data", statusText: "not polled", windows: [], observedAt: 100 });
  const ok = account({ id: "ok", accountKey: "k", observedAt: 100 });
  assert.equal(dedupeAccounts([noData, ok])[0].id, "ok");
  const builtin = account({ id: "bb", source: "bb", pluginId: null, accountKey: "k", observedAt: 100 });
  const plugin = account({ id: "pl", accountKey: "k", observedAt: 100 });
  assert.equal(dedupeAccounts([builtin, plugin])[0].id, "pl");
});

test("different accounts of one provider do not merge", () => {
  const main = account({ id: "main", providerId: "zai", accountKey: "opaque-a", observedAt: 5 });
  const reserve = account({ id: "reserve", providerId: "zai", accountKey: "opaque-b", observedAt: 6 });
  assert.equal(dedupeAccounts([main, reserve]).length, 2);
});

test("first-appearance order is preserved", () => {
  const a = account({ id: "a", accountKey: "k1", observedAt: 1 });
  const b = account({ id: "b", accountKey: "k2", observedAt: 2 });
  const aFresh = account({ id: "a2", accountKey: "k1", observedAt: 9 });
  assert.deepEqual(dedupeAccounts([a, b, aFresh]).map((x) => x.id), ["a2", "b"]);
});

test("data beats 'no data' even when 'no data' is fresher", () => {
  const ok = account({ id: "ok", accountKey: "k", observedAt: 1_000 });
  const newerNoData = account({ id: "nd", accountKey: "k", status: "no-data", statusText: "error", windows: [], observedAt: 9_000 });
  assert.equal(dedupeAccounts([newerNoData, ok])[0].id, "ok");
  assert.equal(dedupeAccounts([ok, newerNoData])[0].id, "ok");
});

test("observedAt: null is the oldest observation", () => {
  const withNull = account({ id: "null", accountKey: "k", observedAt: null });
  const older = account({ id: "older", accountKey: "k", observedAt: 1 });
  assert.equal(dedupeAccounts([withNull, older])[0].id, "older");
  assert.equal(dedupeAccounts([older, withNull])[0].id, "older");
  // two nulls at equal status — the first one stays
  const first = account({ id: "first", accountKey: "k2", observedAt: null });
  const second = account({ id: "second", accountKey: "k2", observedAt: null });
  assert.equal(dedupeAccounts([first, second])[0].id, "first");
});

test("mergeAccounts: a keyless built-in record yields to a plugin with data", () => {
  const builtin = account({ id: "bb:acp-coda:-", source: "bb", pluginId: null, providerId: "acp-coda", accountKey: null, observedAt: 100 });
  const plugin = account({ id: "plugin:quota-source-e:h1:-", providerId: "acp-coda", accountKey: null, observedAt: 50 });
  assert.deepEqual(mergeAccounts([builtin, plugin]).map((a) => a.id), ["plugin:quota-source-e:h1:-"]);
});

test("mergeAccounts: a plugin without data and without a key yields to a built-in record with data", () => {
  const builtin = account({ id: "bb:acp-coda:-", source: "bb", pluginId: null, providerId: "acp-coda", accountKey: null, observedAt: 100 });
  const grey = account({ id: "plugin:quota-source-e:h1:-", providerId: "acp-coda", accountKey: null, status: "no-data", statusText: "not polled", windows: [] });
  assert.deepEqual(mergeAccounts([builtin, grey]).map((a) => a.id), ["bb:acp-coda:-"]);
});

test("mergeAccounts: different accountKeys of one provider are not dropped", () => {
  const builtin = account({ id: "bb:claude-code:-", source: "bb", pluginId: null, providerId: "claude-code", accountKey: "k1", observedAt: 100 });
  const pluginA = account({ id: "plugin:p:a", providerId: "claude-code", accountKey: "k1", observedAt: 500 });
  const pluginB = account({ id: "plugin:p:b", providerId: "claude-code", accountKey: "k2", observedAt: 400 });
  const result = mergeAccounts([builtin, pluginA, pluginB]);
  assert.deepEqual(result.map((a) => a.id), ["plugin:p:a", "plugin:p:b"]);
});
