import { setTimeout as wait } from "node:timers/promises";
import type { Amount, Venue } from "@binference/chain";
import { createEvmTxSimulator, erc20AssetRef } from "@binference/chain-evm";
import { bscContract, bscToken, type Fork, withFork } from "@binference/chain-evm/fork";
import { BinferenceError, type Http, type Id } from "@binference/core";
import { createFourmemeVenue } from "@binference/fourmeme";
import type { CardView, IntentView, LaunchTokenRequest } from "@binference/protocol";
import { type Address, getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { buildSignerBundle } from "../compose/test-signer-bundle.js";
import { createSystemClock } from "../runtime/system-clock.js";
import { startMining } from "./executor-rig.js";
import { onePixelPng } from "./flap-launch-parts.js";
import { fundUsdt, heldOn, usdtOf } from "./fork-holdings.js";
import { type LaunchRig, launchRigOf, rigOwner } from "./launch-wallet-rig.js";

// A four.meme launch with a first buy through the engine's real launch path on a BSC fork
// (decisions 0476 to 0479): four.meme's live API takes the launch wallet's sign-in, the picture
// and the words and signs the create call; the engine simulates it, its first buy paying back what
// the curve rounds off, opens its card, and the launch wallet signs it through the signer process
// and the Privy fake. It lands on the fork, never on BNB Smart Chain itself. It runs only with
// BINFERENCE_FOURMEME_LIVE=1, which no CI job sets: each run makes one launch on four.meme's API
// for a wallet the Privy fake made for it.
const liveTests = process.env["BINFERENCE_FOURMEME_LIVE"] === "1";
const firstBuy = 10n ** 16n;
const firstBuyUsdt = 10n * 10n ** 18n;

// The run reaches four.meme's API alone.
function fourmemeHttp(): Http {
  return {
    async request(request) {
      if (new URL(request.url).origin !== "https://four.meme") {
        throw new BinferenceError({ code: "fork.call_refused", message: "four.meme's API only." });
      }
      const body =
        request.bodyBytes === undefined ? request.body : Uint8Array.from(request.bodyBytes);
      // oxlint-disable-next-line eslint/no-restricted-globals -- the live run reads four.meme's API
      const response = await fetch(request.url, {
        method: request.method,
        ...(request.headers === undefined ? {} : { headers: request.headers }),
        ...(body === undefined ? {} : { body }),
        signal: request.signal,
      });
      const headers = Object.fromEntries(response.headers);
      return { status: response.status, headers, body: await response.text() };
    },
  };
}

function fourmemeOn(fork: Fork): Venue {
  const { ref: chain, nativeAsset } = fork.chain;
  const simulator = createEvmTxSimulator({ rpc: fork.rpc, chain: fork.chain });
  const wrappedCoin = erc20AssetRef(fork.chain, bscToken("WBNB"));
  return createFourmemeVenue({
    chains: [{ chain, nativeAsset, quoteTokens: [], rpc: fork.rpc }],
    launches: {
      http: fourmemeHttp(),
      clock: createSystemClock(),
      chains: [{ chain, simulator, wrappedCoin, apiNetwork: "BSC" }],
    },
  });
}

function call<Args>(args: Args, signal: AbortSignal) {
  return { args, caller: rigOwner, signal };
}

function valueOf<T>(
  result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string },
): T {
  if (!result.ok) {
    throw new BinferenceError({ code: "fork.refused", message: result.error });
  }
  return result.value;
}

// Follows the launch as the engine's timer does, polling, until it reaches the state or stops on
// the way.
async function untilSettled(rig: LaunchRig, intent: Id<"int">, state: string): Promise<string> {
  await rig.engine.checkPins({ signal: AbortSignal.timeout(30_000) });
  const record = await rig.stores.intents.get(intent, { signal: AbortSignal.timeout(5_000) });
  const passing = ["checked", "quoted", "assessed", "simulated"].concat([
    "confirmed",
    "executing",
    "included",
    "finalized",
  ]);
  if (record?.state === state || !passing.includes(record?.state ?? "missing")) {
    return record?.state ?? "missing";
  }
  await wait(250);
  return untilSettled(rig, intent, state);
}

function cardOf(view: IntentView): CardView {
  if (view.card === undefined) {
    throw new BinferenceError({ code: "fork.no_card", message: `No card: ${view.state}.` });
  }
  return view.card;
}

function launchOf(rig: LaunchRig, buy: Amount): LaunchTokenRequest {
  return {
    kind: "launchToken",
    agent: rig.agent,
    reason: "Launch the fork cat",
    venue: "fourmeme",
    name: "Fork Cat",
    symbol: "FCAT",
    image: "upl_fork_cat",
    pairWith: buy.asset,
    firstBuy: buy,
    venueOptions: {},
  };
}

/** A launch the engine readied: its card and what its simulation spent and got. */
interface Readied {
  readonly view: IntentView;
  readonly spent: bigint;
  readonly token: Address;
  readonly minted: bigint;
}

// Proposes the launch as the owner and follows it to its card.
async function readied(rig: LaunchRig, request: LaunchTokenRequest, signal: AbortSignal) {
  const proposed = valueOf(await rig.engine.handlers["intent/propose"](call(request, signal)));
  const state = await untilSettled(rig, proposed.intent, "awaiting_confirmation");
  const view = valueOf(
    await rig.engine.handlers["intent/get"](call({ intent: proposed.intent }, signal)),
  );
  expect([state, view.outcome?.reason]).toStrictEqual(["awaiting_confirmation", undefined]);
  const spent = view.simulation?.spent.find((amount) => amount.asset === request.pairWith);
  const minted = view.simulation?.received[0];
  const token = getAddress(minted?.asset.split(":").at(-1) ?? "");
  return { view, spent: spent?.base ?? 0n, token, minted: minted?.base ?? 0n } satisfies Readied;
}

// Confirms the launch's card and waits until it is reconciled.
async function confirmed(rig: LaunchRig, view: IntentView, signal: AbortSignal) {
  const card = cardOf(view);
  const tap = { intent: view.intent, card: card.card, cardVersion: card.version };
  valueOf(await rig.engine.handlers["intent/confirm"](call(tap, signal)));
  return untilSettled(rig, view.intent, "reconciled");
}

// Runs `test` on a launch rig with four.meme's live API, mining as it goes.
async function onFourmemeRig(test: (rig: LaunchRig, fork: Fork) => Promise<void>) {
  const bundle = await buildSignerBundle("signer-fourmeme-launch-");
  const signal = AbortSignal.timeout(150_000);
  try {
    await withFork(signal, async (fork) => {
      const images = new Map([["upl_fork_cat", onePixelPng]]);
      const launcher = { venue: fourmemeOn(fork), images };
      const rig = await launchRigOf(fork, { entry: bundle.entry, launcher }, signal);
      const miner = new AbortController();
      const mining = startMining(fork, miner.signal);
      try {
        await test(rig, fork);
      } finally {
        miner.abort();
        await mining;
        await rig.stop();
      }
    });
  } finally {
    await bundle.remove();
  }
}

describe.runIf(liveTests)("a fourmeme launch with a first buy on a BSC fork", () => {
  it("opens its card through the intent path and lands from the launch wallet", async ({
    annotate,
  }) =>
    onFourmemeRig(async (rig, fork) => {
      const signal = AbortSignal.timeout(120_000);
      const buy = { asset: fork.chain.nativeAsset, base: firstBuy };
      const { view, spent, token, minted } = await readied(rig, launchOf(rig, buy), signal);
      // The first buy pays back what the curve rounds off, at most 1 basis point of it.
      await annotate(`first buy ${firstBuy} wei, spent ${spent} wei`);
      expect(firstBuy - spent).toBeLessThanOrEqual(firstBuy / 10_000n);
      await expect(confirmed(rig, view, signal)).resolves.toBe("reconciled");
      await expect(heldOn(fork, { address: rig.launch.address, token })).resolves.toMatchObject({
        token: minted,
      });
    }));

  it("opens its card against USDT, after an exact approval of TokenManager2, and lands", async ({
    annotate,
  }) =>
    onFourmemeRig(async (rig, fork) => {
      const signal = AbortSignal.timeout(120_000);
      const manager = bscContract("fourmeme", "token-manager-2");
      await fundUsdt(fork, rig.launch.address, firstBuyUsdt);
      const buy = { asset: erc20AssetRef(fork.chain, bscToken("USDT")), base: firstBuyUsdt };
      const { view, spent, token, minted } = await readied(rig, launchOf(rig, buy), signal);
      await annotate(`first buy ${firstBuyUsdt} USDT base units, spent ${spent}`);
      expect(firstBuyUsdt - spent).toBeLessThanOrEqual(firstBuyUsdt / 10_000n);
      await expect(confirmed(rig, view, signal)).resolves.toBe("reconciled");
      // TokenManager2 took the first buy, all but what it rounded off, which stays approved.
      const left = firstBuyUsdt - spent;
      await expect(usdtOf(fork, rig.launch.address, manager)).resolves.toStrictEqual({
        balance: left,
        allowance: left,
      });
      await expect(heldOn(fork, { address: rig.launch.address, token })).resolves.toMatchObject({
        token: minted,
      });
    }));
});
