import type { LaunchLog } from "@binference/plugin-sdk";
import { decodeLog } from "@binference/plugin-sdk/evm";
import { type Address, type DecodeEventLogReturnType, parseAbi, toEventSelector } from "viem";

// TokenManager2's events a launch and its curve write, as four.meme's trade guide lists them, none
// indexed, each read in a launch transaction on BNB Smart Chain on 2026-11-28. A launch writes
// `TokenCreate` and, for its creator's first buy, `TokenPurchase`; `TradeStop` ends the curve's
// trading once it sold out, and `LiquidityAdded` moves the token to its pool. No event names the
// asset the curve trades against.
const managerEvents = parseAbi([
  "event TokenCreate(address creator, address token, uint256 requestId, string name, string symbol, uint256 totalSupply, uint256 launchTime, uint256 launchFee)",
  "event TokenPurchase(address token, address account, uint256 price, uint256 amount, uint256 cost, uint256 fee, uint256 offers, uint256 funds)",
  "event TradeStop(address token)",
  "event LiquidityAdded(address base, uint256 offers, address quote, uint256 funds)",
]);

/** The ids of TokenManager2's events the launch feed reads, as lowercase topic0 hex. */
export const managerEventIds: readonly string[] = managerEvents.map((event) =>
  toEventSelector(event).toLowerCase(),
);

/** One TokenManager2 event the venue reads, with its log's index. */
export type ManagerEvent = { readonly index: number } & (
  | {
      readonly kind: "created";
      readonly token: Address;
      readonly creator: Address;
      readonly name: string;
      readonly symbol: string;
    }
  | { readonly kind: "bought"; readonly token: Address; readonly buyer: Address }
  | { readonly kind: "stopped"; readonly token: Address }
  | { readonly kind: "migrated"; readonly token: Address }
);

type Decoded = DecodeEventLogReturnType<typeof managerEvents>;

function eventOf(event: Decoded, index: number): ManagerEvent {
  if (event.eventName === "TokenCreate") {
    const { token, creator, name, symbol } = event.args;
    return { kind: "created", index, token, creator, name, symbol };
  }
  if (event.eventName === "TokenPurchase") {
    return { kind: "bought", index, token: event.args.token, buyer: event.args.account };
  }
  if (event.eventName === "TradeStop") {
    return { kind: "stopped", index, token: event.args.token };
  }
  return { kind: "migrated", index, token: event.args.base };
}

/** A log TokenManager2 wrote, as one of its events the venue reads; any other is undefined. */
export function managerEventOf(log: LaunchLog): ManagerEvent | undefined {
  const event = decodeLog(managerEvents, log);
  return event === undefined ? undefined : eventOf(event, log.index);
}
