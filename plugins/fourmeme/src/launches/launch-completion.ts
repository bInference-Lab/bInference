import {
  type AccountRef,
  accountRefSchema,
  type Bps,
  bpsSchema,
  type LaunchCompletion,
  type LaunchFacts,
  type ReadAnswer,
} from "@binference/plugin-sdk";
import { type CurveChainSetup, curveAssetOf } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import { z } from "zod";
import {
  taxRateCallData,
  taxRateOf,
  tokenInfoCallData,
  tokenInfoOf,
} from "../manager/helper-calls.js";
import {
  feeSettingCallData,
  feeSettingOf,
  tokenTermsCallData,
  tokenTermsOf,
} from "../manager/manager-calls.js";
import { decodedAnswer } from "../manager/read-answer.js";
import { tokenKindOf } from "../manager/token-kind.js";

const whole = 10_000n;
const bpsPerPercent = 100n;
const bpsFromBase = z.bigint().pipe(z.coerce.number()).pipe(bpsSchema);

/** Where a launch's completion reads: its token's chain and four.meme's two contracts there. */
export interface CompletionTargets {
  readonly setup: CurveChainSetup;
  readonly helper: AccountRef;
  readonly manager: AccountRef;
}

function bpsOrNone(bps: bigint): Bps | undefined {
  const parsed = bpsFromBase.safeParse(bps);
  return bps <= whole && parsed.success ? parsed.data : undefined;
}

// The higher of a tax token's buy and sell rate, as basis points; none for a kind the venue does
// not read, or a rate that cannot be read.
function taxOf(answers: readonly ReadAnswer[]): Bps | undefined {
  const [, termsAnswer, , buyAnswer, sellAnswer] = answers;
  const kind = decodedAnswer(termsAnswer, tokenTermsOf)?.template;
  const kindName = kind === undefined ? undefined : tokenKindOf(kind);
  if (kindName === "plain") {
    return bpsOrNone(0n);
  }
  const buy = decodedAnswer(buyAnswer, (data) => taxRateOf("buy", data));
  const sell = decodedAnswer(sellAnswer, (data) => taxRateOf("sell", data));
  if (kindName !== "taxed" || buy === undefined || sell === undefined) {
    return undefined;
  }
  return bpsOrNone((buy > sell ? buy : sell) * bpsPerPercent);
}

function factsOf(setup: CurveChainSetup, answers: readonly ReadAnswer[]): LaunchFacts {
  const info = decodedAnswer(answers[0], tokenInfoOf);
  const feeSetting = decodedAnswer(answers[2], feeSettingOf);
  const taxBps = taxOf(answers);
  const progress =
    info === undefined || info.maxOffers === 0n
      ? undefined
      : bpsOrNone(((info.maxOffers - info.offers) * whole) / info.maxOffers);
  return {
    ...(info === undefined || info.version !== 2n
      ? {}
      : { quoteAsset: curveAssetOf(info.quote, setup), graduated: info.liquidityAdded }),
    ...(progress === undefined ? {} : { curveProgressBps: progress }),
    ...(taxBps === undefined ? {} : { taxBps }),
    ...(feeSetting === 0n ? { snipeTaxBps: bpsSchema.parse(0) } : {}),
  };
}

/**
 * The reads that complete a four.meme launch at the latest block, since its logs name neither the
 * asset its curve trades against nor its tax: Helper3's `getTokenInfo` (its quote asset, its
 * curve's progress and whether it migrated), TokenManager2's `_tokenInfos` (its kind) and
 * `_tokenInfoEx1s` (an anti-sniper fee), and a tax token's `feeRateBuy` and `feeRateSell`. A
 * launch with no anti-sniper fee has no snipe tax; one with one leaves it unread, since its fee
 * falls block by block. A plain token has no tax, a TaxToken9 the higher of its
 * rates; an answer that failed leaves its fact out.
 */
export function launchCompletionOf(targets: CompletionTargets, token: Address): LaunchCompletion {
  const { setup, helper, manager } = targets;
  const tokenAccount = accountRefSchema.parse(`${setup.chain}:${token}`);
  return {
    calls: [
      { target: helper, input: tokenInfoCallData(token) },
      { target: manager, input: tokenTermsCallData(token) },
      { target: manager, input: feeSettingCallData(token) },
      { target: tokenAccount, input: taxRateCallData("buy") },
      { target: tokenAccount, input: taxRateCallData("sell") },
    ],
    facts: (answers) => factsOf(setup, answers),
  };
}
