import { bscToken, withFork } from "@binference/chain-evm/fork";
import { getAddress, parseEther, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { createFlapVenue } from "../flap-venue.js";
import {
  accountOf,
  addressAnswer,
  erc20Of,
  feesAnswer,
  hold,
  launchOn,
  portal,
  quoteTokensOf,
  read,
  stateOf,
  taxedOptions,
  termsOf,
  wordAnswer,
} from "./fork-launches.js";

// The settings the Portal took in probes on 2026-11-30, each launched and read back on a fork: a
// tax burned whole with no recipient, a commission receiver, dividends in the token itself, a
// token pair with no dividend share, a plain token against USDT, and a USDC pair whose token then
// sells on its curve. A file of their own, as the fork's pin holds a block's state about a minute.
describe("flap launches of every other kind on a BSC fork", () => {
  // First after the pin: the swap for its USDC reads the most state the fork has not read yet.
  it("launches against USDC with a first buy whose token the curve then quotes for sale", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      await hold(fork, "USDC");
      const usdc = erc20Of(fork, bscToken("USDC"));
      const options = { ...taxedOptions, taxRecipient: accountOf(fork, fork.account) };
      const terms = termsOf(fork, options, { pair: usdc, firstBuy: parseEther("1") });
      const landed = await launchOn(fork, terms, 8);
      expect(landed.steps.map((step) => step.status)).toStrictEqual(["success", "success"]);
      const held = await read(fork, landed.token, {
        name: "balanceOf",
        args: [fork.account],
        answer: wordAnswer,
      });
      const venue = createFlapVenue({
        chains: [
          {
            chain: fork.chain.ref,
            nativeAsset: fork.chain.nativeAsset,
            quoteTokens: quoteTokensOf(fork),
            rpc: fork.rpc,
          },
        ],
      });
      const sale = await venue.quote(
        {
          wallet: accountOf(fork, fork.account),
          amountIn: { asset: erc20Of(fork, landed.token), base: held / 2n },
          assetOut: usdc,
          contracts: { portal: accountOf(fork, portal) },
        },
        { signal },
      );
      expect(sale).toMatchObject({ ok: true, value: { expectedOut: { asset: usdc } } });
      await annotate(`block ${String(fork.block)}: ${landed.token} sells for USDC on its curve`);
    }));

  it("burns the whole tax with no recipient, its anti-farmer wait a day short of the tax", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const options = { ...taxedOptions, taxDays: 2, burnShareBps: 10_000, antiFarmerHours: 24 };
      const landed = await launchOn(fork, termsOf(fork, options), 4);
      expect(landed.steps.map((step) => step.status)).toStrictEqual(["success"]);
      const processor = await read(fork, landed.token, {
        name: "taxProcessor",
        answer: addressAnswer,
      });
      expect(await read(fork, processor, { name: "marketAddress", answer: addressAnswer })).toBe(
        zeroAddress,
      );
      const fees = await read(fork, processor, { name: "feeConfig", answer: feesAnswer });
      expect(fees.slice(0, 4)).toStrictEqual([0n, 10_000n, 0n, 0n]);
      await annotate(`block ${String(fork.block)}: burned all of ${landed.token}'s tax`);
    }));

  it("names a commission receiver and pays dividends in the token itself", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const receiver = getAddress("0x00000000000000000000000000000000000000bb");
      const options = {
        ...taxedOptions,
        taxRecipient: accountOf(fork, fork.account),
        dividendShareBps: 5_000,
        dividendMinimum: 10_000,
        dividendToken: "self",
        commissionReceiver: accountOf(fork, receiver),
      };
      const landed = await launchOn(fork, termsOf(fork, options), 5);
      expect(landed.steps.map((step) => step.status)).toStrictEqual(["success"]);
      const dividends = await read(fork, landed.token, {
        name: "dividendContract",
        answer: addressAnswer,
      });
      expect(await read(fork, dividends, { name: "dividendToken", answer: addressAnswer })).toBe(
        landed.token,
      );
      await annotate(`block ${String(fork.block)}: ${landed.token} pays dividends in itself`);
    }));

  it("launches a taxed token and a plain one against USDT with no dividend share", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const usdt = erc20Of(fork, bscToken("USDT"));
      const recipient = { taxRecipient: accountOf(fork, fork.account) };
      const taxed = await launchOn(
        fork,
        termsOf(fork, { ...taxedOptions, ...recipient }, { pair: usdt }),
        6,
      );
      const plainOptions = { ...taxedOptions, tokenKind: "plain", dividendMinimum: 10_000 };
      const { buyTaxBps: _buy, sellTaxBps: _sell, taxDays: _days, ...plain } = plainOptions;
      const plainLanded = await launchOn(fork, termsOf(fork, plain, { pair: usdt }), 7);
      const states = [await stateOf(fork, taxed.token), await stateOf(fork, plainLanded.token)];
      expect(states.map((state) => [state.tokenVersion, state.quoteTokenAddress])).toStrictEqual([
        [6, bscToken("USDT")],
        [7, bscToken("USDT")],
      ]);
      await annotate(
        `block ${String(fork.block)}: ${taxed.token} and ${plainLanded.token} on USDT`,
      );
    }));
});
