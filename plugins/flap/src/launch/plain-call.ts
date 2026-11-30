import { zeroAddress } from "viem";
import {
  type FeeConfig,
  type NewPlainTokenArgs,
  newPlainTokenCallData,
} from "../portal/plain-launch-call.js";
import { type CreateTerms, type FlapCreate, wholeOf } from "./create-call.js";
import { gateExtensionOf, gateOfExtension } from "./gate-extension.js";
import type { FlapLaunchSettings } from "./launch-settings.js";
import { type ReadContext, readBackSettings } from "./taken-settings.js";

// What every plain Flap launch of this venue writes (decision 0480), as the Portal takes a token
// with no tax today (v5.27.2): a `TOKEN_V3_PERMIT` (`tokenVersion` 7), which migrates to
// PancakeSwap Infinity CL (migrator 3) at Flap's default threshold, to the chain's first DEX, with
// no permit, no tax, no anti-farmer wait and no commission, and one `DIVIDEND` slot of the whole
// revenue paid to holders in the pair, the other three slots `NONE`.
const plainTokenV3 = 7;
const fourFifths = 1;
const infinityClMigrator = 3;
const firstDex = 0;
const dividendSlot = 2;
const wholeShareBps = 10_000;
const tokenUnit = 10n ** 18n;

const noSlot: FeeConfig = {
  feeType: 0,
  bps: 0,
  marketingAddress: zeroAddress,
  dividendToken: zeroAddress,
  minimumShareBalance: 0n,
};

/**
 * The arguments of the `newTokenV7` call of a plain launch with these terms and settings: its
 * dividends paid in the pair from the least holding it names, and a gate when it names a
 * collection.
 */
export function newPlainTokenArgsFor(
  terms: CreateTerms,
  settings: FlapLaunchSettings,
): NewPlainTokenArgs {
  const dividends: FeeConfig = {
    feeType: dividendSlot,
    bps: wholeShareBps,
    marketingAddress: zeroAddress,
    // The Portal pays a plain token's dividends only in its pair.
    dividendToken: terms.quoteToken,
    minimumShareBalance: BigInt(settings.dividendMinimum) * tokenUnit,
  };
  return {
    ...terms,
    dexThresh: fourFifths,
    migratorType: infinityClMigrator,
    permitData: "0x",
    ...gateExtensionOf(settings.gate),
    dexId: firstDex,
    buyTaxRate: 0,
    sellTaxRate: 0,
    taxDuration: 0n,
    antiFarmerDuration: 0n,
    commissionReceiver: zeroAddress,
    tokenVersion: plainTokenV3,
    feeConfigs: [dividends, noSlot, noSlot, noSlot],
  };
}

/**
 * The terms and settings a `newTokenV7` call writes, when it is one this venue builds: a dividend
 * minimum in whole tokens, settings the launcher takes, and every byte as
 * {@link newPlainTokenArgsFor} writes them for what it reads. Any other call: undefined.
 */
export function plainOfArgs(args: NewPlainTokenArgs, context: ReadContext): FlapCreate | undefined {
  const dividendMinimum = wholeOf(args.feeConfigs[0].minimumShareBalance, tokenUnit);
  const gate = gateOfExtension(args);
  if (dividendMinimum === undefined || gate === "other") {
    return undefined;
  }
  const written: FlapLaunchSettings = {
    kind: "plain",
    tax: undefined,
    dividendMinimum,
    dividendToken: "pair",
    gate,
  };
  const read = readBackSettings(written, context);
  const { name, symbol, meta, salt, quoteToken, quoteAmt } = args;
  const terms: CreateTerms = { name, symbol, meta, salt, quoteToken, quoteAmt };
  const isOurs =
    read !== undefined &&
    newPlainTokenCallData(newPlainTokenArgsFor(terms, read.settings)) ===
      newPlainTokenCallData(args);
  return isOurs ? { terms, ...read } : undefined;
}
