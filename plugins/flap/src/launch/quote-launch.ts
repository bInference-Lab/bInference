import {
  accountRefParts,
  type Amount,
  type AssetRef,
  err,
  type LaunchQuote,
  type LaunchQuoteFailure,
  type LaunchTerms,
  ok,
  type Result,
  type SimulatedStep,
} from "@binference/plugin-sdk";
import { curveAssetOf, parseEvmAddress } from "@binference/plugin-sdk/evm";
import { type Address, bytesToHex } from "viem";
import {
  isGateAllowed,
  holdsCollection,
  isQuoteTokenTaken,
  type LaunchRead,
  paysDividendsIn,
  readSaltLockFee,
} from "../portal/launch-reads.js";
import type { LaunchParts } from "./launch-parts.js";
import {
  type FlapLaunchSettings,
  flapSettingsOf,
  isGated,
  isSaltLocked,
} from "./launch-settings.js";
import {
  checkFirstBuy,
  type LaunchSteps,
  launchStepsOf,
  makerOf,
  type PlacedLaunch,
  placeOf,
} from "./launch-steps.js";
import { findTokenSalt } from "./vanity-salt.js";

// Every Flap token has 18 decimals: a supply of one billion in base units of 10^18.
const tokenDecimals = 18;

// What the steps' sender holds for the dry run: the first buy's spend and the lock's fee, nothing
// more.
function heldFor(terms: LaunchTerms, fee: Amount): readonly Amount[] {
  const held = new Map<AssetRef, bigint>();
  for (const amount of [terms.firstBuy, fee]) {
    if (amount !== undefined && amount.base > 0n) {
      held.set(amount.asset, (held.get(amount.asset) ?? 0n) + amount.base);
    }
  }
  return [...held].map(([asset, base]) => ({ asset, base }));
}

// EVM addresses match in any case.
const same = (one: string, two: string): boolean => one.toLowerCase() === two.toLowerCase();

function receivedOf(step: SimulatedStep, terms: LaunchTerms, token: AssetRef): bigint {
  return step.transfers
    .filter(({ to, amount }) => same(to, terms.wallet) && same(amount.asset, token))
    .reduce((sum, transfer) => sum + transfer.amount.base, 0n);
}

// What the create call took of the first buy's spend: what left the wallet in its asset, less what
// came back, as a holder gate's cap of 2% of the supply pays the rest back.
function spentOf(step: SimulatedStep, terms: LaunchTerms, spend: Amount): bigint {
  const sent = step.transfers
    .filter(({ from, amount }) => same(from, terms.wallet) && same(amount.asset, spend.asset))
    .reduce((sum, transfer) => sum + transfer.amount.base, 0n);
  return sent - receivedOf(step, terms, spend.asset);
}

/** What a quote reads, for one placed launch. */
interface QuoteRead extends LaunchRead {
  readonly terms: LaunchTerms;
  readonly placed: PlacedLaunch;
}

// The holder gate's collection: the registry's, while the Portal lets it gate a launch, which the
// launch wallet must hold for a first buy, since the gate checks it too. None asked: undefined.
async function gateOf(read: QuoteRead): Promise<Result<Address | undefined, LaunchQuoteFailure>> {
  const { terms, placed } = read;
  if (!isGated(terms.options)) {
    return ok(undefined);
  }
  const collection = placed.chain.gateCollection;
  if (collection === undefined || !(await isGateAllowed(read, placed.portal, collection))) {
    return err("gate_unavailable");
  }
  const wallet = parseEvmAddress(accountRefParts(terms.wallet).address);
  const isHeld = wallet.ok && (await holdsCollection(read, collection, wallet.value));
  return terms.firstBuy === undefined || isHeld ? ok(collection) : err("gate_not_held");
}

// Dividends in a registry token need a swap from the pair that Flap's SwapRegistry knows.
async function isPaidIn(read: QuoteRead, settings: FlapLaunchSettings): Promise<boolean> {
  const word = settings.dividendToken;
  if (settings.tax === undefined || settings.tax.dividendShareBps === 0 || word === "self") {
    return true;
  }
  const { chain, pair } = read.placed;
  const token = chain.dividendTokens.get(word);
  return (
    token !== undefined &&
    (await paysDividendsIn(read, chain.swapRegistry, { pair: pair.address, token }))
  );
}

// The Portal's checks a dry run cannot name: the pair, the gate and the dividends' token. A pair
// must be one the venue's curves trade against, so the launch's tokens can be sold, priced and
// held to auto orders, and one the Portal launches against now.
async function placeFailure(
  read: QuoteRead,
  settings: FlapLaunchSettings,
): Promise<Result<Address | undefined, LaunchQuoteFailure>> {
  const { pair, portal } = read.placed;
  if (!pair.isNamed || !(await isQuoteTokenTaken(read, portal, pair.address))) {
    return err("pair_refused");
  }
  if (!(await isPaidIn(read, settings))) {
    return err("dividend_token_refused");
  }
  return gateOf(read);
}

// The launch's steps run unsent from a wallet that holds the first buy's spend and the fee: every
// step must succeed, and a first buy must get some of the new token, which it answers, with the
// most of its spend the create call took when that is less than the spend.
async function dryRunOf(
  read: QuoteRead,
  run: { readonly steps: LaunchSteps; readonly fee: Amount },
): Promise<
  Result<{ readonly firstBuyOut?: bigint; readonly firstBuyMost?: bigint }, LaunchQuoteFailure>
> {
  const { terms, placed } = read;
  const { setup, simulator } = placed.chain;
  const balances = heldFor(terms, run.fee);
  const ran = await simulator.simulate(run.steps.steps, { signal: read.signal, balances });
  const create = ran.at(-1);
  const token = curveAssetOf(run.steps.token, setup);
  const firstBuyOut = create === undefined ? 0n : receivedOf(create, terms, token);
  const hasBought = terms.firstBuy === undefined || firstBuyOut > 0n;
  if (create === undefined || ran.some((step) => step.status !== "success") || !hasBought) {
    return err("dry_run_failed");
  }
  if (terms.firstBuy === undefined) {
    return ok({});
  }
  const spent = spentOf(create, terms, terms.firstBuy);
  return ok(spent < terms.firstBuy.base ? { firstBuyOut, firstBuyMost: spent } : { firstBuyOut });
}

/**
 * Quotes a Flap launch from the Portal at the latest block, nothing uploaded (decision 0480): the
 * pair the Portal takes, the holder gate's collection, the dividends' token and the salt lock's
 * fee are read first, then the launch's own steps run unsent on the chain's simulator, with a salt
 * found for the run and a stand-in for the metadata, from a wallet that holds only the first buy's
 * spend and the lock's fee. The fee is the lock's, or none; the first buy is what the wallet
 * receives of the new token, and the gate's collection is the one setting the quote works out. A
 * chain Flap does not launch on, or a pair of another chain, is `no_route`; a pair its curves do not
 * trade against or the Portal does not launch against now is `pair_refused`; a gate or dividend
 * token it cannot take now is its own failure; a dry run that reverts or buys none is
 * `dry_run_failed`. A first buy the Portal would cap names the most it takes (`firstBuyMost`).
 */
export async function quoteLaunch(
  terms: LaunchTerms,
  parts: LaunchParts,
  signal: AbortSignal,
): Promise<Result<LaunchQuote, LaunchQuoteFailure>> {
  const placed = placeOf(terms, parts);
  signal.throwIfAborted();
  if (placed === undefined) {
    return err("no_route");
  }
  checkFirstBuy(terms);
  const settings = flapSettingsOf(terms.options);
  const { setup } = placed.chain;
  const read: QuoteRead = { rpc: setup.rpc, signal, terms, placed };
  const gate = await placeFailure(read, settings);
  if (!gate.ok) {
    return gate;
  }
  const lockFee = isSaltLocked(terms.options)
    ? await readSaltLockFee(read, placed.portal)
    : undefined;
  const { kind } = settings;
  const found = await findTokenSalt(makerOf(placed, kind), { kind, random: parts.random, signal });
  // The metadata is uploaded only after the policy; the dry run names a stand-in no token uses.
  const meta = `binference-quote-${bytesToHex(parts.random.bytes(16)).slice(2)}`;
  const written = { meta, salt: found.salt, settings: { ...settings, gate: gate.value }, lockFee };
  const fee = { asset: setup.nativeAsset, base: lockFee ?? 0n };
  const bought = await dryRunOf(read, { steps: launchStepsOf(terms, placed, written), fee });
  if (!bought.ok) {
    return bought;
  }
  const worked = gate.value === undefined ? {} : { settings: { agentGateCollection: gate.value } };
  return ok({ fee, tokenDecimals, ...bought.value, ...worked });
}
