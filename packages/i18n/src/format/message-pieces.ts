/**
 * One piece of a filled-in message: the message's own words, or the text one value fills in,
 * named by its argument. Only a value the message names as a bare `{name}`, and nowhere as a
 * select, a plural, a number or a tag, is a piece of its own; any other value is part of the words.
 */
export type MessagePiece =
  | { readonly kind: "words"; readonly text: string }
  | { readonly kind: "value"; readonly name: string; readonly text: string };

/** The values of a message's arguments: text already formatted, or a number for plurals. */
export type MessageValues = Readonly<Record<string, string | number>>;

/** The part of a parsed message's elements the pieces read. */
interface ParsedElement {
  readonly type: number;
  /** The text of plain text, or the name of the argument an element fills in. */
  readonly value?: string;
  /** A select's or a plural's branches. */
  readonly options?: Readonly<Record<string, { readonly value: readonly ParsedElement[] }>>;
  /** A tag's contents. */
  readonly children?: readonly ParsedElement[];
}

/** What the pieces need of a compiled message: its parse, and its fill into parts. */
export interface CompiledMessage {
  readonly getAst: () => readonly ParsedElement[];
  readonly formatToParts: <T>(
    values?: Readonly<Record<string, string | number | T>>,
  ) => readonly { readonly value: string | T }[];
}

// The parser's numbers for plain text and for a bare argument, `{name}`.
const literalType = 0;
const argumentType = 1;

/** An argument a message names, and whether it names it as a bare `{name}`. */
interface ArgumentUse {
  readonly name: string;
  readonly isBare: boolean;
}

function innerOf(element: ParsedElement): readonly ParsedElement[] {
  if (element.options !== undefined) {
    return Object.values(element.options).flatMap((option) => option.value);
  }
  return element.children ?? [];
}

function usesOf(element: ParsedElement): readonly ArgumentUse[] {
  if (element.value === undefined || element.type === literalType) {
    return [];
  }
  const own = { name: element.value, isBare: element.type === argumentType };
  return [own, ...innerOf(element).flatMap(usesOf)];
}

// The arguments a message names only as a bare `{name}`, in any branch of a select or a plural.
function bareArguments(elements: readonly ParsedElement[]): ReadonlySet<string> {
  const uses = elements.flatMap(usesOf);
  const elsewhere = new Set(uses.filter((use) => !use.isBare).map((use) => use.name));
  return new Set(
    uses.filter((use) => use.isBare && !elsewhere.has(use.name)).map((use) => use.name),
  );
}

/** A value handed to the message whole, so its text comes back as a part of its own. */
interface HeldValue {
  readonly name: string;
  readonly text: string;
}

/**
 * Fills in a compiled message and answers its pieces, whose texts joined are what the message
 * formats to. Throws what the message's format throws for values that leave out an argument or
 * do not fit it.
 */
export function piecesOf(
  message: CompiledMessage,
  values: MessageValues | undefined,
): readonly MessagePiece[] {
  const bare = bareArguments(message.getAst());
  const given = Object.entries(values ?? {}).map(
    (entry: readonly [string, string | number]): readonly [string, string | number | HeldValue] => {
      const [name, value] = entry;
      return [name, typeof value === "string" && bare.has(name) ? { name, text: value } : value];
    },
  );
  return message
    .formatToParts<HeldValue>(Object.fromEntries(given))
    .map(({ value }) =>
      typeof value === "string"
        ? { kind: "words", text: value }
        : { kind: "value", name: value.name, text: value.text },
    );
}
