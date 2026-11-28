import { decodeErrorResult, type Hex, parseAbi } from "viem";

// TokenManager2 reverts with `Error(string)`. The short reasons below are the ones four.meme's
// trade guide and its integration skill's error list document, each seen on chain where a fork
// could make it on 2026-11-28 (`GW`, `ZA`, `More BNB`, `Slippage`).
const errorAbi = parseAbi(["error Error(string reason)"]);

/** Each documented reason, by the refusal the venue names it. */
const refusalReasons = {
  GW: "amount_unaligned",
  ZA: "zero_recipient",
  TO: "pair_recipient",
  Slippage: "slippage",
  "More BNB": "short_value",
  FR: "fee_rate_high",
  SO: "order_too_small",
  A: "x_mode_call",
} as const;

/**
 * Why TokenManager2 refused a trade, by the reason it reverted with: an amount not whole gwei
 * (`GW`), a zero or pool recipient (`ZA`, `TO`), less out than the minimum (`Slippage`), less coin
 * sent than the funds (`More BNB`), a router fee above 5% (`FR`), a sale whose price does not pass
 * its fee (`SO`), and an X Mode token bought through a plain call (`A`).
 */
export type ManagerRefusal = (typeof refusalReasons)[keyof typeof refusalReasons];

function isReason(reason: string): reason is keyof typeof refusalReasons {
  return Object.hasOwn(refusalReasons, reason);
}

/** The refusal revert data names; any other revert, or data outside its shape, is undefined. */
export function managerRefusalOf(data: Hex): ManagerRefusal | undefined {
  try {
    const { args } = decodeErrorResult({ abi: errorAbi, data });
    const [reason] = args;
    return isReason(reason) ? refusalReasons[reason] : undefined;
  } catch {
    return undefined;
  }
}
