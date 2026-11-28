/** The most characters one line of a status message shows. */
export const maxLineChars = 120;

// The most tool lines a status message shows: the newest.
const maxToolLines = 8;

/**
 * A text as one line of at most `maxChars` characters, counted by code point: its spaces and line
 * breaks folded into single spaces, and a longer text cut with `…`, at a word's end when one lies
 * past 60% of the line.
 */
export function compactLine(text: string, maxChars: number): string {
  const folded = text.replaceAll(/\s+/gu, " ").trim();
  const characters = Array.from(folded);
  if (characters.length <= maxChars) {
    return folded;
  }
  const head = characters
    .slice(0, maxChars - 1)
    .join("")
    .trimEnd();
  const wordEnd = head.search(/\s+\S*$/u);
  return wordEnd > Math.floor(maxChars * 0.6) ? `${head.slice(0, wordEnd).trimEnd()}…` : `${head}…`;
}

/**
 * The tool lines with one more at the end, cut to one line of 120 characters: an empty line or
 * one the same as the last adds nothing, and only the newest 8 stay.
 */
export function withToolLine(lines: readonly string[], line: string): readonly string[] {
  const compact = compactLine(line, maxLineChars);
  if (compact === "" || lines.at(-1) === compact) {
    return lines;
  }
  return [...lines, compact].slice(-maxToolLines);
}
