import { bscToken, withFork } from "@binference/chain-evm/fork";
import { getAddress, parseEther, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  accountOf,
  addressAnswer,
  aorp,
  countAnswer,
  feesAnswer,
  launchOn,
  lockedSaltOf,
  portal,
  read,
  saltLockOf,
  stateOf,
  termsOf,
  wordAnswer,
} from "./fork-launches.js";

describe("flap launches on a BSC fork", () => {
  it("launches a plain token with a first buy, its dividends from 20,000 tokens", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const options = {
        tokenKind: "plain",
        dividendMinimum: 20_000,
        saltLock: false,
        agentGate: false,
      };
      const landed = await launchOn(
        fork,
        termsOf(fork, options, { firstBuy: parseEther("0.01") }),
        1,
      );
      expect(landed.steps.map((step) => step.status)).toStrictEqual(["success"]);
      expect(landed.token.endsWith("8888")).toBe(true);
      const state = await stateOf(fork, landed.token);
      expect(state.tokenVersion).toBe(7);
      expect(state.quoteTokenAddress).toBe(zeroAddress);
      const dividends = await read(fork, landed.token, {
        name: "dividendContract",
        answer: addressAnswer,
      });
      expect(await read(fork, dividends, { name: "minimumShareBalance", answer: wordAnswer })).toBe(
        20_000n * 10n ** 18n,
      );
      const held = await read(fork, landed.token, {
        name: "balanceOf",
        args: [fork.account],
        answer: wordAnswer,
      });
      expect(held).toBe(landed.firstBuyOut);
      await annotate(
        `block ${String(fork.block)}: plain token ${landed.token}, first buy ${String(held)}`,
      );
    }));

  it("launches a taxed token with dividend and liquidity shares and an anti-farmer wait", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const recipient = getAddress("0x00000000000000000000000000000000000000aa");
      const options = {
        tokenKind: "taxed",
        buyTaxBps: 300,
        sellTaxBps: 500,
        taxDays: 30,
        taxRecipient: accountOf(fork, recipient),
        burnShareBps: 1_000,
        dividendShareBps: 4_000,
        liquidityShareBps: 2_000,
        dividendMinimum: 10_000,
        dividendToken: "cake",
        antiFarmerHours: 24,
        saltLock: false,
        agentGate: false,
      };
      const landed = await launchOn(
        fork,
        termsOf(fork, options, { firstBuy: parseEther("0.01") }),
        2,
      );
      expect(landed.steps.map((step) => step.status)).toStrictEqual(["success"]);
      const { token } = landed;
      expect(token.endsWith("7777")).toBe(true);
      expect(await read(fork, token, { name: "buyTaxRate", answer: countAnswer })).toBe(300);
      expect(await read(fork, token, { name: "sellTaxRate", answer: countAnswer })).toBe(500);
      expect(await read(fork, token, { name: "antiFarmerDuration", answer: wordAnswer })).toBe(
        86_400n,
      );
      const processor = await read(fork, token, { name: "taxProcessor", answer: addressAnswer });
      expect(await read(fork, processor, { name: "marketAddress", answer: addressAnswer })).toBe(
        recipient,
      );
      const fees = await read(fork, processor, { name: "feeConfig", answer: feesAnswer });
      const dividends = await read(fork, token, {
        name: "dividendContract",
        answer: addressAnswer,
      });
      expect(await read(fork, dividends, { name: "minimumShareBalance", answer: wordAnswer })).toBe(
        10_000n * 10n ** 18n,
      );
      expect(await read(fork, dividends, { name: "dividendToken", answer: addressAnswer })).toBe(
        bscToken("Cake"),
      );
      await annotate(
        `block ${String(fork.block)}: taxed token ${token}, fee config ${fees.join(",")}`,
      );
      // The processor keeps the shares as recipient, burned, liquidity, dividends.
      expect(fees.slice(0, 4)).toStrictEqual([3_000n, 1_000n, 2_000n, 4_000n]);
    }));

  it("locks a launch's salt first, paying the Portal's fee, then gates its curve", async ({
    signal,
    annotate,
  }) =>
    withFork(signal, async (fork) => {
      const options = {
        tokenKind: "taxed",
        buyTaxBps: 100,
        sellTaxBps: 100,
        taxDays: 1,
        taxRecipient: accountOf(fork, fork.account),
        saltLock: true,
        agentGate: true,
      };
      const before = await fork.client.getBalance({ address: fork.account });
      const landed = await launchOn(fork, termsOf(fork, options), 3);
      expect(landed.steps.map((step) => step.status)).toStrictEqual(["success", "success"]);
      const lock = await saltLockOf(fork, lockedSaltOf(landed));
      expect(lock).toStrictEqual({ locker: fork.account, tokenVersion: 6, isUsed: true });
      expect(
        await read(fork, portal, { name: "nftGate", args: [landed.token], answer: addressAnswer }),
      ).toBe(aorp);
      const gas = landed.steps.reduce(
        (sum, step) => sum + step.gasUsed * step.effectiveGasPrice,
        0n,
      );
      const after = await fork.client.getBalance({ address: fork.account });
      expect(before - after - gas).toBe(parseEther("0.01"));
      await annotate(
        `block ${String(fork.block)}: locked ${String(landed.salt)} for ${landed.token}`,
      );
    }));
});
