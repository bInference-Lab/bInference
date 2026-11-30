import {
  accountRefSchema,
  assetRefSchema,
  type LaunchpadVenue,
  type LaunchReader,
  type PriceReader,
  type TxDraft,
} from "@binference/plugin-sdk";
import {
  curveReaderContract,
  hostBuildRequest,
  launchReaderContract,
  priceReaderContract,
  quoterContract,
  txBuilderContract,
  txDecoderContract,
} from "@binference/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { createFourmemeVenue, fourmemeDeclaration } from "./fourmeme-venue.js";
import { createFunctionJson, tradeFunctionsJson } from "./manager/manager-calls.js";
import { answerOf } from "./testing/constructed-answers.js";
import {
  bnb,
  bscChain,
  fourmemeContracts,
  migratedToken,
  plainToken,
  recordedWallet,
  requestOf,
  scriptedManager,
  usd1,
  usdt,
  usdtToken,
  venueOver,
} from "./testing/manager-fixtures.js";
import { launchLogs, recordedLaunch } from "./testing/recorded-launches.js";

const live = { signal: new AbortController().signal };
const buyRequest = requestOf({ asset: bnb, base: 10n ** 17n }, plainToken);
const quoted = await venueOver(scriptedManager()).quote(buyRequest, live);
if (!quoted.ok) {
  throw new Error("The recorded answers gave no quote.");
}
const buildRequest = hostBuildRequest(buyRequest, quoted.value, { deadlineMs: 1_800_000_060_000 });
const usdtBuy = requestOf({ asset: usdt, base: 10n ** 19n }, usdtToken);
const usdtQuoted = await venueOver(scriptedManager()).quote(usdtBuy, live);
if (!usdtQuoted.ok) {
  throw new Error("The recorded answers gave no USDT quote.");
}
const usdtQuote = usdtQuoted.value;

// A venue that quoted and built the plain token's buy, so its decoder knows the token's pair.
async function builtVenue(): Promise<{ venue: LaunchpadVenue; trade: TxDraft; approval: TxDraft }> {
  const venue = venueOver(scriptedManager());
  await venue.quote(buyRequest, live);
  const [trade] = await venue.build(buildRequest, live);
  const [approval] = await venue.build(
    hostBuildRequest(usdtBuy, usdtQuote, { deadlineMs: 1_800_000_060_000 }),
    live,
  );
  if (trade === undefined || approval === undefined) {
    throw new Error("The builds gave no drafts.");
  }
  return { venue, trade, approval };
}

const built = await builtVenue();

function priceReaderOf(venue: LaunchpadVenue): PriceReader {
  const read = venue.priceRead?.bind(venue);
  if (read === undefined) {
    throw new Error("The venue declares no price read.");
  }
  return { priceRead: read };
}

function launchReaderOf(venue: LaunchpadVenue): LaunchReader {
  const { launchEvents, readLaunches } = venue;
  if (launchEvents === undefined || readLaunches === undefined) {
    throw new Error("The venue reads no launch.");
  }
  return { launchEvents, readLaunches };
}

const launchedToken = assetRefSchema.parse(`${bscChain}/erc20:${recordedLaunch.token}`);
const purchaseOnly = launchLogs.filter((log) =>
  log.topics[0]?.startsWith("0x7db52723a3b2cdd6164364b3b766e65e540d7be48ffa89582956d8eaebe62942"),
);

describe("the fourmeme venue", () => {
  it.each([
    ...quoterContract({
      create: () => ({
        quoter: venueOver(scriptedManager()),
        request: buyRequest,
        unroutable: { ...buyRequest, assetOut: migratedToken },
      }),
    }),
    ...txBuilderContract({
      create: () => ({ builder: venueOver(scriptedManager()), request: buildRequest }),
    }),
    ...txDecoderContract({
      create: () => ({
        decoder: built.venue,
        draft: built.trade,
        effect: {
          recipient: recordedWallet,
          amountIn: buildRequest.amountIn,
          minOut: buildRequest.minOut,
        },
        foreign: built.approval,
      }),
    }),
    ...curveReaderContract({
      create: () => ({
        reader: venueOver(scriptedManager()),
        onCurve: { token: plainToken, contracts: fourmemeContracts },
        offCurve: { token: migratedToken, contracts: fourmemeContracts },
      }),
    }),
    ...priceReaderContract({
      create: () => ({
        reader: priceReaderOf(venueOver(scriptedManager())),
        priced: { token: plainToken, contracts: fourmemeContracts },
        answers: [answerOf("getTokenInfo plain")],
        unpriced: { token: migratedToken, contracts: fourmemeContracts },
      }),
    }),
    ...launchReaderContract({
      create: () => ({
        reader: launchReaderOf(venueOver(scriptedManager())),
        chain: bscChain,
        contracts: fourmemeContracts,
        launch: { logs: launchLogs, token: launchedToken },
        other: purchaseOnly,
        stranger: accountRefSchema.parse(`${bscChain}:0x000000000000000000000000000000000000dEaD`),
      }),
    }),
  ])("follows the contract: $name", async ({ run }) => {
    await expect(run()).resolves.toBeUndefined();
  });

  it("declares TokenManager2's buy, sale and a launch wallet's create call, TokenManager2 as spender, no deadline and a rounding refund", () => {
    expect(venueOver(scriptedManager()).contracts).toStrictEqual([
      {
        chain: bscChain,
        names: ["token-manager-2", "token-manager-helper-3"],
        calls: [
          { contract: "token-manager-2", abi: tradeFunctionsJson.buy, walletInputs: [] },
          {
            contract: "token-manager-2",
            abi: tradeFunctionsJson.sell,
            walletInputs: ["feeRecipient"],
          },
          {
            contract: "token-manager-2",
            abi: createFunctionJson,
            walletInputs: [],
            onlyWallet: "launch",
          },
        ],
        spenders: ["token-manager-2"],
        noDeadline: true,
        refundsRounding: true,
      },
    ]);
  });

  it("declares without reading a chain what the venue it makes declares", () => {
    const { id, contracts } = venueOver(scriptedManager());
    expect(fourmemeDeclaration([bscChain])).toStrictEqual({ id, contracts });
  });

  it.each([
    ["no chain", []],
    ["a chain twice", [bscChain, bscChain]],
  ])("refuses options with %s", (_case, chains) => {
    const rpc = scriptedManager();
    expect(() =>
      createFourmemeVenue({
        chains: chains.map((chain) => ({
          chain,
          nativeAsset: bnb,
          quoteTokens: [usdt, usd1],
          rpc,
        })),
      }),
    ).toThrow(expect.objectContaining({ code: "fourmeme.bad_options" }));
  });
});
