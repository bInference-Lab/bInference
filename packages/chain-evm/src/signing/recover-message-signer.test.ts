import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { recoverMessageSigner } from "./recover-message-signer.js";

const account = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const message = "You are sign in Meme 648479";

describe("recoverMessageSigner", () => {
  it("recovers the wallet that signed the message, with a v of 27 or 28 and of 0 or 1", async () => {
    const signature = await account.signMessage({ message });
    const zeroBased = signature.replace(/1b$/u, "00").replace(/1c$/u, "01");
    expect([
      recoverMessageSigner(message, signature),
      recoverMessageSigner(message, zeroBased),
    ]).toStrictEqual([
      { ok: true, value: account.address },
      { ok: true, value: account.address },
    ]);
  });

  it("recovers another address for any other message", async () => {
    const signature = await account.signMessage({ message });
    const other = recoverMessageSigner("You are sign in Meme 648478", signature);
    expect(other).toMatchObject({ ok: true });
    expect(other).not.toStrictEqual({ ok: true, value: account.address });
  });

  it.each([
    ["64 bytes", `0x${"11".repeat(64)}`],
    ["66 bytes", `0x${"11".repeat(66)}`],
    ["a v of 29", `0x${"11".repeat(64)}1d`],
    ["no hex", "0xzz"],
    ["no prefix", "11".repeat(65)],
  ])("reads a signature of %s as malformed", (_case, signature) => {
    expect(recoverMessageSigner(message, signature)).toStrictEqual({
      ok: false,
      error: "malformed_signature",
    });
  });
});
