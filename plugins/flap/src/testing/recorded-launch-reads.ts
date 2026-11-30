import { type Address, encodeFunctionData, type Hex, pad, parseAbi, zeroAddress } from "viem";
import { answerKeyAt, type PortalAnswer, recordedAnswers } from "./portal-fixtures.js";

// Answers of Flap's Portal, its SwapRegistry and the Agent or Real Person collection on BNB Smart
// Chain, read by `eth_call` at block 136599071 on 2026-11-30, as a launch's quote reads them.
const readsAbi = parseAbi([
  "function SALT_LOCK_FEE() view returns (uint256)",
  "function getQuoteTokenConfiguration(address quoteToken) view returns ((uint8,uint8,uint8,uint8,uint8))",
  "function quoteTokenCreationDisabled(address quoteToken) view returns (bool)",
  "function nftWhitelisted(address nft) view returns (bool)",
  "function isSwapSupported(address tokenIn, address tokenOut) view returns (bool)",
  "function isBlacklisted(address token) view returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

/** Flap's SwapRegistry on BSC. */
export const swapRegistryAddress: Address = "0x644A8f560138418bAD4EdEFC7c17878a3c2fBEB6";
/** Agent or Real Person, the collection the Portal lets gate a launch. */
export const gateCollectionAddress: Address = "0x92b7258e3Fa477cD7f8D806746793fA043F9500b";
/** A wallet that holds a Binance Account Bound Token, so Agent or Real Person counts one for it. */
export const gateHolderAddress: Address = "0xD57BBd836cF5bFB92A04f0Ddd5F069dCf0CF0547";
/** USDC on BSC: a quote token the Portal takes that the venue's curves are not given. */
export const usdcAddress: Address = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d";
/** Cake on BSC: a dividend token the SwapRegistry swaps BNB and USDT into, and no quote token. */
export const cakeAddress: Address = "0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82";
/** USD1 on BSC: a token the SwapRegistry cannot swap USDT into. */
const usd1Address: Address = "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d";

const usdtAddress: Address = "0x55d398326f99059fF775485246999027B3197955";
const recordedWalletAddress: Address = "0x000000000000000000000000000000000000bEEF";

const word = (value: bigint): Hex => pad(`0x${value.toString(16)}`, { size: 32 });
const yes: PortalAnswer = { result: word(1n) };
const no: PortalAnswer = { result: word(0n) };

/** `SALT_LOCK_FEE()` at the recorded block: 0.01 BNB. */
export const recordedLockFee: bigint = 10n ** 16n;

// `getQuoteTokenConfiguration` as the Portal answers it: enabled, two curve parameters and a
// migration code; Cake's is all zero.
const configOf = (words: readonly bigint[]): PortalAnswer => ({
  result: `0x${words.map((value) => word(value).slice(2)).join("")}`,
});

// Each pair's configuration and whether the Portal stopped launches against it. The coin, USDT
// and USD1 were read again at block 136606532 the same day, with the same answers for USDC.
const pairReads: readonly (readonly [Address, PortalAnswer])[] = [
  [zeroAddress, configOf([1n, 0x14n, 0x14n, 0n, 0n])],
  [usdtAddress, configOf([1n, 0x15n, 0x15n, 3n, 0n])],
  [usd1Address, configOf([1n, 0x15n, 0x15n, 3n, 0n])],
  [usdcAddress, configOf([1n, 0x30n, 0x30n, 7n, 0n])],
  [cakeAddress, configOf([0n, 0n, 0n, 0n, 0n])],
];

const portalReads: readonly (readonly [Hex, PortalAnswer])[] = [
  [
    encodeFunctionData({ abi: readsAbi, functionName: "SALT_LOCK_FEE" }),
    { result: word(recordedLockFee) },
  ],
  [
    encodeFunctionData({
      abi: readsAbi,
      functionName: "nftWhitelisted",
      args: [gateCollectionAddress],
    }),
    yes,
  ],
  ...pairReads.flatMap(([token, config]) => [
    [
      encodeFunctionData({
        abi: readsAbi,
        functionName: "getQuoteTokenConfiguration",
        args: [token],
      }),
      config,
    ] as const,
    [
      encodeFunctionData({
        abi: readsAbi,
        functionName: "quoteTokenCreationDisabled",
        args: [token],
      }),
      no,
    ] as const,
  ]),
];

const at = (to: Address, data: Hex, answer: PortalAnswer) =>
  [answerKeyAt(to, data), answer] as const;
const swap = (tokenIn: Address, tokenOut: Address) =>
  encodeFunctionData({ abi: readsAbi, functionName: "isSwapSupported", args: [tokenIn, tokenOut] });
const blacklisted = (token: Address) =>
  encodeFunctionData({ abi: readsAbi, functionName: "isBlacklisted", args: [token] });
const balance = (owner: Address) =>
  encodeFunctionData({ abi: readsAbi, functionName: "balanceOf", args: [owner] });

const otherReads = [
  at(swapRegistryAddress, swap(zeroAddress, cakeAddress), yes),
  at(swapRegistryAddress, swap(usdtAddress, cakeAddress), yes),
  at(swapRegistryAddress, swap(usdtAddress, usd1Address), no),
  at(swapRegistryAddress, blacklisted(cakeAddress), no),
  at(swapRegistryAddress, blacklisted(usd1Address), no),
  at(gateCollectionAddress, balance(recordedWalletAddress), no),
  at(gateCollectionAddress, balance(gateHolderAddress), yes),
];

/** Every recorded answer of the Portal, and of what a launch's quote reads beside it. */
export const recordedLaunchAnswers: ReadonlyMap<string, PortalAnswer> = new Map([
  ...recordedAnswers,
  ...portalReads,
  ...otherReads,
]);
