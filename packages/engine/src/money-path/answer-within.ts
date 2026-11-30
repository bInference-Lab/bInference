import type { Clock } from "@binference/core";

/**
 * Answers `going` once it settles, or, should it still run `withinMs` from now, what `meanwhile`
 * reads then (decision 0479). A fault of `going` before then rejects the answer.
 */
export async function answerWithin<T>(
  going: Promise<T>,
  wait: { readonly clock: Clock; readonly withinMs: number },
  meanwhile: () => Promise<T>,
): Promise<T> {
  const timer = new AbortController();
  // The timer only ever ends by its time or, once the race is decided, by this abort.
  const late = wait.clock.sleep(Math.max(0, wait.withinMs), timer.signal).catch(() => undefined);
  try {
    const first = await Promise.race([going.then((answer) => ({ answer })), late]);
    return first === undefined ? await meanwhile() : first.answer;
  } finally {
    timer.abort();
  }
}
