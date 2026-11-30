import {
  accountRefParts,
  accountRefSchema,
  BinferenceError,
  type LaunchTerms,
  type TxDraft,
} from "@binference/plugin-sdk";
import { encodeEvmApproval, encodeEvmDraft } from "@binference/plugin-sdk/evm";
import { type Address, type Hex, zeroAddress } from "viem";
import { portalOf } from "../flap-assets.js";
import { newTokenCallData } from "../portal/launch-call.js";
import { lockSaltCallData } from "../portal/lock-call.js";
import { newPlainTokenCallData } from "../portal/plain-launch-call.js";
import { type CreateTerms, newTokenArgsFor } from "./create-call.js";
import { type LaunchChain, type LaunchParts, type PairToken, pairTokenOf } from "./launch-parts.js";
import type { FlapLaunchSettings } from "./launch-settings.js";
import { newPlainTokenArgsFor } from "./plain-call.js";
import {
  type FlapTokenKind,
  type TokenMaker,
  tokenAddressOf,
  tokenVersions,
} from "./vanity-salt.js";

/** A launch the venue can make: its chain, the Portal and the pair as the Portal names it. */
export interface PlacedLaunch {
  readonly chain: LaunchChain;
  readonly portal: Address;
  readonly pair: PairToken;
}

/**
 * Where a launch's terms place it: a chain Flap launches on, against the coin or any ERC-20 of it,
 * which the quote holds to the curves' quote tokens and the Portal's own list. Another chain or
 * asset: undefined.
 */
export function placeOf(terms: LaunchTerms, parts: LaunchParts): PlacedLaunch | undefined {
  const chain = parts.chains.get(accountRefParts(terms.wallet).chain);
  const pair = chain === undefined ? undefined : pairTokenOf(terms.pair, chain.setup);
  return chain === undefined || pair === undefined
    ? undefined
    : { chain, portal: portalOf(terms.contracts), pair };
}

/** The Portal and the implementation a token of the kind is a proxy of. */
export function makerOf(placed: PlacedLaunch, kind: FlapTokenKind): TokenMaker {
  return { portal: placed.portal, implementation: placed.chain.implementations[kind] };
}

/** A first buy that spends another asset than the pair is a fault of the caller. */
export function checkFirstBuy(terms: LaunchTerms): void {
  if (terms.firstBuy !== undefined && terms.firstBuy.asset !== terms.pair) {
    throw new BinferenceError({
      code: "flap.bad_launch",
      message: "A Flap launch's first buy spends the asset its token trades against.",
    });
  }
}

/** The steps of a launch with its metadata and salt, and the token its create call makes. */
export interface LaunchSteps {
  readonly token: Address;
  readonly steps: readonly TxDraft[];
}

/** What a launch's steps write beyond its terms: the metadata, the salt, the settings, the lock. */
export interface WrittenLaunch {
  readonly meta: string;
  readonly salt: Hex;
  readonly settings: FlapLaunchSettings;
  /** What a lock of the salt pays, in wei; undefined for a launch that locks nothing. */
  readonly lockFee: bigint | undefined;
}

// The create call's data: `newTokenV6` for a taxed token, `newTokenV7` for a plain one.
function createData(terms: CreateTerms, written: WrittenLaunch, chain: LaunchChain): Hex {
  const { settings } = written;
  return settings.kind === "taxed"
    ? newTokenCallData(newTokenArgsFor(terms, settings, chain.dividendTokens))
    : newPlainTokenCallData(newPlainTokenArgsFor(terms, settings));
}

/**
 * A launch's steps from its wallet (decision 0480): a lock of its salt for the token's kind when
 * it pays one, an exact approval of the Portal for a token first buy, then the create call, which
 * carries the coin first buy as its value. The Portal takes no other fee.
 */
export function launchStepsOf(
  terms: LaunchTerms,
  placed: PlacedLaunch,
  written: WrittenLaunch,
): LaunchSteps {
  const { chain, portal, pair } = placed;
  const { kind } = written.settings;
  const quoteAmt = terms.firstBuy?.base ?? 0n;
  const to = accountRefSchema.parse(`${chain.setup.chain}:${portal}`);
  const { name, symbol } = terms;
  const { meta, salt } = written;
  const createTerms = { name, symbol, meta, salt, quoteToken: pair.address, quoteAmt };
  const isCoin = pair.address === zeroAddress;
  const create = encodeEvmDraft({
    from: terms.wallet,
    to,
    value: isCoin ? quoteAmt : 0n,
    data: createData(createTerms, written, chain),
  });
  const lock =
    written.lockFee === undefined
      ? []
      : [
          encodeEvmDraft({
            from: terms.wallet,
            to,
            value: written.lockFee,
            data: lockSaltCallData({ salt, tokenVersion: tokenVersions[kind] }),
          }),
        ];
  const approval =
    isCoin || quoteAmt === 0n
      ? []
      : [
          encodeEvmApproval({
            wallet: terms.wallet,
            token: pair.address,
            spender: portal,
            amountBase: quoteAmt,
          }),
        ];
  const token = tokenAddressOf(makerOf(placed, kind), salt);
  return { token, steps: [...lock, ...approval, create] };
}
