import { boughtLaunch, registryContracts as brewRegistry } from "@binference/brew/testing";
import { assetRefSchema, chainRefSchema, type Venue } from "@binference/chain";
import {
  BinferenceError,
  bpsSchema,
  createSecret,
  type Http,
  type JsonValue,
} from "@binference/core";
import {
  createManualClock,
  createMemoryLogger,
  createScriptedHttp,
  createSeededRandom,
} from "@binference/core/testing";
import { createLaunchHost, createVenueHost, type LaunchHost } from "@binference/engine";
import { messages } from "@binference/i18n";
import {
  answer,
  bnb,
  buyRoutesUrl,
  hookedRoute,
  recordedWallet,
  scriptedApi,
  usdt,
} from "@binference/kyberswap/testing";
import { describe, expect, it } from "vitest";
import type { VenuesConfig } from "../config/schema/chains-venues.schema.js";
import type { SecretReader } from "../config/secrets/secret-reader.js";
import { composeChainReads } from "./chain-reads.js";
import { selfHostedChains, selfHostedFeeds, selfHostedPoolHooks } from "./open-engine-parts.js";
import { readVenues } from "./read-venues.js";

const bsc = chainRefSchema.parse("eip155:56");
const random = createSeededRandom(271);

// Secrets by environment variable name; a name with no value is unavailable.
const secrets: SecretReader = {
  async read(path, source) {
    const name = "fromEnv" in source ? source.fromEnv : "";
    if (!name.startsWith("OKX_")) {
      throw new BinferenceError({ code: "config.secret_unavailable", message: `No ${path}.` });
    }
    return Promise.resolve(createSecret(`${name.toLowerCase()}-value`));
  },
};

function venuesWith(okx?: string): VenuesConfig {
  return {
    kyberClientId: "binference",
    keys:
      okx === undefined
        ? {}
        : {
            okx: {
              apiKey: { fromEnv: `${okx}_KEY` },
              secret: { fromEnv: `${okx}_SECRET` },
              passphrase: { fromEnv: `${okx}_PASSPHRASE` },
            },
          },
  };
}

// The launch host over the self-hosted venues, which reads nothing before a launch quotes.
async function launchHost() {
  const { venues } = await read(venuesWith());
  return createLaunchHost({
    venues,
    chains: selfHostedChains(),
    clock: createManualClock(),
    callTimeoutMs: 5_000,
  });
}

// The launch wallet calls a Flap launch with these settings makes, as the launch host names them.
function flapCallsOf(
  host: LaunchHost,
  given: Readonly<Record<string, string | number | boolean>>,
): readonly JsonValue[] {
  const settings = host.settingsOf("flap", bsc, given);
  if (!settings.ok) {
    throw new Error(`Flap refused the settings: ${settings.error}.`);
  }
  return host.launchWalletCalls("flap", settings.value);
}

async function read(venues: VenuesConfig) {
  const logger = createMemoryLogger({ subsystem: "engine" });
  const http = createScriptedHttp([]);
  const clock = createManualClock();
  const chains = { enabled: [bsc], rpc: {}, relays: {}, maxFeePerGasGwei: { [bsc]: "1" } };
  const venuesRead = await readVenues({
    random,
    venues,
    chains,
    registry: selfHostedChains(),
    poolHooks: selfHostedPoolHooks(),
    feeds: selfHostedFeeds(),
    reads: composeChainReads({ chains: selfHostedChains(), config: chains, http, clock }),
    secrets,
    http,
    clock,
    logger,
    signal: new AbortController().signal,
  });
  return {
    ids: venuesRead.venues.map((venue) => venue.id),
    venues: venuesRead.venues,
    logger,
    http,
  };
}

// The name of the setting each --set example of the terminal's launch messages gives.
function setExamples(): readonly (string | undefined)[] {
  return (["en", "zh"] as const).flatMap((locale) =>
    ["cli.option.launchSet", "cli.launch.badSet"].map(
      (key) => /(\w+)=\d+/u.exec(messages[locale][key] ?? "")?.[1],
    ),
  );
}

// Every setting the venues' launchpads take, by name.
function launchSettingNames(venues: readonly Venue[]): readonly string[] {
  return venues.flatMap(
    (venue) => venue.launcher?.launchOptions.map((option) => option.name) ?? [],
  );
}

describe("the self-hosted venues", () => {
  it("take the setting the terminal's --set examples name, in both languages", async () => {
    const { venues } = await read(venuesWith());

    expect(setExamples()).toStrictEqual(["buyTaxBps", "buyTaxBps", "buyTaxBps", "buyTaxBps"]);
    expect(launchSettingNames(venues)).toContain("buyTaxBps");
  });

  it("read Flap's curves on each chain through that chain's one RPC failover", async () => {
    const http = createScriptedHttp([]);
    const clock = createManualClock();
    const chains = { enabled: [bsc], rpc: {}, relays: {}, maxFeePerGasGwei: { [bsc]: "1" } };
    const reads = composeChainReads({ chains: selfHostedChains(), config: chains, http, clock });
    const { venues } = await readVenues({
      random,
      venues: venuesWith(),
      chains,
      registry: selfHostedChains(),
      poolHooks: selfHostedPoolHooks(),
      feeds: selfHostedFeeds(),
      reads,
      secrets,
      http,
      clock,
      logger: createMemoryLogger({ subsystem: "engine" }),
      signal: new AbortController().signal,
    });
    const flap = venues.find((venue) => venue.id === "flap");
    expect(flap?.curve).toBeTypeOf("function");
    expect(flap?.contracts).toMatchObject([{ chain: bsc, names: ["portal"], noDeadline: true }]);
    // It launches tax tokens on BSC, whose registry lists Flap's Tax Token V3 implementation.
    expect(flap?.launcher?.noFirstBuyMin).toBe(true);
    // Genius.fun launches on BSC, whose registry lists its m4.2 router: nothing uploaded, the first
    // buy bound to its minimum.
    const launcher = venues.find((venue) => venue.id === "geniusfun")?.launcher;
    expect(launcher).toMatchObject({
      launchOptions: [{ name: "creatorFeeRecipient" }, { name: "pictureLink" }],
    });
    expect(launcher).not.toHaveProperty("pin");
    expect(launcher).not.toHaveProperty("noFirstBuyMin");
  });

  it("read Brew's launches on BSC, against BNB for a WBNB pool, and launch tokens there", async () => {
    const http = createScriptedHttp([]);
    const clock = createManualClock();
    const chains = { enabled: [bsc], rpc: {}, relays: {}, maxFeePerGasGwei: { [bsc]: "1" } };
    const { venues } = await readVenues({
      random,
      venues: venuesWith(),
      chains,
      registry: selfHostedChains(),
      poolHooks: selfHostedPoolHooks(),
      feeds: selfHostedFeeds(),
      reads: composeChainReads({ chains: selfHostedChains(), config: chains, http, clock }),
      secrets,
      http,
      clock,
      logger: createMemoryLogger({ subsystem: "engine" }),
      signal: new AbortController().signal,
    });
    const brew = venues.find((venue) => venue.id === "brew");
    expect(brew?.contracts).toMatchObject([
      {
        chain: bsc,
        names: ["factory", "distributor-factory"],
        onlyWalletSpenders: { launch: ["factory"] },
      },
    ]);
    expect(brew?.launcher?.cardWarnings).toStrictEqual(["notForUsCitizens"]);
    const found = brew?.readLaunches?.({
      chain: bsc,
      contracts: brewRegistry,
      logs: boughtLaunch.logs,
    });
    expect(found?.launches.map(({ token, quoteAsset }) => [token, quoteAsset])).toStrictEqual([
      [boughtLaunch.token, bnb],
    ]);
    const relay = venues.find((venue) => venue.id === "relay");
    expect(relay?.contracts).toMatchObject([
      { chain: bsc, names: ["depository"], onlyWalletSpenders: { bridge: ["depository"] } },
    ]);
  });

  it("quote through KyberSwap and the flap, fourmeme and geniusfun launchpads, with brew and relay, when config names no OKX key", async () => {
    const { ids, logger } = await read(venuesWith());
    expect(ids).toStrictEqual(["kyberswap", "flap", "fourmeme", "geniusfun", "brew", "relay"]);
    expect(logger.records()).toStrictEqual([]);
  });

  it("add OKX when config names the owner's OKX key", async () => {
    await expect(read(venuesWith("OKX"))).resolves.toMatchObject({
      ids: ["kyberswap", "flap", "fourmeme", "geniusfun", "brew", "relay", "okx"],
    });
  });

  it("leave OKX out, and say so, when its key cannot be read", async () => {
    const { ids, logger } = await read(venuesWith("MISSING"));
    expect(ids).toStrictEqual(["kyberswap", "flap", "fourmeme", "geniusfun", "brew", "relay"]);
    expect(logger.records().map((record) => record.event)).toStrictEqual(["engine.venue_skipped"]);
  });

  it("route KyberSwap through the registry's launchpad pool hooks, and name the fee they keep", async () => {
    const geniusHook = "0x8e6f8ebbd62b60085b703c40b460dae802edc51b";
    const hooked = hookedRoute.replaceAll("0x44428c6ce391915d51f963c0dd395cd0f95fdfd2", geniusHook);
    const http = scriptedApi({ [buyRoutesUrl]: answer(hooked) });
    const clock = createManualClock();
    const chains = { enabled: [bsc], rpc: {}, relays: {}, maxFeePerGasGwei: { [bsc]: "1" } };
    const { venues } = await readVenues({
      random,
      venues: venuesWith(),
      chains,
      registry: selfHostedChains(),
      poolHooks: selfHostedPoolHooks(),
      feeds: selfHostedFeeds(),
      reads: composeChainReads({ chains: selfHostedChains(), config: chains, http, clock }),
      secrets,
      http,
      clock,
      logger: createMemoryLogger({ subsystem: "engine" }),
      signal: new AbortController().signal,
    });
    const host = createVenueHost({
      venues,
      chains: selfHostedChains(),
      clock,
      callTimeoutMs: 5_000,
    });
    const trade = {
      venue: "kyberswap",
      wallet: recordedWallet,
      amountIn: { asset: bnb, base: 10n ** 17n },
      assetOut: usdt,
      maxSlippageBps: bpsSchema.parse(100),
    };
    await expect(
      host.quote(trade, { signal: new AbortController().signal }),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        quote: {
          hookFees: [
            {
              maker: "Genius.fun",
              feeBps: 200,
              hooks: ["eip155:56:0x8E6f8eBbD62B60085B703C40B460daE802eDC51b"],
            },
          ],
        },
      },
    });
  });

  it("refuse a pool hook the registry does not list", async () => {
    const http = createScriptedHttp([]);
    const clock = createManualClock();
    const chains = { enabled: [bsc], rpc: {}, relays: {}, maxFeePerGasGwei: { [bsc]: "1" } };
    const reading = readVenues({
      random,
      venues: venuesWith(),
      chains,
      registry: selfHostedChains(),
      feeds: selfHostedFeeds(),
      poolHooks: new Map([
        [bsc, [{ venue: "geniusfun", contract: "hook-m9", feeBps: 200, maker: "Genius.fun" }]],
      ]),
      reads: composeChainReads({ chains: selfHostedChains(), config: chains, http, clock }),
      secrets,
      http,
      clock,
      logger: createMemoryLogger({ subsystem: "engine" }),
      signal: new AbortController().signal,
    });
    await expect(reading).rejects.toMatchObject({ code: "cli.hook_missing" });
  });

  it("sign the next okx request with the key a reload names, and none once it names none", async () => {
    const sent: (string | undefined)[] = [];
    const http: Http = {
      request: async (request) => {
        sent.push(request.headers?.["OK-ACCESS-KEY"]);
        return Promise.resolve({ status: 503, headers: {}, body: "" });
      },
    };
    const clock = createManualClock();
    const chains = { enabled: [bsc], rpc: {}, relays: {}, maxFeePerGasGwei: { [bsc]: "1" } };
    const held = { venues: venuesWith("OKX") };
    const logger = createMemoryLogger({ subsystem: "engine" });
    const signal = new AbortController().signal;
    const followed = await readVenues({
      random,
      venues: held.venues,
      current: () => held.venues,
      chains,
      registry: selfHostedChains(),
      poolHooks: selfHostedPoolHooks(),
      feeds: selfHostedFeeds(),
      reads: composeChainReads({ chains: selfHostedChains(), config: chains, http, clock }),
      secrets,
      http,
      clock,
      logger,
      signal,
    });
    const host = createVenueHost({
      venues: followed.venues,
      chains: selfHostedChains(),
      clock,
      callTimeoutMs: 5_000,
    });
    const trade = {
      venue: "okx",
      wallet: recordedWallet,
      amountIn: { asset: bnb, base: 10n ** 17n },
      assetOut: usdt,
      maxSlippageBps: bpsSchema.parse(100),
    };
    const quoteOnce = async (venues: VenuesConfig) => {
      held.venues = venues;
      await followed.followReload(["venues.keys.okx.apiKey"], signal);
      return host.quote(trade, { signal });
    };
    await quoteOnce(venuesWith("OKX_TWO"));
    const down = { ok: false, error: "venue_down" };
    await expect(quoteOnce(venuesWith())).resolves.toStrictEqual(down);
    await expect(quoteOnce(venuesWith("MISSING"))).resolves.toStrictEqual(down);
    expect(new Set(sent)).toStrictEqual(new Set(["okx_two_key-value"]));
    expect(logger.records().map((record) => record.event)).toStrictEqual(["engine.venue_skipped"]);
  });
});

describe("the self-hosted launch host's Flap launches", () => {
  it("launch only against pairs Flap's curves trade, so a launch's tokens sell on them", async () => {
    const { venues, http } = await read(venuesWith());
    const host = createVenueHost({
      venues,
      chains: selfHostedChains(),
      clock: createManualClock(),
      callTimeoutMs: 5_000,
    });
    const token = assetRefSchema.parse(`${bsc}/erc20:0x01D47b3fDF1E9CaA63c69c6F0B08449a89417777`);
    const stables = {
      USDC: "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d",
      FDUSD: "0xc5f0f7b66764F6ec8C8Dff7BA683102295E16409",
    };
    const saleInto = async (symbol: keyof typeof stables) =>
      host.quote(
        {
          venue: "flap",
          wallet: recordedWallet,
          amountIn: { asset: token, base: 10n ** 18n },
          assetOut: assetRefSchema.parse(`${bsc}/erc20:${stables[symbol]}`),
          maxSlippageBps: bpsSchema.parse(100),
        },
        { signal: new AbortController().signal },
      );
    // A sale into a pair the curves trade reads the Portal; FDUSD, which they do not, reads nothing.
    await expect(saleInto("FDUSD")).resolves.toStrictEqual({ ok: false, error: "no_route" });
    expect(http.requests()).toHaveLength(0);
    await expect(saleInto("USDC")).resolves.toStrictEqual({ ok: false, error: "venue_down" });
    expect(http.requests().length).toBeGreaterThan(0);
  });

  // Decision 0271's request shape, which drafts and clients send today.
  const taxed = {
    buyTaxBps: 300,
    sellTaxBps: 500,
    taxRecipient: "0x00000000000000000000000000000000000000aa",
    taxDays: 365,
  };

  it("take decision 0271's request shape, a share sent as 0 the same as one left out", async () => {
    const host = await launchHost();
    const sent = host.settingsOf("flap", bsc, { ...taxed, burnShareBps: 0, liquidityShareBps: 0 });
    expect(sent.ok).toBe(true);
    expect(sent).toStrictEqual(host.settingsOf("flap", bsc, taxed));
  });

  it("ask a launch wallet's ceiling for newTokenV6 alone on a taxed token", async () => {
    const host = await launchHost();
    const callsOf = (given: Readonly<Record<string, string | number | boolean>>) =>
      flapCallsOf(host, given);
    const plain = { tokenKind: "plain", dividendMinimum: 10_000 };
    expect([callsOf(taxed), callsOf(plain), callsOf({ ...taxed, saltLock: true })]).toMatchObject([
      [{ name: "newTokenV6" }],
      [{ name: "newTokenV7" }],
      [{ name: "lockSalt" }, { name: "newTokenV6" }],
    ]);
  });
});
