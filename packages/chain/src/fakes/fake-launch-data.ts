import { err, ok, type Result } from "@binference/core";
import { z } from "zod";
import { type AccountRef, accountRefParts, printAccountRef } from "../caip/account-ref.js";
import { type AssetRef, parseAssetRef } from "../caip/asset-ref.js";
import type { TxDraft } from "../transaction.js";
import { type LaunchOptionValue, launchOptionValuesSchema } from "../venues/launch-option.js";
import type { DecodedLaunch } from "../venues/launch-terms.js";
import { type WrittenWords, writtenWordsSchema } from "../venues/launch-words.js";
import { fakeCallOf, isFakeUnsigned } from "./fake-draft.js";
import { fakePictureOf } from "./fake-launch-picture.js";

// A fake call's words hold no comma or bar, so free text is percent-encoded.
const word = (text: string): string => encodeURIComponent(text);

/** The data of a fake launchpad's create call, which its decoder reads back. */
export function fakeLaunchData(launch: DecodedLaunch): string {
  const { firstBuy } = launch;
  return [
    "launch",
    launch.token,
    word(launch.name),
    word(launch.symbol),
    word(launch.metadataUri ?? ""),
    launch.pair,
    launch.feeBase.toString(),
    firstBuy?.spend.base.toString() ?? "",
    firstBuy?.minOut.toString() ?? "",
    firstBuy === undefined ? "" : accountRefParts(firstBuy.recipient).address,
    word(JSON.stringify(launch.options)),
    launch.words === undefined ? "" : word(JSON.stringify(launch.words)),
    launch.picture === undefined ? "" : word(JSON.stringify(launch.picture)),
    launch.lapsesAtMs === undefined ? "" : String(launch.lapsesAtMs),
  ].join(",");
}

// The words' word: JSON of the words the call writes, none when empty; undefined when unreadable.
function wordsOf(text: string): { readonly words?: WrittenWords } | undefined {
  if (text === "") {
    return {};
  }
  try {
    const parsed = writtenWordsSchema.safeParse(JSON.parse(decodeURIComponent(text)));
    return parsed.success ? { words: parsed.data } : undefined;
  } catch {
    return undefined;
  }
}

// The settings' word: JSON of each setting by name, which a launch that fails to parse leaves out.
function optionsOf(text: string): Readonly<Record<string, LaunchOptionValue>> | undefined {
  try {
    const parsed = launchOptionValuesSchema.safeParse(JSON.parse(decodeURIComponent(text)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

// The first buy's words: its spend, its minimum out and its recipient, all empty for none.
function firstBuyOf(from: AccountRef, pair: AssetRef, words: readonly string[]) {
  const [spend = "", minOut = "", recipient = ""] = words;
  if (spend === "") {
    return minOut === "" && recipient === "" ? {} : undefined;
  }
  const account = printAccountRef({ chain: accountRefParts(from).chain, address: recipient });
  return isFakeUnsigned(spend) && isFakeUnsigned(minOut) && account.ok
    ? {
        firstBuy: {
          spend: { asset: pair, base: BigInt(spend) },
          minOut: BigInt(minOut),
          recipient: account.value,
        },
      }
    : undefined;
}

const wordAt = (words: readonly string[], index: number): string => words[index] ?? "";

const lapseSchema = z.coerce.number().pipe(z.int().positive());

// The picture the call writes and when it lapses, in epoch milliseconds, each none when its word
// is empty; undefined when either is unreadable.
function extrasOf(
  words: readonly string[],
): (Pick<DecodedLaunch, "picture"> & { readonly lapsesAtMs?: number }) | undefined {
  const picture = fakePictureOf(wordAt(words, 11));
  const lapse = wordAt(words, 12);
  const lapsesAt = lapse === "" ? undefined : lapseSchema.safeParse(lapse);
  if (picture === undefined || lapsesAt?.success === false) {
    return undefined;
  }
  return lapsesAt === undefined ? picture : { ...picture, lapsesAtMs: lapsesAt.data };
}

// The words of a create call after `launch`: token, name, symbol, metadata, pair, fee, the first
// buy's three words, the settings, the words it writes on chain, the picture it writes and when it
// lapses.
function launchOf(draft: TxDraft, words: readonly string[]): DecodedLaunch | undefined {
  const token = parseAssetRef(wordAt(words, 0));
  const pair = parseAssetRef(wordAt(words, 4));
  const fee = wordAt(words, 5);
  if (words.length !== 13 || !token.ok || !pair.ok || !isFakeUnsigned(fee)) {
    return undefined;
  }
  const bought = firstBuyOf(draft.from, pair.value, words.slice(6, 9));
  const options = optionsOf(wordAt(words, 9));
  const written = wordsOf(wordAt(words, 10));
  const extras = extrasOf(words);
  const metadataUri = decodeURIComponent(wordAt(words, 3));
  return bought === undefined ||
    options === undefined ||
    written === undefined ||
    extras === undefined
    ? undefined
    : {
        token: token.value,
        name: decodeURIComponent(wordAt(words, 1)),
        symbol: decodeURIComponent(wordAt(words, 2)),
        ...(metadataUri === "" ? {} : { metadataUri }),
        pair: pair.value,
        feeBase: BigInt(fee),
        ...bought,
        options,
        ...written,
        ...extras,
      };
}

/** Reads a fake launchpad's create call back from its data; any other draft is `unknown_call`. */
export function decodeFakeLaunch(draft: TxDraft): Result<DecodedLaunch, "unknown_call"> {
  const [kind, ...words] = fakeCallOf(draft)?.data.split(",") ?? [];
  const launch = kind === "launch" ? launchOf(draft, words) : undefined;
  return launch === undefined ? err("unknown_call") : ok(launch);
}
