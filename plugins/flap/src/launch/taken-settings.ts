import type { ChainRef, LaunchOption, LaunchOptionValue } from "@binference/plugin-sdk";
import { zeroAddress } from "viem";
import {
  type FlapLaunchSettings,
  type FlapTax,
  flapLaunchOptionsOf,
  flapSettingsOf,
} from "./launch-settings.js";

/** A launch's settings by name, as a request gives them and a decoder reads them back. */
export type LaunchOptions = Readonly<Record<string, LaunchOptionValue>>;

/** What a create call's settings are read with: the chain and its dividend tokens' words. */
export interface ReadContext {
  readonly chain: ChainRef;
  readonly dividendWords: readonly string[];
}

const noShares = { burnShareBps: 0, dividendShareBps: 0, liquidityShareBps: 0 };

// A setting that is given only when it is not none.
const someOf = (name: string, value: number): LaunchOptions => (value > 0 ? { [name]: value } : {});

function taxOptionsOf(settings: FlapLaunchSettings, tax: FlapTax, chain: ChainRef): LaunchOptions {
  const pays = tax.dividendShareBps > 0;
  const word = settings.dividendToken === "pair" ? {} : { dividendToken: settings.dividendToken };
  const isNamed = tax.taxRecipient !== zeroAddress;
  const isCommission = tax.commissionReceiver !== zeroAddress;
  return {
    buyTaxBps: tax.buyTaxBps,
    sellTaxBps: tax.sellTaxBps,
    taxDays: tax.taxDays,
    burnShareBps: tax.burnShareBps,
    dividendShareBps: tax.dividendShareBps,
    liquidityShareBps: tax.liquidityShareBps,
    ...(pays ? { dividendMinimum: settings.dividendMinimum, ...word } : {}),
    ...(isNamed ? { taxRecipient: `${chain}:${tax.taxRecipient}` } : {}),
    ...someOf("antiFarmerHours", tax.antiFarmerHours),
    ...(isCommission ? { commissionReceiver: `${chain}:${tax.commissionReceiver}` } : {}),
  };
}

// A launch's settings as a create call writes them, by name, each account as its account id on the
// chain: every setting a request would give for them, a plain token's shares 0, but the lock, which
// the host reads from the plan (decision 0480).
function optionsOfSettings(settings: FlapLaunchSettings, chain: ChainRef): LaunchOptions {
  const { gate, tax } = settings;
  const collection = gate === undefined ? {} : { agentGateCollection: `${chain}:${gate}` };
  const common = { tokenKind: settings.kind, agentGate: gate !== undefined };
  return tax === undefined
    ? { ...common, ...noShares, dividendMinimum: settings.dividendMinimum, ...collection }
    : { ...common, ...taxOptionsOf(settings, tax, chain), ...collection };
}

// A number setting within its declared bounds, a choice one of its words.
function fits(option: LaunchOption, value: LaunchOptionValue | undefined): boolean {
  if (value === undefined || typeof value !== "number") {
    return (
      value === undefined || option.choices === undefined || option.choices.includes(`${value}`)
    );
  }
  return Number.isInteger(value) && value >= (option.min ?? 0) && value <= (option.max ?? Infinity);
}

/**
 * The settings a create call writes, when the launcher would build that same call for them: each
 * within its declaration and taken together, read again as a request's would be. Undefined
 * otherwise.
 */
export function readBackSettings(
  written: FlapLaunchSettings,
  context: ReadContext,
): { readonly settings: FlapLaunchSettings; readonly options: LaunchOptions } | undefined {
  const options = optionsOfSettings(written, context.chain);
  const declared = flapLaunchOptionsOf(context.dividendWords);
  if (!declared.every((option) => fits(option, options[option.name]))) {
    return undefined;
  }
  try {
    return { settings: flapSettingsOf(options), options };
  } catch {
    return undefined;
  }
}
