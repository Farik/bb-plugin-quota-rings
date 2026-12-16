// The registered handlers and the CLI of server.ts, driven through a fake bb: the public entry and
// exit points stay what existing consumers match on (`account.id`), while the stable order lives
// inside the plugin.
import test from "node:test";
import assert from "node:assert/strict";
import plugin, { internalContract, rpcContract } from "../server.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { UsageApi } from "../src/collect.ts";
import { LAYOUT_CHANNEL, SETTINGS_CHANNEL, type Layout } from "../src/model.ts";
import type { KvLike } from "../src/service.ts";
import { visibleItems } from "../src/ui/order.ts";

interface World {
  usage: Record<string, unknown> | Error;
  discovered: string[] | Error;
  plugins: Record<string, { list: unknown | Error; resources: Record<string, unknown | Error> }>;
  /** Every call to a quota source, in order: the layout RPC must add none. */
  calls: string[];
}

function apiOf(w: World): UsageApi {
  return {
    async discoverRpc() {
      w.calls.push("discoverRpc");
      if (w.discovered instanceof Error) throw w.discovered;
      return (w.discovered as string[]).map((pluginId) => ({ pluginId, method: "provider-usage.v1.listResources" }));
    },
    async usageLimits() {
      w.calls.push("usageLimits");
      if (w.usage instanceof Error) throw w.usage;
      return w.usage;
    },
    async callRpc(args) {
      w.calls.push(`callRpc:${args.pluginId}`);
      const plugin = w.plugins[args.pluginId];
      if (plugin === undefined) throw new Error("no plugin");
      if (args.method.endsWith("listResources")) {
        if (plugin.list instanceof Error) throw plugin.list;
        return plugin.list;
      }
      const resourceId = (args.input as { resourceId?: string } | null)?.resourceId ?? "";
      const value = plugin.resources[resourceId];
      if (value instanceof Error) throw value;
      return value ?? { usage: { status: "not_configured" } };
    },
  };
}

function fakeKv(): KvLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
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

type Handlers = Record<string, (input: unknown) => Promise<unknown>>;

interface Signal {
  channel: string;
  payload: unknown;
}

interface Harness {
  handlers: Handlers;
  cli: (argv: string[]) => Promise<{ exitCode: number; stdout?: string; stderr?: string }>;
  kv: KvLike & { raw: Map<string, string> };
  world: World;
  /** Every `bb.realtime.publish`, payload normalized like the wire. */
  signals: Signal[];
}

function harness(world: World, kv = fakeKv()): Harness {
  const api = apiOf(world);
  let handlers: Handlers = {};
  let cli: Harness["cli"] = async () => ({ exitCode: 1 });
  const signals: Signal[] = [];
  const bb = {
    pluginId: "quota-rings",
    log: { debug() {}, info() {}, warn() {}, error() {} },
    storage: { kv },
    realtime: {
      publish(channel: string, payload: unknown) {
        // the host passes the payload through JSON, as it does on the wire
        signals.push({ channel, payload: JSON.parse(JSON.stringify(payload ?? null)) as unknown });
      },
    },
    sdk: {
      system: { usageLimits: (args?: { refresh?: boolean }) => api.usageLimits(args) },
      plugins: {
        callRpc: (args: Parameters<UsageApi["callRpc"]>[0]) => api.callRpc(args),
        experimental_discoverRpc: (args?: { method?: string; pluginId?: string }) => api.discoverRpc(args),
        getSettings: async () => ({}),
      },
    },
    rpc: {
      register(_contract: unknown, registered: Handlers) {
        handlers = { ...handlers, ...registered };
      },
    },
    cli: {
      register(spec: { run: Harness["cli"] }) {
        cli = spec.run;
      },
    },
    onDispose() {},
  };
  plugin(bb as unknown as BbPluginApi);
  return { handlers, cli, kv, world, signals };
}

const WINDOW = (usedPercent: number) => ({
  kind: "five-hour",
  id: "5h",
  label: "5h",
  usedPercent,
  resetsAt: "2026-12-07T12:00:00.000Z",
});

const OK = (usedPercent: number, observedAt = 1_000) => ({ observedAt, usage: { status: "ok", windows: [WINDOW(usedPercent)] } });

function world(): World {
  return {
    usage: {},
    discovered: ["src"],
    calls: [],
    plugins: {
      src: {
        list: {
          resources: [
            { id: "r1", providerId: "zai", label: "z.ai", accountKey: "k1" },
            { id: "r2", providerId: "codex", label: "Codex", accountKey: "k2" },
          ],
        },
        resources: { r1: OK(40), r2: OK(12) },
      },
    },
  };
}

/** Storage that fails the writes of the given keys once each. */
function failingKv(base: KvLike & { raw: Map<string, string> }, keys: readonly string[]): KvLike & { raw: Map<string, string> } {
  const pending = new Set(keys);
  return {
    raw: base.raw,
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

interface SnapshotOutput {
  accounts: Array<Record<string, unknown>>;
  fetchedAt: number;
  layout: { order: string[]; hidden: string[] };
  identityLayout: { order: string[]; hidden: string[] };
  layoutRevision: number;
  settings: Record<string, string | number | boolean>;
}

function parse(schema: unknown, value: unknown): unknown {
  return (schema as { parse(v: unknown): unknown }).parse(value);
}

test("the registered snapshot handler answers with the previous fields plus identity, stale and isNew", async () => {
  const h = harness(world());
  const result = (await h.handlers.snapshot?.(null)) as SnapshotOutput;
  parse(rpcContract.snapshot.output, result);
  assert.deepEqual(result.accounts.map((row) => row.id).sort(), ["plugin:src:r1:-", "plugin:src:r2:-"]);
  for (const row of result.accounts) {
    for (const field of ["id", "source", "pluginId", "providerId", "providerLabel", "accountLabel", "accountKey", "mnemonic", "status", "statusText", "windows", "observedAt"]) {
      assert.ok(field in row, `the field ${field} is kept`);
    }
    assert.match(String(row.identity), /^q[0-9a-f]{20}$/);
    assert.equal(row.stale, false);
    assert.equal(row.isNew, false);
  }
  assert.deepEqual(result.layout, { order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: [] }, "the layout references account.id");
});

test("layout_set by account.id hides and reorders the ring, and the answer stays in account.id", async () => {
  const h = harness(world());
  await h.handlers.snapshot?.(null);
  const hidden = (await h.handlers.layout_set?.({ order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] })) as { layout: { order: string[]; hidden: string[] } };
  parse(rpcContract.layout_set.output, hidden);
  assert.deepEqual(hidden.layout, { order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });

  const after = (await h.handlers.snapshot?.(null)) as SnapshotOutput;
  assert.deepEqual(after.layout, hidden.layout);
  // the stable order is kept inside, in identities
  const state = JSON.parse(h.kv.raw.get("state") ?? "{}") as { layout?: { order?: string[]; hidden?: string[] } };
  assert.equal(state.layout?.order?.length, 2);
  assert.equal(state.layout?.order?.[0]?.startsWith("q"), true);
});

test("layout_set with touched and reorder moves only the addressed row", async () => {
  const h = harness(world());
  await h.handlers.snapshot?.(null);
  const moved = (await h.handlers.layout_set?.({
    order: ["plugin:src:r2:-", "plugin:src:r1:-"],
    hidden: [],
    touched: ["plugin:src:r2:-"],
    reorder: true,
  })) as { layout: { order: string[]; hidden: string[] } };
  assert.deepEqual(moved.layout.order, ["plugin:src:r2:-", "plugin:src:r1:-"]);

  // a plain toggle from a stale page does not apply that page's order
  const toggled = (await h.handlers.layout_set?.({
    order: ["plugin:src:r1:-", "plugin:src:r2:-"],
    hidden: ["plugin:src:r1:-"],
    touched: ["plugin:src:r1:-"],
  })) as { layout: { order: string[]; hidden: string[] } };
  assert.deepEqual(toggled.layout, { order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });
});

test("the wire boundary of the layout is enforced on input", () => {
  const input = rpcContract.layout_set.input as unknown as { safeParse(v: unknown): { success: boolean } };
  const tooMany = Array.from({ length: 201 }, (_, index) => `id-${index}`);
  assert.equal(input.safeParse({ order: tooMany, hidden: [] }).success, false, "more than 200 entries is refused at the boundary");
  assert.equal(input.safeParse({ order: ["a"], hidden: [], touched: ["a"], reorder: true }).success, true);
});

test("the CLI answers in account.id for layout and snapshot", async () => {
  const h = harness(world());
  const snapshot = await h.cli(["snapshot", "--json"]);
  assert.equal(snapshot.exitCode, 0);
  const parsed = JSON.parse(snapshot.stdout ?? "{}") as SnapshotOutput;
  assert.deepEqual(parsed.accounts.map((row) => row.id).sort(), ["plugin:src:r1:-", "plugin:src:r2:-"]);

  const layout = await h.cli(["layout", "--json"]);
  assert.equal(layout.exitCode, 0);
  assert.deepEqual(JSON.parse(layout.stdout ?? "{}"), { order: ["plugin:src:r1:-", "plugin:src:r2:-"], hidden: [] });

  const text = await h.cli(["snapshot"]);
  assert.match(text.stdout ?? "", /z\.ai/);
});

test("a confirmed layout save is announced after the write and the layout RPC reads storage only", async () => {
  const h = harness(world());
  const before = (await h.handlers.snapshot?.(null)) as SnapshotOutput & { identityLayout: Layout };
  const identityOf = (id: string): string => before.accounts.find((row) => row.id === id)!.identity as string;
  assert.equal(h.signals.length, 0, "a snapshot publishes nothing");
  h.world.calls.length = 0;

  const moved = (await h.handlers.layout_set?.({
    order: ["plugin:src:r2:-", "plugin:src:r1:-"],
    hidden: [],
    touched: ["plugin:src:r2:-"],
    reorder: true,
  })) as { layout: Layout };
  assert.deepEqual(moved.layout, { order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: [] }, "the save answer stays in account.id");
  assert.equal(h.signals.length, 1, "exactly one signal after a successful write");
  assert.equal(h.signals[0]?.channel, LAYOUT_CHANNEL);
  assert.deepEqual(h.world.calls, [], "saving the layout queries no source");

  const got = (await h.handlers.layout_get?.(null)) as { layout: Layout; revision: number; identities: string[] };
  parse(internalContract.layout_get.output, got);
  assert.equal(h.signals.length, 1, "reading the layout publishes nothing");
  assert.equal(got.revision, before.layoutRevision + 1, "the save gets its own revision, stored with the layout");
  assert.deepEqual(got.identities.sort(), [identityOf("plugin:src:r1:-"), identityOf("plugin:src:r2:-")].sort(), "the answer lists the rows of the same state");
  assert.deepEqual(
    got.layout,
    { order: [identityOf("plugin:src:r2:-"), identityOf("plugin:src:r1:-")], hidden: [] },
    "the layout arrives by identity, ready for the overlay",
  );
  assert.deepEqual(h.world.calls, [], "the layout RPC reads only the storage: no collection, no polling");
  assert.equal(h.signals.length, 1, "reading the layout publishes nothing");

  // the CLI reset announces the same signal after a successful save
  const reset = await h.cli(["layout", "--reset"]);
  assert.equal(reset.exitCode, 0);
  assert.equal(h.signals.length, 2, "the reset is announced too");
  assert.equal(h.signals[1]?.channel, LAYOUT_CHANNEL);
  const afterReset = (await h.handlers.layout_get?.(null)) as { layout: Layout; revision: number; identities: string[] };
  assert.deepEqual(afterReset.layout, { order: [], hidden: [] });
  assert.equal(afterReset.revision, got.revision + 1, "the reset is a newer confirmed layout");
  assert.equal(afterReset.identities.length, 2, "an explicit reset empties the order but the rows are still known");
  assert.deepEqual(h.world.calls, [], "neither does the reset query a source");
});

test("a confirmed settings save carries the stored values to open overlays without collecting quotas", async () => {
  const h = harness(world());
  const saved = (await h.handlers.settings_set?.({ iconMap: "qwen-cli = qwen" })) as { settings: Record<string, unknown> };
  parse(rpcContract.settings_set.output, saved);
  assert.equal(saved.settings.iconMap, "qwen-cli = qwen");
  assert.equal(h.signals.length, 1);
  assert.equal(h.signals[0]?.channel, SETTINGS_CHANNEL);
  assert.deepEqual(h.signals[0]?.payload, { settings: saved.settings });
  assert.deepEqual(h.world.calls, [], "the settings signal does not read a quota source");
});

test("CLI config shows and edits the warm-up settings", async () => {
  const h = harness(world());
  const shown = await h.cli(["config"]);
  assert.match(shown.stdout ?? "", /warmupPercent = 10/);
  assert.match(shown.stdout ?? "", /warmupRatio = 10/);
  const set = await h.cli(["config", "set", "warmupPercent", "0"]);
  assert.equal(set.exitCode, 0);
  assert.match(set.stdout ?? "", /warmupPercent = 0/);
  const after = await h.cli(["config", "--json"]);
  assert.equal((JSON.parse(after.stdout ?? "{}") as { warmupPercent: number }).warmupPercent, 0);
});

test("a failed settings save publishes no signal", async () => {
  const h = harness(world(), failingKv(fakeKv(), ["settings"]));
  await assert.rejects(h.handlers.settings_set?.({ iconMap: "qwen-cli = qwen" }));
  assert.equal(h.signals.length, 0);
});

test("a failed layout save publishes no signal and stores nothing", async () => {
  const kv = fakeKv();
  const saved = harness(world(), kv);
  await saved.handlers.snapshot?.(null);
  const state = kv.raw.get("state");

  const failingSave = harness(world(), failingKv(kv, ["state"]));
  await assert.rejects(failingSave.handlers.layout_set?.({ order: ["plugin:src:r2:-", "plugin:src:r1:-"], hidden: [] }));
  assert.equal(failingSave.signals.length, 0, "no signal when the write failed");
  assert.equal(kv.raw.get("state"), state, "nothing was stored");

  const failingReset = harness(world(), failingKv(kv, ["state"]));
  await assert.rejects(failingReset.cli(["layout", "--reset"]));
  assert.equal(failingReset.signals.length, 0, "no signal from a failed reset");
  assert.equal(kv.raw.get("state"), state);
});

test("the snapshot carries the layout by identity next to the projection in account.id", async () => {
  const h = harness(world());
  const result = (await h.handlers.snapshot?.(null)) as SnapshotOutput & { identityLayout: { order: string[]; hidden: string[] } };
  parse(rpcContract.snapshot.output, result);
  assert.equal(result.identityLayout.order.length, result.accounts.length);
  for (const identity of result.identityLayout.order) assert.match(identity, /^q[0-9a-f]{20}$/);
  assert.deepEqual(
    result.identityLayout.order.map((identity) => result.accounts.find((row) => row.identity === identity)?.id),
    result.layout.order,
    "both layouts describe the same rows",
  );
});

test("two rows with one source id stay independent in the layout by identity", async () => {
  const w = world();
  // the same source id reports another key: two rows with one account.id
  w.plugins.src!.list = { resources: [{ id: "r1", providerId: "zai", label: "z.ai", accountKey: "k1" }] };
  w.plugins.src!.resources = { r1: OK(40) };
  const h = harness(w);
  await h.handlers.snapshot?.(null);
  await h.handlers.layout_set?.({ order: ["plugin:src:r1:-"], hidden: ["plugin:src:r1:-"] });

  w.plugins.src!.list = { resources: [{ id: "r1", providerId: "zai", label: "z.ai", accountKey: "k2" }] };
  w.plugins.src!.resources = { r1: OK(80, 9_000) };
  const result = (await h.handlers.snapshot?.(null)) as SnapshotOutput & { identityLayout: { order: string[]; hidden: string[] } };
  parse(rpcContract.snapshot.output, result);
  assert.equal(result.accounts.length, 2, "two accounts, one source id");
  const added = result.accounts.find((row) => row.isNew);
  const previous = result.accounts.find((row) => row !== added);
  assert.equal(previous?.id, added?.id, "one source id for both rows");
  assert.equal(previous?.isNew, false);
  assert.equal(previous?.stale, true, "the previous row keeps its last state");
  assert.equal(result.identityLayout.hidden.length, 1, "only the addressed identity is hidden");
  assert.equal(result.identityLayout.hidden[0], previous?.identity);
  assert.equal(result.identityLayout.order.length, 2, "both keep their own place");
  assert.equal(result.identityLayout.order[0], previous?.identity, "the new row stays at the end");

  // the pure UI function draws exactly what the identity layout says
  const items = result.accounts.map((account) => ({ account: account as never, rings: [], urgency: 0 }));
  const drawn = visibleItems(items, result.identityLayout).map((item) => item.account.identity);
  assert.deepEqual(drawn, [added?.identity], "the hidden row is not drawn, the new one is");
});

test("an older layout_set with an empty order keeps the hiding", async () => {
  const h = harness(world());
  await h.handlers.snapshot?.(null);
  const result = (await h.handlers.layout_set?.({ order: [], hidden: ["plugin:src:r1:-"] })) as { layout: { order: string[]; hidden: string[] } };
  parse(rpcContract.layout_set.output, result);
  assert.deepEqual(result.layout.hidden, ["plugin:src:r1:-"]);
  assert.deepEqual(result.layout.order, ["plugin:src:r1:-", "plugin:src:r2:-"], "the order is not lost");
});

test("a long source id does not break the validation of the snapshot", async () => {
  const longId = `r${"x".repeat(600)}`;
  const w = world();
  w.plugins.src!.list = { resources: [{ id: longId, providerId: "zai", label: "z.ai", accountKey: "k1" }] };
  w.plugins.src!.resources = { [longId]: OK(40) };
  const h = harness(w);
  const result = (await h.handlers.snapshot?.(null)) as SnapshotOutput;
  parse(rpcContract.snapshot.output, result);
  assert.equal(result.accounts[0]?.id, `plugin:src:${longId}:-`);
  assert.deepEqual(result.layout.order, [`plugin:src:${longId}:-`]);

  const input = rpcContract.layout_set.input as unknown as { safeParse(v: unknown): { success: boolean } };
  assert.equal(input.safeParse({ order: [`plugin:src:${longId}:-`], hidden: [] }).success, true, "the entry is accepted on input too");
  const tooMany = Array.from({ length: 201 }, (_, index) => `id-${index}`);
  assert.equal(input.safeParse({ order: tooMany, hidden: [] }).success, false, "the boundary of 200 entries is unchanged");
});
