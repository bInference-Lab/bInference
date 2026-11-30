import type { JsonValue } from "@binference/plugin-sdk";
import { callAbiJson, decodeCall } from "@binference/plugin-sdk/evm";
import { type Address, encodeFunctionData, getAbiItem, type Hex, parseAbi } from "viem";

// The Portal's launch call of a token with no tax, as Flap's developer docs declare it ("Launch
// Tokens", read 2026-11-28) and the Portal takes it on BNB Smart Chain (v5.27.2, read 2026-11-30):
// `newTokenV7` with four fee slots in place of `newTokenV6`'s beneficiary and shares. Enums travel
// as `uint8`; the ABI encodes by position.
const plainLaunchAbi = parseAbi([
  "struct FeeConfig { uint8 feeType; uint16 bps; address marketingAddress; address dividendToken; uint256 minimumShareBalance; }",
  "struct NewTokenV7Params { string name; string symbol; string meta; uint8 dexThresh; bytes32 salt; uint8 migratorType; address quoteToken; uint256 quoteAmt; bytes permitData; bytes32 extensionID; bytes extensionData; uint8 dexId; uint16 buyTaxRate; uint16 sellTaxRate; uint64 taxDuration; uint64 antiFarmerDuration; address commissionReceiver; uint8 tokenVersion; FeeConfig[4] feeConfigs; }",
  "function newTokenV7(NewTokenV7Params params) payable returns (address token)",
]);

/** One fee slot of a `newTokenV7` call: where a share of the token's revenue goes. */
export interface FeeConfig {
  /** `NONE` (0), `MARKETING_OR_VAULT` (1), `DIVIDEND` (2), `DEFLATION` (3) or `LP_BPS` (4). */
  readonly feeType: number;
  readonly bps: number;
  readonly marketingAddress: Address;
  readonly dividendToken: Address;
  /** The least balance a holder needs for dividends, in base units of the token. */
  readonly minimumShareBalance: bigint;
}

/** The arguments of a `newTokenV7` call, as the Portal reads them. */
export interface NewPlainTokenArgs {
  readonly name: string;
  readonly symbol: string;
  /** The metadata's IPFS CID, which Flap's upload API answered. */
  readonly meta: string;
  readonly dexThresh: number;
  readonly salt: Hex;
  readonly migratorType: number;
  /** The asset the token trades against; the zero address for the chain's coin. */
  readonly quoteToken: Address;
  /** The first buy's spend in the quote token, in base units; 0 for none. */
  readonly quoteAmt: bigint;
  readonly permitData: Hex;
  readonly extensionID: Hex;
  readonly extensionData: Hex;
  readonly dexId: number;
  readonly buyTaxRate: number;
  readonly sellTaxRate: number;
  /** In seconds. */
  readonly taxDuration: bigint;
  /** In seconds. */
  readonly antiFarmerDuration: bigint;
  readonly commissionReceiver: Address;
  readonly tokenVersion: number;
  readonly feeConfigs: readonly [FeeConfig, FeeConfig, FeeConfig, FeeConfig];
}

/** The Portal's `newTokenV7`, the create call of a token with no tax, as its JSON ABI. */
export const newPlainTokenFunctionJson: JsonValue = callAbiJson(
  getAbiItem({ abi: plainLaunchAbi, name: "newTokenV7" }),
);

/** The calldata of `newTokenV7(args)`. */
export function newPlainTokenCallData(args: NewPlainTokenArgs): Hex {
  return encodeFunctionData({ abi: plainLaunchAbi, functionName: "newTokenV7", args: [args] });
}

/**
 * The arguments of a `newTokenV7` call; undefined for any other calldata, and for calldata that is
 * not exactly their encoding, such as one with bytes after them.
 */
export function newPlainTokenArgsOf(data: Hex): NewPlainTokenArgs | undefined {
  const decoded = decodeCall(plainLaunchAbi, data);
  const args =
    decoded.ok && decoded.value.functionName === "newTokenV7" ? decoded.value.args[0] : undefined;
  return args !== undefined && newPlainTokenCallData(args) === data.toLowerCase()
    ? args
    : undefined;
}
