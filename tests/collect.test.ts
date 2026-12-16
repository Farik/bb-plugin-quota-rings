import test from "node:test";
import assert from "node:assert/strict";
import { collectAccounts, collectPlugin, discoverSources, type UsageApi } from "../src/collect.ts";

interface RpcCall {
  pluginId: string;
  method: string;
  input: unknown;
}

/** Fake bb: built-in usage and plugin RPCs driven by tables. */
function fakeApi(options: {
  usage?: Record<string, unknown> | Error;
  list?: Record<string, unknown | Error>;
  /** pluginId → resourceId → getResource response (or an error). */
  get?: Record<string, Record<string, unknown | Error> | Error>;
  calls?: RpcCall[];
  /** Directory of published RPC methods: pluginId → whether provider-usage.v1.listResources exists. */
  discovered?: string[] | Error;
}): UsageApi {
  return {
    async discoverRpc(args) {
      options.calls?.push({ pluginId: "<bb>", method: "discoverRpc", input: args });
      if (options.discovered instanceof Error) throw options.discovered;
      return (options.discovered ?? Object.keys(options.list ?? {})).map((pluginId) => ({ pluginId, method: "provider-usage.v1.listResources" }));
    },
    async usageLimits(args) {
      options.calls?.push({ pluginId: "<bb>", method: "usageLimits", input: args });
      if (options.usage instanceof Error) throw options.usage;
      return options.usage ?? {};
    },
    async callRpc(args) {
      options.calls?.push({ pluginId: args.pluginId, method: args.method, input: args.input });
      if (args.method.endsWith("listResources")) {
        const value = options.list?.[args.pluginId];
        if (value instanceof Error) throw value;
        return value ?? { resources: [] };
      }
      const table = options.get?.[args.pluginId];
      if (table instanceof Error) throw table;
      const resourceId = (args.input as { resourceId?: string } | null)?.resourceId ?? "";
      const value = table?.[resourceId];
      if (value instanceof Error) throw value;
      return value ?? { usage: { status: "not_configured" } };
    },
  };
}

const ZAI_LIST = {
  resources: [
    { accountKey: null, id: "host-1", providerId: "zai", label: "z.ai Coding Plan (main)" },
    { accountKey: "reserve", id: "host-2", providerId: "my-proxy", label: "z.ai Coding Plan (reserve)" },
  ],
};

const ZAI_GET = {
  "quota-source-a": {
    "host-1": {
      accountKey: "main",
      observedAt: 1_700_000_000_000,
      usage: {
        status: "ok",
        planLabel: "Coding Plan",
        windows: [
          { kind: "five-hour", id: "5h", label: "5h", usedPercent: 36, resetsAt: "2026-12-04T15:00:00.000Z" },
        ],
      },
    },
    "host-2": { accountKey: "reserve", observedAt: null, usage: { status: "not_polled", message: "reserve was not polled" } },
  },
};

test("built-in provider: one indicator, windows recognized", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: {
        "claude-code": {
          status: "ok",
          accountEmail: "a@b.c",
          planLabel: "Pro",
          windows: [
            { label: "Current session", usedPercent: 94, resetsAt: "2026-12-04T15:00:00.000Z", kind: "five-hour" },
            { label: "Weekly limit", usedPercent: 24, resetsAt: "2026-12-10T02:00:00.000Z", kind: "weekly" },
          ],
        },
      },
    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].id, "bb:claude-code:-");
  assert.equal(accounts[0].source, "bb");
  assert.equal(accounts[0].accountLabel, "a@b.c");
  assert.deepEqual(accounts[0].windows.map((w) => w.kind), ["five-hour", "weekly"]);
  assert.equal(accounts[0].mnemonic, null);
});

test("built-in: non-ok and empty windows are skipped", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: {
        codex: { status: "unauthenticated" },
        "acp-coda": { status: "ok", windows: [{ label: "Token Plan", usedPercent: 0, resetsAt: null }] },
        "acp-grok": { status: "ok", windows: [{ label: "Plan usage", usedPercent: 8, resetsAt: "2026-12-17T09:38:40Z" }] },
      },
    }),
  );
  assert.deepEqual(accounts.map((a) => a.providerId), ["acp-grok"]);
  assert.equal(accounts[0].windows[0].kind, "unknown");
});

test("pools within an account are separate indicators with a badge", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: {
        "acp-antigravity": {
          status: "ok",
          planLabel: "Antigravity",
          windows: [
            { kind: "weekly", label: "Gemini", usedPercent: 30, resetsAt: "2026-12-10T00:00:00.000Z", model: "Gemini" },
            { kind: "weekly", label: "Claude", usedPercent: 40, resetsAt: "2026-12-10T00:00:00.000Z", model: "Claude & GPT" },
          ],
        },
      },
    }),
  );
  assert.equal(accounts.length, 2);
  assert.deepEqual(accounts.map((a) => a.mnemonic), ["G", "C"]);
  assert.match(accounts[0].accountLabel ?? "", /Antigravity · Gemini/);
});

test("z.ai: main — windows, reserve — 'no data' with an R badge, network untouched", async () => {
  const calls: RpcCall[] = [];
  const accounts = await collectAccounts(
    fakeApi({ list: { "quota-source-a": ZAI_LIST }, get: ZAI_GET, calls }),
  );
  const main = accounts.find((a) => a.id === "plugin:quota-source-a:host-1:-");
  const reserve = accounts.find((a) => a.id === "plugin:quota-source-a:host-2:-");
  assert.ok(main && reserve);
  assert.equal(main.status, "ok");
  assert.equal(main.providerLabel, "z.ai Coding Plan");
  assert.equal(main.mnemonic, null);
  assert.equal(main.observedAt, 1_700_000_000_000);
  assert.equal(reserve.status, "no-data");
  assert.equal(reserve.statusText, "reserve was not polled");
  assert.equal(reserve.mnemonic, "R");
  assert.deepEqual(reserve.windows, []);
  // not a single refresh: true
  assert.ok(calls.every((c) => (c.input as { refresh?: boolean } | undefined)?.refresh !== true));
  assert.ok(calls.some((c) => c.method === "usageLimits" && (c.input as { refresh?: boolean }).refresh === false));
});

test("a plugin covering a built-in provider — the bb record is not duplicated", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: { "acp-coda": { status: "ok", windows: [{ label: "Token Plan", usedPercent: 0, resetsAt: null }] } },
      list: { "quota-source-b": { resources: [{ id: "h1", providerId: "acp-coda", label: "CodaCloud Token Plan" }] } },
      get: {
        "quota-source-b": {
          h1: { usage: { status: "ok", windows: [{ kind: "custom", id: "m", label: "month", usedPercent: 55, resetsAt: "2026-12-20T00:00:00.000Z" }] } },
        },
      },    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].source, "plugin");
  assert.equal(accounts[0].providerId, "acp-coda");
  assert.equal(accounts[0].windows[0].kind, "monthly");
});

test("an unavailable plugin and unavailable bb usage do not break collection", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: new Error("bb is unavailable"),
      list: { "quota-source-a": new Error("no plugin") },
      get: { "quota-source-c": new Error("no plugin") },
    }),
  );
  assert.deepEqual(accounts, []);
});

test("getResource failure: the resource is 'no data', others do not break, provider not covered", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: { "acp-antigravity": { status: "ok", windows: [{ label: "Weekly", usedPercent: 30, resetsAt: "2026-12-10T00:00:00.000Z", kind: "weekly" }] } },
      list: {
        "quota-source-f": {
          resources: [
            { id: "h1", providerId: "acp-antigravity", label: "Antigravity" },
            { id: "h2", providerId: "acp-antigravity", label: "Antigravity (second resource)" },
          ],
        },
      },
      get: { "quota-source-f": { h1: new Error("failure"), h2: { usage: { status: "ok", windows: [{ kind: "weekly", id: "w", label: "week", usedPercent: 40, resetsAt: "2026-12-10T00:00:00.000Z" }] } } } },
    }),
  );
  const failed = accounts.find((a) => a.id === "plugin:quota-source-f:h1:-");
  const ok = accounts.find((a) => a.id === "plugin:quota-source-f:h2:-");
  assert.ok(failed && ok, "a failed resource stays an indicator");
  assert.equal(failed.status, "no-data");
  assert.equal(failed.statusText, "failure");
  assert.equal(ok.status, "ok");
  // the plugin answered for h2 → the provider is covered, the built-in bb record is not duplicated
  assert.equal(accounts.filter((a) => a.providerId === "acp-antigravity").length, 2);
});

test("a fully silent plugin: the built-in bb record stays, no grey ring", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: { "acp-grok": { status: "ok", windows: [{ label: "Plan usage", usedPercent: 8, resetsAt: "2026-12-17T09:38:40Z" }] } },
      list: { "quota-source-f": new Error("no plugin") },
    }),
  );
  assert.deepEqual(accounts.map((a) => a.providerId), ["acp-grok"]);
});

test("getResource failure on the only resource: a 'no data' indicator, provider not covered", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      usage: { "acp-antigravity": { status: "ok", windows: [{ label: "Weekly", usedPercent: 30, resetsAt: "2026-12-10T00:00:00.000Z", kind: "weekly" }] } },
      list: { "quota-source-f": { resources: [{ id: "h1", providerId: "acp-antigravity", label: "Antigravity" }] } },
      get: { "quota-source-f": { h1: new Error("deadline exceeded") } },
    }),
  );
  // the built-in record with data is shown; the plugin's keyless grey ring yields to it
  assert.ok(accounts.some((a) => a.id === "bb:acp-antigravity:-"), "the built-in bb record is not dropped");
  assert.equal(accounts.some((a) => a.id === "plugin:quota-source-f:h1:-"), false);
  assert.equal(accounts.length, 1);
});

test("resource badge: a short key — its letter, a long key with separators — the label's parentheses", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      discovered: ["src"],
      list: {
        src: {
          resources: [
            { id: "h1", providerId: "zai", label: "z.ai Coding Plan (main)", accountKey: "main" },
            { id: "h2", providerId: "zai", label: "z.ai Coding Plan (reserve)", accountKey: "reserve" },
            { id: "h3", providerId: "zai", label: "z.ai Coding Plan (other account)", accountKey: "sha256:9f2c41ab77e0" },
          ],
        },
      },
      get: {
        src: {
          h1: { usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 1, resetsAt: null }] } },
          h2: { usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 2, resetsAt: null }] } },
          h3: { usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 3, resetsAt: null }] } },
        },
      },
    }),
  );
  const byId = new Map(accounts.map((a) => [a.id, a]));
  assert.equal(byId.get("plugin:src:h1:-")?.mnemonic ?? null, null, "the primary resource has no badge");
  assert.equal(byId.get("plugin:src:h2:-")?.mnemonic, "R");
  assert.equal(byId.get("plugin:src:h3:-")?.mnemonic, "O", "long key: the letter comes from the label's parentheses, not «S»");
});

test("sources: the published-RPC directory minus the disabled ones", async () => {
  const api = fakeApi({ discovered: ["quota-source-a", "quota-source-d", "quota-source-e", "quota-source-a"] });
  assert.deepEqual(await discoverSources(api), ["quota-source-a", "quota-source-d", "quota-source-e"], "duplicates collapse, directory order is preserved");
  assert.deepEqual(await discoverSources(api, ["quota-source-e"]), ["quota-source-a", "quota-source-d"]);
  // the directory is unavailable — no sources, the snapshot does not fail
  assert.deepEqual(await discoverSources(fakeApi({ discovered: new Error("directory unavailable") })), []);
});

test("a disabled source is not polled", async () => {
  const calls: RpcCall[] = [];
  const accounts = await collectAccounts(
    fakeApi({
      discovered: ["quota-source-a", "quota-source-e"],
      list: {
        "quota-source-a": { resources: [{ id: "h1", providerId: "zai", label: "z.ai" }] },
        "quota-source-e": { resources: [{ id: "h2", providerId: "acp-coda", label: "Coda" }] },
      },
      get: {
        "quota-source-a": { h1: { usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 10, resetsAt: "2026-12-07T12:00:00.000Z" }] } } },
        "quota-source-e": { h2: { usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 20, resetsAt: "2026-12-07T12:00:00.000Z" }] } } },
      },
      calls,
    }),
    { disabled: ["quota-source-e"] },
  );
  assert.deepEqual(accounts.map((a) => a.providerId), ["zai"]);
  assert.ok(calls.every((c) => c.pluginId !== "quota-source-e"), "the disabled plugin is not touched");
});

test("PluginResult.ok: a responsive plugin — true, a silent and a failed one — false", async () => {
  const good = await collectPlugin(
    fakeApi({
      list: { "quota-source-a": { resources: [{ id: "h1", providerId: "zai", label: "z.ai" }] } },
      get: { "quota-source-a": { h1: { usage: { status: "ok", windows: [] } } } },
    }),
    "quota-source-a",
  );
  assert.equal(good.ok, true);
  const silent = await collectPlugin(fakeApi({ list: { "quota-source-a": new Error("no plugin") } }), "quota-source-a");
  assert.equal(silent.ok, false);
  const failed = await collectPlugin(
    fakeApi({
      list: { "quota-source-a": { resources: [{ id: "h1", providerId: "zai", label: "z.ai" }] } },
      get: { "quota-source-a": { h1: new Error("failure") } },
    }),
    "quota-source-a",
  );
  assert.equal(failed.ok, false, "a failed result is not cached");
  assert.equal(failed.accounts[0].status, "no-data");
  const empty = await collectPlugin(fakeApi({ list: { "quota-source-a": { resources: [] } } }), "quota-source-a");
  assert.equal(empty.ok, false);
});

test("a main account: 5 h 0% with no reset — the indicator stays, the window is 'not started'", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      list: { "quota-source-a": { resources: [{ id: "host-1", providerId: "zai", label: "z.ai Coding Plan (main)" }] } },
      get: {
        "quota-source-a": {
          "host-1": {
            accountKey: "main",
            observedAt: 1_700_000_000_000,
            usage: { status: "ok", planLabel: "Coding Plan", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 0, resetsAt: null }] },
          },
        },
      },
    }),
  );
  const main = accounts.find((a) => a.id === "plugin:quota-source-a:host-1:-");
  assert.ok(main, "the main indicator is present");
  assert.equal(main.status, "ok");
  assert.equal(main.windows.length, 1);
  assert.equal(main.windows[0].usedPercent, 0);
  assert.equal(main.windows[0].resetsAt, null);
});

test("providerId with a source prefix: 'gateway:claude-code' → 'claude-code'", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      discovered: ["gateway-quotas"],
      list: { "gateway-quotas": { resources: [{ id: "v1", providerId: "gateway:claude-code", label: "Claude Code", accountKey: "sha256:9f2c41ab77e0" }] } },
      get: {
        "gateway-quotas": {
          v1: {
            observedAt: 9_000,
            usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 40, resetsAt: "2026-12-07T12:00:00.000Z" }] },
          },
        },
      },
    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].providerId, "gateway:claude-code", "the source id is kept as is");
  assert.equal(accounts[0].providerLabel, "Claude Code", "the label comes from the resource; the glyph drops the prefix");
  assert.equal(accounts[0].accountKey, "sha256:9f2c41ab77e0");
});

test("one accountKey from different sources and providerIds — the freshest observedAt wins", async () => {
  const key = "sha256:9f2c41ab77e0";
  const accounts = await collectAccounts(
    fakeApi({
      usage: {
        "claude-code": {
          status: "ok",
          accountKey: key,
          observedAt: 1_000,
          windows: [{ kind: "five-hour", label: "Current session", usedPercent: 30, resetsAt: "2026-12-07T12:00:00.000Z" }],
        },
      },
      discovered: ["gateway-quotas"],
      list: { "gateway-quotas": { resources: [{ id: "v1", providerId: "gateway:claude-code", label: "Claude Code", accountKey: key }] } },
      get: {
        "gateway-quotas": {
          v1: {
            observedAt: 5_000,
            usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 55, resetsAt: "2026-12-07T12:00:00.000Z" }] },
          },
        },
      },
    }),
  );
  assert.equal(accounts.length, 1, "one account — one indicator");
  assert.equal(accounts[0].providerId, "gateway:claude-code");
  assert.equal(accounts[0].windows[0].usedPercent, 55, "the freshest observedAt wins");
});

test("a key fingerprint is not shown as the account name", async () => {
  const accounts = await collectAccounts(
    fakeApi({
      discovered: ["gateway-quotas"],
      list: { "gateway-quotas": { resources: [{ id: "v1", providerId: "gateway:my-proxy", accountKey: "sha256:8be9f4b988ac" }] } },
      get: {
        "gateway-quotas": {
          v1: { usage: { status: "ok", windows: [{ kind: "five-hour", id: "5h", label: "5h", usedPercent: 10, resetsAt: "2026-12-07T12:00:00.000Z" }] } },
        },
      },
    }),
  );
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].accountLabel, null, "there is no label — the provider is shown");
  assert.equal(accounts[0].accountKey, "sha256:8be9f4b988ac", "the dedupe key is kept");
});
