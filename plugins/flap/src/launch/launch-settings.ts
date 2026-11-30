import {
  accountRefParts,
  accountRefSchema,
  BinferenceError,
  type LaunchOption,
  type LaunchOptionValue,
  type LaunchSettingsRefusal,
} from "@binference/plugin-sdk";
import { parseEvmAddress } from "@binference/plugin-sdk/evm";
import { type Address, zeroAddress } from "viem";
import type { FlapTokenKind } from "./vanity-salt.js";

/** A launch's settings by name, as the host checked them against the declaration. */
type Options = Readonly<Record<string, LaunchOptionValue>>;

// The Portal refuses a tax rate above 10%, or one from 0.01% to 0.99%, a tax token with no tax on
// either side, a tax that lasts more than 100 years, an anti-farmer wait over 365 days or one that
// does not end before the tax, and a dividend minimum under 10,000 tokens (read on BNB Smart Chain
// on 2026-11-30). A dividend minimum above the supply of a billion tokens pays no one.
const mostTaxBps = 1_000;
const leastTaxBps = 100;
const mostTaxDays = 36_500;
const mostAntiFarmerHours = 8_760;
const leastDividendTokens = 10_000;
const supplyTokens = 1_000_000_000;
const wholeShareBps = 10_000;

/**
 * The settings of a Flap launch (decisions 0271 and 0480): the token's kind, taxed by default; a
 * taxed token's buy and sell tax, how many days it lasts, the shares of it burned, paid to holders
 * as dividends and added to the pool's liquidity, who receives what is left, the dividends' least
 * holding and token, each token by its lower-case word and shown by its symbol as the registry
 * writes it, the anti-farmer wait and a commission receiver; a plain token's dividends' least
 * holding; whether the launch locks its token's address first; and whether a holder gate keeps
 * the curve to holders of the collection the quote works out. A setting a launch leaves out
 * is none: no wait, dividends in the pair. A share is 0 when left out, so one sent as 0, as decision
 * 0271's launches send the burned share, is the same launch. Nothing picks a tax for the owner.
 */
export function flapLaunchOptionsOf(
  dividendWords: readonly string[],
  dividendLabels: ReadonlyMap<string, string> = new Map(),
): readonly LaunchOption[] {
  const labels = dividendWords.flatMap((word) => {
    const label = dividendLabels.get(word);
    return label === undefined ? [] : [[word, label] as const];
  });
  return [
    { name: "tokenKind", type: "choice", choices: ["taxed", "plain"], default: "taxed" },
    { name: "buyTaxBps", type: "bps", max: mostTaxBps, isOptional: true },
    { name: "sellTaxBps", type: "bps", max: mostTaxBps, isOptional: true },
    { name: "taxRecipient", type: "account", isOptional: true },
    { name: "burnShareBps", type: "bps", default: 0 },
    { name: "dividendShareBps", type: "bps", default: 0 },
    { name: "liquidityShareBps", type: "bps", default: 0 },
    {
      name: "dividendMinimum",
      type: "count",
      min: leastDividendTokens,
      max: supplyTokens,
      isOptional: true,
    },
    {
      name: "dividendToken",
      type: "choice",
      choices: ["self", ...dividendWords],
      ...(labels.length === 0 ? {} : { choiceLabels: Object.fromEntries(labels) }),
      isOptional: true,
    },
    { name: "antiFarmerHours", type: "count", min: 1, max: mostAntiFarmerHours, isOptional: true },
    { name: "taxDays", type: "count", min: 1, max: mostTaxDays, isOptional: true },
    { name: "commissionReceiver", type: "account", isOptional: true, isOutsideOnly: true },
    { name: "saltLock", type: "flag", default: false },
    { name: "agentGate", type: "flag", default: false },
    { name: "agentGateCollection", type: "account", isWorkedOut: true },
  ];
}

// The settings only a taxed token takes, and the shares of its tax, which are 0 when not taken.
const taxNames = [
  "buyTaxBps",
  "sellTaxBps",
  "taxDays",
  "taxRecipient",
  "dividendToken",
  "antiFarmerHours",
  "commissionReceiver",
] as const;
const shareNames = ["burnShareBps", "dividendShareBps", "liquidityShareBps"] as const;

const numberOf = (options: Options, name: string): number => {
  const value = options[name];
  return typeof value === "number" ? value : 0;
};

const isGiven = (options: Options, name: string): boolean => options[name] !== undefined;

// An account setting's address on its chain; undefined for none, or one that is no EVM account.
function addressOf(options: Options, name: string): Address | undefined {
  const account = accountRefSchema.safeParse(options[name]);
  const address = account.success
    ? parseEvmAddress(accountRefParts(account.data).address)
    : undefined;
  return address?.ok === true ? address.value : undefined;
}

const isRate = (bps: number): boolean => bps === 0 || (bps >= leastTaxBps && bps <= mostTaxBps);

// A taxed token names both rates, each 0 or from 1% to 10%, some tax, and how long it lasts.
function hasTax(options: Options): boolean {
  const names = ["buyTaxBps", "sellTaxBps", "taxDays"];
  const [buy = 0, sell = 0] = names.map((name) => numberOf(options, name));
  return (
    names.every((name) => isGiven(options, name)) && isRate(buy) && isRate(sell) && buy + sell > 0
  );
}

// The shares fit in the whole tax, and the tax recipient is named when some is left for it. One
// named with none left is written as decision 0271 writes it, and receives nothing.
function sharesRefusal(options: Options): LaunchSettingsRefusal | undefined {
  const shares = shareNames
    .map((name) => numberOf(options, name))
    .reduce((sum, bps) => sum + bps, 0);
  if (shares > wholeShareBps) {
    return "shares_over";
  }
  return shares < wholeShareBps && !isGiven(options, "taxRecipient")
    ? "recipient_needed"
    : undefined;
}

// Dividends need their least holding; with none, no dividend setting is used.
function dividendRefusal(options: Options): LaunchSettingsRefusal | undefined {
  const pays = numberOf(options, "dividendShareBps") > 0;
  if (pays && !isGiven(options, "dividendMinimum")) {
    return "dividend_minimum_needed";
  }
  const namesSome = isGiven(options, "dividendMinimum") || isGiven(options, "dividendToken");
  return !pays && namesSome ? "dividend_unused" : undefined;
}

// The anti-farmer wait ends at least a day before the tax does: the Portal refuses a wait one hour
// longer, and a one-day tax takes none (read on BNB Smart Chain on 2026-11-30, from 1 to 366 days).
function farmerRefusal(options: Options): LaunchSettingsRefusal | undefined {
  const hours = numberOf(options, "antiFarmerHours");
  const most = (numberOf(options, "taxDays") - 1) * 24;
  return hours > most ? "anti_farmer_too_long" : undefined;
}

// A plain token takes no tax setting and no share, and pays its dividends from a least holding it
// names.
function plainRefusal(options: Options): true | LaunchSettingsRefusal {
  const isTaxed = taxNames.some((name) => isGiven(options, name));
  if (isTaxed || shareNames.some((name) => numberOf(options, name) > 0)) {
    return "tax_unused";
  }
  return isGiven(options, "dividendMinimum") ? true : "dividend_minimum_needed";
}

const isZeroAccount = (options: Options, name: string): boolean =>
  addressOf(options, name) === zeroAddress;

/**
 * Whether the Portal takes a launch's settings together (decisions 0284 and 0480), or the refusal
 * that names the owner's next step: a plain token with a tax setting or a share, or with no
 * dividend minimum; a taxed token with no full tax, shares over the whole tax, no tax recipient
 * while some of the tax is left for it, dividends with no least holding or a dividend setting with
 * no dividends, or an anti-farmer wait that does not end at least a day before the tax; or an
 * account that names the zero address.
 */
export function flapOptionsRefusal(options: Options): true | LaunchSettingsRefusal {
  if (isZeroAccount(options, "taxRecipient") || isZeroAccount(options, "commissionReceiver")) {
    return "zero_address";
  }
  if (options["tokenKind"] === "plain") {
    return plainRefusal(options);
  }
  if (!hasTax(options)) {
    return "tax_needed";
  }
  return sharesRefusal(options) ?? dividendRefusal(options) ?? farmerRefusal(options) ?? true;
}

/** A taxed token's tax as its create call writes it; a share left out is 0. */
export interface FlapTax {
  readonly buyTaxBps: number;
  readonly sellTaxBps: number;
  readonly taxDays: number;
  readonly burnShareBps: number;
  readonly dividendShareBps: number;
  readonly liquidityShareBps: number;
  /** The zero address for none, which only shares that leave nothing for it allow. */
  readonly taxRecipient: Address;
  readonly antiFarmerHours: number;
  /** The zero address for none. */
  readonly commissionReceiver: Address;
}

/** A Flap launch's settings, as its create call writes them. */
export interface FlapLaunchSettings {
  readonly kind: FlapTokenKind;
  /** A taxed token's tax; undefined for a plain token. */
  readonly tax: FlapTax | undefined;
  /** The least holding that earns dividends, in whole tokens; 0 for a token that pays none. */
  readonly dividendMinimum: number;
  /** What dividends are paid in: `pair`, `self`, or a registry token's word. */
  readonly dividendToken: string;
  /** The collection the holder gate names; undefined for no gate. */
  readonly gate: Address | undefined;
}

function taxOf(options: Options): FlapTax {
  return {
    buyTaxBps: numberOf(options, "buyTaxBps"),
    sellTaxBps: numberOf(options, "sellTaxBps"),
    taxDays: numberOf(options, "taxDays"),
    burnShareBps: numberOf(options, "burnShareBps"),
    dividendShareBps: numberOf(options, "dividendShareBps"),
    liquidityShareBps: numberOf(options, "liquidityShareBps"),
    taxRecipient: addressOf(options, "taxRecipient") ?? zeroAddress,
    antiFarmerHours: numberOf(options, "antiFarmerHours"),
    commissionReceiver: addressOf(options, "commissionReceiver") ?? zeroAddress,
  };
}

/**
 * A launch's settings, read from the values the host checked against the declaration, with the
 * holder gate's collection the quote worked out: none before. Settings the Portal does not take
 * together throw `flap.bad_settings` before anything is read or built.
 */
export function flapSettingsOf(options: Options): FlapLaunchSettings {
  if (flapOptionsRefusal(options) !== true) {
    throw new BinferenceError({
      code: "flap.bad_settings",
      message: "Flap does not take these launch settings together.",
    });
  }
  const kind = options["tokenKind"] === "plain" ? "plain" : "taxed";
  const word = options["dividendToken"];
  return {
    kind,
    tax: kind === "taxed" ? taxOf(options) : undefined,
    dividendMinimum: numberOf(options, "dividendMinimum"),
    dividendToken: typeof word === "string" ? word : "pair",
    gate: options["agentGate"] === true ? addressOf(options, "agentGateCollection") : undefined,
  };
}

/** Whether the launch locks its token's address before its create call. */
export const isSaltLocked = (options: Options): boolean => options["saltLock"] === true;

/** Whether the launch asks for a holder gate. */
export const isGated = (options: Options): boolean => options["agentGate"] === true;
