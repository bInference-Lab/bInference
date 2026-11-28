import { chainRefSchema } from "@binference/chain";
import type { SignInAuthorizeInput } from "@binference/chain/sign-in";
import { describe, expect, it } from "vitest";
import {
  fixtureNowMs,
  fixtureSettings,
  fixtureSignIn,
  signInFixture,
} from "../testing/sign-fixtures.js";
import { checkSignIn } from "./sign-in-rule.js";

const context = { settings: fixtureSettings, nowMs: fixtureNowMs };

function withBody(input: SignInAuthorizeInput, body: SignInAuthorizeInput["request"]["body"]) {
  return { ...input, request: { ...input.request, body } };
}

const fixture = signInFixture();
const { role: _role, ...mainWallet } = fixture.wallet;
// Look-alikes, spelled by code point so no editor turns them into the letters they mimic.
const fullWidthNine = String.fromCodePoint(0xff19);
const cyrillicE = String.fromCodePoint(0x0435);

describe("the sign-in exception of rule 4", () => {
  it("holds for a launch wallet's sign-in that fits its launchpad's template", () => {
    expect(checkSignIn(fixture, context)).toBeUndefined();
  });

  it.each([
    ["a nonce one byte longer than the template holds", "You are sign in Meme 1234567"],
    ["no nonce", "You are sign in Meme "],
    ["a letter in the nonce", "You are sign in Meme 64847a"],
    ["a full-width digit that looks like one", `You are sign in Meme 64847${fullWidthNine}`],
    [
      "a Cyrillic letter in the prefix that looks like a Latin one",
      `You are sign in M${cyrillicE}me 648479`,
    ],
    ["a line after the nonce", "You are sign in Meme 648479\n"],
    ["a NUL byte after the nonce", "You are sign in Meme 64847\u0000"],
    ["the prefix in another case", "you are sign in meme 648479"],
  ])("breaks rule 4 for %s", (_name, message) => {
    expect(checkSignIn(signInFixture(message), context)).toBe("rule_4");
  });

  it.each([
    ["a main wallet", { ...fixture, wallet: mainWallet }],
    ["a bridge wallet", { ...fixture, wallet: { ...fixture.wallet, role: "bridge" as const } }],
    ["a launchpad with no template", { ...fixture, launchpad: "flap" }],
  ])("breaks rule 4 from %s", (_name, input) => {
    expect(checkSignIn(input, context)).toBe("rule_4");
  });

  it("breaks rule 4 when the settings hold no template for the wallet's chain", () => {
    const other = { ...fixtureSignIn, chain: chainRefSchema.parse("eip155:1") };
    const settings = { ...fixtureSettings, signIns: [other] };
    expect([
      checkSignIn(fixture, { ...context, settings }),
      checkSignIn(fixture, { ...context, settings: { ...fixtureSettings, signIns: [] } }),
    ]).toStrictEqual(["rule_4", "rule_4"]);
  });

  it.each([
    [
      "a hex message",
      { method: "personal_sign", params: { message: "0x596f75", encoding: "hex" } },
    ],
    [
      "a field Privy's SDK never sends",
      {
        method: "personal_sign",
        chain_type: "ethereum",
        params: { message: "You are sign in Meme 648479", encoding: "utf-8", caip2: "eip155:56" },
      },
    ],
    ["typed data", { method: "eth_signTypedData_v4", params: { typed_data: {} } }],
    ["a transaction", { method: "eth_signTransaction", params: { transaction: { nonce: 0 } } }],
  ])("breaks rule 4 for a body of %s", (_name, body) => {
    expect(checkSignIn(withBody(fixture, body), context)).toBe("rule_4");
  });

  it("breaks rule 4 for another wallet's URL, a lasting expiry or none", () => {
    const { request } = fixture;
    const { "privy-request-expiry": _expiry, ...noExpiry } = request.headers;
    const asked = [
      { ...request, url: request.url.replace("/rpc", "x/rpc") },
      { ...request, method: "PATCH" },
      {
        ...request,
        headers: { ...request.headers, "privy-request-expiry": String(fixtureNowMs + 300_001) },
      },
      { ...request, headers: noExpiry },
    ];
    expect(asked.map((item) => checkSignIn({ ...fixture, request: item }, context))).toStrictEqual(
      asked.map(() => "rule_4"),
    );
  });

  it("breaks rule 1 for a wallet on a chain the settings do not enable", () => {
    const account = fixture.wallet.account.replace("eip155:56", "eip155:1");
    const input = { ...fixture, wallet: { ...fixture.wallet, account } };
    expect(checkSignIn(input as SignInAuthorizeInput, context)).toBe("rule_1");
  });
});
