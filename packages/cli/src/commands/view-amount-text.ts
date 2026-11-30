import type { Amount } from "@binference/chain";
import { displayOutsideText, type Formatter } from "@binference/i18n";
import type { IntentView } from "@binference/protocol";

// As a card shows a token's symbol: set by whoever deployed the token, so cut and made visible.
const symbolLength = 16;

/**
 * An amount of an intent as the terminal shows it, in its asset's decimals and symbol from the
 * view's assets, or in base units and the asset's id when the view does not name the asset.
 */
export function viewAmountText(formatter: Formatter, view: IntentView, amount: Amount): string {
  const info = view.assets[amount.asset];
  return info === undefined
    ? `${String(amount.base)} ${amount.asset}`
    : `${formatter.tokenAmount(amount.base, info.decimals)} ${displayOutsideText(info.symbol, symbolLength)}`;
}
