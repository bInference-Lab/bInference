import { BinferenceError } from "@binference/plugin-sdk";
import type { Address, Hex } from "viem";
import { type NewTokenArgs, newTokenCallData } from "../portal/launch-call.js";
import { gateExtensionOf, gateOfExtension } from "./gate-extension.js";
import type { FlapLaunchSettings, FlapTax } from "./launch-settings.js";
import { type LaunchOptions, type ReadContext, readBackSettings } from "./taken-settings.js";

// What every taxed Flap launch of this venue writes beyond its settings (decisions 0271 and 0480):
// a Tax Token V3 (`tokenVersion` 6), which must migrate to a V2-style pool, at Flap's default
// threshold of 80% of the supply on the curve (`FOUR_FIFTHS`), to the chain's first DEX, with no
// permit.
const taxTokenV3 = 6;
const fourFifths = 1;
const v2Migrator = 1;
const firstDex = 0;
const standardLpFee = 0;
const wholeShareBps = 10_000;
const secondsPerDay = 86_400n;
const secondsPerHour = 3_600n;
const tokenUnit = 10n ** 18n;

/** The dividend token the Portal reads as the new token itself (`MAGIC_DIVIDEND_SELF`). */
export const selfDividend: Address = "0xfEEDFEEDfeEDFEedFEEdFEEDFeEdfEEdFeEdFEEd";

/** The registry tokens a chain's tax tokens may pay dividends in, by their words. */
export type DividendTokens = ReadonlyMap<string, Address>;

/** What a create call makes beyond its settings: the token's words, its pair, its first buy. */
export interface CreateTerms {
  readonly name: string;
  readonly symbol: string;
  readonly meta: string;
  readonly salt: Hex;
  /** The pair, as the Portal names it: the zero address for the chain's coin. */
  readonly quoteToken: Address;
  /** The first buy's spend, in base units of the pair; 0 for none. */
  readonly quoteAmt: bigint;
}

/** A create call's terms and its settings, as the venue writes and reads them. */
export interface FlapCreate {
  readonly terms: CreateTerms;
  readonly settings: FlapLaunchSettings;
  /** The settings by name, as the call's decoder reads them back. */
  readonly options: LaunchOptions;
}

// The address a dividend token's word names against the pair; undefined for a word it lacks.
function dividendAddressOf(
  word: string,
  quoteToken: Address,
  tokens: DividendTokens,
): Address | undefined {
  if (word === "pair") {
    return quoteToken;
  }
  return word === "self" ? selfDividend : tokens.get(word);
}

// The word of a dividend token's address against the pair; undefined for one no word names.
function dividendWordOf(
  address: Address,
  quoteToken: Address,
  tokens: DividendTokens,
): string | undefined {
  if (address === quoteToken) {
    return "pair";
  }
  if (address === selfDividend) {
    return "self";
  }
  return [...tokens].find(([, token]) => token === address)?.[0];
}

const sharesOf = (tax: FlapTax): number =>
  tax.burnShareBps + tax.dividendShareBps + tax.liquidityShareBps;

/**
 * The arguments of the `newTokenV6` call of a taxed launch with these terms and settings: the
 * shares as written, what is left of the tax to its recipient (the zero address with nothing
 * left), dividends in the pair unless their word names another token, and a gate when it names a
 * collection. A word the chain lacks, or settings of a plain token, throw.
 */
export function newTokenArgsFor(
  terms: CreateTerms,
  settings: FlapLaunchSettings,
  tokens: DividendTokens,
): NewTokenArgs {
  const { tax } = settings;
  const pays = tax !== undefined && tax.dividendShareBps > 0;
  const word = pays ? settings.dividendToken : "pair";
  const dividendToken = dividendAddressOf(word, terms.quoteToken, tokens);
  if (tax === undefined || dividendToken === undefined) {
    throw new BinferenceError({
      code: "flap.bad_settings",
      message: "A taxed Flap launch takes a tax, and dividends in a token its chain names.",
    });
  }
  return {
    ...terms,
    dexThresh: fourFifths,
    migratorType: v2Migrator,
    beneficiary: tax.taxRecipient,
    permitData: "0x",
    ...gateExtensionOf(settings.gate),
    dexId: firstDex,
    lpFeeTier: standardLpFee,
    buyTaxRate: tax.buyTaxBps,
    sellTaxRate: tax.sellTaxBps,
    taxDuration: BigInt(tax.taxDays) * secondsPerDay,
    antiFarmerDuration: BigInt(tax.antiFarmerHours) * secondsPerHour,
    mktBps: wholeShareBps - sharesOf(tax),
    deflationBps: tax.burnShareBps,
    dividendBps: tax.dividendShareBps,
    lpBps: tax.liquidityShareBps,
    minimumShareBalance: pays ? BigInt(settings.dividendMinimum) * tokenUnit : 0n,
    dividendToken,
    commissionReceiver: tax.commissionReceiver,
    tokenVersion: taxTokenV3,
  };
}

/** Whole units of a count a call writes in base units or seconds; undefined when not whole. */
export function wholeOf(value: bigint, unit: bigint): number | undefined {
  return value % unit === 0n && value / unit <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value / unit)
    : undefined;
}

// The tax a call writes, its counts in whole days, hours and tokens; undefined when one is not.
function taxOfArgs(args: NewTokenArgs) {
  const taxDays = wholeOf(args.taxDuration, secondsPerDay);
  const antiFarmerHours = wholeOf(args.antiFarmerDuration, secondsPerHour);
  const dividendMinimum = wholeOf(args.minimumShareBalance, tokenUnit);
  if (taxDays === undefined || antiFarmerHours === undefined || dividendMinimum === undefined) {
    return undefined;
  }
  const tax: FlapTax = {
    buyTaxBps: args.buyTaxRate,
    sellTaxBps: args.sellTaxRate,
    taxDays,
    burnShareBps: args.deflationBps,
    dividendShareBps: args.dividendBps,
    liquidityShareBps: args.lpBps,
    taxRecipient: args.beneficiary,
    antiFarmerHours,
    commissionReceiver: args.commissionReceiver,
  };
  return { tax, dividendMinimum };
}

/**
 * The terms and settings a `newTokenV6` call writes, when it is one this venue builds: whole
 * days, hours and tokens, dividends in a token the chain names, settings the launcher takes, and
 * every byte as {@link newTokenArgsFor} writes them for what it reads. Any other call: undefined.
 */
export function createOfArgs(
  args: NewTokenArgs,
  context: ReadContext & { readonly tokens: DividendTokens },
): FlapCreate | undefined {
  const written = taxOfArgs(args);
  const gate = gateOfExtension(args);
  const pays = args.dividendBps > 0;
  const word = pays ? dividendWordOf(args.dividendToken, args.quoteToken, context.tokens) : "pair";
  if (written === undefined || gate === "other" || word === undefined) {
    return undefined;
  }
  const settings: FlapLaunchSettings = {
    kind: "taxed",
    tax: written.tax,
    dividendMinimum: pays ? written.dividendMinimum : 0,
    dividendToken: word,
    gate,
  };
  const read = readBackSettings(settings, context);
  const { name, symbol, meta, salt, quoteToken, quoteAmt } = args;
  const terms: CreateTerms = { name, symbol, meta, salt, quoteToken, quoteAmt };
  // A call is ours when the venue would write the same bytes for what it reads.
  const isOurs =
    read !== undefined &&
    newTokenCallData(newTokenArgsFor(terms, read.settings, context.tokens)) ===
      newTokenCallData(args);
  return isOurs ? { terms, ...read } : undefined;
}
