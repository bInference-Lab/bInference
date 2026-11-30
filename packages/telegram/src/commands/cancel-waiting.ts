import { accountRefParts } from "@binference/chain";
import { ok, type Result } from "@binference/core";
import type { ProtocolErrorCode } from "@binference/protocol";
import type { PressContext } from "./command-context.js";
import type { WaitingChange } from "./notice-callback.js";

/** What a call answered: done, or refused with a protocol error code. */
type Answered<T> = Result<T, ProtocolErrorCode>;

/**
 * Where the change stands now: it still waits, nothing waits, or another rescue address waits than
 * the one the notice named.
 */
type Standing = "waits" | "gone" | "another";

// The words a press that cancelled nothing answers with.
const unchanged = {
  gone: "telegram.notice.nothingWaits",
  another: "telegram.notice.otherWaits",
} as const;

// The rescue address waiting now against the one the notice named, by its address part.
async function rescueStanding(context: PressContext, address: string): Promise<Answered<Standing>> {
  const { calls, senderId, signal } = context;
  const status = await calls.call({ op: "safety/status", args: {}, senderId }, { signal });
  if (!status.ok) {
    return status;
  }
  const pending = status.value.pendingRescueAddress;
  if (pending === undefined) {
    return ok("gone");
  }
  return ok(accountRefParts(pending).address === address ? "waits" : "another");
}

// Whether the change still waits now: the rescue address the notice named, or the agent's looser
// limits or send level. The cancel operations answer done when nothing waits, so only this read
// tells a press on an old notice that its change is gone, or that another rescue address waits.
async function standingNow(
  context: PressContext,
  waiting: WaitingChange,
): Promise<Answered<Standing>> {
  const { calls, senderId, signal } = context;
  if (waiting.change === "rescue") {
    return rescueStanding(context, waiting.address);
  }
  const args = { agent: waiting.agent };
  const read =
    waiting.change === "limits"
      ? await calls.call({ op: "limit/get", args, senderId }, { signal })
      : await calls.call({ op: "sendLevel/get", args, senderId }, { signal });
  return read.ok ? ok(read.value.pending === undefined ? "gone" : "waits") : read;
}

async function cancelNow(context: PressContext, waiting: WaitingChange): Promise<Answered<true>> {
  const { calls, senderId, signal } = context;
  if (waiting.change === "rescue") {
    const done = await calls.call(
      { op: "safety/cancelRescueChange", args: {}, senderId },
      { signal },
    );
    return done.ok ? ok(true) : done;
  }
  const args = { agent: waiting.agent };
  const done =
    waiting.change === "limits"
      ? await calls.call({ op: "limit/cancelPending", args, senderId }, { signal })
      : await calls.call({ op: "sendLevel/cancelPending", args, senderId }, { signal });
  return done.ok ? ok(true) : done;
}

/**
 * A press of a cancel button, a notice's or one under `/status` or `/limits`: cancels the change
 * that waits through the engine, as the owner on Telegram, which journals the cancel and announces
 * it with its own notice. A rescue cancel runs only while the address its notice named still
 * waits. The press is answered with no words once it is done, or with the error message of a
 * refusal, `telegram.notice.nothingWaits` when that change no longer waits, or
 * `telegram.notice.otherWaits` when a newer rescue address waits, which this button never cancels;
 * then the button's row goes, and the message keeps its other rows. Cancelling is braking: it
 * never loosens anything.
 */
export async function runCancelWaiting(
  context: PressContext,
  waiting: WaitingChange,
): Promise<void> {
  const standing = await standingNow(context, waiting);
  if (!standing.ok) {
    await context.answer(context.words(`error.${standing.error}`));
  } else if (standing.value === "waits") {
    const done = await cancelNow(context, waiting);
    await context.answer(done.ok ? undefined : context.words(`error.${done.error}`));
  } else {
    await context.answer(context.words(unchanged[standing.value]));
  }
  await context.dropPressedRow();
}
