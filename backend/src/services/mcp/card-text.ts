// The approval card mixes the hub's own words with text people typed. Typed text may never look like the hub's: its line
// breaks carry a mark no line of the hub's own has, and characters that hide or reorder text are written out by code.
export const VALUE_LINE = "  | ";

const LINE_BREAK = /\r\n|[\n\r\u0085\u2028\u2029]/g;
// Controls, bidi and zero-width characters, and letters and marks that draw nothing.
const HIDDEN = /[\p{Cc}\p{Cf}\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]/gu;
// Enough blanks in a row push what follows onto a line of its own.
const LONG_BLANK = /(?<=\S)[\p{Zs}\t]{8,}(?=\S)/gu;
const nameCode = (char: string): string => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;

// One card line or one value: everything after its first line is marked as a continuation.
export const markLines = (typed: string): string =>
  typed
    .replace(LINE_BREAK, "\n")
    .replace(LONG_BLANK, (blank) => ` [${blank.length} spaces] `)
    .replace(HIDDEN, (char) => (char === "\n" || char === "\t" ? char : nameCode(char)))
    .replaceAll("\n", `\n${VALUE_LINE}`);

// The arrow between before and after belongs to the card, and so do its words for a blank, such as (none).
export function showValue(fieldValue: unknown): string {
  if (fieldValue === undefined) return "(none)";
  if (fieldValue === null || fieldValue === "") return "(empty)";
  const typed = typeof fieldValue === "string" ? (/^\s*\(.*\)\s*$/.test(fieldValue) ? JSON.stringify(fieldValue) : fieldValue) : JSON.stringify(fieldValue);
  return markLines(typed.replaceAll("→", nameCode("→")));
}

// A record's name stands between quotes on a line of the card's own, so it cannot close them or break the line.
export const showName = (name: string): string => markLines(name.replace(LINE_BREAK, " ").replace(/["“”→]/g, (char) => (char === "→" ? nameCode(char) : "'")));

export const showJson = (value: unknown): string | null => (value === null || value === undefined ? null : typeof value === "string" ? showValue(value) : JSON.stringify(value, null, 2).replace(HIDDEN, (char) => (char === "\n" ? char : nameCode(char))));
