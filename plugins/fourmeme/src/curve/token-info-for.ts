import type { AccountRef, AssetRef } from "@binference/plugin-sdk";
import { type CurveChainSetup, curveTokenOn } from "@binference/plugin-sdk/evm";
import type { Address } from "viem";
import type { TokenInfo } from "../manager/helper-calls.js";
import { managerReadOf, readTokenInfo } from "../manager/read-manager.js";
import type { VenueParts } from "../venue-parts.js";

/** A token as Helper3 told of it: its chain, its address, its info and the registry's manager. */
export interface ReadToken {
  readonly setup: CurveChainSetup;
  readonly token: Address;
  readonly info: TokenInfo;
  /** The registry's TokenManager2 on the token's chain. */
  readonly manager: Address;
}

/**
 * Helper3's `getTokenInfo` of an asked token at the latest block, undefined for an asset that is no
 * ERC-20 token of a chain the venue trades on. A contract that cannot be read throws.
 */
export async function tokenInfoFor(
  asked: { readonly token: AssetRef; readonly contracts: Readonly<Record<string, AccountRef>> },
  parts: VenueParts,
  signal: AbortSignal,
): Promise<ReadToken | undefined> {
  signal.throwIfAborted();
  const held = curveTokenOn(asked.token, parts.setups);
  if (held === undefined) {
    return undefined;
  }
  const read = managerReadOf(held.setup, asked.contracts, signal);
  return { ...held, info: await readTokenInfo(read, held.token), manager: read.manager };
}
