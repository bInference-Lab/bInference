import type { Bps } from "@binference/core";
import type { MessageLocale } from "../locales.js";
import { formatChartValue } from "./chart-value.js";
import { formatPercent, formatTokenAmount, formatUsd, formatUsdChange } from "./format-amount.js";
import { createMessageFormats, type MessageValues } from "./format-message.js";
import { createTimeFormats } from "./format-time.js";
import type { MessagePiece } from "./message-pieces.js";

/** Whom a formatter writes for: the owner's language and IANA timezone. */
export interface FormatterOptions {
  readonly locale: MessageLocale;
  /** An IANA timezone such as `Asia/Shanghai`, from the owner's settings. */
  readonly timeZone: string;
}

/**
 * The one formatter every surface uses for words, amounts and times. Numbers and money read the
 * same in both languages (`$1.20`, `0.005 BNB`); messages, dates and plurals follow the language.
 */
export interface Formatter {
  readonly locale: MessageLocale;
  /** The message under a full key such as `reason.daily_cap`, with its values filled in. */
  readonly message: (key: string, values?: MessageValues) => string;
  /**
   * The same message as its own words and its values apart, for a surface that marks up what a
   * value shows and never reads a value's text as markup. Its pieces' texts joined are `message`.
   */
  readonly pieces: (key: string, values?: MessageValues) => readonly MessagePiece[];
  /** A token amount from base units and the token's decimals, to 6 significant digits. */
  readonly tokenAmount: (amountBase: bigint, decimals: number) => string;
  /** A USD value from micro-dollars, with 2 decimals; `<$0.01` under a cent. */
  readonly usd: (usdMicros: bigint) => string;
  /** A gain or a loss in micro-dollars, with its sign: `+$2.40`, `-$0.85`, `$0.00`. */
  readonly usdChange: (usdMicros: bigint) => string;
  /** A rate in basis points as a percentage with 2 decimals. */
  readonly percent: (rate: Bps) => string;
  /** The time of day, `HH:mm:ss`, in the owner's timezone. */
  readonly time: (epochMs: number) => string;
  /** The day in the owner's timezone, in the language's own form. */
  readonly date: (epochMs: number) => string;
  /** The day and the time of day together. */
  readonly dateTime: (epochMs: number) => string;
  /** A chart's value on its axis: up to 4 decimals, compact from 10,000 up. */
  readonly chartValue: (value: number) => string;
}

/**
 * Builds the formatter for one owner. Throws `i18n.bad_time_zone` when `Intl` does not know the
 * timezone.
 */
export function createFormatter(options: FormatterOptions): Formatter {
  const times = createTimeFormats(options.locale, options.timeZone);
  return {
    locale: options.locale,
    ...createMessageFormats(options.locale),
    tokenAmount: formatTokenAmount,
    usd: formatUsd,
    usdChange: formatUsdChange,
    percent: formatPercent,
    chartValue: formatChartValue,
    ...times,
  };
}
