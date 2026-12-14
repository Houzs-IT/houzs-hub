// Text attachments are cleaned of meeting passcodes and sign-in links window by window, so memory stays near the file's own size.
import { isRunBreak, LINK_WITHHELD, LONG_RUN_SECRET, scrubLinksInText } from "./link-scrub.ts";

const TEXT_EXTENSION = /\.(txt|csv|tsv|ics|vcf|json|xml|md|html?|eml|log|ya?ml|rtf|ini|conf)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|rtf)|message\/rfc822)/i;
const SNIFF_BYTES = 8 * 1024;
const WINDOW_BYTES = 128 * 1024;
const LONG_RUN_CHUNK = 64 * 1024;
// ZIP (xlsx, docx), PNG, JPEG, OLE (xls, doc), gzip: binary whatever the name says. PDF, GIF and RIFF start with ASCII, so they
// only stop the content check; a file named or typed as text that starts with those letters is still cleaned.
const BINARY_MAGIC = [[0x50, 0x4b, 0x03, 0x04], [0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0xd0, 0xcf, 0x11, 0xe0], [0x1f, 0x8b]];
const ASCII_MAGIC = [[0x25, 0x50, 0x44, 0x46], [0x47, 0x49, 0x46, 0x38], [0x52, 0x49, 0x46, 0x46]];
// A cut right after a label would part it from its value ("Passcode:" | "987654"), so such a cut is not used.
const LABEL_TAIL = /(?:pass[ \t]*code|password|host[ \t]*key|conference[ \t]*id|laluan|pin|\u5bc6\u7801|\bis)[ \t]*(?:[:\uff1a=\-\u2013\u2014][ \t]*)?\r?\n?$/i;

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
  if (TEXT_EXTENSION.test(fileName.trim()) || TEXT_MIME.test(mimeType.trim())) return true;
  if (!bytes || bytes.length === 0 || startsWithAny(bytes, BINARY_MAGIC) || startsWithAny(bytes, ASCII_MAGIC)) return false;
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

function oneByteText(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) chunks.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  return chunks.join("");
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

  endsWithLabel(cut: number): boolean {
    return LABEL_TAIL.test(this.decodeLoose(Math.max(0, cut - 48 * this.unit), cut));
  }

  // Where this window ends: after a line break, else after any run break, never right after a label; null when the window is one run.
  windowEnd(start: number): number | null {
    const limit = Math.min(this.bytes.length, start + WINDOW_BYTES);
    if (limit === this.bytes.length) return limit;
    for (const wantsLineBreak of [true, false]) {
      for (let at = limit - this.unit; at >= start; at -= this.unit) {
        const isCandidate = wantsLineBreak ? this.codeAt(at) === 0x0a : this.isBreakAt(at);
        if (isCandidate && !this.endsWithLabel(at + this.unit)) return at + this.unit;
      }
    }
    return null;
  }

  runEnd(start: number): number {
    let at = start;
    while (at < this.bytes.length && !this.isBreakAt(at)) at += this.unit;
    return at;
  }

  // A run longer than a window is not decoded whole: it is checked in chunks (overlapping, so a word across two is seen).
  longRunNamesSecret(start: number, end: number): boolean {
    const step = LONG_RUN_CHUNK * this.unit;
    for (let at = start; at < end; at += step) {
      if (LONG_RUN_SECRET.test(this.decodeLoose(at, Math.min(end, at + step + 8 * this.unit)))) return true;
    }
    return false;
  }
}

function scrubWindows(bytes: Uint8Array, encoding: Encoding): Uint8Array | null {
  const reader = new TextFileReader(bytes, encoding);
  const pieces: Uint8Array[] = [];
  let hasChanged = false;
  for (let start = 0; start < bytes.length; ) {
    const end = reader.windowEnd(start);
    if (end === null) {
      const runEnd = reader.runEnd(start);
      const isSecret = reader.longRunNamesSecret(start, runEnd);
      pieces.push(isSecret ? encodeAs(LINK_WITHHELD, encoding) : bytes.subarray(start, runEnd));
      hasChanged ||= isSecret;
      start = runEnd;
      continue;
    }
    let windowText: string;
    try {
      windowText = reader.decodeWindow(start, end);
    } catch {
      return null;
    }
    const cleaned = scrubLinksInText(windowText);
    if (cleaned === windowText) {
      pieces.push(bytes.subarray(start, end));
    } else {
      pieces.push(encodeAs(cleaned, encoding));
      hasChanged = true;
    }
    start = end;
  }
  if (!hasChanged) return bytes;
  const out = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}

// UTF-8, UTF-16 (with or without a BOM) and one-byte files (Latin-1, Windows-1252) are cleaned; anything else is sent as stored.
export function scrubTextFileBytes(bytes: Uint8Array): Uint8Array {
  if (startsWithAny(bytes, BINARY_MAGIC)) return bytes;
  const utf16 = bomEncoding(bytes) ?? utf16ByNuls(bytes);
  if (utf16) return scrubWindows(bytes, utf16) ?? bytes;
  const asUtf8 = scrubWindows(bytes, "utf-8");
  if (asUtf8) return asUtf8;
  // Not UTF-8: one byte per character, so every byte maps back unchanged. A file with NULs is binary.
  if (bytes.includes(0)) return bytes;
  return scrubWindows(bytes, "one-byte") ?? bytes;
}
