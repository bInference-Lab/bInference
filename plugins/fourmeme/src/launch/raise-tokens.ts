import {
  err,
  type Http,
  type JsonValue,
  type LaunchUploadRefusal,
  ok,
  type Result,
} from "@binference/plugin-sdk";
import { z } from "zod";
import { type RaiseToken, raiseTokensOf } from "./api-answers.schema.js";
import { answerOf, sendApi } from "./fourmeme-api.js";
import { type PlacedLaunch, sameAddress } from "./launch-parts.js";

// Every raise the launcher takes makes a token of one billion, 18 decimals, 80% sold on the curve,
// as four.meme's create guide fixes them and every raise of its public config read on 2026-11-28.
const supplyText = "1000000000";
const saleRateText = "0.8";
const raiseDecimals = 18;
const openStatus = "PUBLISH";

const configSchema: z.ZodType<JsonValue> = z.json();

/**
 * Reads four.meme's public config of raise tokens, or why its API refused this machine. A refusal
 * the owner cannot act on, or an answer outside the API's shape, throws.
 */
export async function readRaiseTokens(
  http: Http,
  signal: AbortSignal,
): Promise<Result<readonly RaiseToken[], LaunchUploadRefusal>> {
  const call = { step: "config", path: "/public/config", method: "GET" } as const;
  const answer = answerOf("config", await sendApi(http, call, signal), configSchema);
  return answer.ok ? ok(raiseTokensOf(answer.value)) : answer;
}

/**
 * The raise token a launch's pair is in four.meme's public config, on the launch's chain, its open
 * entry where it lists the pair more than once: `no_route` for a pair the config does not list, or
 * lists with another supply, sale or decimals than the launcher writes; `pair_closed` for one
 * four.meme does not open launches against now.
 */
export function raiseOf(
  tokens: readonly RaiseToken[],
  placed: PlacedLaunch,
): Result<RaiseToken, "no_route" | "pair_closed"> {
  // The config may list a pair more than once, such as the coin again for one kind of wallet
  // (`BNB_MPC`, hidden, on 2026-11-30): an open entry wins over a closed one.
  const listed = tokens.filter(
    (token) =>
      token.networkCode === placed.chain.apiNetwork &&
      sameAddress(token.symbolAddress, placed.raiseAddress),
  );
  const raise = listed.find((token) => token.status === openStatus) ?? listed[0];
  const isShaped =
    raise?.totalAmount === supplyText &&
    raise.saleRate === saleRateText &&
    raise.decimals === raiseDecimals;
  if (raise === undefined || !isShaped) {
    return err("no_route");
  }
  return raise.status === openStatus ? ok(raise) : err("pair_closed");
}

/** A raise's `totalBAmount`, the most its curve raises, in base units of 18 decimals. */
export function maxRaisingOf(raise: RaiseToken): bigint {
  const [whole = "0", fraction = ""] = raise.totalBAmount.split(".");
  return BigInt(whole) * 10n ** 18n + BigInt(fraction.padEnd(18, "0"));
}
