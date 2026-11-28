import {
  accountRefSchema,
  assetRefSchema,
  chainRefSchema,
  type LaunchLog,
} from "@binference/plugin-sdk";
import {
  encodeAbiParameters,
  encodeFunctionResult,
  getAddress,
  parseAbi,
  toEventSelector,
} from "viem";
import { describe, expect, it } from "vitest";
import { answerOf } from "../testing/constructed-answers.js";
import {
  bnb,
  bscChain,
  fourmemeContracts,
  scriptedManager,
  usdt,
  venueOver,
} from "../testing/manager-fixtures.js";
import { launchLogs, recordedLaunch } from "../testing/recorded-launches.js";

const venue = venueOver(scriptedManager());
const read = (logs: readonly LaunchLog[]) =>
  venue.readLaunches?.({ chain: bscChain, contracts: fourmemeContracts, logs });
const manager = fourmemeContracts["token-manager-2"];
const launched = assetRefSchema.parse(`${bscChain}/erc20:${recordedLaunch.token}`);
const creator = accountRefSchema.parse(`${bscChain}:${getAddress(recordedLaunch.creator)}`);

// TokenManager2's curve events in the trade guide's shapes, written for a token's later
// transaction: no curve sold out or migrated in the recorded launch.
const curveEvents = parseAbi([
  "event TradeStop(address token)",
  "event LiquidityAdded(address base, uint256 offers, address quote, uint256 funds)",
]);

// A tax token's rate answer, in percent.
const rate = (percent: bigint) =>
  encodeFunctionResult({
    abi: parseAbi(["function feeRateBuy() view returns (uint256)"]),
    functionName: "feeRateBuy",
    result: percent,
  });

function curveLog(event: 0 | 1, index: number): LaunchLog {
  const shape = curveEvents[event];
  const data =
    event === 0
      ? encodeAbiParameters([{ type: "address" }], [recordedLaunch.token])
      : encodeAbiParameters(
          [{ type: "address" }, { type: "uint256" }, { type: "address" }, { type: "uint256" }],
          [recordedLaunch.token, 1n, "0x0000000000000000000000000000000000000000", 1n],
        );
  return { emitter: manager ?? creator, topics: [toEventSelector(shape)], data, index };
}

describe("the launch reading of TokenManager2's events", () => {
  it("reads a launch from TokenManager2's TokenCreate, its first buyer an insider, completed by reads", () => {
    const found = read(launchLogs);
    expect(found?.changes).toStrictEqual([]);
    expect(found?.launches).toHaveLength(1);
    expect(found?.launches[0]).toMatchObject({
      token: launched,
      creator,
      quoteAsset: bnb,
      quoteUnread: true,
      name: "Nutflix",
      symbol: "NUTFLIX",
      decimals: 18,
      graduated: false,
      insiders: [creator],
      index: 169,
    });
    expect(found?.launches[0]?.complete?.calls).toHaveLength(5);
  });

  it("completes a launch with its quote asset, progress, tax and known snipe tax", () => {
    const complete = read(launchLogs)?.launches[0]?.complete;
    // The USDT curve token's recorded info and terms: a plain token, its anti-sniper fee set.
    const usdtFacts = complete?.facts([
      answerOf("getTokenInfo usdt"),
      answerOf("_tokenInfos usdt"),
      answerOf("_tokenInfoEx1s usdt"),
      undefined,
      undefined,
    ]);
    expect(usdtFacts).toStrictEqual({
      quoteAsset: usdt,
      graduated: false,
      curveProgressBps: 8_815,
      taxBps: 0,
    });
    // The TaxToken9's: 1% on each side, no anti-sniper fee.
    const taxedFacts = complete?.facts([
      answerOf("getTokenInfo taxed"),
      answerOf("_tokenInfos taxed"),
      answerOf("_tokenInfoEx1s taxed"),
      rate(1n),
      rate(3n),
    ]);
    expect(taxedFacts).toMatchObject({ quoteAsset: bnb, taxBps: 300, snipeTaxBps: 0 });
    expect(complete?.facts([undefined, "0x12", undefined, undefined, undefined])).toStrictEqual({});
  });

  it("reads a later TradeStop as a sold-out curve and LiquidityAdded as a graduation (constructed)", () => {
    expect(read([curveLog(0, 4), curveLog(1, 5)])).toStrictEqual({
      launches: [],
      changes: [
        { token: launched, curveProgressBps: 10_000, index: 4 },
        { token: launched, graduated: true, index: 5 },
      ],
    });
  });

  it("reads nothing on a chain it does not trade on", () => {
    const elsewhere = venue.readLaunches?.({
      chain: chainRefSchema.parse("eip155:1"),
      contracts: fourmemeContracts,
      logs: launchLogs,
    });
    expect(elsewhere).toStrictEqual({ launches: [], changes: [] });
  });
});
