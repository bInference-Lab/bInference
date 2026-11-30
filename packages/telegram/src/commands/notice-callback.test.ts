import { protocolIdSchema } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import {
  type CommandCallback,
  commandCallbackData,
  commandCallbackSchema,
} from "./command-callback.schema.js";
import { fastCommandNames } from "./command-of.js";
import { pressableCommands } from "./notice-callback.js";

const agent = protocolIdSchema("agent").parse("agt_0190f1c2-3a4b-7c5d-8e6f-0000000000a1");
const encoder = new TextEncoder();
// The longest address parts a rescue cancel carries: an EVM address and a Solana one.
const evmAddress = "0x9F3c7e0aB51d2C6f4E8a9b0c1D2e3F4a5B6c41aB";
const solanaAddress = "8WDWnN5JfUyc5pQf3JmSVQ6zJLvZ3gFtHFAhJ4LyvARM";
// When a looser change takes effect, and the latest moment a safe integer holds in base 36.
const at = Date.UTC(2026, 10, 30, 12, 39, 54);
const lastAt = Number.MAX_SAFE_INTEGER;

const noticeButtons: readonly CommandCallback[] = [
  ...pressableCommands.map((command) => ({ kind: "go", command }) as const),
  ...pressableCommands.map((command) => ({ kind: "go", command, agent }) as const),
  { kind: "cancel", waiting: { change: "rescue", address: evmAddress }, underView: false },
  { kind: "cancel", waiting: { change: "rescue", address: solanaAddress }, underView: true },
  { kind: "cancel", waiting: { change: "limits", agent, at }, underView: false },
  { kind: "cancel", waiting: { change: "limits", agent, at: lastAt }, underView: true },
  { kind: "cancel", waiting: { change: "sendLevel", agent, at }, underView: false },
];

describe("a notice button's callback data", () => {
  it("reads back as the button it was written for, within Telegram's 64 bytes", () => {
    const data = noticeButtons.map(commandCallbackData);
    expect(data.map((each) => commandCallbackSchema.parse(each))).toStrictEqual(noticeButtons);
    expect(data.filter((each) => encoder.encode(each).length > 64)).toStrictEqual([]);
    expect(data.filter((each) => each.startsWith("bnf1:g:positions"))).toStrictEqual([
      "bnf1:g:positions",
      `bnf1:g:positions:${agent}`,
    ]);
    expect(data.slice(-5)).toStrictEqual([
      `bnf1:p:r:${evmAddress}`,
      `bnf1:p:R:${solanaAddress}`,
      `bnf1:p:l:${agent}:mx399ok0`,
      `bnf1:p:L:${agent}:2gosa7pa2gv`,
      `bnf1:p:s:${agent}:mx399ok0`,
    ]);
  });

  it("runs no command that changes anything", () => {
    const pressable = new Set<string>(pressableCommands);
    const others = fastCommandNames.filter((command) => !pressable.has(command));
    expect(
      others.filter((command) => commandCallbackSchema.safeParse(`bnf1:g:${command}`).success),
    ).toStrictEqual([]);
    expect(others).toContain("freeze");
  });

  it("is refused in any other form", () => {
    const forged = [
      "bnf1:g:",
      "bnf1:g:WALLET",
      "bnf1:g:wallet:x",
      `bnf1:g:wallet:${agent}x`,
      `bnf1:g:freeze:${agent}`,
      "bnf1:g:wallet:agt_not-an-id",
      "bnf1:p:x",
      "bnf1:p:r",
      "bnf1:p:r:",
      `bnf1:p:r:${"a".repeat(56)}`,
      "bnf1:p:r:0x12-34",
      `bnf1:p:r:${evmAddress}:x`,
      "bnf1:p:l",
      `bnf1:p:l:${agent}`,
      `bnf1:p:l:${agent}x:mx399ok0`,
      `bnf1:p:l:${agent}:0mx399ok0`,
      `bnf1:p:l:${agent}:MX399OK0`,
      `bnf1:p:l:${agent}:2gosa7pa2gw`,
      `bnf1:p:S:${agent}:mx399ok0`,
      "bnf1:p:s:agt_not-an-id:mx399ok0",
      `bnf2:p:l:${agent}:mx399ok0`,
    ];
    expect(forged.filter((data) => commandCallbackSchema.safeParse(data).success)).toStrictEqual(
      [],
    );
  });
});
