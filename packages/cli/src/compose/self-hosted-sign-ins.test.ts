import { chainRefSchema } from "@binference/chain";
import { describe, expect, it } from "vitest";
import { signInsOn } from "./self-hosted-sign-ins.js";

describe("the sign-ins the signer starts with", () => {
  it("holds the fourmeme launchpad's on BSC, and none on a chain the registry holds none for", () => {
    const bsc = chainRefSchema.parse("eip155:56");
    expect(signInsOn([bsc, chainRefSchema.parse("eip155:8453")])).toStrictEqual([
      {
        chain: bsc,
        venue: "fourmeme",
        prefix: "You are sign in Meme ",
        nonceCharacters: "0123456789",
        nonceMostBytes: 6,
      },
    ]);
  });
});
