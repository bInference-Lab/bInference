import {
  accountRefParts,
  accountRefSchema,
  type Amount,
  BinferenceError,
  type LaunchBuild,
  type LaunchBuildRefused,
  type LaunchBuildRequest,
  type SimulatedStep,
  type TxDraft,
} from "@binference/plugin-sdk";
import { encodeEvmApproval, encodeEvmDraft } from "@binference/plugin-sdk/evm";
import { type Address, zeroAddress } from "viem";
import { managerEventOf } from "../launches/manager-events.js";
import { type CreateArg, createArgOf } from "../manager/create-arg.js";
import { createCallData } from "../manager/manager-calls.js";
import {
  type ManagerRead,
  managerReadOf,
  readLaunchRates,
  readRaiseQuote,
} from "../manager/read-manager.js";
import { firstBuyOutOf, launchSale, launchSupply } from "./first-buy.js";
import {
  builtKeyOf,
  chainAssetOf,
  checkFirstBuy,
  type LaunchParts,
  type PlacedLaunch,
  placeOf,
  sameAddress,
  walletAddressOf,
} from "./launch-parts.js";
import { type FourmemePin, fourmemePinSchema } from "./pin-launch.js";

function refuse(code: string, message: string): BinferenceError {
  return new BinferenceError({ code: `fourmeme.${code}`, message });
}

// The signed arguments are the handle's own and make the token every raise makes: its request id,
// its signing time, one billion tokens and 80% of them sold on the curve.
function isSignedLaunch(arg: CreateArg, pin: FourmemePin): boolean {
  return (
    arg.requestId === BigInt(pin.requestId) &&
    arg.signedAtS === BigInt(pin.serverTime) &&
    arg.totalSupply === launchSupply &&
    arg.saleAmount === launchSale
  );
}

// The raise the arguments name trades against the launch's pair: template 0 for the coin, and for
// a token the template whose first word TokenManager2 reads as that token.
async function checkRaise(index: number, placed: PlacedLaunch, read: ManagerRead): Promise<void> {
  const quote = index === 0 ? zeroAddress : await readRaiseQuote(read, index);
  if (quote !== placed.pairToken || (quote === zeroAddress && index !== 0)) {
    throw refuse("bad_create", "four.meme signed a raise of another asset than the launch's pair.");
  }
}

// How far four.meme's signed raise may move from the one its public config published: 5%.
const raiseMoveMostBps = 500n;

// The raise four.meme signed, the arguments' own (w10), within 5% of the one its config published
// as it signed (decision 0479).
function isRaiseKept(arg: CreateArg, pin: FourmemePin): boolean {
  const published = BigInt(pin.publishedRaise);
  const moved =
    arg.maxRaising > published ? arg.maxRaising - published : published - arg.maxRaising;
  return moved * 10_000n <= published * raiseMoveMostBps;
}

// The first buy's tokens at the raise four.meme signed, not the config's the quote read, are at
// least the card's least; the simulation before the card holds the call to it too.
async function isFirstBuyKept(
  arg: CreateArg,
  least: bigint | undefined,
  read: ManagerRead,
): Promise<boolean> {
  if (arg.firstBuy === 0n || least === undefined) {
    return true;
  }
  const { tradingFeeBps } = await readLaunchRates(read);
  const taxBps = BigInt((arg.template.tax?.buyPercent ?? 0) * 100);
  const rates = { feeBps: tradingFeeBps, taxBps };
  return (firstBuyOutOf({ maxRaising: arg.maxRaising }, arg.firstBuy, rates) ?? 0n) >= least;
}

// The launch's steps from its wallet: an exact approval of TokenManager2 for a token first buy,
// then the create call, whose value pays the launch fee and a coin first buy.
function stepsOf(
  request: LaunchBuildRequest,
  placed: PlacedLaunch,
  call: { readonly manager: Address; readonly pin: FourmemePin },
): readonly TxDraft[] {
  const { manager, pin } = call;
  const buy = request.firstBuy?.base ?? 0n;
  const isCoin = placed.pairToken === zeroAddress;
  const create = encodeEvmDraft({
    from: request.wallet,
    to: accountRefSchema.parse(`${placed.chain.setup.chain}:${manager}`),
    value: request.fee.base + (isCoin ? buy : 0n),
    data: createCallData({ args: pin.createArg, signature: pin.signature }),
  });
  if (isCoin || buy === 0n) {
    return [create];
  }
  const approval = encodeEvmApproval({
    wallet: request.wallet,
    token: placed.pairToken,
    spender: manager,
    amountBase: buy,
  });
  return [approval, create];
}

// What the wallet holds for the dry run: what the steps spend, nothing more.
function heldFor(request: LaunchBuildRequest, placed: PlacedLaunch): readonly Amount[] {
  const buy = request.firstBuy?.base ?? 0n;
  const fee = request.fee.base;
  if (placed.pairToken === zeroAddress) {
    return [{ asset: placed.chain.setup.nativeAsset, base: fee + buy }];
  }
  const coin = fee === 0n ? [] : [request.fee];
  return buy === 0n || request.firstBuy === undefined ? coin : [request.firstBuy, ...coin];
}

// The token the create call made, from TokenManager2's `TokenCreate` log naming the wallet as its
// creator.
function createdOf(step: SimulatedStep, manager: Address, wallet: Address): Address | undefined {
  const created = (step.logs ?? []).flatMap((log, index) => {
    const event = sameAddress(accountRefParts(log.emitter).address, manager)
      ? managerEventOf({ ...log, index })
      : undefined;
    return event?.kind === "created" && sameAddress(event.creator, wallet) ? [event.token] : [];
  });
  return created.length === 1 ? created[0] : undefined;
}

// Runs the steps unsent at the latest block and reads the token the create call makes.
async function dryRunToken(
  request: LaunchBuildRequest,
  steps: {
    readonly drafts: readonly TxDraft[];
    readonly manager: Address;
    readonly placed: PlacedLaunch;
  },
  signal: AbortSignal,
): Promise<Address> {
  const { drafts, manager, placed } = steps;
  const balances = heldFor(request, placed);
  const run = await placed.chain.simulator.simulate(drafts, { signal, balances });
  const create = run.at(-1);
  const isRun = create !== undefined && run.every((step) => step.status === "success");
  const token = isRun ? createdOf(create, manager, walletAddressOf(request.wallet)) : undefined;
  if (token === undefined) {
    throw refuse(
      "dry_run_failed",
      "four.meme's create call failed when run unsent at the latest block.",
    );
  }
  return token;
}

/**
 * Builds a four.meme launch from the launch wallet out of the create call four.meme's API signed
 * at the upload: an exact approval of TokenManager2 for a token first buy, then `createToken` with
 * the signed arguments and signature, its value the launch fee and a coin first buy. It runs the
 * steps unsent at the latest block and names the token TokenManager2's `TokenCreate` names, and
 * keeps what the call's bytes do not say for its decoder. A raise four.meme signed more than 5%
 * from the one its config published, or at which the first buy gets less than the card's least,
 * is refused `raise_moved` (decision 0479). A handle four.meme did not give, arguments that do not
 * decode or make another raise than the pair's, or a dry run that fails throws.
 */
export async function buildLaunch(
  request: LaunchBuildRequest,
  parts: LaunchParts,
  signal: AbortSignal,
): Promise<LaunchBuild | LaunchBuildRefused> {
  signal.throwIfAborted();
  checkFirstBuy(request);
  const placed = placeOf(request, parts);
  const handle = fourmemePinSchema.safeParse(request.pin);
  const arg = handle.success ? createArgOf(handle.data.createArg) : undefined;
  const metadataUri = request.metadataUri;
  if (placed === undefined || !handle.success || arg === undefined || metadataUri === undefined) {
    throw refuse(
      "bad_launch",
      "four.meme builds only a launch its API signed, on its chains and pairs.",
    );
  }
  if (!isSignedLaunch(arg, handle.data)) {
    throw refuse("bad_create", "four.meme signed other arguments than its handle names.");
  }
  const read = managerReadOf(placed.chain.setup, request.contracts, signal);
  await checkRaise(arg.template.raiseIndex, placed, read);
  const isKept =
    isRaiseKept(arg, handle.data) && (await isFirstBuyKept(arg, request.firstBuyMinOut, read));
  if (!isKept) {
    return { refused: "raise_moved" };
  }
  const { manager } = read;
  const drafts = stepsOf(request, placed, { manager, pin: handle.data });
  const token = await dryRunToken(request, { drafts, manager, placed }, signal);
  parts.builds.set(builtKeyOf(placed.chain.setup.chain, arg.requestId), {
    token,
    pair: request.pair,
    pairToken: placed.pairToken,
    raiseIndex: arg.template.raiseIndex,
    label: String(request.options["label"]),
    metadataUri,
    manager,
    createArg: handle.data.createArg,
  });
  return { token: chainAssetOf(token, placed), steps: drafts };
}
