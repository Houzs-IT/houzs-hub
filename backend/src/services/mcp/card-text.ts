// The approval card mixes the hub's own words with text people typed. It is kept as pieces, never as one text: whatever was
// typed is a piece of its own, in a sentence as in a field, and a blank is a different thing from text that spells a blank.
// The approval page draws each typed piece in its own box; only renderCardText joins them, for the chat, from these same pieces.
// No imports, so write-catalog.ts can use it wherever it is loaded.
export type Typed = { typed: string; isJson?: true };
export type CardValue = { blank: "none" | "empty" | "not known" } | Typed | { said: Sentence };
declare const madeBySay: unique symbol;
// Only say`...` makes one, so no text reaches the card without being told apart first.
export type Sentence = readonly (string | Typed)[] & { readonly [madeBySay]: true };
// The hub's words for a value it looked up: a name spelled like one of them is quoted.
const OWN_WORDS = ["nobody", "no room", "every room"];
type OwnWords = { own: string };
// set: a value that has no before (a new record, or a choice made for this change only).
export type CardRow = { note: Sentence } | { label: string; before: CardValue; after: CardValue } | { label: string; now: CardValue } | { label: string; set: CardValue };

// In the chat, what follows a line break inside a value carries this mark, which no line of the hub's own has.
export const VALUE_LINE = "  | ";

const LINE_BREAK = /\r\n|[\n\r\u0085\u2028\u2029]/g;
// Characters that draw nothing or reorder what is drawn. Emoji keep the marks that join and style them, and scripts that
// need a joiner between two letters keep it.
const NEEDED_JOINER = /(?<=\p{Emoji})[\uFE0E\uFE0F]|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)\u200D(?=\p{Extended_Pictographic})|(?<=[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Tamil}\p{Script=Bengali}]\p{M}*)[\u200C\u200D](?=[\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Tamil}\p{Script=Bengali}])/u;
const HIDDEN = new RegExp(`${NEEDED_JOINER.source}|[\\p{Cc}\\p{Cf}\\p{Default_Ignorable_Code_Point}\\u2800\\u{1D159}]`, "gu");
const ONLY_NEEDED_JOINER = /^[\uFE0E\uFE0F\u200C\u200D]$/;
const LONG_BLANK = /[\p{Zs}\t]{8,}/gu;
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFE\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;
const ARROW = /[-=~\u2010-\u2015\u2212]>|[\u2190-\u21FF\u25B6\u25BA\u2794-\u27BF\u27F0-\u27FF\u2900-\u297F\u2B00-\u2BFF\uFFE9-\uFFEC\u{1F800}-\u{1F8FF}]/gu;
const CURLY_QUOTE = /[\u201C-\u201F\u2033\u2036\u3003\u275D\u275E\uFF02]/;
const QUOTE_MARKS = new RegExp(`"|${CURLY_QUOTE.source}`, "g");
// What the chat may show with no quotes round it: plain words, numbers, dates and codes, which cannot look like anything else.
const PLAIN = /^(?=\S)(?!.*(?: {2}|: |:$))[A-Za-z0-9 _.,:+@/#%-]+(?<=\S)$/;

const nameCode = (char: string): string => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;
const writeArrows = (typed: string): string => typed.replace(ARROW, (arrow) => [...arrow].map(nameCode).join(""));
const writeBlanks = (typed: string): string => typed.replace(LONG_BLANK, (blank) => ` [${blank.length} spaces] `);
const writeHidden = (typed: string): string =>
  typed.replace(LINE_BREAK, "\n").replace(HIDDEN, (match, at: number, whole: string) => (match === "\n" || match === "\t" || (ONLY_NEEDED_JOINER.test(match) && isNeededJoiner(whole, at)) ? match : nameCode(match)));

function isNeededJoiner(whole: string, at: number): boolean {
  const sticky = new RegExp(NEEDED_JOINER.source, "uy");
  sticky.lastIndex = at;
  return sticky.test(whole);
}

export function readCardValue(fieldValue: unknown): CardValue {
  if (fieldValue === undefined) return { blank: "none" };
  if (fieldValue === null || fieldValue === "") return { blank: "empty" };
  return typeof fieldValue === "string" ? { typed: writeHidden(fieldValue) } : { typed: writeHidden(JSON.stringify(fieldValue)), isJson: true };
}

export const readTyped = (typed: string): Typed => ({ typed: writeHidden(typed.replace(LINE_BREAK, " ")) });

// The hub's own words, for a piece of a sentence that is not written out in the template itself.
export const own = (words: string): OwnWords => ({ own: words });

// say`Delete ${name}.`: what stands in the template is the hub's; whatever is put into it counts as typed unless own() says otherwise.
export function say(words: TemplateStringsArray, ...pieces: (string | Typed | OwnWords | Sentence)[]): Sentence {
  const readPiece = (piece: string | Typed | OwnWords | Sentence): readonly (string | Typed)[] => {
    if (typeof piece === "string") return piece ? [readTyped(piece)] : [];
    if ("own" in piece) return [piece.own];
    return "typed" in piece ? [piece] : piece;
  };
  const joined = words.flatMap((word, i) => [word, ...(i < pieces.length ? readPiece(pieces[i]) : [])]).filter((piece) => piece !== "");
  return joined as readonly (string | Typed)[] as Sentence;
}

export const joinSentences = (sentences: readonly Sentence[]): Sentence => sentences.reduce((joined, sentence, i) => (i ? say`${joined}, ${sentence}` : sentence), say``);

// Right-to-left text is kept inside its own place, or it would swap what stands on either side of it.
const isolate = (shown: string): string => (RIGHT_TO_LEFT.test(shown) ? `\u2068${shown}\u2069` : shown);

// Quoted unless plainly harmless: a new look-alike character needs no rule of its own.
function quoteLine(line: string): string {
  if (PLAIN.test(line)) return line;
  const shown = writeBlanks(line);
  return isolate(JSON.stringify(CURLY_QUOTE.test(shown) ? writeArrows(shown) : shown).replace(/\\\\u\{/g, "\\u{"));
}

// A looked-up name with a comma or brackets could pass for two names, or for the note after one.
const quoteName = (name: string): string => (PLAIN.test(name) && !name.includes(",") && !OWN_WORDS.includes(name.toLowerCase()) ? name : isolate(`"${showName(name)}"`));

function renderValue(value: CardValue): string {
  if ("blank" in value) return `(${value.blank})`;
  if ("said" in value) return value.said.map((piece) => (typeof piece === "string" ? piece : quoteName(piece.typed))).join("");
  if (value.isJson) return isolate(value.typed);
  return value.typed.split("\n").map(quoteLine).join(`\n${VALUE_LINE}`);
}

export const showValue = (fieldValue: unknown): string => renderValue(readCardValue(fieldValue));

// A name in a sentence of the hub's own stands between quotes, so it cannot close them or break the line.
export const showName = (name: string): string => writeArrows(writeBlanks(readTyped(name).typed.replace(QUOTE_MARKS, "'")));

export const renderSentence = (sentence: Sentence): string => sentence.map((piece) => (typeof piece === "string" ? piece : isolate(`"${showName(piece.typed)}"`))).join("");

function renderRow(row: CardRow): string {
  if ("note" in row) return renderSentence(row.note);
  if ("set" in row) return `${row.label}: ${renderValue(row.set)}`;
  return "now" in row ? `${row.label} (now): ${renderValue(row.now)}` : `${row.label}: ${renderValue(row.before)} → ${renderValue(row.after)}`;
}

// A typed name inside a plain answer in the chat, such as a refusal.
export const quoteTyped = (typed: unknown): string => renderSentence(say`${String(typed ?? "")}`);
export const renderCardText = (rows: readonly CardRow[]): string => rows.map(renderRow).join("\n");
