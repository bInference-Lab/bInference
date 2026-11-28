import { type PrivyRequest, privyRequestSchema } from "@binference/chain";
import { PrivyClient } from "@privy-io/node";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { checkSignIn } from "../rules/sign-in-rule.js";
import { fixtureNowMs, fixtureSettings, signInFixture } from "../testing/sign-fixtures.js";

// The request Privy's Node SDK asks to be signed for `signMessage`, as custody sends a sign-in
// (decision 0477): read from the payload its sign function gets, and never sent.
async function sdkSignInRequest(walletId: string, message: string): Promise<PrivyRequest> {
  const payloads: Uint8Array[] = [];
  const client = new PrivyClient({
    appId: "cm4xb2l3c00000000000000000",
    appSecret: "test-secret",
    apiUrl: fixtureSettings.privyApi,
    fetch: async () => Promise.reject(new Error("nothing is sent")),
    maxRetries: 0,
    logLevel: "off",
    requestExpiry: { disabled: true },
  });
  await client
    .wallets()
    .ethereum()
    .signMessage(walletId, {
      message,
      authorization_context: {
        sign_fns: [
          async (payload: Uint8Array) => {
            payloads.push(payload);
            return Promise.reject(new Error("captured"));
          },
        ],
      },
      request_expiry: fixtureNowMs + 60_000,
    })
    .catch(() => undefined);
  const [payload] = payloads;
  const read: unknown = JSON.parse(new TextDecoder().decode(payload));
  const { version: _version, ...request } = z.looseObject({ version: z.literal(1) }).parse(read);
  return privyRequestSchema.parse(request);
}

describe("a sign-in as Privy's Node SDK writes it", () => {
  it("passes the sign-in rule with the SDK's own body, and only its message", async () => {
    const fixture = signInFixture();
    const context = { settings: fixtureSettings, nowMs: fixtureNowMs };
    const asked = await Promise.all(
      ["You are sign in Meme 648479", "You are sign in Meme 6484790"].map(async (message) =>
        sdkSignInRequest(fixture.wallet.custodyId, message),
      ),
    );
    expect(asked.map((request) => checkSignIn({ ...fixture, request }, context))).toStrictEqual([
      undefined,
      "rule_4",
    ]);
  });
});
