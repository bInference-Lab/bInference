import type { AccountRef, ChainRef, RegisteredChain } from "@binference/chain";
import {
  createEvmTxSimulator,
  erc20AssetRef,
  evmAccountRef,
  parseEvmAddress,
} from "@binference/chain-evm";
import type { FlapLaunchChain } from "@binference/flap";
import type { ChainReads } from "./chain-reads.js";

// The account of the chain's Flap contract of that name, if its registry lists one.
function flapAccountOf(
  chain: RegisteredChain,
  read: ChainReads,
  name: string,
): AccountRef | undefined {
  const item = chain.definition.contracts.find(
    (entry) => entry.venue === "flap" && entry.name === name,
  );
  const address = item === undefined ? undefined : parseEvmAddress(item.address);
  return address?.ok === true ? evmAccountRef(read.evm, address.value) : undefined;
}

/**
 * Flap launches on each chain the engine reads whose registry lists Flap's Tax Token V3 and
 * Standard Token V3 implementations and its SwapRegistry, with a simulator over the chain's RPC
 * failover for its dry runs (decisions 0271 and 0480), the registry's gate collection, and every
 * registry token of the chain as a tax token's dividend token, which the quote
 * holds to the SwapRegistry.
 */
export function flapLaunchChainsOf(
  chains: readonly RegisteredChain[],
  reads: ReadonlyMap<ChainRef, ChainReads>,
): readonly FlapLaunchChain[] {
  return chains.flatMap((chain) => {
    const read = reads.get(chain.ref);
    if (read === undefined) {
      return [];
    }
    const one = (name: string) => flapAccountOf(chain, read, name);
    const taxTokenImplementation = one("tax-token-v3-implementation");
    const plainTokenImplementation = one("standard-token-v3-implementation");
    const swapRegistry = one("swap-registry");
    const gateCollection = one("gate-collection");
    if (
      taxTokenImplementation === undefined ||
      plainTokenImplementation === undefined ||
      swapRegistry === undefined
    ) {
      return [];
    }
    const dividendTokens = chain.definition.tokens.flatMap((token) => {
      const address = parseEvmAddress(token.address);
      return address.ok
        ? [{ symbol: token.symbol, token: erc20AssetRef(read.evm, address.value) }]
        : [];
    });
    return [
      {
        chain: chain.ref,
        simulator: createEvmTxSimulator({ rpc: read.rpc, chain: read.evm }),
        taxTokenImplementation,
        plainTokenImplementation,
        swapRegistry,
        ...(gateCollection === undefined ? {} : { gateCollection }),
        dividendTokens,
      },
    ];
  });
}
