import type { JsonValue } from "@binference/plugin-sdk";
import { callAbiJson, decodeCall } from "@binference/plugin-sdk/evm";
import { encodeFunctionData, getAbiItem, type Hex, parseAbi } from "viem";

// The Portal's salt lock, as Flap's developer docs declare it ("Launch Tokens", "Lock the salt",
// read 2026-11-28): it reserves a salt for the token version, so only the caller launches with it.
// Its value must equal `SALT_LOCK_FEE()`; a version other than the salt's token's reverts.
const lockAbi = parseAbi(["function lockSalt(bytes32 salt, uint8 tokenVersion) payable"]);

/** The arguments of a `lockSalt` call. */
export interface LockSaltArgs {
  readonly salt: Hex;
  /** `TOKEN_TAXED_V3` (6) or `TOKEN_V3_PERMIT` (7). */
  readonly tokenVersion: number;
}

/** The Portal's `lockSalt`, a launch's step before its create call, as its JSON ABI. */
export const lockSaltFunctionJson: JsonValue = callAbiJson(
  getAbiItem({ abi: lockAbi, name: "lockSalt" }),
);

/** The calldata of `lockSalt(salt, tokenVersion)`. */
export function lockSaltCallData(args: LockSaltArgs): Hex {
  return encodeFunctionData({
    abi: lockAbi,
    functionName: "lockSalt",
    args: [args.salt, args.tokenVersion],
  });
}

/** The arguments of a `lockSalt` call; undefined for any other calldata, or bytes after them. */
export function lockSaltArgsOf(data: Hex): LockSaltArgs | undefined {
  const decoded = decodeCall(lockAbi, data);
  if (!decoded.ok || decoded.value.functionName !== "lockSalt") {
    return undefined;
  }
  const [salt, tokenVersion] = decoded.value.args;
  const args = { salt, tokenVersion };
  return lockSaltCallData(args) === data.toLowerCase() ? args : undefined;
}
