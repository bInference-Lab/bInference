import { accountRefParts } from "@binference/chain";
import { ok, type Result } from "@binference/core";
import type { ProtocolErrorCode } from "@binference/protocol";
import { redrawLimits } from "./agent-commands.js";
import type { PressContext } from "./command-context.js";
import type { CancelPress, WaitingChange } from "./notice-callback.js";
import { redrawStatus } from "./status-command.js";

/** What a call answered: done, or refused with a protocol error code. */
type Answered<T> = Result<T, ProtocolErrorCode>;

/**
 * Where the change stands now: it still waits, nothing waits, or another change waits than the one
 * the button's message showed: a newer rescue address, or looser limits or a looser send level
 * that take effect at another moment.
 */
type Standing = "waits" | "gone" | "another";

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

// Whether the change still waits now: the rescue address the message named, or the agent's looser
// limits or send level at the moment it showed. The cancel operations answer done when nothing
// waits and cancel whatever waits, so only this read tells a press on an old message that its
// change is gone, or that another one waits, which it never cancels.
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
  if (!read.ok) {
    return read;
  }
  const { pending } = read.value;
  if (pending === undefined) {
    return ok("gone");
  }
  return ok(pending.effectiveAt === waiting.at ? "waits" : "another");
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

// After a press, the reply the button sat under drawn again as things stand now, or, under a
// notice, the pressed button's row gone and the notice's words kept.
async function afterPress(context: PressContext, press: CancelPress): Promise<void> {
  const { waiting, underView } = press;
  if (!underView) {
    await context.dropPressedRow();
  } else if (waiting.change === "rescue") {
    await redrawStatus(context);
  } else {
    await redrawLimits(context, waiting.agent);
  }
}

/**
 * A press of a cancel button, a notice's or one under `/status` or `/limits`: cancels the change
 * that waits through the engine, as the owner on Telegram, which journals the cancel and announces
 * it with its own notice. It runs only while the change its message showed still waits: the
 * rescue address it named, or looser limits or a looser send level at the moment it showed. The
 * press is answered with no words once it is done, or with the error message of a refusal,
 * `telegram.notice.nothingWaits` when that change no longer waits, or `telegram.notice.otherWaits`
 * when another change waits, which this button never cancels. Then a notice loses the button's
 * row and keeps its other rows, and a reply is drawn again as things stand. Cancelling is
 * braking: it never loosens anything.
 */
export async function runCancelWaiting(context: PressContext, press: CancelPress): Promise<void> {
  const { waiting } = press;
  const standing = await standingNow(context, waiting);
  if (!standing.ok) {
    await context.answer(context.words(`error.${standing.error}`));
  } else if (standing.value === "waits") {
    const done = await cancelNow(context, waiting);
    await context.answer(done.ok ? undefined : context.words(`error.${done.error}`));
  } else if (standing.value === "another") {
    await context.answer(context.words("telegram.notice.otherWaits", { change: waiting.change }));
  } else {
    await context.answer(context.words("telegram.notice.nothingWaits"));
  }
  await afterPress(context, press);
}
