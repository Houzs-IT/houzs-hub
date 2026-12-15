// Text attachments are cleaned of meeting passcodes and sign-in links window by window, so memory stays near the file's own size.
import { isRunBreak, LINK_WITHHELD, LONG_RUN_CHUNK, LongRunCheck, MEETING_CONTEXT, scrubLinksInText } from "./link-scrub.ts";

const TEXT_EXTENSION = /\.(txt|csv|tsv|ics|vcf|json|xml|md|html?|eml|log|ya?ml|rtf|ini|conf)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|rtf)|message\/rfc822)/i;
const SNIFF_BYTES = 8 * 1024;
const WINDOW_BYTES = 128 * 1024;
// PDF, ZIP (xlsx, docx), PNG, JPEG, OLE (xls, doc), gzip: binary whatever the name or recorded type says, sent unchanged.
// GIF and RIFF start with ASCII letters, so they only stop the content check; a file named or typed as text is still cleaned.
const BINARY_MAGIC = [[0x25, 0x50, 0x44, 0x46], [0x50, 0x4b, 0x03, 0x04], [0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0xd0, 0xcf, 0x11, 0xe0], [0x1f, 0x8b]];
const ASCII_MAGIC = [[0x47, 0x49, 0x46, 0x38], [0x52, 0x49, 0x46, 0x46]];
// A cut right after a label would part it from its value ("Passcode:" | "987654"), so such a cut is avoided.
const LABEL_TAIL = /(?:pass[ \t]*code|password|host[ \t]*key|conference[ \t]*id|laluan|pin|\u5bc6\u7801|\bis)[ \t]*(?:[:\uff1a=\-\u2013\u2014][ \t]*)?(?:[\r\n][ \t]*)*$/i;
const TAIL_UNITS = 48;
// iCalendar and vCard fold long lines (a line break, then a space or tab): those files are read unfolded.
const FOLDED_EXTENSION = /\.(ics|vcf)$/i;
const FOLDED_MIME = /^text\/(calendar|vcard|x-vcard)/i;
const FOLDED_HEAD = /^(\ufeff)?BEGIN:(VCALENDAR|VCARD)/i;
// Only the last few breaks of a window are tried as cuts, so a file of labels costs no more than any other.
const CUT_TRIES = 64;

type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "one-byte";

const startsWithAny = (bytes: Uint8Array, signatures: number[][]): boolean => signatures.some((magic) => magic.every((byte, at) => bytes[at] === byte));

// BOM-less UTF-16: in the sample, nearly every byte on one side of each pair is NUL and almost none on the other.
function utf16ByNuls(bytes: Uint8Array): "utf-16le" | "utf-16be" | null {
  const sample = bytes.subarray(0, SNIFF_BYTES);
  if (sample.length < 4) return null;
  let evenNuls = 0;
  let oddNuls = 0;
  for (let at = 0; at + 1 < sample.length; at += 2) {
    if (sample[at] === 0) evenNuls++;
    if (sample[at + 1] === 0) oddNuls++;
  }
  const pairs = Math.floor(sample.length / 2);
  if (oddNuls >= pairs * 0.9 && evenNuls <= pairs * 0.05) return "utf-16le";
  if (evenNuls >= pairs * 0.9 && oddNuls <= pairs * 0.05) return "utf-16be";
  return null;
}

const bomEncoding = (bytes: Uint8Array): "utf-16le" | "utf-16be" | null => (bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null);

// UTF-8, Latin-1 or Windows-1252 text: at least 95% of the sample is not a control byte (tab and line breaks count as text).
function isMostlyPrintable(sample: Uint8Array): boolean {
  let printable = 0;
  for (const byte of sample) if (byte >= 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) printable++;
  return printable >= sample.length * 0.95;
}

// By the file's own name or type, or by its content: UTF-16, or a first 8 KB without NULs that is mostly printable.
export function isTextFile(fileName: string, mimeType: string, bytes?: Uint8Array): boolean {
  if (bytes && startsWithAny(bytes, BINARY_MAGIC)) return false;
  if (TEXT_EXTENSION.test(fileName.trim()) || TEXT_MIME.test(mimeType.trim())) return true;
  if (!bytes || bytes.length === 0 || startsWithAny(bytes, ASCII_MAGIC)) return false;
  if (bomEncoding(bytes) !== null || utf16ByNuls(bytes) !== null) return true;
  const sample = bytes.subarray(0, SNIFF_BYTES);
  if (sample.includes(0)) return false;
  return isMostlyPrintable(sample);
}

function encodeAs(fileText: string, encoding: Encoding): Uint8Array {
  if (encoding === "utf-8") return new TextEncoder().encode(fileText);
  if (encoding === "one-byte") {
    const oneByteText = fileText.replace(/[^\x00-\xff]/g, (char) => encodeURIComponent(char));
    const out = new Uint8Array(oneByteText.length);
    for (let at = 0; at < oneByteText.length; at++) out[at] = oneByteText.charCodeAt(at);
    return out;
  }
  const out = new Uint8Array(fileText.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < fileText.length; i++) view.setUint16(i * 2, fileText.charCodeAt(i), encoding === "utf-16le");
  return out;
}

// One character per byte, losslessly. The native decoder is used when it maps every byte to itself (no 0x80 to 0x9f bytes,
// which windows-1252 would turn into other characters); otherwise bytes are mapped one by one.
export function oneByteText(bytes: Uint8Array): string {
  let hasC1 = false;
  for (let at = 0; at < bytes.length && !hasC1; at++) hasC1 = bytes[at] >= 0x80 && bytes[at] <= 0x9f;
  if (!hasC1) {
    try {
      return new TextDecoder("latin1", { fatal: false, ignoreBOM: true }).decode(bytes);
    } catch {
      hasC1 = true;
    }
  }
  const chunks: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) chunks.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  return chunks.join("");
}

// The same window rule for text already decoded (e-mail parts): after a line break that does not follow a label, else after
// the last space, else at the window size. Always past start.
// Every search stays inside the window, and a run longer than the window is taken whole, so the cost is linear in the text.
export function textWindowEnd(text: string, start: number, end: number): number {
  const limit = Math.min(end, start + WINDOW_BYTES);
  if (limit === end) return end;
  const windowText = text.slice(start, limit);
  let tries = 0;
  for (let at = windowText.lastIndexOf("\n"); at >= 0 && tries < CUT_TRIES; at = at > 0 ? windowText.lastIndexOf("\n", at - 1) : -1, tries++) {
    if (!LABEL_TAIL.test(windowText.slice(Math.max(0, at + 1 - TAIL_UNITS), at + 1))) return start + at + 1;
  }
  for (let at = windowText.length - 1; at > 0; at--) if (isRunBreak(windowText.charCodeAt(at))) return start + at + 1;
  let runEnd = limit;
  while (runEnd < end && !isRunBreak(text.charCodeAt(runEnd))) runEnd++;
  return runEnd;
}

export function isFoldedText(fileName: string, mimeType: string, bytes: Uint8Array): boolean {
  if (FOLDED_EXTENSION.test(fileName.trim()) || FOLDED_MIME.test(mimeType.trim())) return true;
  return FOLDED_HEAD.test(new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes.subarray(0, 32)));
}

class TextFileReader {
  readonly bytes: Uint8Array;
  readonly encoding: Encoding;
  readonly unit: number;
  private readonly strict: TextDecoder | null;

  constructor(bytes: Uint8Array, encoding: Encoding) {
    this.bytes = bytes;
    this.encoding = encoding;
    this.unit = encoding === "utf-16le" || encoding === "utf-16be" ? 2 : 1;
    this.strict = encoding === "one-byte" ? null : new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
  }

  codeAt(at: number): number {
    if (this.unit === 1) return this.bytes[at];
    return this.encoding === "utf-16le" ? this.bytes[at] | (this.bytes[at + 1] << 8) : (this.bytes[at] << 8) | this.bytes[at + 1];
  }

  // In UTF-8 only ASCII bytes can be breaks: 0x85 and 0xa0 are also continuation bytes there.
  isBreakAt(at: number): boolean {
    const code = this.codeAt(at);
    return this.encoding === "utf-8" ? code < 0x80 && isRunBreak(code) : isRunBreak(code);
  }

  // Throws on bytes that are not this encoding.
  decodeWindow(start: number, end: number): string {
    const slice = this.bytes.subarray(start, end);
    return this.strict ? this.strict.decode(slice, { stream: true }) : oneByteText(slice);
  }

  decodeLoose(start: number, end: number): string {
    const slice = this.bytes.subarray(start, end);
    return this.encoding === "one-byte" ? oneByteText(slice) : new TextDecoder(this.encoding, { fatal: false, ignoreBOM: true }).decode(slice);
  }

  // Where the label at the end of the text before cut starts, or null when that text does not end with a label.
  labelStartBefore(cut: number): number | null {
    let tailStart = Math.max(0, cut - TAIL_UNITS * this.unit);
    while (this.encoding === "utf-8" && tailStart < cut && (this.bytes[tailStart] & 0xc0) === 0x80) tailStart++;
    const tail = this.decodeLoose(tailStart, cut);
    const label = LABEL_TAIL.exec(tail);
    if (!label) return null;
    const prefix = tail.slice(0, label.index);
    const prefixBytes = this.encoding === "utf-8" ? new TextEncoder().encode(prefix).length : prefix.length * this.unit;
    return Math.min(cut, tailStart + prefixBytes);
  }

  // A meeting link or ID anywhere in the file makes every PIN in it count, also one before the link.
  hasMeetingAnywhere(): boolean {
    const step = WINDOW_BYTES;
    for (let at = 0; at < this.bytes.length; at += step) {
      if (MEETING_CONTEXT.test(this.decodeLoose(at, Math.min(this.bytes.length, at + step + 64 * this.unit)))) return true;
    }
    return false;
  }

  // Where this window ends (always after start): after a line break, else after any run break, not right after a label.
  // When every tried break follows a label, the window ends before that label, so the label goes to the next window with its value.
  // null: no break at all, the window is one long run.
  windowEnd(start: number): number | null {
    const limit = Math.min(this.bytes.length, start + WINDOW_BYTES);
    if (limit === this.bytes.length) return limit;
    let lastBreak = -1;
    for (const wantsLineBreak of [true, false]) {
      let tries = 0;
      for (let at = limit - this.unit; at >= start && tries < CUT_TRIES; at -= this.unit) {
        if (wantsLineBreak ? this.codeAt(at) !== 0x0a : !this.isBreakAt(at)) continue;
        tries++;
        if (lastBreak < 0 && this.isBreakAt(at)) lastBreak = at;
        if (this.labelStartBefore(at + this.unit) === null) return at + this.unit;
      }
    }
    if (lastBreak < 0) return null;
    const labelStart = this.labelStartBefore(lastBreak + this.unit);
    return labelStart !== null && labelStart > start ? labelStart : lastBreak + this.unit;
  }

  // Always past start, so the caller moves on even when start is itself a break.
  runEnd(start: number): number {
    let at = start + this.unit;
    while (at < this.bytes.length && !this.isBreakAt(at)) at += this.unit;
    return Math.min(at, this.bytes.length);
  }

  // A run longer than a window is not decoded whole: it is checked in chunks (overlapping, so a word across two is seen).
  isLongRunWithheld(start: number, end: number): boolean {
    const check = new LongRunCheck();
    const step = LONG_RUN_CHUNK * this.unit;
    for (let at = start; at < end; at += step) check.feed(this.decodeLoose(at, Math.min(end, at + step + 8 * this.unit)));
    return check.shouldWithhold;
  }
}

export function joinPieces(pieces: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}

function scrubWindows(bytes: Uint8Array, encoding: Encoding): Uint8Array | null {
  const reader = new TextFileReader(bytes, encoding);
  const pieces: Uint8Array[] = [];
  let hasChanged = false;
  const meetingSeen = reader.hasMeetingAnywhere();
  // Every pass moves start forward by at least one unit (windowEnd and runEnd both return more than start), so this ends.
  for (let start = 0; start < bytes.length; ) {
    const end = reader.windowEnd(start);
    if (end === null) {
      const runEnd = reader.runEnd(start);
      const isWithheld = reader.isLongRunWithheld(start, runEnd);
      pieces.push(isWithheld ? encodeAs(LINK_WITHHELD, encoding) : bytes.subarray(start, runEnd));
      hasChanged ||= isWithheld;
      start = runEnd;
      continue;
    }
    let windowText: string;
    try {
      windowText = reader.decodeWindow(start, end);
    } catch {
      return null;
    }
    const cleaned = scrubLinksInText(windowText, meetingSeen);
    if (cleaned === windowText) {
      pieces.push(bytes.subarray(start, end));
    } else {
      pieces.push(encodeAs(cleaned, encoding));
      hasChanged = true;
    }
    start = end;
  }
  return hasChanged ? joinPieces(pieces) : bytes;
}

// iCalendar / vCard: the whole file (at most the text cap) is unfolded once, then cleaned in windows of the unfolded text.
// When something changed the file is sent unfolded, which is still valid; otherwise as stored, folds and all.
function scrubFolded(bytes: Uint8Array, encoding: Encoding): Uint8Array | null {
  let fileText: string;
  try {
    fileText = encoding === "one-byte" ? oneByteText(bytes) : new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
  const unfolded = unfold(fileText);
  fileText = "";
  const meetingSeen = MEETING_CONTEXT.test(unfolded);
  // First pass: only the windows that changed are kept. Nothing is encoded unless something changed.
  const cuts: number[] = [];
  const changed = new Map<number, string>();
  for (let start = 0; start < unfolded.length; ) {
    const end = textWindowEnd(unfolded, start, unfolded.length);
    const windowText = unfolded.slice(start, end);
    const cleaned = scrubLinksInText(windowText, meetingSeen);
    if (cleaned !== windowText) changed.set(cuts.length, cleaned);
    cuts.push(end);
    start = end;
  }
  if (!changed.size) return bytes;
  const pieces: Uint8Array[] = [];
  for (let at = 0, start = 0; at < cuts.length; start = cuts[at++]) pieces.push(encodeAs(changed.get(at) ?? unfolded.slice(start, cuts[at]), encoding));
  return joinPieces(pieces);
}

const UNFOLD_PARTS = 4096;

// Folds removed with a loop over line breaks: a global replace over millions of folds builds a large intermediate list.
function unfold(text: string): string {
  const groups: string[] = [];
  let parts: string[] = [];
  let partsLength = 0;
  let from = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) {
    const next = text.charCodeAt(at + 1);
    if (next !== 0x20 && next !== 0x09) continue;
    const cut = at > from && text.charCodeAt(at - 1) === 0x0d ? at - 1 : at;
    if (cut > from) parts.push(text.slice(from, cut));
    partsLength += cut - from;
    from = at + 2;
    if (partsLength >= WINDOW_BYTES || parts.length >= UNFOLD_PARTS) {
      groups.push(parts.join(""));
      parts = [];
      partsLength = 0;
    }
  }
  if (from === 0) return text;
  parts.push(text.slice(from));
  groups.push(parts.join(""));
  return groups.join("");
}

// UTF-8, UTF-16 (with or without a BOM) and one-byte files (Latin-1, Windows-1252) are cleaned; anything else is sent as stored.
export function scrubTextFileBytes(bytes: Uint8Array, fileName = "", mimeType = ""): Uint8Array {
  if (startsWithAny(bytes, BINARY_MAGIC)) return bytes;
  const scrub = isFoldedText(fileName, mimeType, bytes) ? scrubFolded : scrubWindows;
  const utf16 = bomEncoding(bytes) ?? utf16ByNuls(bytes);
  if (utf16) return scrub(bytes, utf16) ?? bytes;
  const asUtf8 = scrub(bytes, "utf-8");
  if (asUtf8) return asUtf8;
  // Not UTF-8: one byte per character, so every byte maps back unchanged. A file with NULs is binary.
  if (bytes.includes(0)) return bytes;
  return scrub(bytes, "one-byte") ?? bytes;
}
