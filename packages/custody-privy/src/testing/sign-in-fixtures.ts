import { type Hex, recoverMessageAddress } from "viem";
import type { CeilingRequest, CeilingSignIn } from "../ceiling/ceiling.js";

/** The tests' launchpad sign-in: four.meme's prefix and six bytes of nonce (decision 0477). */
export const testSignIn: CeilingSignIn = {
  venue: "fourmeme",
  prefix: "You are sign in Meme ",
  mostBytes: 27n,
};

/** The tests' sign-in message with a nonce, as the launchpad's API would give it. */
export function signInMessage(nonce: string): string {
  return `${testSignIn.prefix}${nonce}`;
}

/** The request with the tests' sign-in in its first chain's launch rules, which it must hold. */
export function withSignIn(request: CeilingRequest): CeilingRequest {
  const [first, ...rest] = request.chains;
  if (first?.launch === undefined) {
    return request;
  }
  const launch = { ...first.launch, signIns: [testSignIn] };
  return { ...request, chains: [{ ...first, launch }, ...rest] };
}

/** Whether an EIP-191 signature over the message is the address's, in any case. */
export async function isSignedInBy(
  signature: string,
  asked: { readonly message: string; readonly address: string },
): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    return false;
  }
  const signer = await recoverMessageAddress({
    message: asked.message,
    signature: `0x${signature.slice(2)}` satisfies Hex,
  });
  return signer.toLowerCase() === asked.address.toLowerCase();
}
