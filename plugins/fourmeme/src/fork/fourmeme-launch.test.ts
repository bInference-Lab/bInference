import { createEvmTxSimulator } from "@binference/chain-evm";
import { bscContract, bscToken, type Fork, withFork } from "@binference/chain-evm/fork";
import {
  type AccountRef,
  accountRefSchema,
  assetRefSchema,
  BinferenceError,
  type Clock,
  type Http,
  type LaunchPin,
  type LaunchPinRequest,
  ok,
  type TxDraft,
  type UploadingLauncher,
} from "@binference/plugin-sdk";
import { decodeEvmDraft } from "@binference/plugin-sdk/evm";
import { builtLaunchOf, successOf } from "@binference/plugin-sdk/testing";
import { type Address, erc20Abi, getAddress, parseEther, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { createFourmemeVenue } from "../fourmeme-venue.js";
import { fourmemeApiFake, recordedCreateAnswer } from "../testing/launch-fixtures.js";
import { recordedCreates } from "../testing/recorded-creates.js";

// A four.meme launch on a BSC fork. The fork suite runs its build against create calls the API
// fake constructs, which TokenManager2 refuses, with four.meme's live reads of the fork. With
// BINFERENCE_FOURMEME_LIVE=1, which no CI job sets, it also asks four.meme's live API for one
// launch from a throwaway wallet made for the run, and runs that create call on the fork: never on
// BNB Smart Chain itself.
// oxlint-disable-next-line node/no-process-env -- the live switch, read only here
const environment = process.env;
const liveTests = environment["BINFERENCE_FOURMEME_LIVE"] === "1";

const manager = bscContract("fourmeme", "token-manager-2");
const helper = bscContract("fourmeme", "token-manager-helper-3");
const wbnb = bscToken("WBNB");
const apiOrigin = "https://four.meme";
const apiTimeoutMs = 20_000;
const firstBuy = parseEther("0.01");
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

const wallClock: Clock = { now: () => Date.now(), sleep: async () => Promise.resolve() };

// The live run reaches four.meme's API alone, and keeps no access token: it reads no answer.
function fourmemeHttp(): Http {
  return {
    async request(request) {
      if (new URL(request.url).origin !== apiOrigin) {
        throw new BinferenceError({
          code: "fork.call_refused",
          message: "The fork suite reaches no host but four.meme's API.",
        });
      }
      const body =
        request.bodyBytes === undefined ? request.body : Uint8Array.from(request.bodyBytes);
      // oxlint-disable-next-line eslint/no-restricted-globals -- the live run reads four.meme's API
      const response = await fetch(request.url, {
        method: request.method,
        ...(request.headers === undefined ? {} : { headers: request.headers }),
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(apiTimeoutMs)]),
      });
      const headers = Object.fromEntries(response.headers);
      return { status: response.status, headers, body: await response.text() };
    },
  };
}

function launcherOn(fork: Fork, http: Http, clock: Clock): UploadingLauncher {
  const { ref, nativeAsset } = fork.chain;
  const simulator = createEvmTxSimulator({ rpc: fork.rpc, chain: fork.chain });
  const wrappedCoin = assetRefSchema.parse(`${ref}/erc20:${wbnb}`);
  const venue = createFourmemeVenue({
    chains: [{ chain: ref, nativeAsset, quoteTokens: [], rpc: fork.rpc }],
    launches: { http, clock, chains: [{ chain: ref, simulator, wrappedCoin, apiNetwork: "BSC" }] },
  });
  const { launcher } = venue;
  if (launcher?.pin === undefined || launcher.pinStatus === undefined) {
    throw new Error("The four.meme venue has no uploading launcher.");
  }
  return { ...launcher, pin: launcher.pin, pinStatus: launcher.pinStatus };
}

function launchFrom(fork: Fork, wallet: Address): LaunchPinRequest {
  const account = (address: Address): AccountRef =>
    accountRefSchema.parse(`${fork.chain.ref}:${address}`);
  return {
    wallet: account(wallet),
    name: "Bnfrtest",
    symbol: "BNFT",
    pair: fork.chain.nativeAsset,
    firstBuy: { asset: fork.chain.nativeAsset, base: firstBuy },
    options: { label: "meme", antiSniperFee: false },
    contracts: { "token-manager-2": account(manager), "token-manager-helper-3": account(helper) },
    description: "binference fork test, never launched on BSC",
    image: { contentType: "image/png", bytes: png },
  };
}

// A sign-in the API fake takes: it reads no signature.
const standInSignIn = async () => Promise.resolve(ok(`0x${"cd".repeat(65)}`));

// The create call a build ends with, read as an EVM call.
function createOf(steps: readonly TxDraft[]): TxDraft {
  const create = steps.at(-1);
  if (create === undefined) {
    throw new Error("The build made no create call.");
  }
  return create;
}

// The address of a token by its asset id.
const addressOf = (token: string): Address => getAddress(token.slice(token.lastIndexOf(":") + 1));

async function pinAndBuild(
  launcher: UploadingLauncher,
  launch: LaunchPinRequest,
  signIn: Parameters<UploadingLauncher["pin"]>[1]["signIn"],
) {
  const signal = AbortSignal.timeout(60_000);
  const quote = successOf(await launcher.quoteLaunch(launch, { signal }));
  const pin = (await launcher.pin(launch, {
    signal,
    ...(signIn === undefined ? {} : { signIn }),
  })) as LaunchPin;
  const { image: _image, ...terms } = launch;
  const request = { ...terms, metadataUri: pin.metadataUri, pin: pin.pin, fee: quote.fee };
  return { quote, pin, built: builtLaunchOf(await launcher.buildLaunch(request, { signal })) };
}

describe("fourmeme launches on a fork of BNB Smart Chain", () => {
  it("quotes from TokenManager2's live fees, and refuses a create call the API did not sign", async ({
    signal,
  }) =>
    withFork(signal, async (fork) => {
      const launcher = launcherOn(fork, fourmemeApiFake(wallClock), wallClock);
      const launch = launchFrom(fork, fork.account);
      const quote = successOf(await launcher.quoteLaunch(launch, { signal }));
      expect(quote.fee.base).toBeGreaterThanOrEqual(0n);
      expect(quote.firstBuyOut).toBeGreaterThan(0n);
      await expect(pinAndBuild(launcher, launch, standInSignIn)).rejects.toMatchObject({
        code: "fourmeme.dry_run_failed",
      });
      // A recorded TUT raise reads TokenManager2's `_templates(122)` live, which is not USDT's.
      const answers = { create: recordedCreateAnswer(recordedCreates.memeRaise) };
      const tut = launcherOn(fork, fourmemeApiFake(wallClock, answers), wallClock);
      const usdt = assetRefSchema.parse(`${fork.chain.ref}/erc20:${bscToken("USDT")}`);
      const { firstBuy: _firstBuy, ...unbought } = launch;
      const usdtLaunch = { ...unbought, pair: usdt };
      await expect(pinAndBuild(tut, usdtLaunch, standInSignIn)).rejects.toMatchObject({
        code: "fourmeme.bad_create",
      });
    }));

  it.runIf(liveTests)(
    "launches from a throwaway wallet with the live API's answer, its first buy no less than quoted",
    async ({ signal, annotate }) =>
      withFork(signal, async (fork) => {
        const throwaway = privateKeyToAccount(generatePrivateKey());
        await fork.call("anvil_impersonateAccount", [throwaway.address]);
        await fork.call("anvil_setBalance", [throwaway.address, toHex(parseEther("1"))]);
        const launcher = launcherOn(fork, fourmemeHttp(), wallClock);
        const launch = launchFrom(fork, throwaway.address);
        const signIn = async (message: string) => ok(await throwaway.signMessage({ message }));
        const { quote, built } = await pinAndBuild(launcher, launch, signIn);
        const create = createOf(built.steps);
        const decoded = successOf(launcher.decodeLaunch(create));
        expect(decoded.options).toStrictEqual(launch.options);
        expect(decoded.lapsesAtMs).toBeGreaterThan(Date.now());
        const { to, value, data } = successOf(decodeEvmDraft(create));
        const receipt = await fork.send({ from: throwaway.address, to, value, data });
        expect(receipt.status).toBe("success");
        const token = addressOf(decoded.token);
        const held = await fork.client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [throwaway.address],
        });
        const quoted = quote.firstBuyOut as bigint;
        expect(held).toBeGreaterThanOrEqual(quoted);
        expect((held - quoted) * 1_000_000n).toBeLessThanOrEqual(held);
        await annotate(`token ${token}: the first buy got ${held}, quoted ${quoted}`);
      }),
  );
});
