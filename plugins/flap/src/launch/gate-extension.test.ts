import { encodeAbiParameters, getAddress, type Hex, keccak256, pad, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { gateCollectionAddress } from "../testing/recorded-launch-reads.js";
import { gateExtensionOf, gateOfExtension } from "./gate-extension.js";

// The extension fields of the gated launch Flap's site sent on BSC in transaction
// 0x30c1327526f462c8654a35d9e956bcadc63a4566415b42d44d22ef71475d30b3 (block 136579029).
const recordedId: Hex = "0xc87a159bf445e83477134d6374216c321695c2f3e23ee3351c8d3df6ec740253";
const recordedData: Hex =
  "0x0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000209c312f81d9a1b68ba5472ca93c5447d57f897fbf4a8c468b315a67fe8016d1ab0000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000002000000000000000000000000092b7258e3fa477cd7f8d806746793fa043f9500b";

describe("a Flap launch's holder gate extension", () => {
  it("writes the gate as Flap's own site does, and reads it back", () => {
    const written = gateExtensionOf(gateCollectionAddress);
    expect(written).toStrictEqual({ extensionID: recordedId, extensionData: recordedData });
    expect(gateOfExtension(written)).toBe(gateCollectionAddress);
  });

  it("writes no extension for no gate, and reads none back", () => {
    const none = gateExtensionOf(undefined);
    expect(none).toStrictEqual({ extensionID: pad("0x", { size: 32 }), extensionData: "0x" });
    expect(gateOfExtension(none)).toBeUndefined();
  });

  it.each([
    [
      "the gate alone, not in the array",
      {
        extensionID: keccak256(toHex("flap.extension.nft_gated.v1")),
        extensionData: encodeAbiParameters([{ type: "address" }], [gateCollectionAddress]),
      },
    ],
    [
      "a byte after the array",
      { extensionID: recordedId, extensionData: `${recordedData}00` as const },
    ],
    [
      "another extension id",
      { extensionID: pad("0x01", { size: 32 }), extensionData: recordedData },
    ],
    ["no data under the array id", { extensionID: recordedId, extensionData: "0x" as const }],
  ])("reads %s as an extension it does not write", (_name, extension) => {
    expect(gateOfExtension(extension)).toBe("other");
  });

  it("reads a gate on another collection as that collection", () => {
    const other = getAddress("0x60b9262456de011f7d15a54cdd8c48baaa8b022f");
    expect(gateOfExtension(gateExtensionOf(other))).toBe(other);
  });
});
