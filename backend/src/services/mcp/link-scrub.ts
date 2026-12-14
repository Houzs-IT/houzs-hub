// Meeting passcodes (Zoom ?pwd=, Teams /meet/?p=) and sign-in links (one-time tokens, reset, invite, magic) never reach the AI app.
// Matching runs on a decoded view (percent, \/ and \uXXXX, HTML entities) so an encoded form cannot slip past.

export const LINK_WITHHELD = "(link withheld)";

type TextPart = { type: "text"; text: string };
type ResourcePart = { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };
type ScrubbableResult = { content: ({ type: string } & Record<string, unknown>)[]; structuredContent?: Record<string, unknown> };

const PASSCODE_NAME = /^(pwd|pw|pass|passwd|passcode|password|pin|pincode|pin_code|tk|.*pwd|.*passw(or)?d|.*passcode)$/;
const SIGN_IN_NAME = /token|^(jwt|otp|zak|oobcode|magic|magic_?link|invite|invite_?code|invitation|invitation_?code|reset|reset_?code|reset_?key|signin|sign_?in_?code|login_?code|login_?key|auth|auth_?key|auth_?code|sso)$/;
const PAGING_NAME = /^(next_?)?(page_?token|continuation_?token|sync_?token)$|^next_?token$|cursor$/;
const SIGN_IN_PATH = /(^|[/._-])(reset|forgot|invite|invites|invitation|invitations|magic|magiclink|passwordless|password|set-password|accept|verify|verification|confirm|activate|activation|onetime|otp|sso|signin|login|callback)([/._-]|$)/;
const OAUTH_PATH = /(^|\/)(callback|oauth2?|auth|login|signin|sso)(\/|$)/;
const OPAQUE = /^[A-Za-z0-9_\-.~+/=]{16,}$/;
const TEAMS_MEET = /\/\/teams\.(microsoft|live)\.com\/meet\//i;
// A run between delimiters; JSON escapes inside it (\n, \", \\, a trailing \) are kept apart, so cut JSON text keeps its quoting.
const LINK_RUN = /[^\s"'<>`()[\]{}|]+/g;
const ESCAPE_SPLIT = /(\\[nrt"\\]|\\$)/;
const NAMED_ENTITY: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", sol: "/", colon: ":", quest: "?", equals: "=", num: "#", percnt: "%", period: ".", semi: ";", excl: "!", nbsp: " " };
const TEXT_EXTENSION = /\.(txt|csv|tsv|ics|vcf|json|xml|md|html?|eml|log|ya?ml|rtf|ini|conf)$/i;
const TEXT_MIME = /^(text\/|application\/(json|xml|x-yaml|yaml|rtf)|message\/rfc822)/i;
const SNIFF_BYTES = 8 * 1024;
// PDF, ZIP (xlsx, docx), PNG, JPEG, GIF, OLE (xls, doc), RIFF, gzip: never read as text, whatever their first bytes look like.
const BINARY_MAGIC = [[0x25, 0x50, 0x44, 0x46], [0x50, 0x4b, 0x03, 0x04], [0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0xd0, 0xcf, 0x11, 0xe0], [0x52, 0x49, 0x46, 0x46], [0x1f, 0x8b]];
// Plain-text meeting secrets ("Passcode: 987654"). PIN only counts next to a meeting link or meeting ID.
const LABEL_WORDS = "(?:meeting[ \\t]*)?pass[ \\t]*code|(?:meeting[ \\t]*)?password|host[ \\t]*key|phone[ \\t]*conference[ \\t]*id|kata[ \\t]*laluan|pin|\\u5bc6\\u7801";
// Label, then a colon or dash (explicit), or only spaces / a line break; then a quoted value, digit groups up to "#", or one word.
const SECRET_LABEL = new RegExp(
  `(?<![a-z])(${LABEL_WORDS})(?![a-z])((?:[ \\t]*[:\\uff1a][ \\t]*(?:\\r?\\n[ \\t]*)?)|(?:[ \\t]+-[ \\t]*)|(?:[ \\t]*\\r?\\n[ \\t]*)|(?:[ \\t]+))("[^"\\n,:{}[\\]]{1,40}"|'[^'\\n,:{}[\\]]{1,40}'|\\u201c[^\\u201d\\n]{1,40}\\u201d|\\d+(?: \\d+)*#?(?![A-Za-z0-9])|[^\\s"'\\\\,;<>()]+)`,
  "gi",
);
const PROSE_WORDS = new Set("must|click|reset|changed|change|required|require|requires|please|expired|expire|expires|updated|update|sent|send|below|above|here|there|will|should|would|could|cannot|again|policy|manager|protected|protection|enabled|disabled|incorrect|invalid|wrong|forgot|forgotten|field|fields|needed|needs|need|optional|blank|empty|none|same|reuse|length|strength|strong|weak|login|account|email|user|users|form|page|link|this|that|with|from|have|been|then|when|your|their|only|also|into|after|before|does|done|still|later|first|again|given|shown|hidden|entered|enter|typed|saved|stored|lock|locked|unlock|rules|rule|history|hint|prompt|screen|dialog|button|reader|holder|code|codes|number|issue|issues|problem|problems|work|works|working|fails|failed|error|errors|isnt|wasnt|dont|doesnt".split("|"));
const MEETING_CONTEXT = /meeting[ \t]*id|conference[ \t]*id|zoom\.us\/|zoommtg:|teams\.(microsoft|live)\.com|meet\.google\.com|webex\.com/i;
export const VALUE_WITHHELD = "(withheld)";

function decodePercent(run: string): string {
  try {
    return decodeURIComponent(run);
  } catch {
    return run.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
}

const codePoint = (value: number): string => (value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : "");

export function decodeLinkView(raw: string): string {
  let current = raw;
  for (let round = 0; round < 6; round++) {
    const next = current
      .replace(/\\\//g, "/")
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
      .replace(/&#(\d{1,7});?|&#x([0-9a-f]{1,6});?|&amp;?|&([a-z]+);/gi, (whole, dec?: string, hex?: string, named?: string) => {
        if (dec) return codePoint(parseInt(dec, 10));
        if (hex) return codePoint(parseInt(hex, 16));
        if (named) return NAMED_ENTITY[named.toLowerCase()] ?? whole;
        return "&";
      })
      .replace(/%[0-9a-f]{2}(?:%[0-9a-f]{2})*/gi, decodePercent);
    if (next === current) break;
    current = next;
  }
  return current;
}

const paramNames = (view: string): string[] => [...view.matchAll(/[?&#;]([^?&#;=\s]{1,60})=/g)].map((match) => match[1].toLowerCase());

const isPasscodeParam = (name: string, link: string): boolean => PASSCODE_NAME.test(name) || (name === "p" && TEAMS_MEET.test(link));

const hasPasscode = (view: string): boolean => paramNames(view).some((name) => isPasscodeParam(name, view));

function pathOf(view: string): string {
  const withoutScheme = view.replace(/^[^?#]*?:\/\/[^/?#]*/, "");
  return withoutScheme.split(/[?#]/)[0].toLowerCase();
}

function isSignInLink(view: string): boolean {
  const names = paramNames(view);
  if (names.some((name) => SIGN_IN_NAME.test(name) && !PAGING_NAME.test(name))) return true;
  const path = pathOf(view);
  if (names.includes("code") && OAUTH_PATH.test(path)) return true;
  if (!SIGN_IN_PATH.test(path)) return false;
  const pieces = [...path.split("/"), ...[...view.matchAll(/[?&#]([^?&#=]*)=([^?&#]*)/g)].map((match) => match[2])];
  return pieces.some((piece) => OPAQUE.test(piece) && /[a-z]/i.test(piece) && /\d/.test(piece));
}

const looksLikeLink = (view: string): boolean => /:\/\/|^www\.|\?/i.test(view);

function dropPasscodes(link: string): string {
  const firstSeparator = link.search(/[?#]/);
  if (firstSeparator < 0) return link;
  const view = decodeLinkView(link);
  let kept = link.slice(0, firstSeparator);
  let inherited: string | null = null;
  for (const segment of link.slice(firstSeparator).match(/[?&#][^?&#]*/g) ?? []) {
    const separator = segment[0];
    const body = segment.slice(1);
    const name = decodeLinkView(body.split("=")[0]).toLowerCase();
    if (body.includes("=") && isPasscodeParam(name, view)) {
      if (separator !== "&" && inherited === null) inherited = separator;
      continue;
    }
    if (inherited !== null && separator === "&") {
      kept += inherited + body;
    } else {
      kept += segment;
    }
    inherited = null;
  }
  return kept;
}

const safeForText = (link: string): string => link.replace(/["\\\s<>]/g, (char) => encodeURIComponent(char));

function scrubLink(raw: string): string {
  const view = decodeLinkView(raw);
  if (!/[=/]/.test(view)) return raw;
  if (looksLikeLink(view) && isSignInLink(view)) return LINK_WITHHELD;
  if (!hasPasscode(view)) return raw;
  const keptRaw = dropPasscodes(raw);
  if (!hasPasscode(decodeLinkView(keptRaw))) return keptRaw;
  const keptView = dropPasscodes(view);
  if (!hasPasscode(keptView) && !isSignInLink(keptView)) return safeForText(keptView);
  return LINK_WITHHELD;
}

const MAY_HOLD_LABEL = /pass|pin|host|conference|laluan|\u5bc6\u7801/i;

// A code has a digit, or is quoted, or (after an explicit colon or dash) is 4 to 20 letters that are not an ordinary word.
function looksLikeCode(value: string, isExplicit: boolean): boolean {
  if (/^["'\u201c]/.test(value)) return true;
  if (/\d/.test(value)) return true;
  return isExplicit && /^[A-Za-z]{4,20}$/.test(value) && !PROSE_WORDS.has(value.toLowerCase());
}

function scrubLabelledSecrets(said: string): string {
  if (!MAY_HOLD_LABEL.test(said)) return said;
  const hasMeeting = MEETING_CONTEXT.test(said);
  return said.replace(SECRET_LABEL, (whole, label: string, separator: string, value: string) => {
    if (/^pin$/i.test(label) && !hasMeeting) return whole;
    if (!looksLikeCode(value.replace(/[.!?]+$/, ""), /[:\uff1a-]/.test(separator))) return whole;
    return `${label}${separator}${VALUE_WITHHELD}`;
  });
}

export function scrubLinksInText(said: string): string {
  const labelled = scrubLabelledSecrets(said);
  if (!/[=/%&\\]/.test(labelled)) return labelled;
  const scrubPiece = (piece: string): string => (/[=/%&\\]/.test(piece) ? scrubLink(piece) : piece);
  return labelled.replace(LINK_RUN, (run) => (run.includes("\\") ? run.split(ESCAPE_SPLIT).map((piece, at) => (at % 2 ? piece : scrubPiece(piece))).join("") : scrubPiece(run)));
}

export function scrubLinksDeep(node: unknown, depth = 0): unknown {
  if (typeof node === "string") return scrubLinksInText(node);
  if (depth > 60 || node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((element) => scrubLinksDeep(element, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node as Record<string, unknown>)) out[key] = scrubLinksDeep(child, depth + 1);
  return out;
}

function parsedJson(said: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(said) };
  } catch {
    return { ok: false };
  }
}

// JSON stays JSON: strings are cleaned inside the parsed value. A note line before the JSON (erp_get, quoted label) is cleaned as text.
export function scrubReplyText(said: string): string {
  if (!/[=/%&\\]/.test(said) && !MAY_HOLD_LABEL.test(said)) return said;
  const whole = parsedJson(said);
  if (whole.ok) {
    const cleaned = JSON.stringify(scrubLinksDeep(whole.value));
    return cleaned === JSON.stringify(whole.value) ? said : cleaned;
  }
  let lineBreak = said.indexOf("\n");
  for (let lines = 0; lineBreak >= 0 && lines < 4; lines++) {
    const rest = parsedJson(said.slice(lineBreak + 1));
    if (rest.ok) return scrubLinksInText(said.slice(0, lineBreak + 1)) + JSON.stringify(scrubLinksDeep(rest.value));
    lineBreak = said.indexOf("\n", lineBreak + 1);
  }
  return scrubLinksInText(said);
}

type TextEncoding = "utf-8" | "utf-16le" | "utf-16be" | "one-byte";

const hasMagic = (bytes: Uint8Array): boolean => BINARY_MAGIC.some((magic) => magic.every((byte, at) => bytes[at] === byte));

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

function isUtf8Sample(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, SNIFF_BYTES);
  if (sample.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(sample, { stream: true });
    return true;
  } catch {
    return false;
  }
}

// By the file's own name or type, or by its content: a known binary signature is never text; UTF-16 or clean UTF-8 without NULs is.
export function isTextFile(fileName: string, mimeType: string, bytes?: Uint8Array): boolean {
  if (TEXT_EXTENSION.test(fileName.trim()) || TEXT_MIME.test(mimeType.trim())) return true;
  if (!bytes || bytes.length === 0 || hasMagic(bytes)) return false;
  return bomEncoding(bytes) !== null || utf16ByNuls(bytes) !== null || isUtf8Sample(bytes);
}

function oneByteView(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) chunks.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  return chunks.join("");
}

function decodeFile(bytes: Uint8Array): { text: string; encoding: TextEncoding } | null {
  const utf16 = bomEncoding(bytes) ?? utf16ByNuls(bytes);
  const encoding = utf16 ?? "utf-8";
  try {
    return { text: new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes), encoding };
  } catch {
    // Latin-1 / Windows-1252: one byte per character, so every byte maps back unchanged. A file with NULs is binary.
    if (utf16 || bytes.includes(0)) return null;
    return { text: oneByteView(bytes), encoding: "one-byte" };
  }
}

function encodeAs(fileText: string, encoding: TextEncoding): Uint8Array {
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

// UTF-8, UTF-16 (with or without a BOM) and one-byte files (Latin-1, Windows-1252) are cleaned; a file that is none of these is sent as stored.
export function scrubTextFileBytes(bytes: Uint8Array): Uint8Array {
  const decoded = hasMagic(bytes) ? null : decodeFile(bytes);
  if (!decoded) return bytes;
  const cleaned = scrubLinksInText(decoded.text);
  return cleaned === decoded.text ? bytes : encodeAs(cleaned, decoded.encoding);
}

export function scrubExportRows<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, typeof cell === "string" ? scrubReplyText(cell) : cell])) as T);
}

export function scrubToolResult<T extends ScrubbableResult>(result: T): T {
  const content = result.content.map((part) => {
    if (part.type === "text") {
      const textPart = part as unknown as TextPart;
      return { ...textPart, text: scrubReplyText(textPart.text) };
    }
    if (part.type === "resource") {
      const { resource } = part as unknown as ResourcePart;
      return { ...part, resource: { ...resource, uri: scrubLinksInText(resource.uri) } };
    }
    return part;
  });
  const structuredContent = result.structuredContent ? (scrubLinksDeep(result.structuredContent) as Record<string, unknown>) : undefined;
  return { ...result, content, ...(structuredContent ? { structuredContent } : {}) } as T;
}
