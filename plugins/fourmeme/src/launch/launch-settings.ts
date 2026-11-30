import {
  accountRefParts,
  accountRefSchema,
  type ChainRef,
  type LaunchOption,
  type LaunchOptionValue,
  type LaunchSettingsRefusal,
} from "@binference/plugin-sdk";
import { parseEvmAddress } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import type { Template, TemplateTax } from "../manager/create-arg.js";

type Options = Readonly<Record<string, LaunchOptionValue>>;

/**
 * The labels four.meme's create guide lists, by the word a launch names, each with the exact text
 * its API takes. The label lives in four.meme's own records, never on chain.
 */
export const fourmemeLabels: Readonly<Record<string, string>> = {
  meme: "Meme",
  ai: "AI",
  defi: "Defi",
  games: "Games",
  infra: "Infra",
  deSci: "De-Sci",
  social: "Social",
  depin: "Depin",
  charity: "Charity",
  others: "Others",
};

// The shares a tax splits into, by setting, with their names in four.meme's create request.
const shareFields: Readonly<Record<string, string>> = {
  burnShareBps: "burnRate",
  dividendShareBps: "divideRate",
  liquidityShareBps: "liquidityRate",
  recipientShareBps: "recipientRate",
  giggleCharityShareBps: "giggleCharityRate",
  binanceCharityShareBps: "binanceCharityRate",
};

const shareNames = Object.keys(shareFields);
const charityFields: ReadonlySet<string> = new Set(["giggleCharityRate", "binanceCharityRate"]);
const taxNames = ["buyTaxBps", "sellTaxBps", ...shareNames, "taxRecipient", "dividendMinimum"];

// four.meme takes a tax rate of 1, 3, 5 or 10% on each side, and its live API refused a rate of 0
// on either side (2026-11-28). A dividend minimum of 1,000 was refused and 10,000 taken.
const taxRatesBps: ReadonlySet<number> = new Set([100, 300, 500, 1_000]);
const leastMinimum = 10_000;
const mostMinimum = 900_000_000;

const share = (name: string): LaunchOption => ({ name, type: "bps", isOptional: true });

/**
 * The settings of a four.meme launch (decision 0477): its label, the anti-sniper fee that falls
 * block by block after the launch, and a TaxToken9's tax: a buy and a sell rate, the shares it
 * splits into, the recipient of its recipient share, and the least a holder keeps to share the
 * dividend. A launch with none of the tax settings is a plain token.
 */
export const fourmemeLaunchOptions: readonly LaunchOption[] = [
  { name: "label", type: "choice", choices: Object.keys(fourmemeLabels), default: "meme" },
  { name: "antiSniperFee", type: "flag", default: false },
  { name: "buyTaxBps", type: "bps", max: 1_000, isOptional: true },
  { name: "sellTaxBps", type: "bps", max: 1_000, isOptional: true },
  ...shareNames.map(share),
  { name: "taxRecipient", type: "account", isOptional: true, isOutsideOnly: true },
  {
    name: "dividendMinimum",
    type: "count",
    min: leastMinimum,
    max: mostMinimum,
    isOptional: true,
  },
];

const numberOf = (options: Options, name: string): number | undefined => {
  const value = options[name];
  return typeof value === "number" ? value : undefined;
};

// One digit from 1 to 9, then at least four zeros: 10,000 or 200,000, as the API takes it.
function isMinimumForm(minimum: number): boolean {
  let digit = minimum;
  while (digit >= 10 && digit % 10 === 0) {
    digit /= 10;
  }
  return digit >= 1 && digit <= 9 && minimum >= leastMinimum && minimum <= mostMinimum;
}

function sharesRefusal(options: Options): LaunchSettingsRefusal | undefined {
  const shares = shareNames.flatMap((name) => numberOf(options, name) ?? []);
  const total = shares.reduce((sum, value) => sum + value, 0);
  const isWhole = shares.every((value) => value > 0 && value % 100 === 0);
  return isWhole && total === 10_000 ? undefined : "tax_shares";
}

// A recipient exactly with its share.
function recipientRefusal(options: Options): LaunchSettingsRefusal | undefined {
  const hasShare = options["recipientShareBps"] !== undefined;
  const hasRecipient = options["taxRecipient"] !== undefined;
  return hasShare === hasRecipient ? undefined : "tax_shares";
}

function minimumRefusal(options: Options): LaunchSettingsRefusal | undefined {
  const minimum = numberOf(options, "dividendMinimum");
  const hasShare = options["dividendShareBps"] !== undefined;
  const isTaken = minimum === undefined ? !hasShare : hasShare && isMinimumForm(minimum);
  return isTaken ? undefined : "dividend_minimum";
}

/**
 * Whether a four.meme launch's settings go together (decision 0284): with no tax setting, a plain
 * token; with any, a buy and a sell rate of 1, 3, 5 or 10% each (`tax_rate`), shares of whole
 * percents, none of them 0, adding up to 100%, and a recipient exactly with its share
 * (`tax_shares`), and a dividend minimum exactly with the dividend's share, one digit from 1 to 9
 * followed by at least four zeros (`dividend_minimum`).
 */
export function checkFourmemeOptions(options: Options): true | LaunchSettingsRefusal {
  if (taxNames.every((name) => options[name] === undefined)) {
    return true;
  }
  const buy = numberOf(options, "buyTaxBps");
  const sell = numberOf(options, "sellTaxBps");
  if (buy === undefined || sell === undefined || !taxRatesBps.has(buy) || !taxRatesBps.has(sell)) {
    return "tax_rate";
  }
  return sharesRefusal(options) ?? recipientRefusal(options) ?? minimumRefusal(options) ?? true;
}

/** A tax as four.meme's create request takes it: rates and shares in whole percent. */
export type ApiTaxInfo = Readonly<Record<string, number | string>>;

// The dividend minimum the recorded taxes without a dividend sent, which their templates leave out.
const unusedMinimum = 100_000;

function recipientOf(options: Options): Address | undefined {
  const account = accountRefSchema.safeParse(options["taxRecipient"]);
  const address = account.success
    ? parseEvmAddress(accountRefParts(account.data).address)
    : undefined;
  return address?.ok === true ? address.value : undefined;
}

/** The tax of a launch as four.meme's create request names it; absent for a plain token. */
export function apiTaxInfoOf(options: Options): ApiTaxInfo | undefined {
  const buy = numberOf(options, "buyTaxBps");
  const sell = numberOf(options, "sellTaxBps");
  if (buy === undefined || sell === undefined) {
    return undefined;
  }
  // The charity shares go only when given, as the recorded creates sent them; the others always.
  const shares = Object.fromEntries(
    Object.entries(shareFields).flatMap(([name, field]) => {
      const given = numberOf(options, name);
      return given === undefined && charityFields.has(field) ? [] : [[field, (given ?? 0) / 100]];
    }),
  );
  return {
    feeRate: buy / 100,
    feeRateSell: sell / 100,
    ...shares,
    recipientAddress: recipientOf(options) ?? "",
    minSharing: numberOf(options, "dividendMinimum") ?? unusedMinimum,
  };
}

function taxOptionsOf(tax: TemplateTax, chain: ChainRef): Options {
  const shares: readonly (readonly [string, number])[] = [
    ["burnShareBps", tax.burnPercent],
    ["dividendShareBps", tax.dividendPercent],
    ["liquidityShareBps", tax.liquidityPercent],
    ["recipientShareBps", tax.recipientPercent],
    ["giggleCharityShareBps", tax.giggleCharityPercent],
    ["binanceCharityShareBps", tax.binanceCharityPercent],
  ];
  return {
    buyTaxBps: tax.buyPercent * 100,
    sellTaxBps: tax.sellPercent * 100,
    ...Object.fromEntries(
      shares.flatMap(([name, percent]) => (percent > 0 ? [[name, percent * 100]] : [])),
    ),
    ...(tax.recipient === undefined ? {} : { taxRecipient: `${chain}:${tax.recipient}` }),
    ...(tax.dividendMinimum === undefined ? {} : { dividendMinimum: Number(tax.dividendMinimum) }),
  };
}

/**
 * The settings a template writes, as the launch names them, with the label four.meme keeps off
 * chain: the tax recipient as its account id on the chain.
 */
export function optionsOfTemplate(template: Template, label: string, chain: ChainRef): Options {
  return {
    label,
    antiSniperFee: template.antiSniperFee,
    ...(template.tax === undefined ? {} : taxOptionsOf(template.tax, chain)),
  };
}
