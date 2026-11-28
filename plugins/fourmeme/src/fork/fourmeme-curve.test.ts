import { bscContract, bscToken, type Fork, withFork } from "@binference/chain-evm/fork";
import {
  type AccountRef,
  accountRefSchema,
  type AssetRef,
  assetRefSchema,
  type LaunchpadVenue,
  type QuoteRequest,
  type TxDraft,
  type VenueQuote,
} from "@binference/plugin-sdk";
import { decodeEvmDraft } from "@binference/plugin-sdk/evm";
import { hostBuildRequest } from "@binference/plugin-sdk/testing";
import {
  type Address,
  erc20Abi,
  getAddress,
  parseAbi,
  parseAbiItem,
  parseEther,
  type TransactionReceipt,
  zeroAddress,
} from "viem";
import { describe, expect, it } from "vitest";
import { createFourmemeVenue } from "../fourmeme-venue.js";

const manager = bscContract("fourmeme", "token-manager-2");
const helper = bscContract("fourmeme", "token-manager-helper-3");
// The fork's trades allow 1% below the quote, as an agent's slippage would.
const keepBps = 9_900n;
const quoteLifetimeMs = 60_000;
// Tokens bought on TokenManager2 in the last 600 blocks before the fork, about four minutes.
const scannedBlocks = 600n;
// The newest tokens bought, whose standing the test reads to pick one.
const candidates = 24;
// Curve tokens seen on their curves on 2026-11-28, read after the newest ones: nearly every new
// launch is a TaxToken9, so a scan can hold no plain token. The plain one had sold nothing yet.
const seenOnCurves: readonly Address[] = [
  "0x8D688dEB5Ae8d730efa14ceB10e8aE96629c4444",
  "0x3db152DB226D941E5Bd1d3D253fd5ea0fB38fffF",
];
// A buy of 0.05 BNB moves no curve that still sells 30% of its offers onto its last tokens.
const leastOffersBps = 3_000n;
const purchased = parseAbiItem(
  "event TokenPurchase(address token, address account, uint256 price, uint256 amount, uint256 cost, uint256 fee, uint256 offers, uint256 funds)",
);
// four.meme's own views of a token, read here apart from the venue's code.
const standingAbi = parseAbi([
  "function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)",
  "struct TokenInfo { address base; address quote; uint256 template; uint256 totalSupply; uint256 maxOffers; uint256 maxRaising; uint256 launchTime; uint256 offers; uint256 funds; uint256 lastPrice; uint256 K; uint256 T; uint256 status; }",
  "function _tokenInfos(address token) view returns (TokenInfo info)",
  "function _tokenInfoEx1s(address token) view returns (uint256 launchFee, uint256 pcFee, uint256 feeSetting, uint256 blockNumber, uint256 extraFee)",
  "function feeRateBuy() view returns (uint256)",
]);

interface Trading {
  readonly fork: Fork;
  readonly signal: AbortSignal;
  readonly venue: LaunchpadVenue;
  readonly wallet: AccountRef;
  readonly contracts: Readonly<Record<string, AccountRef>>;
}

function tradingOn(fork: Fork, signal: AbortSignal): Trading {
  const erc20 = (address: Address): AssetRef =>
    assetRefSchema.parse(`${fork.chain.ref}/erc20:${address}`);
  const venue = createFourmemeVenue({
    chains: [
      {
        chain: fork.chain.ref,
        nativeAsset: fork.chain.nativeAsset,
        quoteTokens: [erc20(bscToken("USDT")), erc20(bscToken("USD1"))],
        rpc: fork.rpc,
      },
    ],
  });
  const account = (address: Address) => accountRefSchema.parse(`${fork.chain.ref}:${address}`);
  const contracts = {
    "token-manager-2": account(manager),
    "token-manager-helper-3": account(helper),
  };
  return { fork, signal, venue, wallet: account(fork.account), contracts };
}

/** A token on TokenManager2's curve against BNB, and its curve tax per side in percent. */
interface CurveToken {
  readonly address: Address;
  readonly taxPercent: bigint;
}

// The template's creator type, as four.meme's tax guide decodes it.
const creatorTypeOf = (template: bigint): bigint => (template >> 10n) & 0x3fn;

async function standingOf(fork: Fork, token: Address) {
  const [info, terms, extra] = await Promise.all([
    fork.client.readContract({
      address: helper,
      abi: standingAbi,
      functionName: "getTokenInfo",
      args: [token],
    }),
    fork.client.readContract({
      address: manager,
      abi: standingAbi,
      functionName: "_tokenInfos",
      args: [token],
    }),
    fork.client.readContract({
      address: manager,
      abi: standingAbi,
      functionName: "_tokenInfoEx1s",
      args: [token],
    }),
  ]);
  const [version, tokenManager, quote, , , , , offers, maxOffers, , , liquidityAdded] = info;
  const isOnCurve =
    version === 2n &&
    tokenManager === manager &&
    quote === zeroAddress &&
    !liquidityAdded &&
    terms.status === 0n &&
    (terms.template & 0x1_0000n) === 0n &&
    extra[2] === 0n &&
    offers * 10_000n > maxOffers * leastOffersBps;
  return { isOnCurve, creatorType: creatorTypeOf(terms.template) };
}

// The newest token bought on TokenManager2 against BNB, still well on its curve with no
// anti-sniper fee, of the creator type asked: 0 for a plain token, 9 for a TaxToken9.
async function curveToken(fork: Fork, creatorType: bigint): Promise<CurveToken> {
  const logs = await fork.scanLogs({
    address: manager,
    event: purchased,
    fromBlock: fork.block - scannedBlocks + 1n,
    toBlock: fork.block,
  });
  const newest = [...new Set(logs.map((log) => getAddress(log.args.token)).toReversed())];
  const addresses = [...new Set([...newest.slice(0, candidates), ...seenOnCurves])];
  const standings = await Promise.all(addresses.map(async (address) => standingOf(fork, address)));
  const index = standings.findIndex(
    (standing) => standing.isOnCurve && standing.creatorType === creatorType,
  );
  const address = addresses[index];
  if (address === undefined) {
    throw new Error(
      `No token of creator type ${String(creatorType)} was bought in the scanned blocks.`,
    );
  }
  const taxPercent =
    creatorType === 0n
      ? 0n
      : await fork.client.readContract({ address, abi: standingAbi, functionName: "feeRateBuy" });
  return { address, taxPercent };
}

function callOf(draft: TxDraft) {
  const call = decodeEvmDraft(draft);
  if (!call.ok) {
    throw new Error("A draft is no EVM call.");
  }
  return call.value;
}

function lastOf(drafts: readonly TxDraft[]): TxDraft {
  const last = drafts.at(-1);
  if (last === undefined) {
    throw new Error("The venue built nothing.");
  }
  return last;
}

// One draft after another: a sale's approval lands before its trade call.
async function sendAll(
  fork: Fork,
  drafts: readonly TxDraft[],
): Promise<readonly TransactionReceipt[]> {
  return drafts.reduce<Promise<readonly TransactionReceipt[]>>(async (sending, draft) => {
    const sent = await sending;
    const { from, to, value, data } = callOf(draft);
    return [...sent, await fork.send({ from, to, value, data })];
  }, Promise.resolve([]));
}

const gasPaid = (receipts: readonly TransactionReceipt[]): bigint =>
  receipts.reduce((total, receipt) => total + receipt.gasUsed * receipt.effectiveGasPrice, 0n);

async function balanceOf(fork: Fork, asset: Address): Promise<bigint> {
  return asset === zeroAddress
    ? fork.client.getBalance({ address: fork.account })
    : fork.client.readContract({
        address: asset,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [fork.account],
      });
}

interface Trade {
  readonly amountIn: bigint;
  readonly input: Address;
  readonly output: Address;
}

/** What a trade on the fork did: its quote, what the wallet spent and received, its steps. */
interface Traded {
  readonly quote: VenueQuote;
  readonly spent: bigint;
  readonly received: bigint;
  readonly minOut: bigint;
  readonly steps: readonly TransactionReceipt[];
}

// Quotes, builds and sends one trade through the venue, as the venue host would ask for it, and
// measures both sides of the wallet's balance, the network fee aside.
async function trade(trading: Trading, asked: Trade): Promise<Traded> {
  const { fork, venue, wallet, contracts, signal } = trading;
  const asset = (address: Address): AssetRef =>
    address === zeroAddress
      ? fork.chain.nativeAsset
      : assetRefSchema.parse(`${fork.chain.ref}/erc20:${address}`);
  const request: QuoteRequest = {
    wallet,
    amountIn: { asset: asset(asked.input), base: asked.amountIn },
    assetOut: asset(asked.output),
    contracts,
  };
  const quote = await venue.quote(request, { signal });
  if (!quote.ok) {
    throw new Error("four.meme gave no quote.");
  }
  const terms = hostBuildRequest(request, quote.value, {
    deadlineMs: Date.now() + quoteLifetimeMs,
    keepBps,
  });
  const drafts = await venue.build(terms, { signal });
  expect(venue.decode(lastOf(drafts))).toMatchObject({ ok: true, value: { recipient: wallet } });
  const before = await Promise.all([balanceOf(fork, asked.input), balanceOf(fork, asked.output)]);
  const steps = await sendAll(fork, drafts);
  const after = await Promise.all([balanceOf(fork, asked.input), balanceOf(fork, asked.output)]);
  const gas = gasPaid(steps);
  const spent = before[0] - after[0] - (asked.input === zeroAddress ? gas : 0n);
  const received = after[1] - before[1] + (asked.output === zeroAddress ? gas : 0n);
  return { quote: quote.value, spent, received, minOut: terms.minOut.base, steps };
}

function report(fork: Fork, token: Address, traded: readonly Traded[]): string {
  const legs = traded.map(
    ({ quote, spent, received }) =>
      `spent ${String(spent)}, quoted ${String(quote.expectedOut.base)} at ${String(quote.priceImpactBps)} bp impact, tax ${String(quote.taxBps ?? 0)} bp, received ${String(received)}`,
  );
  return `block ${String(fork.block)}, token ${token}: ${legs.join("; ")}`;
}

describe("fourmeme on a BSC fork", () => {
  it("buys a plain curve token for BNB within its rounding refund and sells it back, leaving the unaligned rest", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const trading = tradingOn(fork, signal);
      const token = await curveToken(fork, 0n);
      const funds = parseEther("0.05");
      const buy = await trade(trading, {
        amountIn: funds,
        input: zeroAddress,
        output: token.address,
      });
      expect(buy.steps.map((step) => step.status)).toStrictEqual(["success"]);
      // TokenManager2 pays back what aligning the tokens to whole gwei rounds off the funds.
      expect(buy.spent).toBeLessThanOrEqual(funds);
      expect((funds - buy.spent) * 10_000n).toBeLessThanOrEqual(funds);
      expect(buy.received).toBe(buy.quote.expectedOut.base);

      // A sale of all but 1 base unit sells the whole-gwei part and leaves the rest held.
      const sale = await trade(trading, {
        amountIn: buy.received - 1n,
        input: token.address,
        output: zeroAddress,
      });
      expect(sale.steps.map((step) => step.status)).toStrictEqual(["success", "success"]);
      expect(sale.received).toBe(sale.quote.expectedOut.base);
      expect(sale.received).toBeGreaterThanOrEqual(sale.minOut);
      expect(await balanceOf(fork, token.address)).toBe(1_000_000_000n);
      await annotate(report(fork, token.address, [buy, sale]));
    }));

  it("buys and sells a TaxToken9 on its curve at quotes that take its curve tax as the contract does", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const trading = tradingOn(fork, signal);
      const token = await curveToken(fork, 9n);
      const funds = parseEther("0.05");
      const buy = await trade(trading, {
        amountIn: funds,
        input: zeroAddress,
        output: token.address,
      });
      expect(buy.steps.map((step) => step.status)).toStrictEqual(["success"]);
      expect(buy.quote.taxBps).toBe(Number(token.taxPercent * 100n));
      expect((funds - buy.spent) * 10_000n).toBeLessThanOrEqual(funds);
      // The quote's tokens are what the taxed funds buy, at most one gwei of tokens below them.
      expect(buy.received).toBeGreaterThanOrEqual(buy.quote.expectedOut.base);
      expect(buy.received - buy.quote.expectedOut.base).toBeLessThanOrEqual(1_000_000_000n);

      const sale = await trade(trading, {
        amountIn: buy.received,
        input: token.address,
        output: zeroAddress,
      });
      expect(sale.steps.map((step) => step.status)).toStrictEqual(["success", "success"]);
      expect(sale.received).toBe(sale.quote.expectedOut.base);
      expect(sale.received).toBeGreaterThanOrEqual(sale.minOut);
      expect(await balanceOf(fork, token.address)).toBe(0n);
      await annotate(report(fork, token.address, [buy, sale]));
    }));

  it("answers a migrated token as off its curve and quotes it no route", async ({ signal }) =>
    withFork(signal, async (fork) => {
      const trading = tradingOn(fork, signal);
      // Migrated to its PancakeSwap pool, as Helper3 answered on 2026-11-28.
      const token = assetRefSchema.parse(
        `${fork.chain.ref}/erc20:0x924fa68a0FC644485b8df8AbfA0A41C2e7744444`,
      );
      expect(
        await trading.venue.curve({ token, contracts: trading.contracts }, { signal }),
      ).toStrictEqual({
        onCurve: false,
      });
      const request = {
        wallet: trading.wallet,
        amountIn: { asset: fork.chain.nativeAsset, base: parseEther("0.05") },
        assetOut: token,
        contracts: trading.contracts,
      };
      expect(await trading.venue.quote(request, { signal })).toStrictEqual({
        ok: false,
        error: "no_route",
      });
    }));
});
