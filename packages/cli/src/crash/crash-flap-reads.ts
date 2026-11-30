import { toFunctionSelector } from "viem";
import { type Item, op, p, returnWord } from "./crash-assembler.js";

/** The fee the crash chain's Portal takes to lock a token's address, as Flap's does: 0.01 BNB. */
export const crashSaltLockFee: bigint = 10n ** 16n;

// The Portal's views a launch's quote reads, and its lock of a token's address (decision 0480).
const selectorOf = (signature: string): bigint => BigInt(toFunctionSelector(signature));
const saltLockFee = selectorOf("SALT_LOCK_FEE()");
const lockSalt = selectorOf("lockSalt(bytes32,uint8)");
const quoteConfiguration = selectorOf("getQuoteTokenConfiguration(address)");
const creationDisabled = selectorOf("quoteTokenCreationDisabled(address)");

/** Jumps to `label` when the selector on top of the stack is `selector`, which stays there. */
export const onSelector = (selector: bigint, label: string): readonly Item[] => [
  op.dup1,
  p(4, selector),
  op.eq,
  { to: label },
  op.jumpI,
];

/**
 * The Portal's answers to a launch's quote, at their labels: the lock's fee; every pair enabled,
 * with its other fields 0, and none stopped; and a lock that takes exactly its fee and reserves
 * nothing a crash run reads.
 */
export const launchReads: readonly Item[] = [
  { mark: "lockFee" },
  p(7, crashSaltLockFee),
  ...returnWord,
  { mark: "configuration" },
  p(1, 1n),
  p(1, 0n),
  op.mstore,
  p(1, 0xa0n),
  p(1, 0n),
  op.return,
  { mark: "enabled" },
  p(1, 0n),
  ...returnWord,
  { mark: "lock" },
  op.callValue,
  p(7, crashSaltLockFee),
  op.eq,
  op.isZero,
  { to: "fail" },
  op.jumpI,
  op.stop,
];

/** Jumps to each of {@link launchReads} by the selector on top of the stack. */
export const toLaunchReads: readonly Item[] = [
  ...onSelector(saltLockFee, "lockFee"),
  ...onSelector(quoteConfiguration, "configuration"),
  ...onSelector(creationDisabled, "enabled"),
  ...onSelector(lockSalt, "lock"),
];
