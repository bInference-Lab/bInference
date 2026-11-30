import type { ProtocolClient } from "@binference/client";
import type { IntentState, IntentView, ProtocolId, PushFrame } from "@binference/protocol";
import type { CommandRun } from "../program/command-run.js";

// The states a launch passes on its way to its card: its upload, its pin, its build, its checks.
const onItsWay: ReadonlySet<IntentState> = new Set<IntentState>([
  "proposed",
  "checked",
  "quoted",
  "assessed",
  "simulated",
]);

// The one line each step of the way prints, once.
const progressKeys: Readonly<Partial<Record<IntentState, string>>> = {
  checked: "launch.uploading",
  quoted: "launch.pinning",
};

/** The moves of the `intent` topic, watched from before a launch is proposed. */
export interface IntentMoves {
  /** How many moves the topic told so far. */
  seen(): number;
  /** Settles once the topic told more than `after` moves, or the signal aborts. */
  next(after: number, signal: AbortSignal): Promise<void>;
  close(): void;
}

// Whether a push tells a move of an intent or of its card.
const isMove = (push: PushFrame): boolean =>
  push.kind === "intent/changed" || push.kind === "card/opened" || push.kind === "card/closed";

/**
 * Watches the `intent` topic, so a launch's moves after its proposal are never missed: each push
 * of a move, and each refetch after a reconnect, counts and wakes whoever waits.
 */
export function watchIntentMoves(client: ProtocolClient): IntentMoves {
  const waiting = new Set<() => void>();
  const counted = { moves: 0 };
  const wake = (): void => {
    counted.moves += 1;
    for (const resolve of waiting) {
      resolve();
    }
    waiting.clear();
  };
  const unsubscribe = client.subscribe("intent", {
    onPush: (push) => {
      if (isMove(push)) {
        wake();
      }
    },
    refetch: async () => {
      wake();
      await Promise.resolve();
    },
  });
  return {
    seen: () => counted.moves,
    next: async (after, signal) =>
      new Promise<void>((resolve) => {
        if (counted.moves > after || signal.aborted) {
          resolve();
          return;
        }
        waiting.add(resolve);
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
    close: () => {
      unsubscribe();
      wake();
    },
  };
}

/** A proposed launch and where it is followed: the client, the topic's moves, its launchpad. */
export interface FollowedLaunch {
  readonly client: ProtocolClient;
  readonly moves: IntentMoves;
  readonly venue: string;
  readonly view: IntentView;
}

/**
 * Follows a proposed launch through its upload and pin until its card opens or it ends, printing
 * one line as it uploads and one as it waits for its launchpad's pin. Answers the launch as it
 * stands then; rejects with the signal's reason once it aborts.
 */
export async function untilCard(
  run: CommandRun,
  launch: FollowedLaunch,
  signal: AbortSignal,
): Promise<IntentView> {
  const printed = new Set<string>();
  let now = launch.view;
  let mark = 0;
  while (onItsWay.has(now.state)) {
    const key = progressKeys[now.state];
    if (key !== undefined && !printed.has(key)) {
      printed.add(key);
      run.output.say(key, { launchpad: launch.venue });
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- one read after each move of the topic
    await launch.moves.next(mark, signal);
    signal.throwIfAborted();
    mark = launch.moves.seen();
    // oxlint-disable-next-line eslint/no-await-in-loop -- the launch as it stands after that move
    now = await launch.client.call("intent/get", { intent: now.intent }, { signal });
  }
  return now;
}

/** Whether a launch's card counts the owner's dollar value of its first buy (decision 0478). */
export async function countsOwnerValue(
  client: ProtocolClient,
  intent: ProtocolId<"intent">,
  signal: AbortSignal,
): Promise<boolean> {
  const card = await client.call("intent/card", { intent }, { signal });
  return card.lines.some((line) => line.key === "card.launch.ownerValue");
}
