// An e-mail file is cleaned part by part: quoted-printable and base64 text bodies are decoded first (an encoded link or
// passcode would slip past otherwise) and sent decoded as 8bit UTF-8. A text body that cannot be decoded cleanly is withheld.
import { MEETING_CONTEXT, scrubLinksInText } from "./link-scrub.ts";
import { isTextFile, textWindowEnd } from "./text-file-scrub.ts";

const EML_EXTENSION = /\.eml$/i;
const EML_MIME = /^message\/rfc822/i;
const MAX_DEPTH = 20;
export const BODY_WITHHELD = "(withheld: this part could not be read to check it for passcodes and sign-in links)";
const ONE_BYTE_CHARSETS = /^(us-ascii|ascii|iso-8859-1|latin1|l1|windows-1252|cp1252)$/i;

export const isEmlFile = (fileName: string, mimeType: string): boolean => EML_EXTENSION.test(fileName.trim()) || EML_MIME.test(mimeType.trim());

type Headers = { contentType: string; boundary: string | null; charset: string | null; transferEncoding: string; fileName: string };

function oneByteText(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) chunks.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  return chunks.join("");
}

function oneByteBytes(text: string): Uint8Array {
  const safe = text.replace(/[^\x00-\xff]/g, (char) => encodeURIComponent(char));
  const out = new Uint8Array(safe.length);
  for (let at = 0; at < safe.length; at++) out[at] = safe.charCodeAt(at);
  return out;
}

function readHeaders(block: string): Headers {
  const unfolded = block.replace(/\r?\n[ \t]+/g, " ");
  const typeLine = /^content-type:[ \t]*([^\r\n]*)/im.exec(unfolded)?.[1] ?? "text/plain";
  return {
    contentType: (typeLine.split(";")[0] ?? "").trim().toLowerCase() || "text/plain",
    boundary: /boundary="?([^";\r\n]{1,200})"?/i.exec(typeLine)?.[1] ?? null,
    charset: /charset="?([^";\s]{1,40})"?/i.exec(typeLine)?.[1] ?? null,
    transferEncoding: (/^content-transfer-encoding:[ \t]*([^\s;]+)/im.exec(unfolded)?.[1] ?? "7bit").toLowerCase(),
    fileName: /(?:file)?name\*?="?([^";\r\n]{1,200})"?/i.exec(unfolded)?.[1] ?? "",
  };
}

// The part's headers with its body now 8bit UTF-8.
function decodedHeaders(block: string): string {
  const lines = block.split(/(?<=\n)/);
  const out: string[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at];
    const isEncoding = /^content-transfer-encoding:/i.test(line);
    const isType = /^content-type:/i.test(line);
    if (!isEncoding && !isType) {
      out.push(line);
      continue;
    }
    let field = line;
    while (at + 1 < lines.length && /^[ \t]/.test(lines[at + 1])) field += lines[++at];
    const ending = /\r?\n$/.exec(field)?.[0] ?? "";
    const unfolded = field.replace(/\r?\n[ \t]+/g, " ").replace(/\r?\n$/, "");
    if (isEncoding) out.push(`Content-Transfer-Encoding: 8bit${ending}`);
    else out.push(`${/charset=/i.test(unfolded) ? unfolded.replace(/charset="?[^";\s]*"?/i, "charset=utf-8") : `${unfolded}; charset=utf-8`}${ending}`);
  }
  return out.join("");
}

const hexValue = (code: number): number => (code >= 0x30 && code <= 0x39 ? code - 0x30 : (code | 0x20) >= 0x61 && (code | 0x20) <= 0x66 ? (code | 0x20) - 0x57 : -1);

// One pass straight into bytes: soft line breaks ("=" at a line end) go, "=XX" becomes its byte, anything else is kept.
function decodeQuotedPrintable(body: string): Uint8Array {
  const out = new Uint8Array(body.length);
  let length = 0;
  for (let at = 0; at < body.length; at++) {
    const code = body.charCodeAt(at);
    if (code !== 0x3d) {
      out[length++] = code & 0xff;
      continue;
    }
    if (body[at + 1] === "\n") {
      at += 1;
      continue;
    }
    if (body[at + 1] === "\r" && body[at + 2] === "\n") {
      at += 2;
      continue;
    }
    const high = hexValue(body.charCodeAt(at + 1));
    const low = hexValue(body.charCodeAt(at + 2));
    if (high >= 0 && low >= 0) {
      out[length++] = high * 16 + low;
      at += 2;
    } else {
      out[length++] = code;
    }
  }
  return out.subarray(0, length);
}

function decodeBase64(body: string): Uint8Array | null {
  try {
    const binary = atob(body.replace(/[\s]/g, ""));
    const out = new Uint8Array(binary.length);
    for (let at = 0; at < binary.length; at++) out[at] = binary.charCodeAt(at);
    return out;
  } catch {
    return null;
  }
}

function decodeCharset(bytes: Uint8Array, charset: string | null): string | null {
  const label = (charset ?? "utf-8").trim();
  try {
    return new TextDecoder(label, { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return ONE_BYTE_CHARSETS.test(label) && !bytes.includes(0) ? oneByteText(bytes) : null;
  }
}

class EmlScrubber {
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly meetingSeen: boolean;
  readonly pieces: Uint8Array[] = [];
  hasChanged = false;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.text = oneByteText(bytes);
    this.meetingSeen = MEETING_CONTEXT.test(this.text);
  }

  // Text left as it is stored (headers, 7bit / 8bit bodies, MIME lines): cleaned on a one-byte view, so other bytes map back unchanged.
  keepCleaned(start: number, end: number): void {
    for (let windowStart = start; windowStart < end; ) {
      const windowEnd = textWindowEnd(this.text, windowStart, end);
      const stored = this.text.slice(windowStart, windowEnd);
      const cleaned = scrubLinksInText(stored, this.meetingSeen);
      if (cleaned === stored) {
        this.pieces.push(this.bytes.subarray(windowStart, windowEnd));
      } else {
        this.pieces.push(oneByteBytes(cleaned));
        this.hasChanged = true;
      }
      windowStart = windowEnd;
    }
  }

  // A decoded body is cleaned and encoded window by window, so no second whole copy of it is built.
  addDecoded(bodyText: string): void {
    for (let windowStart = 0; windowStart < bodyText.length; ) {
      const windowEnd = textWindowEnd(bodyText, windowStart, bodyText.length);
      this.pieces.push(new TextEncoder().encode(scrubLinksInText(bodyText.slice(windowStart, windowEnd), this.meetingSeen)));
      windowStart = windowEnd;
    }
    this.hasChanged = true;
  }

  replaceWith(text: string): void {
    this.pieces.push(new TextEncoder().encode(text));
    this.hasChanged = true;
  }

  entity(start: number, end: number, depth: number): void {
    const crlf = this.text.indexOf("\r\n\r\n", start);
    const lf = this.text.indexOf("\n\n", start);
    const candidates = [crlf >= 0 && crlf < end ? crlf + 4 : -1, lf >= 0 && lf < end ? lf + 2 : -1].filter((at) => at >= 0);
    if (!candidates.length || depth > MAX_DEPTH) return this.keepCleaned(start, end);
    const bodyStart = Math.min(...candidates);
    const block = this.text.slice(start, bodyStart);
    const headers = readHeaders(block);
    if (headers.contentType.startsWith("multipart/") && headers.boundary) {
      this.keepCleaned(start, bodyStart);
      return this.multipart(bodyStart, end, headers.boundary, depth);
    }
    if (headers.contentType === "message/rfc822") {
      this.keepCleaned(start, bodyStart);
      return this.entity(bodyStart, end, depth + 1);
    }
    if (headers.transferEncoding !== "quoted-printable" && headers.transferEncoding !== "base64") return this.keepCleaned(start, end);
    const body = this.text.slice(bodyStart, end);
    const decoded = headers.transferEncoding === "base64" ? decodeBase64(body) : decodeQuotedPrintable(body);
    const isText = headers.contentType.startsWith("text/") || (decoded !== null && isTextFile(headers.fileName, headers.contentType, decoded));
    if (!isText) return this.keepCleaned(start, end);
    const bodyText = decoded ? decodeCharset(decoded, headers.charset) : null;
    const ending = /\r\n$/.test(block) ? "\r\n" : "\n";
    this.replaceWith(decodedHeaders(this.text.slice(start, bodyStart)));
    if (bodyText === null) this.replaceWith(`${BODY_WITHHELD}${ending}`);
    else this.addDecoded(bodyText);
  }

  multipart(start: number, end: number, boundary: string, depth: number): void {
    const delimiter = `--${boundary}`;
    let cursor = start;
    let partStart = -1;
    for (let at = this.text.indexOf(delimiter, start); at >= 0 && at < end; at = this.text.indexOf(delimiter, at + delimiter.length)) {
      const isLineStart = at === start || this.text[at - 1] === "\n";
      if (!isLineStart) continue;
      const lineEnd = this.text.indexOf("\n", at);
      const afterLine = lineEnd < 0 || lineEnd >= end ? end : lineEnd + 1;
      // The line break before a delimiter belongs to the delimiter.
      const bodyEnd = at > start && this.text[at - 1] === "\n" ? at - (this.text[at - 2] === "\r" ? 2 : 1) : at;
      if (partStart < 0) this.keepCleaned(cursor, bodyEnd);
      else this.entity(partStart, Math.max(partStart, bodyEnd), depth + 1);
      this.pieces.push(this.bytes.subarray(Math.max(cursor, bodyEnd), afterLine));
      cursor = afterLine;
      partStart = afterLine;
      if (this.text.startsWith(`${delimiter}--`, at)) {
        partStart = -1;
        break;
      }
    }
    if (partStart >= 0) this.entity(partStart, end, depth + 1);
    else this.keepCleaned(cursor, end);
  }
}

export function scrubEmlBytes(bytes: Uint8Array): Uint8Array {
  const scrubber = new EmlScrubber(bytes);
  scrubber.entity(0, bytes.length, 0);
  if (!scrubber.hasChanged) return bytes;
  const out = new Uint8Array(scrubber.pieces.reduce((total, piece) => total + piece.length, 0));
  let offset = 0;
  for (const piece of scrubber.pieces) {
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}
