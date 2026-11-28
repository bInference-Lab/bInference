import { describe, expect, it } from "vitest";
import { revertWith } from "../testing/constructed-answers.js";
import { managerRefusalOf } from "./manager-refusals.js";

// TokenManager2's own reverts, as a fork of BNB Smart Chain answered them on 2026-11-28.
const forkReverts = {
  GW: "0x08c379a0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000024757000000000000000000000000000000000000000000000000000000000000",
  ZA: "0x08c379a0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000025a41000000000000000000000000000000000000000000000000000000000000",
  "More BNB":
    "0x08c379a0000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000084d6f726520424e42000000000000000000000000000000000000000000000000",
  Slippage:
    "0x08c379a000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000008536c697070616765000000000000000000000000000000000000000000000000",
} as const;

const hexOf = (reason: string) => {
  const answer = revertWith(reason);
  return "revert" in answer ? answer.revert : answer.result;
};

describe("the refusals of TokenManager2", () => {
  it.each([
    [forkReverts.GW, "amount_unaligned"],
    [forkReverts.ZA, "zero_recipient"],
    [forkReverts["More BNB"], "short_value"],
    [forkReverts.Slippage, "slippage"],
    [hexOf("TO"), "pair_recipient"],
    [hexOf("FR"), "fee_rate_high"],
    [hexOf("SO"), "order_too_small"],
    [hexOf("A"), "x_mode_call"],
  ] as const)("names the documented reason of %s", (data, refusal) => {
    expect(managerRefusalOf(data)).toBe(refusal);
  });

  it("names no other reason, a panic or data outside its shape", () => {
    expect(managerRefusalOf(hexOf("toString"))).toBeUndefined();
    expect(managerRefusalOf(hexOf("Paused"))).toBeUndefined();
    expect(
      managerRefusalOf(
        "0x4e487b710000000000000000000000000000000000000000000000000000000000000011",
      ),
    ).toBeUndefined();
    expect(managerRefusalOf("0x1234")).toBeUndefined();
  });
});
