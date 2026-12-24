// The approval card mixes the hub's own words with text people typed. Typed text may never look like the hub's: its line
// breaks carry a mark no line of the hub's own has, and characters that hide or reorder text are written out by code.
export const VALUE_LINE = "  | ";

const LINE_BREAK = /\r\n|[\n\r\u0085\u2028\u2029]/g;
// Controls, bidi and zero-width characters, and letters and marks that draw nothing. The two emoji style marks stay.
const HIDDEN = /(?![\uFE0E\uFE0F])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800\u{1D159}]/gu;
// Enough blanks in a row, at the start or between words, push what follows onto a line of its own.
const LONG_BLANK = /(?:^|(?<=\S))[\p{Zs}\t]{8,}(?=\S)/gu;
// In the chat's one text, a value holding an arrow of any kind, or in brackets like the card's words for a blank, is quoted.
const ARROW = /[-=~]>|[\u2190-\u21FF\u2794-\u27BF\u27F0-\u27FF\u2900-\u297F\u2B00-\u2BFF\uFFE9-\uFFEC\u{1F800}-\u{1F8FF}]/u;
const IN_BRACKETS = /^\s*[(\uFF08].*[)\uFF09]\s*$/s;
const QUOTE_MARKS = /["\u201C-\u201F\u2033\u2036\u3003\u275D\u275E\uFF02]/g;
const nameCode = (char: string): string => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;

const writeHidden = (typed: string): string =>
  typed
    .replace(LINE_BREAK, "\n")
    .replace(LONG_BLANK, (blank) => ` [${blank.length} spaces] `)
    .replace(HIDDEN, (char) => (char === "\n" || char === "\t" ? char : nameCode(char)));

// One card line or one value: everything after its first line is marked as a continuation.
export const markLines = (typed: string): string => writeHidden(typed).replaceAll("\n", `\n${VALUE_LINE}`);

// The card is kept as pieces, never as one text: whatever was typed is a piece of its own, in a sentence as in a field, and
// a blank is a different thing from text that spells a blank. The approval page draws each typed piece in its own box; only
// renderCardText joins them, for the chat, from these same pieces.
export type Typed = { typed: string };
export type CardValue = { blank: "none" | "empty" | "not readable before" } | Typed;
export type Sentence = (string | Typed)[];
export type CardRow = { note: Sentence } | { label: string; before: CardValue; after: CardValue } | { label: string; now: CardValue };

export function readCardValue(fieldValue: unknown): CardValue {
  if (fieldValue === undefined) return { blank: "none" };
  if (fieldValue === null || fieldValue === "") return { blank: "empty" };
  return { typed: writeHidden(typeof fieldValue === "string" ? fieldValue : JSON.stringify(fieldValue)) };
}

export const readTyped = (typed: string): Typed => ({ typed: writeHidden(typed.replace(LINE_BREAK, " ")) });

// say`Delete ${typedPiece}.`: the hub's words and the typed pieces, still apart.
export function say(words: TemplateStringsArray, ...pieces: (string | Typed | Sentence)[]): Sentence {
  return words.flatMap((word, i) => [word, ...(i < pieces.length ? [pieces[i]].flat() : [])]).filter((piece) => piece !== "");
}

function renderValue(value: CardValue): string {
  if ("blank" in value) return `(${value.blank})`;
  const isPlain = !ARROW.test(value.typed) && !IN_BRACKETS.test(value.typed);
  return value.typed.split("\n").map((line) => (isPlain ? line : JSON.stringify(line))).join(`\n${VALUE_LINE}`);
}

export const showValue = (fieldValue: unknown): string => renderValue(readCardValue(fieldValue));

// A name in a sentence of the hub's own stands between quotes, so it cannot close them or break the line.
export const showName = (name: string): string => readTyped(name).typed.replace(QUOTE_MARKS, "'").replace(new RegExp(ARROW, "gu"), (arrow) => [...arrow].map(nameCode).join(""));

export const renderSentence = (sentence: Sentence): string => sentence.map((piece) => (typeof piece === "string" ? piece : `"${showName(piece.typed)}"`)).join("");

function renderRow(row: CardRow): string {
  if ("note" in row) return renderSentence(row.note);
  return "now" in row ? `${row.label} (now): ${renderValue(row.now)}` : `${row.label}: ${renderValue(row.before)} → ${renderValue(row.after)}`;
}

export const renderCardText = (rows: readonly CardRow[]): string => rows.map(renderRow).join("\n");
