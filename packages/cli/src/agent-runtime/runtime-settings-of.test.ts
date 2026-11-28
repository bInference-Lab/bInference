import { BinferenceError, createSecret } from "@binference/core";
import { createMemoryLogger } from "@binference/core/testing";
import { runtimeSettingsSchema } from "@binference/runtime";
import { describe, expect, it } from "vitest";
import { currentConfigVersion } from "../config/migrations/config-migrations.js";
import { configSchema } from "../config/schema/config.schema.js";
import type { SecretReader } from "../config/secrets/secret-reader.js";
import { runtimeSettingsOf } from "./runtime-settings-of.js";

// Secrets by environment variable name; a name with no value is unavailable.
const values: ReadonlyMap<string, string> = new Map([
  ["ROUTER_KEY", "sk-router"],
  ["BRAVE_KEY", "brave-key"],
]);

const secrets: SecretReader = {
  async read(path, source) {
    const value = values.get("fromEnv" in source ? source.fromEnv : "");
    if (value === undefined) {
      throw new BinferenceError({ code: "config.secret_unavailable", message: `No ${path}.` });
    }
    return Promise.resolve(createSecret(value));
  },
};

const input = {
  version: currentConfigVersion,
  telegram: { botToken: { fromEnv: "TEST_BOT_TOKEN" } },
  owner: { locale: "zh", timezone: "Asia/Shanghai" },
  models: {
    providers: {
      router: { kind: "binference", apiKey: { fromEnv: "ROUTER_KEY" } },
      own: {
        kind: "openai",
        baseUrl: "https://models.example.invalid/v1",
        apiKey: { fromEnv: "NONE" },
      },
    },
    main: "router/main",
  },
  search: {
    provider: "brave",
    keys: { brave: { fromEnv: "BRAVE_KEY" } },
    xApiKey: { fromEnv: "NONE" },
  },
  chats: { newMessageMode: "after" },
};
const config = configSchema.parse(input);

describe("runtimeSettingsOf", () => {
  it("reads each key from its source and leaves out, logged, one it cannot read", async () => {
    const logger = createMemoryLogger({ subsystem: "runtime" });
    const settings = await runtimeSettingsOf(config, {
      proxy: { noProxy: ["localhost"] },
      secrets,
      logger,
      signal: new AbortController().signal,
    });
    expect(settings.models.providers).toStrictEqual({
      router: { kind: "binference", apiKey: "sk-router" },
      own: { kind: "openai", baseUrl: "https://models.example.invalid/v1" },
    });
    expect(settings.search).toStrictEqual({ provider: "brave", keys: { brave: "brave-key" } });
    expect([settings.models.main, settings.chats.newMessageMode]).toStrictEqual([
      "router/main",
      "after",
    ]);
    expect(settings.owner).toStrictEqual({ locale: "zh", timezone: "Asia/Shanghai" });
    expect(settings.network).toStrictEqual({ noProxy: ["localhost"] });
    expect(logger.records().map((record) => record.fields)).toStrictEqual([
      { errorCode: "config.secret_unavailable" },
      { errorCode: "config.secret_unavailable" },
    ]);
    expect(runtimeSettingsSchema.safeParse(runtimeSettingsSchema.encode(settings)).success).toBe(
      true,
    );
  });

  it.each([
    [
      "read",
      createSecret("http://owner:pass@proxy.owner.test:3128"),
      { url: "http://owner:pass@proxy.owner.test:3128" },
    ],
    ["unread", "unread" as const, "unread"],
  ])("hands the runtime the proxy the engine %s", async (_case, proxy, sent) => {
    const settings = await runtimeSettingsOf(config, {
      proxy: { proxy, noProxy: ["10.0.0.0/8"] },
      secrets,
      logger: createMemoryLogger({ subsystem: "runtime" }),
      signal: new AbortController().signal,
    });
    expect(settings.network).toStrictEqual({ proxy: sent, noProxy: ["10.0.0.0/8"] });
    const wire = runtimeSettingsSchema.encode(settings);
    expect(runtimeSettingsSchema.parse(wire).network).toStrictEqual(settings.network);
  });

  it("hands the runtime the reasoning effort, low unless the owner set another", async () => {
    const set = configSchema.parse({
      ...input,
      models: { ...input.models, reasoningEffort: "high" },
    });
    const efforts = await Promise.all(
      [configSchema.parse(input), set].map(async (each) => {
        const settings = await runtimeSettingsOf(each, {
          proxy: { noProxy: [] },
          secrets,
          logger: createMemoryLogger({ subsystem: "runtime" }),
          signal: new AbortController().signal,
        });
        const wire = runtimeSettingsSchema.encode(settings);
        return runtimeSettingsSchema.parse(wire).models.reasoningEffort;
      }),
    );
    expect(efforts).toStrictEqual(["low", "high"]);
  });

  it("hands the runtime the models whose malformed calls it repairs", async () => {
    const listed = configSchema.parse({
      ...input,
      models: { ...input.models, repairToolCalls: ["own/qwen"] },
    });
    const settings = await runtimeSettingsOf(listed, {
      proxy: { noProxy: [] },
      secrets,
      logger: createMemoryLogger({ subsystem: "runtime" }),
      signal: new AbortController().signal,
    });
    const wire = runtimeSettingsSchema.encode(settings);
    expect(runtimeSettingsSchema.parse(wire).models.repairToolCalls).toStrictEqual(["own/qwen"]);
  });
});
