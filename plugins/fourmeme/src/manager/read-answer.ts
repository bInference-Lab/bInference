import type { ReadAnswer } from "@binference/plugin-sdk";
import type { Hex } from "viem";

const hexData = /^0x(?:[0-9a-fA-F]{2})+$/;

/**
 * One batched read's answer decoded, or undefined when the read failed or its answer falls
 * outside its shape: the price watcher and the launch feed hand answers over, never a revert.
 */
export function decodedAnswer<T>(answer: ReadAnswer, decode: (data: Hex) => T): T | undefined {
  if (answer === undefined || !hexData.test(answer)) {
    return undefined;
  }
  try {
    return decode(`0x${answer.slice(2)}`);
  } catch {
    return undefined;
  }
}
