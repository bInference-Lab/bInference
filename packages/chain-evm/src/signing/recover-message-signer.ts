import { err, type Result } from "@binference/core";
import { type Address, hashMessage, hexToNumber, isHex, size, slice } from "viem";
import { recoverSigner } from "./recover-signer.js";

/**
 * Recovers the address that signed a personal message (EIP-191, version `0x45`), as a wallet's
 * `personal_sign` signs the message's UTF-8 bytes: a 65-byte `r`, `s` and `v`, with `v` 27 or 28,
 * or 0 or 1. Any other signature is malformed, as one with a high `s` is.
 */
export function recoverMessageSigner(
  message: string,
  signature: string,
): Result<Address, "malformed_signature"> {
  if (!isHex(signature, { strict: true }) || size(signature) !== 65) {
    return err("malformed_signature");
  }
  const v = hexToNumber(slice(signature, 64, 65));
  return recoverSigner(hashMessage(message), {
    r: slice(signature, 0, 32),
    s: slice(signature, 32, 64),
    yParity: v >= 27 ? v - 27 : v,
  });
}
