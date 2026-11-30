import { BinferenceError, type Random } from "@binference/plugin-sdk";
import { findCreate2Salt } from "@binference/plugin-sdk/evm";
import { type Address, concat, getContractAddress, type Hex, keccak256 } from "viem";

// Flap's Portal makes each token with CREATE2 as a minimal proxy of the token kind's
// implementation, and takes a tax token only at an address that ends in 7777 and a token with no
// tax only at one that ends in 8888 on BNB Smart Chain (Flap's developer docs, "Find the salt").
// The proxy's creation code, around the implementation's address:
const proxyHead: Hex = "0x3d602d80600a3d3981f3363d3d373d3d3d363d73";
const proxyTail: Hex = "0x5af43d82803e903d91602b57fd5bf3";

/** The kinds of token a Flap launch makes: a tax token, or a token with no tax. */
export type FlapTokenKind = "taxed" | "plain";

// The address's last two bytes, by the token's kind.
const suffixes: { readonly [K in FlapTokenKind]: readonly [number, number] } = {
  taxed: [0x77, 0x77],
  plain: [0x88, 0x88],
};

/** The Portal that makes a token, and the implementation the token is a proxy of. */
export interface TokenMaker {
  readonly portal: Address;
  readonly implementation: Address;
}

/** The hash of the token's creation code, which its address commits to. */
function creationHash(maker: TokenMaker): Hex {
  return keccak256(concat([proxyHead, maker.implementation, proxyTail]));
}

/** The address the Portal gives a token launched with `salt`. */
export function tokenAddressOf(maker: TokenMaker, salt: Hex): Address {
  return getContractAddress({
    opcode: "CREATE2",
    from: maker.portal,
    salt,
    bytecodeHash: creationHash(maker),
  });
}

/** Whether a token at the address is one the Portal takes as a token of the kind. */
export function isVanityAddress(token: Address, kind: FlapTokenKind): boolean {
  return token.toLowerCase().endsWith(kind === "taxed" ? "7777" : "8888");
}

/** A salt and the token's address it gives. */
export interface FoundSalt {
  readonly salt: Hex;
  readonly token: Address;
}

/**
 * Finds a salt whose token of the kind ends as the Portal takes it, off line, as
 * {@link findCreate2Salt} searches. None found, which does not happen in practice, throws
 * `flap.no_salt`; an aborted signal rejects with its reason at the next turn.
 */
export async function findTokenSalt(
  maker: TokenMaker,
  options: { readonly kind: FlapTokenKind; readonly random: Random; readonly signal: AbortSignal },
): Promise<FoundSalt> {
  const suffix = suffixes[options.kind];
  const search = { deployer: maker.portal, initCodeHash: creationHash(maker), suffix };
  const found = await findCreate2Salt(search, options);
  if (found === undefined) {
    throw new BinferenceError({
      code: "flap.no_salt",
      message: "No salt gives a Flap token address that ends as the Portal takes it; launch again.",
    });
  }
  return { salt: found.salt, token: found.address };
}

/** The Portal's `TokenVersion` of a token of the kind: `TOKEN_TAXED_V3` or `TOKEN_V3_PERMIT`. */
export const tokenVersions: { readonly [K in FlapTokenKind]: number } = { taxed: 6, plain: 7 };

/** The kind of a token of the Portal's `TokenVersion`; undefined for any version this venue makes none of. */
export function kindOfVersion(version: number): FlapTokenKind | undefined {
  if (version === tokenVersions.taxed) {
    return "taxed";
  }
  return version === tokenVersions.plain ? "plain" : undefined;
}
