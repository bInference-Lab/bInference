import { recoverMessageSigner } from "@binference/chain-evm";
import type { LaunchpadSignInRequest } from "@binference/chain/sign-in";
import { BinferenceError } from "@binference/core";
import type { PrivyWallet } from "./privy-wallet.js";

/**
 * The custodian's signature of a launchpad's sign-in, once it recovers (EIP-191) to the wallet
 * asked to sign the request's message. Any other signature throws `custody.signed_other_message`,
 * so no signature of another key or another message reaches the launchpad.
 */
export function checkedSignIn(
  request: LaunchpadSignInRequest,
  wallet: PrivyWallet,
  signature: string,
): string {
  const signer = recoverMessageSigner(request.message, signature);
  if (!signer.ok || signer.value !== wallet.address) {
    throw new BinferenceError({
      code: "custody.signed_other_message",
      message: "The custodian answered a signature of another message, or one made by another key.",
      details: { intent: request.intent },
    });
  }
  return signature;
}
