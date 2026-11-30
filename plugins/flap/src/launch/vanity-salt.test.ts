import { createSeededRandom } from "@binference/plugin-sdk/testing";
import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import {
  findTokenSalt,
  isVanityAddress,
  kindOfVersion,
  tokenAddressOf,
  tokenVersions,
} from "./vanity-salt.js";

const portal = getAddress("0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0");
const taxed = { portal, implementation: getAddress("0x024f18294970B5c76c0691b87f138A0317156422") };
const plain = { portal, implementation: getAddress("0x88881b6f03090462a969eC7f48385744Eeb63333") };
const random = createSeededRandom(271);

describe("a Flap token's salt", () => {
  it("gives the address the Portal gave a tax token launched on BSC with it", () => {
    const salt = "0xfa46d944e827c386aa1f9207cbd6e50a331ca1d51228261ac83939d2a0119f0a";
    expect(tokenAddressOf(taxed, salt)).toBe("0x01D47b3fDF1E9CaA63c69c6F0B08449a89417777");
  });

  it("gives the address the Portal gave a plain token launched on BSC on 2026-11-30", () => {
    const salt = "0xbb3842a3e23d2ab6498a59f9621377f17f3b69e864a583e35ce647841d4db95f";
    expect(tokenAddressOf(plain, salt)).toBe("0x37daA2BE859Eee19951c453FfF434c115F748888");
  });

  it.each([
    { kind: "taxed", maker: taxed, end: "7777", other: "plain" },
    { kind: "plain", maker: plain, end: "8888", other: "taxed" },
  ] as const)("is found off line for a $kind token's address, which ends in $end", async (row) => {
    const signal = new AbortController().signal;
    const found = await findTokenSalt(row.maker, { kind: row.kind, random, signal });
    expect(found.token).toBe(tokenAddressOf(row.maker, found.salt));
    expect(found.token.endsWith(row.end)).toBe(true);
    expect(isVanityAddress(found.token, row.kind)).toBe(true);
    expect(isVanityAddress(found.token, row.other)).toBe(false);
  });

  it("names each kind's token version, and no kind for another version", () => {
    expect(kindOfVersion(tokenVersions.taxed)).toBe("taxed");
    expect(kindOfVersion(tokenVersions.plain)).toBe("plain");
    expect(kindOfVersion(1)).toBeUndefined();
  });

  it("stops when its signal aborts", async () => {
    const reason = new Error("stopped");
    const signal = AbortSignal.abort(reason);
    await expect(findTokenSalt(taxed, { kind: "taxed", random, signal })).rejects.toBe(reason);
  });
});
