import { err, type JsonValue, ok, type Result } from "@binference/core";
import { z } from "zod";

/** What the bot says about itself in one language, as an empty chat shows it before `/start`. */
export interface FakeDescription {
  /** Absent for the words of every language without its own. */
  readonly languageCode?: string;
  /** The description an empty chat with the bot shows; absent until one is set. */
  readonly description?: string;
  /** The short description the bot's profile and a shared link show; absent until one is set. */
  readonly shortDescription?: string;
}

/** A call the Bot API answers with its result, or the description of a 400. */
export type FakeSettingCall = (body: string) => Result<JsonValue, string>;

/** The bot's descriptions, as the Bot API keeps them. */
export interface FakeDescriptions {
  /** `setMyDescription` and `setMyShortDescription`, with Telegram's checks. */
  readonly calls: Readonly<Record<"setMyDescription" | "setMyShortDescription", FakeSettingCall>>;
  /** The words set for each language, once each, the last set winning. */
  descriptions(): readonly FakeDescription[];
}

// The Bot API's limits on `setMyDescription` and `setMyShortDescription`.
const maxDescriptionLength = 512;
const maxShortDescriptionLength = 120;

const callSchema = z.looseObject({
  description: z.string().optional(),
  short_description: z.string().optional(),
  language_code: z.string().optional(),
});

/** One of the two descriptions: the call's field, where it is kept, and its longest. */
interface DescriptionKind {
  readonly field: "description" | "short_description";
  readonly kept: "description" | "shortDescription";
  readonly maxLength: number;
}

const description: DescriptionKind = {
  field: "description",
  kept: "description",
  maxLength: maxDescriptionLength,
};
const shortDescription: DescriptionKind = {
  field: "short_description",
  kept: "shortDescription",
  maxLength: maxShortDescriptionLength,
};

/** Creates a bot with no description set. */
export function createFakeDescriptions(): FakeDescriptions {
  const set = new Map<string, FakeDescription>();
  const setOf =
    (kind: DescriptionKind): FakeSettingCall =>
    (body) => {
      const call = callSchema.safeParse(JSON.parse(body));
      if (!call.success) {
        return err("Bad Request: wrong parameters");
      }
      const words = call.data[kind.field] ?? "";
      const language = call.data.language_code ?? "";
      if (language !== "" && !/^[a-z]{2}$/.test(language)) {
        return err("Bad Request: invalid language code specified");
      }
      if (words.length > kind.maxLength) {
        return err(`Bad Request: ${kind.field} is too long`);
      }
      const kept = set.get(language) ?? (language === "" ? {} : { languageCode: language });
      set.set(language, { ...kept, [kind.kept]: words });
      return ok<JsonValue>(true);
    };
  return {
    calls: {
      setMyDescription: setOf(description),
      setMyShortDescription: setOf(shortDescription),
    },
    descriptions: () => [...set.values()],
  };
}
