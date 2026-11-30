import type { ProtocolClient } from "@binference/client";
import type { IntentState, IntentView, PushFrame } from "@binference/protocol";
import { describe, expect, it } from "vitest";
import type { CommandRun } from "../program/command-run.js";
import { untilCard, watchIntentMoves } from "./launch-wait.js";

const signal = new AbortController().signal;
const proposed = {
  intent: "int_0190f1c2-3a4b-7c5d-8e6f-000000000474",
  state: "quoted",
} as unknown as IntentView;

const moved: PushFrame = { t: "push", topic: "intent", seq: 1, kind: "intent/changed", data: {} };

// A client whose topic a test pushes moves on, and whose `intent/get` answers the state after as
// many moves as were pushed, as the engine moves an intent before it pushes the move.
function clientOf(states: readonly IntentState[]) {
  const pushes: ((push: PushFrame) => void)[] = [];
  const reads = { count: 0, moves: 0 };
  const client = {
    subscribe: (_topic: string, handlers: { readonly onPush: (push: PushFrame) => void }) => {
      pushes.push(handlers.onPush);
      return () => undefined;
    },
    call: async () => {
      reads.count += 1;
      return Promise.resolve({ ...proposed, state: states[reads.moves] });
    },
  } as unknown as ProtocolClient;
  const push = (): void => {
    reads.moves += 1;
    pushes.forEach((onPush) => onPush(moved));
  };
  return { client, push, reads };
}

// A command run that keeps every line it says.
function runOf() {
  const said: string[] = [];
  const run = { output: { say: (key: string) => said.push(key) } } as unknown as CommandRun;
  return { run, said };
}

describe("following a launch from its proposal to its card", () => {
  it("waits for its launchpad's pin with one line, then answers the card", async () => {
    const { client, push, reads } = clientOf(["quoted", "quoted", "awaiting_confirmation"]);
    const { run, said } = runOf();
    const moves = watchIntentMoves(client);
    const followed = untilCard(run, { client, moves, venue: "flap", view: proposed }, signal);
    push();
    push();
    await expect(followed).resolves.toMatchObject({ state: "awaiting_confirmation" });
    expect([said, reads.count]).toStrictEqual([["launch.pinning"], 1]);
  });

  it("reads a move that came before it waited, and answers a launch that ended", async () => {
    const { client, push } = clientOf(["quoted", "failed_check"]);
    const { run } = runOf();
    const moves = watchIntentMoves(client);
    push();
    const followed = await untilCard(run, { client, moves, venue: "flap", view: proposed }, signal);
    expect(followed.state).toBe("failed_check");
  });

  it("answers a launch whose card is open at once, reading nothing", async () => {
    const { client, reads } = clientOf([]);
    const { run, said } = runOf();
    const view = { ...proposed, state: "awaiting_confirmation" } as const;
    const moves = watchIntentMoves(client);
    await expect(untilCard(run, { client, moves, venue: "flap", view }, signal)).resolves.toBe(
      view,
    );
    expect([said, reads.count]).toStrictEqual([[], 0]);
  });

  it("stops with the signal's reason once it aborts", async () => {
    const { client } = clientOf([]);
    const { run } = runOf();
    const stop = new AbortController();
    const moves = watchIntentMoves(client);
    const followed = untilCard(run, { client, moves, venue: "flap", view: proposed }, stop.signal);
    stop.abort(new Error("stopped"));
    await expect(followed).rejects.toThrow("stopped");
  });
});
