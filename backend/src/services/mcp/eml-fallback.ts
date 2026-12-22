// In mail text that could not be parsed as MIME (no or wrong boundary, no blank line), an encoded body is found by its
// "Content-Transfer-Encoding: base64" header (folded or not) and withheld, so it never passes unchecked.
const BASE64_HEADER = /^content-transfer-encoding[ \t]*:(?:[ \t]|\r?\n[ \t]){0,20}"?base64"?[ \t]*\r?$/gim;
const HEADER_LINE = /^[A-Za-z0-9-]{1,80}[ \t]*:/;
// Base64 characters a block needs to be withheld: "PIN 9876" is 12, "OK" is 4.
const BASE64_MIN_BODY = 8;
// Characters after the base64 on a line ("...NA==!") that still leave it an encoded line.
const LINE_JUNK = 4;

// Standard and URL-safe base64, with padding.
const isBase64Code = (code: number): boolean =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a) || (code >= 0x30 && code <= 0x39) || code === 0x2b || code === 0x2f || code === 0x3d || code === 0x2d || code === 0x5f;
const isBlankCode = (code: number): boolean => code === 0x20 || code === 0x09 || code === 0x0d;

function lineEndAt(text: string, from: number, end: number): number {
  const at = text.indexOf("\n", from);
  return at < 0 || at >= end ? end : at;
}

// The base64 characters on an encoded line (no blanks inside, base64 first, a little junk allowed), or 0 when it is not one.
// A plain loop, so a multi-megabyte line costs no regex backtracking.
function base64Count(text: string, start: number, end: number): number {
  let last = end;
  while (last > start && isBlankCode(text.charCodeAt(last - 1))) last--;
  if (last === start || text.startsWith("--", start)) return 0;
  let count = 0;
  for (let at = start; at < last; at++) {
    const code = text.charCodeAt(at);
    if (code === 0x20 || code === 0x09) return 0;
    if (isBase64Code(code)) count++;
    else if (count === 0) return 0;
  }
  return count >= last - start - LINE_JUNK ? count : 0;
}

// [start, end) of each base64 block to withhold in text[start, end).
export function base64Blocks(text: string, start: number, end: number): Array<[number, number]> {
  const blocks: Array<[number, number]> = [];
  const segment = text.slice(start, end);
  BASE64_HEADER.lastIndex = 0;
  for (let header = BASE64_HEADER.exec(segment); header; header = BASE64_HEADER.exec(segment)) {
    let lineStart = Math.min(end, lineEndAt(text, start + header.index + header[0].length, end) + 1);
    for (; lineStart < end; lineStart = lineEndAt(text, lineStart, end) + 1) {
      const code = text.charCodeAt(lineStart);
      const isSkipped = code === 0x0a || code === 0x0d || code === 0x20 || code === 0x09 || HEADER_LINE.test(text.slice(lineStart, lineStart + 90));
      if (!isSkipped) break;
    }
    const blockStart = Math.min(lineStart, end);
    let total = 0;
    for (; lineStart < end; ) {
      const lineEnd = lineEndAt(text, lineStart, end);
      const count = base64Count(text, lineStart, lineEnd);
      if (!count) break;
      total += count;
      lineStart = Math.min(end, lineEnd + 1);
    }
    BASE64_HEADER.lastIndex = Math.max(BASE64_HEADER.lastIndex, Math.min(lineStart, end) - start);
    if (total >= BASE64_MIN_BODY) blocks.push([blockStart, Math.min(lineStart, end)]);
  }
  return blocks;
}
