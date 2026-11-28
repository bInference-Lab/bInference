import { describe, expect, it } from "vitest";
import { proposeIntent, testCardText, testLaunch, testLaunchEngine } from "./test-launches.js";

describe("a launch card in Chinese with the owner's dollar value (decision 0478)", () => {
  it("says the caps count the owner's value", async () => {
    const { test } = await testLaunchEngine({ feeBase: 0n, options: { prices: new Map() } });
    const view = await proposeIntent(test, { ...testLaunch, firstBuyUsdMicros: 40_000_000n });
    expect(await testCardText(test, view, "zh")).toContain(
      "首笔买入按你给出的估值 $40.00 计价：binference 没有 FAKE 的美元价格，因此上限按你的估值计算",
    );
  });
});
