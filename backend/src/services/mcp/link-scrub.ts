// Meeting passcodes (Zoom ?pwd=, Teams /meet/?p=) and sign-in links (one-time tokens, reset, invite, magic) never reach the AI app.
// Matching runs on a decoded view (percent, \/ and \uXXXX, HTML entities) so an encoded form cannot slip past.

import type { ResourceItem } from "./file-parts.ts";

export const LINK_WITHHELD = "(link withheld)";

type TextPart = { type: "text"; text: string };
type ScrubbableResult = { content: ({ type: string } & Record<string, unknown>)[]; structuredContent?: Record<string, unknown> };

const PASSCODE_NAME = /^(pwd|pw|pass|passwd|passcode|password|pin|pincode|pin_code|tk|.*pwd|.*passw(or)?d|.*passcode)$/;
const SIGN_IN_NAME = /token|^(jwt|otp|zak|oobcode|magic|magic_?link|invite|invite_?code|invitation|invitation_?code|reset|reset_?code|reset_?key|signin|sign_?in_?code|login_?code|login_?key|auth|auth_?key|auth_?code|sso)$/;
const PAGING_NAME = /^(next_?)?(page_?token|continuation_?token|sync_?token)$|^next_?token$|cursor$/;
const SIGN_IN_PATH = /(^|[/._-])(reset|forgot|invite|invites|invitation|invitations|magic|magiclink|passwordless|password|set-password|accept|verify|verification|confirm|activate|activation|onetime|otp|sso|signin|login|callback)([/._-]|$)/;
const OAUTH_PATH = /(^|\/)(callback|oauth2?|auth|login|signin|sso)(\/|$)/;
const OPAQUE = /^[A-Za-z0-9_\-.~+/=]{16,}$/;
const TEAMS_MEET = /\/\/teams\.(microsoft|live)\.com\/meet\//i;
// JSON escapes inside a run (\n, \", \\, a trailing \) are kept apart, so cut JSON text keeps its quoting.
const ESCAPE_SPLIT = /(\\[nrt"\\]|\\$)/;
const NAMED_ENTITY: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", sol: "/", colon: ":", quest: "?", equals: "=", num: "#", percnt: "%", period: ".", semi: ";", excl: "!", nbsp: " " };
// Plain-text meeting secrets ("Passcode: 987654"). PIN only counts next to a meeting link or meeting ID.
const LABEL_WORDS = "(?:meeting[ \\t]{0,3})?pass[ \\t]{0,3}code|(?:meeting[ \\t]{0,3})?password|host[ \\t]{0,3}key|phone[ \\t]{0,3}conference[ \\t]{0,3}id|kata[ \\t]{0,3}laluan|pin|\\u5bc6\\u7801";
// Explicit separators (colon, "=" with a space, a dash) come first; then "is", a line break, or only spaces. Every part is bounded,
// so one try costs a constant amount wherever it starts.
const LABEL_SEPARATOR = "[ \\t]{0,8}[:\\uff1a][ \\t]{0,8}(?:(?:\\r\\n?|\\n|\\\\[nr])[ \\t]{0,8}){0,3}|[ \\t]{0,8}=[ \\t]{1,8}|[ \\t]{1,8}=[ \\t]{0,8}|[ \\t]{1,8}[-\\u2013\\u2014][ \\t]{0,8}|[ \\t]{1,8}is[ \\t]{1,8}|[ \\t]{0,8}(?:(?:\\r\\n?|\\n|\\\\[nr])[ \\t]{0,8}){1,3}|[ \\t]{1,8}";
const VALUE_CHARS = "[^\\s\"'\\\\,;<>()]";
// A quoted value, digit groups up to "#", or one word (its first 64 characters; an accepted value is then taken to its end).
const LABEL_VALUE = `"[^"\\n,:{}[\\]]{1,40}"|'[^'\\n,:{}[\\]]{1,40}'|\\u201c[^\\u201d\\n]{1,40}\\u201d|\\d{1,20}(?: \\d{1,20}){0,10}#?(?![A-Za-z0-9])|${VALUE_CHARS}{1,64}`;
const VALUE_REST = new RegExp(`${VALUE_CHARS}*`, "y");
// A second short part of the same code ("Ab3 cD"): it has a digit or mixed case, checked case-sensitively.
const SECOND_PART = new RegExp(`^ (${VALUE_CHARS}{1,20})(?!${VALUE_CHARS})`);
const LABEL_ONLY = new RegExp(`^(?:${LABEL_WORDS})[:\\uff1a]?$`, "i");
const DIGIT_REST = /(?: \d{1,20})*#?/y;
// A label starts a word, or follows a literal \n, \r or \t escape (iCalendar text, JSON read as text), but not an escaped backslash.
const SECRET_LABEL = new RegExp(`(?:(?<=(?<!\\\\)\\\\[nrt])|(?<![a-z]))(${LABEL_WORDS})(?![a-z])(${LABEL_SEPARATOR})(${LABEL_VALUE})`, "gi");
const PROSE_WORDS = new Set("expiring|expiry|must|click|reset|changed|change|required|require|requires|please|expired|expire|expires|updated|update|sent|send|below|above|here|there|will|should|would|could|cannot|again|policy|manager|protected|protection|enabled|disabled|incorrect|invalid|wrong|forgot|forgotten|field|fields|needed|needs|need|optional|blank|empty|none|same|reuse|length|strength|strong|weak|login|account|email|user|users|form|page|link|this|that|with|from|have|been|then|when|your|their|only|also|into|after|before|does|done|still|later|first|again|given|shown|hidden|entered|enter|typed|saved|stored|lock|locked|unlock|rules|rule|history|hint|prompt|screen|dialog|button|reader|holder|code|codes|number|issue|issues|problem|problems|work|works|working|fails|failed|error|errors|isnt|wasnt|dont|doesnt".split("|"));
export const MEETING_CONTEXT = /meeting[ \t]{0,3}id|conference[ \t]{0,3}id|zoom\.us\/|zoommtg:|teams\.(microsoft|live)\.com|meet\.google\.com|webex\.com/i;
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
  if (!/[\\&%]/.test(raw)) return raw;
  let current = raw;
  for (let round = 0; round < 6; round++) {
    const next = current
      .replace(/\\\//g, "/")
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
      .replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
      .replace(/&#(\d{1,7});?|&#x([0-9a-f]{1,6});?|&amp;?|&([a-z]{1,10});/gi, (whole, decimalCode?: string, hex?: string, named?: string) => {
        if (decimalCode) return codePoint(parseInt(decimalCode, 10));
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

const isQuerySeparator = (code: number): boolean => code === 0x3f || code === 0x26 || code === 0x23;

// Walks "?name=", "&name=", "#name=", ";name=" with an index loop (no per-parameter arrays); stops at the first test that passes.
function someParam(view: string, test: (name: string, valueStart: number) => boolean): boolean {
  for (let at = 0; at < view.length; at++) {
    const code = view.charCodeAt(at);
    if (!isQuerySeparator(code) && code !== 0x3b) continue;
    let end = at + 1;
    while (end < view.length && end - at <= 61) {
      const next = view.charCodeAt(end);
      if (next === 0x3d || isQuerySeparator(next) || next === 0x3b || next <= 0x20) break;
      end++;
    }
    if (end > at + 1 && end - at <= 61 && view.charCodeAt(end) === 0x3d && test(view.slice(at + 1, end).toLowerCase(), end + 1)) return true;
  }
  return false;
}

function valueAt(view: string, valueStart: number): string {
  let end = valueStart;
  while (end < view.length && !isQuerySeparator(view.charCodeAt(end))) end++;
  return view.slice(valueStart, end);
}

const isPasscodeParam = (name: string, link: string): boolean => PASSCODE_NAME.test(name) || (name === "p" && TEAMS_MEET.test(link));

const hasPasscode = (view: string): boolean => someParam(view, (name) => isPasscodeParam(name, view));

const isOpaqueKey = (piece: string): boolean => OPAQUE.test(piece) && /[a-z]/i.test(piece) && /\d/.test(piece);

function pathOf(view: string): string {
  const withoutScheme = view.replace(/^[^?#]*?:\/\/[^/?#]*/, "");
  return withoutScheme.split(/[?#]/)[0].toLowerCase();
}

function isSignInLink(view: string): boolean {
  if (someParam(view, (name) => SIGN_IN_NAME.test(name) && !PAGING_NAME.test(name))) return true;
  const path = pathOf(view);
  if (OAUTH_PATH.test(path) && someParam(view, (name) => name === "code")) return true;
  if (!SIGN_IN_PATH.test(path)) return false;
  return path.split("/").some(isOpaqueKey) || someParam(view, (_, valueStart) => isOpaqueKey(valueAt(view, valueStart)));
}

// A path with no scheme ("/reset/<token>", "./reset/<token>", "hub.example.com/reset/<token>") counts too: the reader can open it
// against the hub's own address, or type it in.
const looksLikeLink = (view: string): boolean => /:\/\/|^www\.|^\.{0,2}\/|^(?:[a-z0-9-]{1,63}\.){1,10}[a-z]{2,63}(?::\d{1,5})?\/|\?/i.test(view);

function dropPasscodes(link: string): string {
  const firstSeparator = link.search(/[?#]/);
  if (firstSeparator < 0) return link;
  const view = decodeLinkView(link);
  let kept = link.slice(0, firstSeparator);
  let inherited: string | null = null;
  for (let segmentStart = firstSeparator; segmentStart < link.length; ) {
    let segmentEnd = segmentStart + 1;
    while (segmentEnd < link.length && !isQuerySeparator(link.charCodeAt(segmentEnd))) segmentEnd++;
    const separator = link[segmentStart];
    const body = link.slice(segmentStart + 1, segmentEnd);
    segmentStart = segmentEnd;
    const equals = body.indexOf("=");
    if (equals >= 0 && isPasscodeParam(decodeLinkView(body.slice(0, equals)).toLowerCase(), view)) {
      if (separator !== "&" && inherited === null) inherited = separator;
      continue;
    }
    kept += inherited !== null && separator === "&" ? inherited + body : separator + body;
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

// A code is quoted, or has a digit (at least 4 characters unless after a colon, "=" or dash), or after one of those is
// 4 to 20 letters that are not an ordinary word and not followed by more words ("Password: Expiring soon").
function looksLikeCode(value: string, isExplicit: boolean, said: string, end: number): boolean {
  if (LABEL_ONLY.test(value)) return false;
  if (/^["'\u201c]/.test(value)) return true;
  if (/\d/.test(value)) return isExplicit || value.replace(/[^A-Za-z0-9]/g, "").length >= 4;
  return isExplicit && /^[A-Za-z]{4,20}$/.test(value) && !PROSE_WORDS.has(value.toLowerCase()) && !/^[ \t]+[a-z]/.test(said.slice(end, end + 40));
}

function scrubLabelledSecrets(said: string, meetingSeen: boolean): string {
  if (!MAY_HOLD_LABEL.test(said)) return said;
  const hasMeeting = meetingSeen || MEETING_CONTEXT.test(said);
  const pieces: string[] = [];
  let copiedTo = 0;
  SECRET_LABEL.lastIndex = 0;
  for (let match = SECRET_LABEL.exec(said); match; match = SECRET_LABEL.exec(said)) {
    const [whole, label, separator, value] = match;
    // A rejected value may itself be the next label ("Passcode: Passcode: 1"), so the search resumes just after this one.
    SECRET_LABEL.lastIndex = match.index + 1;
    if (label.length === 3 && !hasMeeting) continue; // "pin", the only three-letter label
    // A 64-character match is the start of a longer word: it is judged as it is (no trimming) and only taken to its end once
    // accepted, so a rejected label never scans past its own match.
    const isWordStart = value.length === 64;
    const code = isWordStart || !/[.!?]$/.test(value) ? value : value.replace(/[.!?]+$/, "");
    let end = match.index + whole.length;
    if (!looksLikeCode(code, /[:\uff1a=\-\u2013\u2014]/.test(separator), said, end)) continue;
    let tail = value.slice(code.length);
    if (isWordStart) {
      VALUE_REST.lastIndex = end;
      const rest = VALUE_REST.exec(said)?.[0] ?? "";
      end += rest.length;
      tail = /[.!?]+$/.exec(rest)?.[0] ?? "";
    } else if (value.length >= 21 && /^\d[\d ]*$/.test(value)) {
      // Eleven digit groups matched: any further groups go too.
      DIGIT_REST.lastIndex = end;
      end += DIGIT_REST.exec(said)?.[0].length ?? 0;
    }
    SECRET_LABEL.lastIndex = end;
    const second = tail || said[end] !== " " ? null : SECOND_PART.exec(said.slice(end, end + 22));
    if (second && /\d|[a-z][A-Z]/.test(second[1])) {
      end += second[0].length;
      tail = "";
      SECRET_LABEL.lastIndex = end;
    }
    pieces.push(said.slice(copiedTo, match.index), `${label}${separator}${VALUE_WITHHELD}${tail}`);
    copiedTo = end;
  }
  if (!pieces.length) return said;
  pieces.push(said.slice(copiedTo));
  return pieces.join("");
}

// Runs are the text between whitespace and " ' < > ` ( ) [ ] { } |.
const RUN_BREAK = new Set([0x22, 0x27, 0x3c, 0x3e, 0x60, 0x28, 0x29, 0x5b, 0x5d, 0x7b, 0x7d, 0x7c, 0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff]);
export const isRunBreak = (code: number): boolean => code <= 0x20 || RUN_BREAK.has(code) || (code >= 0x2000 && code <= 0x200a);
export const RUN_CAP = 8 * 1024;
const LONG_RUN_SECRET = /pwd|pass|token|code|key|sig/i;
const LONG_RUN_SIGN_IN = /reset|forgot|invite|invitation|magic|verif|confirm|activat|onetime|otp|sso|signin|login|callback|accept|[?&#;](?:jwt|zak|oobcode|auth|sso)=/i;
const DATA_IMAGE_HEAD = /^data:image\/[a-z0-9.+-]{1,40};base64,/i;
// Tried only where a piece starts, so a chunk is read once; chunks keep each match to at most LONG_RUN_CHUNK characters.
const OPAQUE_PIECE = /(?<![A-Za-z0-9_\-.~+])[A-Za-z0-9_\-.~+]{16,}/g;
export const LONG_RUN_CHUNK = 64 * 1024;
const hasOpaquePiece = (chunk: string): boolean => {
  OPAQUE_PIECE.lastIndex = 0;
  for (let match = OPAQUE_PIECE.exec(chunk); match; match = OPAQUE_PIECE.exec(chunk)) if (/[a-z]/i.test(match[0]) && /\d/.test(match[0])) return true;
  return false;
};

// Runs over RUN_CAP are not decoded but read in chunks; fail-closed, any hint of a secret or a sign-in link withholds the whole run.
// A data:image base64 run is not a link and is left alone.
export class LongRunCheck {
  private isFirst = true;
  private isDataImage = false;
  private hasLinkMark = false;
  private hasSignInHint = false;
  private hasSecretWord = false;

  feed(chunk: string): void {
    if (this.isFirst) {
      const head = DATA_IMAGE_HEAD.exec(chunk);
      this.isDataImage = head !== null && /^[A-Za-z0-9+/=]*$/.test(chunk.slice(head[0].length));
      this.isFirst = false;
    } else if (this.isDataImage) {
      this.isDataImage = /^[A-Za-z0-9+/=]*$/.test(chunk);
    }
    if (this.isDataImage || this.hasSecretWord) return;
    this.hasSecretWord = LONG_RUN_SECRET.test(chunk);
    if (this.hasSecretWord) return;
    this.hasLinkMark ||= chunk.includes("://") || chunk.includes("?");
    this.hasSignInHint ||= LONG_RUN_SIGN_IN.test(chunk) || hasOpaquePiece(chunk);
  }

  get shouldWithhold(): boolean {
    return !this.isDataImage && (this.hasSecretWord || (this.hasLinkMark && this.hasSignInHint));
  }
}

// Fed in overlapping chunks: no pattern ever runs over the whole of a multi-megabyte run.
const isLongRunWithheld = (run: string): boolean => {
  const check = new LongRunCheck();
  for (let at = 0; at < run.length; at += LONG_RUN_CHUNK) check.feed(run.slice(at, at + LONG_RUN_CHUNK + 8));
  return check.shouldWithhold;
};

function scrubRun(run: string): string {
  if (run.length > RUN_CAP) return isLongRunWithheld(run) ? LINK_WITHHELD : run;
  // Only \n, \r and \t escapes, and no = / % &: nothing in it can decode to a link.
  if (!/[=/%&]|\\[^nrt]/.test(run)) return run;
  if (!run.includes("\\")) return scrubLink(run);
  const pieces = run.split(ESCAPE_SPLIT);
  for (let at = 0; at < pieces.length; at += 2) if (/[=/%&\\]/.test(pieces[at])) pieces[at] = scrubLink(pieces[at]);
  return pieces.join("");
}

// Each = / % & or \ found is widened to its run; the search goes on after that run, so every character is looked at a bounded
// number of times. The text is copied only when a run changes.
const LINK_SIGN = /[=/%&\\]/g;
function scrubRuns(said: string): string {
  let pieces: string[] | null = null;
  let copiedTo = 0;
  LINK_SIGN.lastIndex = 0;
  for (let sign = LINK_SIGN.exec(said); sign; sign = LINK_SIGN.exec(said)) {
    let start = sign.index;
    while (start > copiedTo && !isRunBreak(said.charCodeAt(start - 1))) start--;
    let at = sign.index + 1;
    while (at < said.length && !isRunBreak(said.charCodeAt(at))) at++;
    LINK_SIGN.lastIndex = at;
    const run = said.slice(start, at);
    const cleaned = scrubRun(run);
    if (cleaned === run) continue;
    pieces ??= [];
    pieces.push(said.slice(copiedTo, start), cleaned);
    copiedTo = at;
  }
  if (!pieces) return said;
  pieces.push(said.slice(copiedTo));
  return pieces.join("");
}

// meetingSeen: an earlier window of the same file had a meeting link or ID (so a PIN there counts).
export function scrubLinksInText(said: string, meetingSeen = false): string {
  return scrubRuns(scrubLabelledSecrets(said, meetingSeen));
}

export function scrubLinksDeep(node: unknown, depth = 0): unknown {
  if (typeof node === "string") return scrubLinksInText(node);
  if (depth > 60 || node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((element) => scrubLinksDeep(element, depth + 1));
  const scrubbedNode: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node as Record<string, unknown>)) scrubbedNode[key] = scrubLinksDeep(child, depth + 1);
  return scrubbedNode;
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
    if (rest.ok && rest.value !== null && typeof rest.value === "object") return scrubLinksInText(said.slice(0, lineBreak + 1)) + JSON.stringify(scrubLinksDeep(rest.value));
    lineBreak = said.indexOf("\n", lineBreak + 1);
  }
  return scrubLinksInText(said);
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
      const { resource } = part as unknown as ResourceItem;
      return { ...part, resource: { ...resource, uri: scrubLinksInText(resource.uri) } };
    }
    return part;
  });
  const structuredContent = result.structuredContent ? (scrubLinksDeep(result.structuredContent) as Record<string, unknown>) : undefined;
  return { ...result, content, ...(structuredContent ? { structuredContent } : {}) } as T;
}
