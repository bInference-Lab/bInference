import { err, ok } from "@binference/core";
import { describe, expect, it } from "vitest";
import { type CustodySignIn, gateSignIn } from "./launch-sign-in-gate.js";

const template = {
  venue: "pad",
  prefix: "Sign in ",
  nonceCharacters: "0123456789",
  nonceMostBytes: 6,
};
const live = { signal: new AbortController().signal };

function signInRecording(answers: readonly ("signed" | "refused" | "unsupported" | "fault")[]) {
  const asked: string[] = [];
  const signIn: CustodySignIn = async (message) => {
    const answer = answers[asked.length] ?? "signed";
    asked.push(message);
    if (answer === "fault") {
      return Promise.reject(new Error("custody is down"));
    }
    return Promise.resolve(answer === "signed" ? ok("0xsigned") : err(answer));
  };
  return { signIn, asked };
}

describe("a launch's sign-in gate", () => {
  it("asks custody for a message its template fits, and keeps no failure", async () => {
    const custody = signInRecording(["signed"]);
    const gate = gateSignIn(template, custody.signIn);
    await expect(gate.signIn("Sign in 123", live)).resolves.toStrictEqual(ok("0xsigned"));
    expect([custody.asked, gate.failure()]).toStrictEqual([["Sign in 123"], undefined]);
  });

  it("signs nothing once the pin's call ended", async () => {
    const custody = signInRecording(["signed"]);
    const gate = gateSignIn(template, custody.signIn);
    gate.close();
    await expect(gate.signIn("Sign in 123", live)).resolves.toStrictEqual(err("refused"));
    expect([custody.asked, gate.failure()]).toStrictEqual([[], "sign_in_refused"]);
  });

  it("keeps the first failure, a fault rejecting to the launcher", async () => {
    const custody = signInRecording(["fault", "refused"]);
    const gate = gateSignIn(template, custody.signIn);
    await expect(gate.signIn("Sign in 1", live)).rejects.toThrow("custody is down");
    await expect(gate.signIn("Sign in 2", live)).resolves.toStrictEqual(err("refused"));
    expect(gate.failure()).toBe("sign_in_failed");
  });

  it("signs one message per upload, and keeps a second as unfit, unasked", async () => {
    const custody = signInRecording(["signed", "signed"]);
    const gate = gateSignIn(template, custody.signIn);
    await expect(gate.signIn("Sign in 1", live)).resolves.toStrictEqual(ok("0xsigned"));
    await expect(gate.signIn("Sign in 2", live)).resolves.toStrictEqual(err("refused"));
    expect([custody.asked, gate.failure()]).toStrictEqual([["Sign in 1"], "sign_in_unfit"]);
  });

  it("keeps a message its template does not fit as unfit, unasked", async () => {
    const custody = signInRecording(["signed"]);
    const gate = gateSignIn(template, custody.signIn);
    await expect(gate.signIn("Sign in 1234567", live)).resolves.toStrictEqual(err("refused"));
    expect([custody.asked, gate.failure()]).toStrictEqual([[], "sign_in_unfit"]);
  });

  it("tells the launcher only refused, and keeps whether custody refused or signs none", async () => {
    const refused = signInRecording(["refused"]);
    const unsupported = signInRecording(["unsupported"]);
    const gates = [gateSignIn(template, refused.signIn), gateSignIn(template, unsupported.signIn)];
    const answers = await Promise.all(gates.map(async (gate) => gate.signIn("Sign in 1", live)));
    expect([answers, gates.map((gate) => gate.failure())]).toStrictEqual([
      [err("refused"), err("refused")],
      ["sign_in_refused", "sign_in_unsupported"],
    ]);
  });
});
