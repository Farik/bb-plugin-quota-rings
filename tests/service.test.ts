import test from "node:test";
import assert from "node:assert/strict";
import { createQuotaService, LAYOUT_MAX, type KvLike, type ServiceOptions } from "../src/service.ts";
import type { UsageApi } from "../src/collect.ts";
import type { QuotaIndicator } from "../src/model.ts";
import { createDrawnLayout } from "../src/ui/layoutRevision.ts";
import { sortByUrgency } from "../src/ui/layout.ts";
import { visibleItems } from "../src/ui/order.ts";

interface RpcCall {
  pluginId: string;
  method: string;
  input: unknown;
}

interface PluginWorld {
  list: unknown | Error;
  resources: Record<string, unknown | Error>;
  /** Delay of every RPC call of this plugin, ms. */
  delay?: number;
  /** Delay of a single resource, ms. */
  resourceDelay?: Record<string, number>;
}

interface World {
  usage: Record<string, unknown> | Error;
  discovered: string[] | Error;
  plugins: Record<string, PluginWorld>;
  calls: RpcCall[];
}

function world(partial: Partial<World> = {}): World {
  return { usage: {}, discovered: [], plugins: {}, calls: [], ...partial };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function apiOf(w: World): UsageApi {
  return {
    async discoverRpc(args) {
      w.calls.push({ pluginId: "<bb>", method: "discoverRpc", input: args });
      if (w.discovered instanceof Error) throw w.discovered;
      return (w.discovered as string[]).map((pluginId) => ({ pluginId, method: "provider-usage.v1.listResources" }));
    },
    async usageLimits(args) {
      w.calls.push({ pluginId: "<bb>", method: "usageLimits", input: args });
      if (w.usage instanceof Error) throw w.usage;
      return w.usage;
    },
    async callRpc(args) {
      w.calls.push({ pluginId: args.pluginId, method: args.method, input: args.input });
      const plugin = w.plugins[args.pluginId];
      const resourceId = (args.input as { resourceId?: string } | null)?.resourceId ?? "";
      if (args.method.endsWith("listResources")) {
        if (plugin?.delay !== undefined) await sleep(plugin.delay);
        if (plugin === undefined) throw new Error("no plugin");
        if (plugin.list instanceof Error) throw plugin.list;
        return plugin.list;
      }
      const delay = plugin?.resourceDelay?.[resourceId] ?? plugin?.delay;
      if (delay !== undefined) await sleep(delay);
      if (plugin === undefined) throw new Error("no plugin");
      const value = plugin.resources[resourceId];
      if (value instanceof Error) throw value;
      return value ?? { usage: { status: "not_configured" } };
    },
  };
}

/** In-memory storage with the JSON round trip of the real one. */
function fakeKv(initial: Record<string, unknown> = {}): KvLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  for (const [key, value] of Object.entries(initial)) raw.set(key, JSON.stringify(value));
  return {
    raw,
    async get<T>(key: string): Promise<T | undefined> {
      const value = raw.get(key);
      return value === undefined ? undefined : (JSON.parse(value) as T);
    },
    async set(key: string, value: unknown): Promise<void> {
      raw.set(key, JSON.stringify(value));
    },
    async delete(key: string): Promise<void> {
      raw.delete(key);
    },
  };
}

/** Storage that fails the writes of the given keys once each. */
function failingKv(base: KvLike, keys: readonly string[]): KvLike {
  const pending = new Set(keys);
  return {
    get: base.get.bind(base),
    delete: base.delete.bind(base),
    async set(key: string, value: unknown): Promise<void> {
      if (pending.has(key)) {
        pending.delete(key);
        throw new Error("storage is not writable");
      }
      await base.set(key, value);
    },
  };
}

let clock = 1_700_000_000_000;

function service(api: UsageApi, kv: KvLike, extra: Partial<ServiceOptions> = {}) {
  return createQuotaService({ api, kv, now: () => clock, ttlMs: 0, pluginTimeoutMs: 50, ...extra });
}

const WINDOW = (usedPercent: number, extra: Record<string, unknown> = {}) => ({
  kind: "five-hour",
  id: "5h",
  label: "5h",
  usedPercent,
  resetsAt: "2026-12-07T12:00:00.000Z",
  ...extra,
});

const OK = (usedPercent: number, observedAt: number | null = 1_000, extra: Record<string, unknown> = {}) => ({
  observedAt,
  usage: { status: "ok", windows: [WINDOW(usedPercent, extra)] },
});

function resource(id: string, providerId: string, label: string, accountKey: string | null = null) {
  return { id, providerId, label, accountKey };
}

function ids(rows: readonly QuotaIndicator[]): string[] {
  return rows.map((row) => row.id);
}

test("the normal path: one row per account, an opaque identity, and the base order fixed by the first snapshot", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai (main)", "k1"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: OK(40), r2: OK(70) },
      },
    },
  });
  const kv = fakeKv();
  const snap = await service(apiOf(w), kv).snapshot();
  assert.deepEqual(ids(snap.accounts).sort(), ["plugin:src:r1:-", "plugin:src:r2:-"]);
  const row = snap.accounts.find((entry) => entry.id === "plugin:src:r1:-")!;
  assert.equal(row.status, "ok");
  assert.equal(row.stale, false);
  assert.equal(row.staleReason, null);
  assert.equal(row.isNew, false, "the first run does not mark everything as new");
  assert.match(row.identity, /^q[0-9a-f]{20}$/);
  assert.equal(row.identity.includes("k1"), false, "the key of the source is not republished");
  // the layout is public in source ids and is fixed by the first snapshot (most urgent first)
  assert.deepEqual(snap.layout, { order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: [] });
  // passive reading only
  assert.ok(w.calls.every((call) => (call.input as { refresh?: boolean } | undefined)?.refresh !== true));
  assert.ok(w.calls.some((call) => call.method === "usageLimits" && (call.input as { refresh?: boolean }).refresh === false));
  // a change of usage does not reshuffle the fixed order
  w.plugins.src!.resources.r1 = OK(95, 2_000);
  const second = await service(apiOf(w), kv).snapshot();
  assert.deepEqual(second.layout.order, snap.layout.order);
});

test("a change of source keeps the identity, the order and the hidden flag", async () => {
  const w = world({
    discovered: ["src-a", "src-b"],
    plugins: {
      "src-a": { list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] }, resources: { r1: OK(40, 1_000), r2: OK(10, 1_000) } },
      "src-b": { list: { resources: [resource("r9", "zai", "z.ai", "k1")] }, resources: { r9: OK(20, 900) } },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const zai = first.accounts.find((row) => row.providerId === "zai")!;
  assert.equal(zai.id, "plugin:src-a:r1:-", "the fresher observation wins");
  await s.setLayout({ order: ["plugin:src-a:r1:-", "plugin:src-a:r2:-"], hidden: ["plugin:src-a:r2:-"] });

  // the second source now has the fresher snapshot of the same account
  w.plugins["src-b"]!.resources.r9 = OK(55, 5_000);
  const second = await s.snapshot();
  const moved = second.accounts.find((row) => row.identity === zai.identity)!;
  assert.equal(moved.id, "plugin:src-b:r9:-", "the winning record changed");
  assert.equal(moved.windows[0]?.usedPercent, 55);
  assert.equal(moved.stale, false);
  assert.deepEqual(second.layout, { order: ["plugin:src-b:r9:-", "plugin:src-a:r2:-"], hidden: ["plugin:src-a:r2:-"] }, "order and visibility are kept");
});

test("a new account is pinned at the end; usage changes, a restart and a second new account do not reshuffle it", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.deepEqual(first.layout.order, ["plugin:src:r1:-"]);

  // a second account appears; it goes to the end whatever its urgency is
  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] };
  w.plugins.src!.resources.r2 = OK(95);
  const second = await s.snapshot();
  assert.deepEqual(second.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-"], "pinned at the end, not sorted by urgency");
  assert.equal(second.accounts.find((row) => row.id === "plugin:src:r2:-")?.isNew, true);

  // usage changes do not move it
  w.plugins.src!.resources.r1 = OK(99, 3_000);
  const third = await s.snapshot();
  assert.deepEqual(third.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-"]);

  // a restart keeps the pinned order
  const restarted = service(apiOf(w), kv);
  assert.deepEqual((await restarted.snapshot()).layout.order, ["plugin:src:r1:-", "plugin:src:r2:-"]);

  // a third account is appended after the second one
  w.plugins.src!.list = {
    resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2"), resource("r3", "kimi", "Kimi", "k3")],
  };
  w.plugins.src!.resources.r3 = OK(5);
  const fourth = await restarted.snapshot();
  assert.deepEqual(fourth.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-", "plugin:src:r3:-"]);
  assert.deepEqual(fourth.layout.hidden, []);
});

test("a save that arrives together with a discovery keeps the pinned row and the hidden flags", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();

  // a second account appears and the collection is slow
  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] };
  w.plugins.src!.resources.r2 = OK(12);
  w.plugins.src!.delay = 30;
  const pending = s.snapshot();
  await sleep(5);
  // the page hides the first row while the collection is running
  const written = await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });
  const snap = await pending;
  assert.deepEqual(written, { order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
  assert.deepEqual(snap.layout, { order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: ["plugin:src:r1:-"] }, "the save is kept and the new row is pinned after it");
  assert.equal(snap.accounts.find((row) => row.id === "plugin:src:r1:-")?.isNew, false);
});

test("a deliberate reset picks the base order again and fixes it", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: OK(40), r2: OK(12) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();
  await s.setLayout({ order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
  await s.resetLayout();
  const afterReset = await s.snapshot();
  assert.deepEqual(afterReset.layout, { order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: [] }, "the base order is picked by urgency again");
  w.plugins.src!.resources.r2 = OK(95, 2_000);
  const later = await s.snapshot();
  assert.deepEqual(later.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-"], "and is fixed again");
});

test("partial failure: a failed multi-pool resource keeps its pools, its place and its last values; no extra no-pool row", async () => {
  const w = world({
    discovered: ["src", "other"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "acp-antigravity", "Antigravity", "k1")] },
        resources: {
          r1: {
            observedAt: 1_000,
            usage: {
              status: "ok",
              windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
            },
          },
        },
      },
      other: { list: { resources: [resource("r2", "codex", "Codex", "k2")] }, resources: { r2: OK(12) } },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 3, "two pools and the second account");
  const order = first.layout.order;

  w.plugins.src!.resources.r1 = new Error("resource is down");
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 3, "no ring vanished and no empty stub replaced the pools");
  assert.equal(second.accounts.some((row) => row.id === "plugin:src:r1:-"), false, "no extra no-pool row for a known multi-pool resource");
  for (const before of first.accounts.filter((row) => row.pluginId === "src")) {
    const after = second.accounts.find((row) => row.identity === before.identity)!;
    assert.equal(after.stale, true);
    assert.equal(after.staleReason, "resource-error");
    assert.equal(after.status, "ok", "the last known state stays readable");
    assert.equal(after.windows[0]?.usedPercent, before.windows[0]?.usedPercent);
    assert.equal(after.accountKey, null, "the key of the source is not republished from the stored state");
  }
  const other = second.accounts.find((row) => row.pluginId === "other")!;
  assert.equal(other.stale, false, "one failure does not stop the other rings");
  assert.deepEqual(second.layout.order, order, "the pinned order is kept");
});

test("the first failure of a listed resource shows 'no data'; the row disappears once the resource answers", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: new Error("resource is down") } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 1);
  assert.equal(first.accounts[0]?.id, "plugin:src:r1:-");
  assert.equal(first.accounts[0]?.status, "no-data");
  assert.equal(first.accounts[0]?.stale, false);
  assert.equal(first.accounts[0]?.statusText, "the source did not answer for this account");
  assert.deepEqual(first.layout.order, ["plugin:src:r1:-"], "the row is pinned");

  // the resource answers with two pools: the placeholder was never an account and goes away
  w.plugins.src!.resources.r1 = {
    observedAt: 1_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const second = await s.snapshot();
  assert.deepEqual(ids(second.accounts).sort(), ["plugin:src:r1:Claude & GPT", "plugin:src:r1:Gemini"]);
  assert.equal(second.accounts.some((row) => row.status === "no-data"), false, "no lingering placeholder");
  assert.equal(second.layout.order.includes("plugin:src:r1:-"), false);
});

test("a deadline applies to every call: a slow resource does not discard the answers of its plugin", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: OK(40), r2: OK(12) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv, { pluginTimeoutMs: 20 });
  await s.snapshot();

  w.plugins.src!.resourceDelay = { r2: 200 };
  const snap = await s.snapshot();
  const fast = snap.accounts.find((row) => row.id === "plugin:src:r1:-")!;
  const slow = snap.accounts.find((row) => row.id === "plugin:src:r2:-")!;
  assert.equal(fast.stale, false, "the answer of the fast resource is kept");
  assert.equal(slow.stale, true);
  assert.equal(slow.staleReason, "timeout", "only the slow resource is marked");

  // the late answer changes nothing: not the snapshot that was returned, not the stored state
  const before = JSON.stringify(snap.accounts);
  const stored = kv.raw.get(`last-good:${slow.identity}`);
  await sleep(260);
  assert.equal(JSON.stringify(snap.accounts), before, "a late answer does not mutate the snapshot");
  assert.equal(kv.raw.get(`last-good:${slow.identity}`), stored);
});

test("a list error, a missing plugin and a plugin timeout keep the pinned rows with a stale mark", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const identity = first.accounts[0]!.identity;

  w.plugins.src!.list = new Error("list failed");
  let snap = await s.snapshot();
  assert.equal(snap.accounts[0]?.staleReason, "list-error");
  assert.equal(snap.accounts[0]?.stale, true);

  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1")] };
  w.discovered = [];
  snap = await s.snapshot();
  assert.equal(snap.accounts[0]?.staleReason, "source-missing", "the plugin is not in the catalogue");
  assert.equal(snap.accounts[0]?.identity, identity);

  w.discovered = new Error("catalogue is down");
  snap = await s.snapshot();
  assert.equal(snap.accounts[0]?.staleReason, "source-missing");

  w.discovered = ["src"];
  w.plugins.src!.delay = 300;
  snap = await service(apiOf(w), kv, { pluginTimeoutMs: 20 }).snapshot();
  assert.equal(snap.accounts[0]?.staleReason, "timeout");

  // recovery: the mark is removed
  w.plugins.src!.delay = undefined;
  w.plugins.src!.resources.r1 = OK(70, 9_000);
  snap = await s.snapshot();
  assert.equal(snap.accounts[0]?.stale, false);
  assert.equal(snap.accounts[0]?.staleReason, null);
  assert.equal(snap.accounts[0]?.windows[0]?.usedPercent, 70);
});

test("a late answer after a deadline writes nothing and does not roll the state back", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40, 5_000) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv, { pluginTimeoutMs: 20 });
  const first = await s.snapshot();
  const identity = first.accounts[0]!.identity;
  const storedBefore = kv.raw.get(`last-good:${identity}`);

  // the source answers too late, and with an older observation
  w.plugins.src!.delay = 120;
  w.plugins.src!.resources.r1 = OK(10, 1_000);
  const snap = await s.snapshot();
  assert.equal(snap.accounts[0]?.staleReason, "timeout");
  await sleep(200);
  assert.equal(kv.raw.get(`last-good:${identity}`), storedBefore, "the late answer did not touch the stored state");
});

test("an older observation is not drawn over the last successful one", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(75, 500) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts[0]?.windows[0]?.usedPercent, 75);

  // the source recovers with an "ok" answer that is older than the last successful one
  w.plugins.src!.resources.r1 = OK(15, 100);
  const second = await s.snapshot();
  assert.equal(second.accounts[0]?.stale, true);
  assert.equal(second.accounts[0]?.staleReason, "older-observation");
  assert.equal(second.accounts[0]?.windows[0]?.usedPercent, 75, "the last successful reading stays on screen");
  assert.equal(second.accounts[0]?.observedAt, 500);

  // a newer answer replaces it and clears the mark
  w.plugins.src!.resources.r1 = OK(20, 900);
  const third = await s.snapshot();
  assert.equal(third.accounts[0]?.stale, false);
  assert.equal(third.accounts[0]?.windows[0]?.usedPercent, 20);
});

test("the first entry without data is not a failure; a failure after a successful snapshot is", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: { usage: { status: "not_polled", message: "reserve was not polled" } } } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts[0]?.status, "no-data");
  assert.equal(first.accounts[0]?.stale, false, "the source answered: there is nothing to mark as stale");
  assert.equal(first.accounts[0]?.statusText, "reserve was not polled");

  // no history: the failure shows "no data", not a stale ring
  w.plugins.src!.list = new Error("list failed");
  const second = await s.snapshot();
  assert.equal(second.accounts[0]?.status, "no-data");
  assert.equal(second.accounts[0]?.stale, false);
  assert.equal(second.accounts[0]?.statusText, "the source did not list its resources");

  // history: the failure keeps the last values with a mark
  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1")] };
  w.plugins.src!.resources.r1 = OK(33, 2_000);
  const third = await s.snapshot();
  assert.equal(third.accounts[0]?.status, "ok");
  w.plugins.src!.list = new Error("list failed");
  const fourth = await s.snapshot();
  assert.equal(fourth.accounts[0]?.stale, true);
  assert.equal(fourth.accounts[0]?.status, "ok");
  assert.equal(fourth.accounts[0]?.windows[0]?.usedPercent, 33);
});

test("an answered 'no data' after a successful snapshot keeps the last values with a mark", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  w.plugins.src!.resources.r1 = { usage: { status: "not_polled", message: "reserve was not polled" } };
  const second = await s.snapshot();
  assert.equal(second.accounts[0]?.identity, first.accounts[0]?.identity);
  assert.equal(second.accounts[0]?.stale, true);
  assert.equal(second.accounts[0]?.staleReason, "source-no-data");
  assert.equal(second.accounts[0]?.windows[0]?.usedPercent, 40);
});

test("recovery uses the fresh result of the second source", async () => {
  const w = world({
    discovered: ["src-a", "src-b"],
    plugins: {
      "src-a": { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40, 1_000) } },
      "src-b": { list: { resources: [resource("r9", "zai", "z.ai", "k1")] }, resources: { r9: OK(20, 900) } },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 1);
  const identity = first.accounts[0]!.identity;

  w.plugins["src-a"]!.list = new Error("list failed");
  w.plugins["src-b"]!.resources.r9 = OK(65, 9_000);
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 1);
  assert.equal(second.accounts[0]?.identity, identity);
  assert.equal(second.accounts[0]?.stale, false, "a fresh answer of another source is current");
  assert.equal(second.accounts[0]?.windows[0]?.usedPercent, 65);
});

test("a restart on the same storage keeps order, visibility, the last state and the marks", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] }, resources: { r1: OK(40), r2: OK(12) } } },
  });
  const kv = fakeKv();
  const first = await service(apiOf(w), kv).snapshot();
  const layout = { order: [first.accounts[0]!.id, first.accounts[1]!.id], hidden: [first.accounts[1]!.id] };
  await service(apiOf(w), kv).setLayout(layout);
  await service(apiOf(w), kv).setSettings({ scale: 2 });

  // "restart": a new service over the same storage, and the source is down
  w.plugins.src!.list = new Error("list failed");
  const restarted = service(apiOf(w), kv);
  const snap = await restarted.snapshot();
  assert.deepEqual(snap.layout, layout, "order and visibility survive the restart");
  assert.equal(snap.settings.scale, 2);
  assert.equal(snap.accounts.length, 2);
  for (const row of snap.accounts) {
    assert.equal(row.stale, true);
    assert.equal(row.isNew, false);
  }
  assert.equal(snap.accounts.find((row) => row.providerId === "zai")?.windows[0]?.usedPercent, 40);
});

test("the new mark is cleared only by an explicit action on that row, and a toggle never reorders", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();

  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] };
  w.plugins.src!.resources.r2 = OK(12);
  const second = await s.snapshot();
  const added = second.accounts.find((row) => row.id === "plugin:src:r2:-")!;
  assert.equal(added.isNew, true);
  assert.equal(second.accounts.find((row) => row.id === "plugin:src:r1:-")?.isNew, false);

  // a stale page sends its own order while toggling one row: nothing but that flag changes
  const toggled = await s.setLayout({
    order: ["plugin:src:r2:-", "plugin:src:r1:-"],
    hidden: ["plugin:src:r2:-"],
    touched: ["plugin:src:r2:-"],
  });
  assert.deepEqual(toggled, { order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: ["plugin:src:r2:-"] }, "the order of a stale page is not applied");
  const third = await s.snapshot();
  assert.equal(third.accounts.find((row) => row.id === "plugin:src:r2:-")?.isNew, false, "the action cleared the mark of that row");
  assert.equal(third.accounts.find((row) => row.id === "plugin:src:r1:-")?.isNew, false);

  // a save that touches nothing leaves the marks alone
  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2"), resource("r3", "kimi", "Kimi", "k3")] };
  w.plugins.src!.resources.r3 = OK(5);
  await s.snapshot();
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: [], touched: ["plugin:src:r1:-"] });
  const fourth = await s.snapshot();
  assert.equal(fourth.accounts.find((row) => row.id === "plugin:src:r3:-")?.isNew, true, "an untouched new row keeps its mark");
});

test("an older caller without touched still saves the whole list", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] }, resources: { r1: OK(40), r2: OK(12) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();
  const saved = await s.setLayout({ order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
  assert.deepEqual(saved, { order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
  assert.deepEqual((await s.snapshot()).layout, saved);
});

test("a move applies to the touched row only", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2"), resource("r3", "kimi", "Kimi", "k3")] },
        resources: { r1: OK(90), r2: OK(50), r3: OK(10) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.deepEqual(first.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-", "plugin:src:r3:-"]);
  const moved = await s.setLayout({
    order: ["plugin:src:r3:-", "plugin:src:r1:-", "plugin:src:r2:-"],
    hidden: [],
    touched: ["plugin:src:r3:-"],
    reorder: true,
  });
  assert.deepEqual(moved.order, ["plugin:src:r3:-", "plugin:src:r1:-", "plugin:src:r2:-"]);
  assert.deepEqual((await s.snapshot()).layout.order, moved.order);
});

test("no suppression by provider without a shared key: both rows live and update", async () => {
  const w = world({
    usage: { other: { status: "ok", windows: [WINDOW(30)] } },
    discovered: [],
    plugins: {},
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.deepEqual(ids(first.accounts), ["bb:other:-"]);
  await s.setLayout({ order: ["bb:other:-"], hidden: [], touched: ["bb:other:-"] });

  // a plugin for the same provider without a key appears; the built-in row now reports 75%
  w.discovered = ["src"];
  w.plugins.src = { list: { resources: [resource("r1", "other", "Other")] }, resources: { r1: OK(10) } };
  w.usage = { other: { status: "ok", windows: [WINDOW(75)] } };
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 2, "two independent rows");
  const builtin = second.accounts.find((row) => row.id === "bb:other:-")!;
  const plugin = second.accounts.find((row) => row.id === "plugin:src:r1:-")!;
  assert.equal(builtin.stale, false, "the built-in row is current, not stale");
  assert.equal(builtin.windows[0]?.usedPercent, 75);
  assert.equal(plugin.stale, false);
  assert.equal(plugin.windows[0]?.usedPercent, 10);
  assert.deepEqual(second.layout.order, ["bb:other:-", "plugin:src:r1:-"], "the previous row stays, the new one is appended");

  // even a plugin row without data does not suppress the built-in one
  w.plugins.src!.resources.r1 = { usage: { status: "not_polled", message: "not polled" } };
  const third = await s.snapshot();
  assert.equal(third.accounts.length, 2);
  assert.equal(third.accounts.find((row) => row.id === "bb:other:-")?.windows[0]?.usedPercent, 75);
});

test("the initial migration of a previous list does not mark accounts as new", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv({ layout: { order: ["plugin:src:r1:-"], hidden: [] } });
  const snap = await service(apiOf(w), kv).snapshot();
  assert.equal(snap.accounts.length, 1);
  assert.equal(snap.accounts[0]?.isNew, false);
  assert.deepEqual(snap.layout.order, ["plugin:src:r1:-"], "the previous row keeps its place");
  const state = JSON.parse(kv.raw.get("state") ?? "{}") as { layout?: { order?: string[] } };
  assert.equal(state.layout?.order?.length, 1, "the layout is stored once, in the state value");
  assert.notEqual(state.layout?.order?.[0], "plugin:src:r1:-", "internally it is an identity");
});

test("first run during a failure: the row of a previous id stays as 'no data' until a reliable match", async () => {
  const w = world({ discovered: ["src"], plugins: { src: { list: new Error("list failed"), resources: {} } } });
  const kv = fakeKv({ layout: { order: ["plugin:src:r1:-", "bb:codex:-"], hidden: ["bb:codex:-"] } });
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 2, "the previous rows are not dropped");
  for (const row of first.accounts) {
    assert.equal(row.status, "no-data");
    assert.equal(row.stale, false);
    assert.equal(row.isNew, false);
  }
  assert.equal(first.accounts[0]?.id, "plugin:src:r1:-");
  assert.equal(first.accounts[0]?.statusText, "not matched to a source yet");
  assert.deepEqual(first.layout.hidden, ["bb:codex:-"]);

  // the source answers with the same id: the row is matched, not replaced
  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k1")] };
  w.plugins.src!.resources.r1 = OK(40);
  const second = await s.snapshot();
  const matched = second.accounts.find((row) => row.id === "plugin:src:r1:-")!;
  assert.equal(matched.status, "ok");
  assert.equal(matched.identity, first.accounts[0]?.identity, "the same row");
  assert.equal(matched.isNew, false);
  assert.equal(second.layout.order[0], "plugin:src:r1:-", "its place is kept");
});

test("a migrated row wins over a row another source created for the same key, with its indexes, hidden flag and history", async () => {
  const w = world({
    discovered: ["fallback"],
    plugins: { fallback: { list: { resources: [resource("one", "zai", "z.ai", "shared-key")] }, resources: { one: OK(40, 1_000) } } },
  });
  const kv = fakeKv({ layout: { order: ["plugin:configured:one:-"], hidden: ["plugin:configured:one:-"] } });
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 2, "the fallback row and the unmatched migrated row");
  const migrated = first.accounts.find((row) => row.id === "plugin:configured:one:-")!;
  const fallback = first.accounts.find((row) => row.id === "plugin:fallback:one:-")!;
  assert.equal(migrated.status, "no-data");
  assert.deepEqual(first.layout.hidden, ["plugin:configured:one:-"]);
  assert.equal(first.layout.order[0], "plugin:configured:one:-", "the saved row keeps its place");

  // the configured source comes back with the same shared key
  w.discovered = ["fallback", "configured"];
  w.plugins.configured = { list: { resources: [resource("one", "zai", "z.ai", "shared-key")] }, resources: { one: OK(65, 5_000) } };
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 1, "the rows are merged, no phantom is left");
  const row = second.accounts[0]!;
  assert.equal(row.identity, migrated.identity, "the explicitly saved row wins");
  assert.equal(row.stale, false);
  assert.equal(row.windows[0]?.usedPercent, 65);
  assert.deepEqual(second.layout, { order: ["plugin:configured:one:-"], hidden: ["plugin:configured:one:-"] }, "place and visibility of the saved row");
  const history = JSON.parse(kv.raw.get(`last-good:${migrated.identity}`) ?? "{}") as { observedAt?: number };
  assert.equal(history.observedAt, 5_000, "the history of the absorbed row is kept under the surviving identity");
  assert.equal(kv.raw.has(`last-good:${fallback.identity}`), false, "and removed from the absorbed one");
});

test("a known resource that starts sending a key keeps its position and visibility", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", null)] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const identity = first.accounts[0]!.identity;
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });

  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k9")] };
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 1);
  assert.equal(second.accounts[0]?.identity, identity, "the appearance of a key does not replace the row");
  assert.equal(second.accounts[0]?.accountKey, "k9");
  assert.deepEqual(second.layout, { order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
});

test("two explicitly different keys of one resource: the previous row stays, the new one is appended", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const previous = first.accounts[0]!.identity;

  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k2")] };
  w.plugins.src!.resources.r1 = OK(80, 9_000);
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 2, "sources are never merged by name or provider");
  const old = second.accounts.find((row) => row.identity === previous)!;
  assert.equal(old.stale, true);
  assert.equal(old.staleReason, "source-missing");
  assert.equal(old.windows[0]?.usedPercent, 40, "the previous row keeps its last known state");
  const added = second.accounts.find((row) => row.identity !== previous)!;
  assert.equal(added.isNew, true);
  assert.equal(added.stale, false);
  // both rows share one source id, so the public layout shows it once; the order keeps both
  assert.deepEqual(second.layout.order, ["plugin:src:r1:-"]);
  const state = JSON.parse(kv.raw.get("state") ?? "{}") as { layout?: { order?: string[] } };
  assert.equal(state.layout?.order?.length, 2, "the previous row keeps its place and the new one is appended");
  assert.equal(state.layout?.order?.[0], previous);
});

test("a failed write leaves the state untouched: the migration is repeated and nothing is lost", async () => {
  const w = world({ usage: { old: { status: "ok", windows: [WINDOW(30)] } }, discovered: [], plugins: {} });
  const kv = fakeKv({ layout: { order: ["bb:old:-"], hidden: ["bb:old:-"] } });
  const warnings: string[] = [];
  const failing = failingKv(kv, ["state"]);
  const first = await service(apiOf(w), failing, { log: { warn: (message) => warnings.push(message) } }).snapshot();
  assert.deepEqual(first.layout, { order: ["bb:old:-"], hidden: ["bb:old:-"] }, "the snapshot still answers with the saved visibility");
  assert.equal(kv.raw.has("state"), false, "nothing was written");
  assert.equal(kv.raw.get("layout"), JSON.stringify({ order: ["bb:old:-"], hidden: ["bb:old:-"] }), "the previous layout is untouched");
  assert.ok(warnings.some((message) => message.includes("state was not stored")));

  // restart: the conversion is repeated from the previous keys, the ring stays hidden, no phantom
  const restarted = service(apiOf(w), kv);
  const second = await restarted.snapshot();
  assert.equal(second.accounts.length, 1, "no phantom row");
  assert.equal(second.accounts[0]?.id, "bb:old:-");
  assert.deepEqual(second.layout, { order: ["bb:old:-"], hidden: ["bb:old:-"] });
});

test("a save that cannot be stored is refused, and the stored setting is not changed", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();
  const failing = service(apiOf(w), failingKv(kv, ["state"]));
  await assert.rejects(() => failing.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] }), /could not be saved/);
  assert.deepEqual((await s.snapshot()).layout, { order: ["plugin:src:r1:-"], hidden: [] }, "the previous setting is intact");
});

test("a save beyond the layout boundary is refused instead of dropping rows", async () => {
  const resources = Array.from({ length: 3 }, (_, index) => resource(`r${index}`, `p${index}`, `P${index}`, `k${index}`));
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources }, resources: Object.fromEntries(resources.map((entry, index) => [entry.id, OK(10 + index)])) } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.layout.order.length, 3);
  const tooMany = Array.from({ length: LAYOUT_MAX + 1 }, (_, index) => `plugin:src:r${index}:-`);
  await assert.rejects(() => s.setLayout({ order: tooMany, hidden: [] }), /limited to 200 rows/);
  assert.deepEqual((await s.snapshot()).layout.order, first.layout.order, "the stored order is intact");
});

test("parallel snapshots agree and a layout edit during discovery is not rolled back", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: OK(40), r2: OK(12) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();

  w.plugins.src!.delay = 30;
  const pending = s.snapshot();
  await sleep(5);
  const written = await s.setLayout({
    order: ["plugin:src:r2:-", "plugin:src:r1:-"],
    hidden: [],
    touched: ["plugin:src:r2:-"],
    reorder: true,
  });
  const snap = await pending;
  assert.deepEqual(written, { order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: [] });
  assert.deepEqual(snap.layout, written, "the edit is not rolled back by the collection that was already running");

  const [a, b] = await Promise.all([s.snapshot(), s.snapshot()]);
  assert.deepEqual(ids(a.accounts).sort(), ids(b.accounts).sort());
  assert.equal(new Set(a.accounts.map((row) => row.identity)).size, a.accounts.length, "no duplicate rows");
  assert.deepEqual(a.layout, written, "the edit survives the next collection");
});

test("settings and layout edits work during a failure and keep rows that are not on screen", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] }, resources: { r1: OK(40), r2: OK(12) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();

  w.plugins.src!.list = new Error("list failed");
  const failed = await s.snapshot();
  assert.equal(failed.accounts.length, 2, "both rows are still on screen with a stale mark");
  assert.equal((await s.setSettings({ maxRows: 2 })).maxRows, 2, "settings are editable during a failure");

  // an older caller sends only one row: the other one must not be dropped
  const merged = await s.setLayout({ order: ["plugin:src:r1:-"], hidden: [] });
  assert.deepEqual(merged.order, ["plugin:src:r1:-", "plugin:src:r2:-"], "the row that was not sent stays after the row it followed");
  const after = await s.snapshot();
  assert.deepEqual(after.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-"]);
  assert.equal(after.settings.maxRows, 2);
});

test("previous declarative settings are migrated once", async () => {
  const kv = fakeKv();
  const first = service(apiOf(world()), kv, { readLegacySettings: async () => ({ settings: { scale: "2", segmentMark: "true", disabledSources: "acp-grok" } }) });
  const migrated = await first.readSettings();
  assert.equal(migrated.scale, 2);
  assert.equal(migrated.segmentMark, true);
  assert.equal("disabledSources" in migrated, false);

  const second = service(apiOf(world()), kv, { readLegacySettings: async () => ({ settings: { scale: "1" } }) });
  assert.equal((await second.readSettings()).scale, 2, "a restart does not migrate again");
});

test("values above the storage limit are skipped with a warning, the snapshot still answers", async () => {
  const windows = Array.from({ length: 4_000 }, (_, index) => WINDOW(index % 100, { id: `w${index}`, label: `window ${index}` }));
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: { observedAt: 1_000, usage: { status: "ok", windows } } } } },
  });
  const kv = fakeKv();
  const warnings: string[] = [];
  const snap = await service(apiOf(w), kv, { log: { warn: (message) => warnings.push(message) } }).snapshot();
  assert.equal(snap.accounts[0]?.status, "ok", "the row is drawn");
  assert.equal(kv.raw.has(`last-good:${snap.accounts[0]!.identity}`), false, "an oversized value is not written");
  assert.ok(warnings.some((message) => message.includes("storage limit")));
});

test("a save that arrives before the row is known still applies once the row appears", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  // no snapshot yet: the server does not know the row, the setting is kept as it was sent
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
  const snap = await s.snapshot();
  assert.deepEqual(snap.layout, { order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] }, "the setting is not lost");
});

test("a reorder from a stale page keeps the visibility that was already changed", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: OK(40), r2: OK(12) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();

  // request 1: the row is hidden by a toggle
  await s.setLayout({ order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });
  assert.deepEqual((await s.snapshot()).layout.hidden, ["plugin:src:r1:-"]);

  // request 2: a page that still shows the row as visible moves it
  const moved = await s.setLayout({
    order: ["plugin:src:r1:-", "plugin:src:r2:-"],
    hidden: [],
    touched: ["plugin:src:r1:-"],
    reorder: true,
  });
  assert.deepEqual(moved, { order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: ["plugin:src:r1:-"] }, "the row stays hidden");
  assert.deepEqual((await s.snapshot()).layout.hidden, ["plugin:src:r1:-"]);
});

test("a hidden placeholder hands its place and its visibility to the rows that replace it", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: new Error("resource is down") } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const placeholder = first.accounts[0]!;
  assert.equal(placeholder.status, "no-data");
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });

  // the resource answers with two pools of the same account
  w.plugins.src!.resources.r1 = {
    observedAt: 1_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 2, "no placeholder is left");
  assert.equal(second.accounts.every((row) => row.status === "ok"), true);
  assert.deepEqual(second.layout.order, ["plugin:src:r1:Claude & GPT", "plugin:src:r1:Gemini"], "the group stands where the placeholder stood, most urgent first");
  assert.deepEqual(second.layout.hidden, ["plugin:src:r1:Claude & GPT", "plugin:src:r1:Gemini"], "and inherits its visibility");
  const state = JSON.parse(kv.raw.get("state") ?? "{}") as { layout?: { hidden?: string[]; order?: string[] } };
  assert.equal(state.layout?.hidden?.length, 2);
});

test("a placeholder does not hand its choice over to an explicitly different key", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: new Error("resource is down") } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  await s.snapshot();
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });

  // the resource answers for another account of the same resource
  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k2")] };
  w.plugins.src!.resources.r1 = OK(50);
  const second = await s.snapshot();
  const added = second.accounts.find((row) => row.accountKey === "k2")!;
  assert.equal(added.isNew, true);
  assert.equal(second.layout.hidden.includes(added.id), false, "the choice is not handed to another account");
});

test("a hidden placeholder hands its choice to the pools by every source, regardless of the order", async () => {
  const pools = {
    observedAt: 2_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const older = { ...pools, observedAt: 1_000 };
  for (const order of [["a", "b"], ["b", "a"]] as const) {
    const label = order.join("/");
    const w = world({
      discovered: ["a"],
      plugins: { a: { list: { resources: [resource("one", "zai", "z.ai", "shared")] }, resources: { one: new Error("resource is down") } } },
    });
    const kv = fakeKv();
    const s = service(apiOf(w), kv);
    const first = await s.snapshot();
    assert.equal(first.accounts[0]?.status, "no-data", `${label}: the first failure gives a placeholder`);
    await s.setLayout({ order: ["plugin:a:one:-"], hidden: ["plugin:a:one:-"], touched: ["plugin:a:one:-"] });

    // the same account now answers with two pools, and a second source reports them too
    w.discovered = [...order];
    w.plugins.a!.resources.one = pools;
    w.plugins.b = { list: { resources: [resource("one", "zai", "z.ai", "shared")] }, resources: { one: older } };

    const second = await s.snapshot();
    assert.equal(second.accounts.length, 2, `${label}: two pools are two rows`);
    assert.deepEqual(second.identityLayout.hidden.length, 2, `${label}: both pools inherit the hiding`);
    assert.equal(second.layout.hidden.length, 2, `${label}: the public layout hides both rows`);
    for (const row of second.accounts) {
      assert.equal(row.status, "ok");
      assert.equal(row.observedAt, 2_000, `${label}: the fresher answer is the data, whatever the order`);
    }

    // the choice is stored with the rows: a restart without sources keeps both hidden
    w.discovered = [];
    w.plugins = {};
    const restarted = await service(apiOf(w), kv).snapshot();
    assert.equal(restarted.accounts.length, 2);
    assert.equal(restarted.identityLayout.hidden.length, 2, `${label}: the hiding survives the restart`);
  }
});

test("a snapshot that commits the hidden pools after a save is drawn with them, not over the older layout", async () => {
  const pools = {
    observedAt: 2_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "shared")] }, resources: { r1: new Error("resource is down") } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const placeholder = first.accounts[0]!;
  assert.equal(placeholder.status, "no-data");

  // the next snapshot is held up by the source; while it runs the placeholder is hidden and the
  // signal answer (the storage-only layout) is applied
  w.plugins.src!.resourceDelay = { r1: 40 };
  w.plugins.src!.resources.r1 = pools;
  const pending = s.snapshot();
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });
  const signalled = await s.readIdentityLayout();
  assert.deepEqual(signalled.layout.hidden, [placeholder.identity], "the confirmed layout hides the placeholder");

  const late = await pending;
  assert.equal(late.accounts.length, 2, "the held-up snapshot brings the two pools");
  assert.deepEqual(late.identityLayout.hidden.length, 2, "and commits their hiding");
  assert.equal(late.layoutRevision, signalled.revision + 1, "the committed layout is a new revision");

  // what the overlay does with the two answers: the old rule would keep the placeholder layout and
  // draw the accounts without their hiding; the revision proves the pair of the snapshot is newer
  const items = late.accounts.map((account) => ({ account, rings: [], urgency: 0 }));
  const rowsOf = (layout: typeof late.identityLayout): number => visibleItems(sortByUrgency(items), layout).length;
  assert.equal(rowsOf(signalled.layout), 2, "the layout read by the signal does not know the new rows yet");
  assert.equal(rowsOf(late.identityLayout), 0, "the snapshot draws its accounts with their committed hiding in one update");

  const drawn = createDrawnLayout();
  drawn.apply({ layout: signalled.layout, revision: signalled.revision, identities: signalled.identities });
  assert.equal(drawn.accepts(late.layoutRevision), true, "the newer pair of the snapshot is not dropped");
  drawn.apply({ layout: late.identityLayout, revision: late.layoutRevision, identities: late.accounts.map((row) => row.identity) });

  // a later explicit toggle wins over that snapshot, even if the snapshot answer comes again
  const hiddenPool = late.identityLayout.order[0]!;
  await s.setLayout({ order: late.identityLayout.order, hidden: [hiddenPool], touched: [hiddenPool] });
  const later = await s.readIdentityLayout();
  assert.equal(later.revision, late.layoutRevision + 1);
  assert.equal(drawn.accepts(later.revision), true);
  drawn.apply({ layout: later.layout, revision: later.revision, identities: later.identities });
  assert.equal(drawn.accepts(late.layoutRevision), false, "the older snapshot does not roll the explicit toggle back");
});

test("a refused layout commit never publishes new rows under the stored revision", async () => {
  const pools = {
    observedAt: 2_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "shared")] }, resources: { r1: new Error("resource is down") } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const placeholder = first.accounts[0]!;
  await s.setLayout({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });
  const confirmed = await s.readIdentityLayout();
  assert.deepEqual(confirmed.identities, [placeholder.identity], "the stored state knows the placeholder only");
  const stateBefore = kv.raw.get("state");

  // the resource answers with two pools, but the state that hands them the hiding is refused
  w.plugins.src!.resources.r1 = pools;
  const refusing = service(apiOf(w), failingKv(kv, ["state"]));
  const refused = await refusing.snapshot();
  assert.equal(kv.raw.get("state"), stateBefore, "the state with the inherited hiding was not stored");
  assert.equal(refused.layoutRevision, confirmed.revision, "the stored revision is kept");
  assert.deepEqual(refused.identityLayout, confirmed.layout, "one revision, one layout");
  assert.equal(refused.accounts.length, 1, "the pools are not published before their layout is confirmed");
  assert.equal(refused.accounts[0]?.identity, placeholder.identity, "the confirmed placeholder row is shown instead");
  assert.equal(refused.accounts[0]?.status, "no-data");
  assert.deepEqual(refused.layout.hidden, ["plugin:src:r1:-"], "the public layout still hides the confirmed row");

  // the late storage-only answer of the same revision cannot reveal the pools either
  const late = await refusing.readIdentityLayout();
  assert.equal(late.revision, refused.layoutRevision);
  assert.deepEqual(late.layout, refused.identityLayout, "the same revision never means two layouts");
  assert.deepEqual(late.identities, [placeholder.identity], "and the same confirmed rows");

  // the next collection commits the merge: the pools appear already hidden
  const merged = await s.snapshot();
  assert.equal(merged.accounts.length, 2, "both pools are published only with their own revision");
  assert.equal(merged.layoutRevision, confirmed.revision + 1);
  assert.equal(merged.identityLayout.hidden.length, 2);

  // restart without sources: neither the hiding nor the history is lost
  w.discovered = [];
  w.plugins = {};
  const restarted = await service(apiOf(w), kv).snapshot();
  assert.equal(restarted.accounts.length, 2, "no row is lost with the refused attempt");
  assert.equal(restarted.identityLayout.hidden.length, 2, "the hiding survives the restart");
  for (const row of restarted.accounts) {
    assert.equal(row.status, "ok");
    assert.equal(row.stale, true, "the last known readings are kept");
  }
});

test("a late old snapshot after the placeholder was replaced does not bring it back", async () => {
  const pools = {
    observedAt: 2_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "shared"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: new Error("resource is down"), r2: OK(12) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const placeholder = first.accounts.find((row) => row.id === "plugin:src:r1:-")!;
  const stable = first.accounts.find((row) => row.id === "plugin:src:r2:-")!;
  assert.equal(placeholder.status, "no-data");
  await s.setLayout({ order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });

  // the resource answers: the pools replace the placeholder and inherit its hiding
  w.plugins.src!.resources.r1 = pools;
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 3);
  assert.equal(second.layoutRevision > first.layoutRevision, true);
  assert.equal(second.identityLayout.hidden.length, 2);

  // the pair on screen is the newer one; the old snapshot that was already on its way is older
  const drawn = createDrawnLayout();
  drawn.apply({ layout: second.identityLayout, revision: second.layoutRevision, identities: second.accounts.map((row) => row.identity) });
  assert.equal(drawn.accepts(first.layoutRevision), false);

  // and its rows never bring the retired placeholder back: only rows of the confirmed state remain
  const lateRows = drawn.known(first.accounts);
  assert.equal(lateRows.some((row) => row.identity === placeholder.identity), false, "the removed placeholder stays removed");
  assert.deepEqual(
    lateRows.map((row) => row.identity),
    [stable.identity],
    "the row the new layout still knows may be shown instead of a blank overlay",
  );

  // the drawn pair itself draws the two pools hidden and the untouched row visible
  const items = second.accounts.map((account) => ({ account, rings: [], urgency: 0 }));
  assert.deepEqual(
    visibleItems(sortByUrgency(items), second.identityLayout).map((item) => item.account.identity),
    [stable.identity],
  );
});

test("a confirmed layout from another window rebuilds the drawn rows from the same state", async () => {
  const pools = {
    observedAt: 2_000,
    usage: {
      status: "ok",
      windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
    },
  };
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "shared"), resource("r2", "codex", "Codex", "k2")] },
        resources: { r1: new Error("resource is down"), r2: OK(12) },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);

  // window 1: a hidden placeholder next to an ordinary visible row
  const first = await s.snapshot();
  const placeholder = first.accounts.find((row) => row.id === "plugin:src:r1:-")!;
  const stable = first.accounts.find((row) => row.id === "plugin:src:r2:-")!;
  await s.setLayout({ order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: ["plugin:src:r1:-"], touched: ["plugin:src:r1:-"] });
  const hiddenPair = await s.readIdentityLayout();
  const client = createDrawnLayout();
  client.apply({ layout: hiddenPair.layout, revision: hiddenPair.revision, identities: hiddenPair.identities });
  let drawn = first.accounts;
  const visible = (): string[] =>
    visibleItems(sortByUrgency(drawn.map((account) => ({ account, rings: [], urgency: 0 }))), client.layout!).map((item) => item.account.identity);
  assert.deepEqual(visible(), [stable.identity], "the hidden placeholder is not drawn");

  // window 2: the resource answers, the pools inherit the hiding, a snapshot commits the new state
  w.plugins.src!.resources.r1 = pools;
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 3);
  assert.equal(second.identityLayout.hidden.length, 2);
  const callsAfterSnapshot = w.calls.length;

  // window 1 receives the storage-only answer: one state, its layout and the identities it knows
  const signal = await s.readIdentityLayout();
  assert.equal(w.calls.length, callsAfterSnapshot, "the layout answer reads no source");
  assert.equal(signal.revision, second.layoutRevision);
  assert.deepEqual(
    [...signal.identities].sort(),
    second.accounts.map((row) => row.identity).sort(),
    "the known identities are the confirmed rows of that state",
  );
  assert.equal(client.accepts(signal.revision), true);
  client.apply({ layout: signal.layout, revision: signal.revision, identities: signal.identities });
  drawn = client.known(drawn);
  assert.deepEqual(drawn.map((row) => row.identity), [stable.identity], "the retired placeholder goes at once, the ordinary row stays");
  assert.deepEqual(visible(), [stable.identity], "nothing flashes, and the unknown pools wait for the snapshot");
  assert.equal(drawn[0]?.stale, stable.stale, "the row keeps its marks");
  assert.deepEqual(drawn[0]?.windows, stable.windows, "and its readings");

  // the late old snapshot changes nothing, and the signal asked for no snapshot
  assert.equal(client.accepts(first.layoutRevision), false);
  assert.deepEqual(drawn.map((row) => row.identity), [stable.identity]);
  assert.equal(w.calls.length, callsAfterSnapshot, "no snapshot was requested in response to the signal");

  // the planned snapshot brings the pools with their confirmed hiding
  const fresh = await s.snapshot();
  assert.equal(w.calls.length > callsAfterSnapshot, true);
  client.apply({ layout: fresh.identityLayout, revision: fresh.layoutRevision, identities: fresh.accounts.map((row) => row.identity) });
  drawn = fresh.accounts;
  assert.equal(drawn.length, 3);
  assert.deepEqual(visible(), [stable.identity]);

  // an explicit CLI reset empties the order, yet every row is still known and drawn by urgency
  await s.resetLayout();
  const reset = await s.readIdentityLayout();
  assert.deepEqual(reset.layout, { order: [], hidden: [] });
  assert.equal(reset.identities.length, 3, "a reset keeps the rows known");
  client.apply({ layout: reset.layout, revision: reset.revision, identities: reset.identities });
  drawn = client.known(drawn);
  assert.equal(drawn.length, 3, "no drawn row is lost with an empty order");
  assert.equal(visible().length, 3, "all rows are drawn by urgency");
});

test("the history of an absorbed row is moved only after the state is stored", async () => {
  const w = world({
    discovered: ["backup"],
    plugins: { backup: { list: { resources: [resource("one", "zai", "z.ai", "shared")] }, resources: { one: OK(40, 1_000) } } },
  });
  const kv = fakeKv({ layout: { order: ["plugin:original:one:-"], hidden: [] } });
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const backup = first.accounts.find((row) => row.id === "plugin:backup:one:-")!;
  assert.equal(first.accounts.find((row) => row.id === "plugin:original:one:-")?.status, "no-data");
  assert.ok(kv.raw.has(`last-good:${backup.identity}`), "the reading of the backup source is stored");

  // the original source appears with the same key; the state cannot be stored this time
  w.discovered = ["backup", "original"];
  w.plugins.original = { list: { resources: [resource("one", "zai", "z.ai", "shared")] }, resources: { one: OK(65, 5_000) } };
  await service(apiOf(w), failingKv(kv, ["state"])).snapshot();
  assert.ok(kv.raw.has(`last-good:${backup.identity}`), "the old history is not deleted before the merge is stored");

  // restart, both sources gone: the previous reading is still on screen
  w.discovered = [];
  const restarted = service(apiOf(w), kv);
  const after = await restarted.snapshot();
  const withReading = after.accounts.filter((row) => row.status === "ok");
  assert.equal(withReading.length, 1, "the reading was not lost with the partial write");
  assert.equal(withReading[0]?.windows[0]?.usedPercent, 40);
  assert.equal(withReading[0]?.stale, true);
});

test("a failed write of the surviving history keeps the state and the merge is repeated", async () => {
  const shared = { list: { resources: [resource("one", "zai", "z.ai", "shared")] } };
  const w = world({
    discovered: ["backup"],
    plugins: { backup: { ...shared, resources: { one: OK(75, 500) } } },
  });
  const kv = fakeKv({ layout: { order: ["plugin:original:one:-"], hidden: ["plugin:original:one:-"] } });
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const survivor = first.accounts.find((row) => row.id === "plugin:original:one:-")!.identity;
  const absorbed = first.accounts.find((row) => row.id === "plugin:backup:one:-")!.identity;
  assert.ok(kv.raw.has(`last-good:${absorbed}`), "the reading of the backup source is stored");

  // both sources answer an older observation and are merged into the original row; the write of
  // the history under the surviving identity is rejected once
  w.discovered = ["backup", "original"];
  w.plugins.backup = { ...shared, resources: { one: OK(15, 100) } };
  w.plugins.original = { ...shared, resources: { one: OK(15, 100) } };
  const storedBefore = kv.raw.get("state");
  const failed = service(apiOf(w), failingKv(kv, [`last-good:${survivor}`]));
  const partial = await failed.snapshot();
  // the refused merge is not published: the pair that is still stored is shown instead
  assert.equal(partial.accounts.length, 2, "the legacy row and the backup row are still separate");
  const legacyRow = partial.accounts.find((row) => row.identity === survivor)!;
  assert.equal(legacyRow.status, "no-data", "the merge is not drawn before it is stored");
  const reading = partial.accounts.find((row) => row.identity === absorbed)!;
  assert.equal(reading.stale, true);
  assert.equal(reading.windows[0]?.usedPercent, 75, "the older answer is not drawn over the last known one");
  assert.deepEqual(partial.identityLayout.order, [survivor, absorbed], "the confirmed order");
  assert.deepEqual(partial.identityLayout.hidden, [survivor], "the confirmed visibility");
  assert.equal(kv.raw.get("state"), storedBefore, "the state that forgets the absorbed row is not stored");
  assert.ok(kv.raw.has(`last-good:${absorbed}`), "the old entry is not deleted before the surviving one is written");
  assert.equal(kv.raw.has(`last-good:${survivor}`), false, "the rejected write left nothing behind");

  // a repeated collection completes the merge: the history reaches the survivor before the state
  const retried = await s.snapshot();
  assert.equal(retried.accounts.length, 1);
  assert.equal(retried.accounts[0]?.identity, survivor);
  const moved = JSON.parse(kv.raw.get(`last-good:${survivor}`) ?? "{}") as { observedAt?: number; windows?: { usedPercent: number }[] };
  assert.equal(moved.observedAt, 500);
  assert.equal(moved.windows?.[0]?.usedPercent, 75);
  assert.equal(kv.raw.has(`last-good:${absorbed}`), false, "the merged entry is deleted only now");

  // restart, both sources gone: the reading, its place and its visibility are still there
  w.discovered = [];
  w.plugins = {};
  const after = await service(apiOf(w), kv).snapshot();
  assert.equal(after.accounts.length, 1, "the row did not disappear with the absorbed history");
  const row = after.accounts[0]!;
  assert.equal(row.identity, survivor);
  assert.equal(row.status, "ok");
  assert.equal(row.stale, true);
  assert.equal(row.staleReason, "source-missing");
  assert.equal(row.windows[0]?.usedPercent, 75, "the last known good value is still 75%");
  assert.equal(row.observedAt, 500);
  assert.deepEqual(after.identityLayout, { order: [survivor], hidden: [survivor] }, "the previous place and visibility");
  assert.deepEqual(after.layout.order, [row.id], "the public layout points at the drawn row");
});

test("two different keys never share a history", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1")] }, resources: { r1: OK(40, 1_000) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const previous = first.accounts[0]!.identity;

  w.plugins.src!.list = { resources: [resource("r1", "zai", "z.ai", "k2")] };
  w.plugins.src!.resources.r1 = OK(80, 9_000);
  const second = await s.snapshot();
  const added = second.accounts.find((row) => row.identity !== previous)!;
  const old = second.accounts.find((row) => row.identity === previous)!;
  assert.equal(old.windows[0]?.usedPercent, 40, "the previous row keeps its own reading");
  assert.equal(added.windows[0]?.usedPercent, 80);
  const oldHistory = JSON.parse(kv.raw.get(`last-good:${previous}`) ?? "{}") as { windows?: { usedPercent: number }[] };
  const newHistory = JSON.parse(kv.raw.get(`last-good:${added.identity}`) ?? "{}") as { windows?: { usedPercent: number }[] };
  assert.equal(oldHistory.windows?.[0]?.usedPercent, 40);
  assert.equal(newHistory.windows?.[0]?.usedPercent, 80);
});

test("a migrated hidden row and both sources in one snapshot: the row survives with the fresher answer", async () => {
  const w = world({
    discovered: ["backup", "original"],
    plugins: {
      backup: { list: { resources: [resource("one", "zai", "z.ai", "shared")] }, resources: { one: OK(65, 5_000) } },
      original: { list: { resources: [resource("one", "zai", "z.ai", "shared")] }, resources: { one: OK(40, 1_000) } },
    },
  });
  const kv = fakeKv({ layout: { order: ["plugin:original:one:-"], hidden: ["plugin:original:one:-"] } });
  const s = service(apiOf(w), kv);
  const snap = await s.snapshot();
  assert.equal(snap.accounts.length, 1, "the answer of the backup source is not lost with the absorbed row");
  assert.equal(snap.accounts[0]?.windows[0]?.usedPercent, 65, "the fresher answer is kept");
  assert.equal(snap.accounts[0]?.stale, false);
  assert.deepEqual(snap.layout, { order: ["plugin:backup:one:-"], hidden: ["plugin:backup:one:-"] }, "the saved row keeps its place and its visibility");
  assert.equal(snap.identityLayout.hidden.length, 1, "the internal layout is unambiguous");
  assert.equal(snap.identityLayout.order.length, 1);
});

test("the public layout references the row this snapshot returns, not the source processed last", async () => {
  const w = world({
    discovered: ["a", "b"],
    plugins: {
      a: { list: { resources: [resource("ra", "zai", "z.ai", "shared")] }, resources: { ra: OK(65, 5_000) } },
      b: { list: { resources: [resource("rb", "zai", "z.ai", "shared")] }, resources: { rb: OK(40, 1_000) } },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 1);
  assert.equal(first.accounts[0]?.id, "plugin:a:ra:-", "the fresher answer wins");
  assert.deepEqual(first.layout.order, ["plugin:a:ra:-"], "the public layout points at the returned row");
  assert.deepEqual((await s.readLayout()).order, ["plugin:a:ra:-"], "and so does the CLI after the snapshot");

  // b disappears: the row is still a's
  w.discovered = ["a"];
  const second = await s.snapshot();
  assert.deepEqual(second.layout.order, ["plugin:a:ra:-"]);

  // b comes back, processed last and older: the projection still points at a
  w.discovered = ["a", "b"];
  const third = await s.snapshot();
  assert.deepEqual(third.layout.order, ["plugin:a:ra:-"]);
  assert.equal(third.identityLayout.order.length, 1, "the internal layout is by identity");
});

test("an answered error for a resource with known pools adds no third ring", async () => {
  const w = world({
    discovered: ["src"],
    plugins: {
      src: {
        list: { resources: [resource("r1", "zai", "z.ai", "k1")] },
        resources: {
          r1: {
            observedAt: 1_000,
            usage: {
              status: "ok",
              windows: [WINDOW(30, { kind: "weekly", id: "w1", label: "Gemini", model: "Gemini" }), WINDOW(40, { kind: "weekly", id: "w2", label: "Claude", model: "Claude & GPT" })],
            },
          },
        },
      },
    },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  assert.equal(first.accounts.length, 2);

  // the call succeeds, the usage says "error"
  w.plugins.src!.resources.r1 = { observedAt: 2_000, usage: { status: "error", message: "provider rejected the request" } };
  const second = await s.snapshot();
  assert.equal(second.accounts.length, 2, "no third ring without a pool");
  assert.equal(second.accounts.some((row) => row.id === "plugin:src:r1:-"), false);
  for (const row of second.accounts) {
    assert.equal(row.stale, true);
    assert.equal(row.staleReason, "source-no-data");
  }
});

test("an older caller can hide a row without sending an order", async () => {
  const w = world({
    discovered: ["src"],
    plugins: { src: { list: { resources: [resource("r1", "zai", "z.ai", "k1"), resource("r2", "codex", "Codex", "k2")] }, resources: { r1: OK(40), r2: OK(12) } } },
  });
  const kv = fakeKv();
  const s = service(apiOf(w), kv);
  const first = await s.snapshot();
  const saved = await s.setLayout({ order: [], hidden: [first.accounts[0]!.id] });
  assert.deepEqual(saved.hidden, [first.accounts[0]!.id], "the hiding is kept");
  assert.deepEqual(saved.order, first.layout.order, "and the order is not lost");
});
