import { BinferenceError } from "@binference/core";
import { IntlMessageFormat } from "intl-messageformat";
import { intlTags, type MessageLocale } from "../locales.js";
import { messages } from "../messages.js";
import { type MessagePiece, type MessageValues, piecesOf } from "./message-pieces.js";

export type { MessageValues } from "./message-pieces.js";

/** One language's message formatters, which share one compiled message per key. */
export interface MessageFormats {
  /** Formats the message under a key with its values. */
  readonly message: (key: string, values?: MessageValues) => string;
  /** Writes the message under a key with its values as its own words and its values apart. */
  readonly pieces: (key: string, values?: MessageValues) => readonly MessagePiece[];
}

/**
 * Builds the message formatters of one language. Each message is compiled once, on first use.
 * Throws `i18n.unknown_message` for a key no file holds, and `i18n.bad_values` when the values
 * leave out an argument or do not fit it.
 */
export function createMessageFormats(locale: MessageLocale): MessageFormats {
  const catalog = messages[locale];
  // One entry per key at most, so the cache never grows past the catalog.
  const compiled = new Map<string, IntlMessageFormat>();
  const compile = (key: string): IntlMessageFormat => {
    const text = catalog[key];
    if (text === undefined) {
      throw new BinferenceError({
        code: "i18n.unknown_message",
        message: `No ${locale} message has the key ${key}.`,
        details: { key },
      });
    }
    const format = compiled.get(key) ?? new IntlMessageFormat(text, intlTags[locale]);
    compiled.set(key, format);
    return format;
  };
  const filled = <T>(key: string, fill: () => T): T => {
    try {
      return fill();
    } catch (error) {
      throw new BinferenceError({
        code: "i18n.bad_values",
        message: `The values do not fit the ${locale} message ${key}.`,
        cause: error,
        details: { key },
      });
    }
  };
  return {
    message: (key, values) => {
      const format = compile(key);
      return filled(key, () => {
        const result = format.format<string>(values);
        return typeof result === "string" ? result : result.join("");
      });
    },
    pieces: (key, values) => {
      const format = compile(key);
      return filled(key, () => piecesOf(format, values));
    },
  };
}
