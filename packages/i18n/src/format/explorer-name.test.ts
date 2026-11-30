import { describe, expect, it } from "vitest";
import { explorerNameOf } from "./explorer-name.js";

describe("explorer name", () => {
  it.each([
    ["https://www.bscscan.com/address/0xabc", "bscscan.com"],
    ["https://bscscan.com/tx/0xabc", "bscscan.com"],
    ["https://explorer.example:8443/tx/1", "explorer.example:8443"],
    ["https://www2.example.org/", "www2.example.org"],
  ])("names %s as %s", (page, name) => {
    expect(explorerNameOf(page)).toBe(name);
  });
});
