// Meeting passcodes (Zoom ?pwd=, Teams /meet/?p=) and sign-in links (one-time tokens, reset, invite, magic) never reach the AI app.
// Matching runs on a decoded view (percent, \/ and \uXXXX, HTML entities) so an encoded form cannot slip past.

export const LINK_WITHHELD = "(link withheld)";

type TextPart = { type: "text"; text: string };
type ResourcePart = { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };
type ScrubbableResult = { content: ({ type: string } & Record<string, unknown>)[]; structuredContent?: Record<string, unknown> };

const PASSCODE_NAME = /^(pwd|pw|pass|passwd|passcode|password|pin|pincode|pin_code|tk|.*pwd|.*passw(or)?d|.*passcode)$/;
const SIGN_IN_NAME = /token|^(jwt|otp|zak|oobcode|magic|magic_?link|invite|invite_?code|invitation|invitation_?code|reset|reset_?code|reset_?key|signin|sign_?in_?code|login_?code|login_?key|auth|auth_?key|auth_?code|sso)$/;
const SIGN_IN_PATH = /(^|[/._-])(reset|forgot|invite|invites|invitation|invitations|magic|magiclink|passwordless|verify|verification|confirm|activate|activation|onetime|otp|sso|signin|login|callback)([/._-]|$)/;
const OAUTH_PATH = /(^|\/)(callback|oauth2?|auth|login|signin|sso)(\/|$)/;
const OPAQUE = /^[A-Za-z0-9_\-.~+/=]{16,}$/;
const TEAMS_MEET = /\/\/teams\.(microsoft|live)\.com\/meet\//i;
const LINK_TOKEN = /(?:[^\s"'<>`()[\]{}\\|]|\\(?![nrt"\\]))+/g;
const NAMED_ENTITY: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", sol: "/", colon: ":", quest: "?", equals: "=", num: "#", percnt: "%", period: ".", semi: ";", excl: "!", nbsp: " " };
const TEXT_MIME = /^(text\/|application\/(json|xml|xhtml\+xml|javascript|x-ics|ics|csv|x-www-form-urlencoded)|message\/rfc822)/i;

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
  if (names.some((name) => SIGN_IN_NAME.test(name))) return true;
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

export function scrubLinksInText(said: string): string {
  if (!/[=/%&\\]/.test(said)) return said;
  return said.replace(LINK_TOKEN, scrubLink);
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
  if (!/[=/%&\\]/.test(said)) return said;
  const whole = parsedJson(said);
  if (whole.ok) return JSON.stringify(scrubLinksDeep(whole.value));
  let lineBreak = said.indexOf("\n");
  for (let lines = 0; lineBreak >= 0 && lines < 4; lines++) {
    const rest = parsedJson(said.slice(lineBreak + 1));
    if (rest.ok) return scrubLinksInText(said.slice(0, lineBreak + 1)) + JSON.stringify(scrubLinksDeep(rest.value));
    lineBreak = said.indexOf("\n", lineBreak + 1);
  }
  return scrubLinksInText(said);
}

function scrubTextFile(base64: string): string {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const fileText = new TextDecoder().decode(bytes);
  const cleaned = scrubLinksInText(fileText);
  if (cleaned === fileText) return base64;
  let binary = "";
  for (const byte of new TextEncoder().encode(cleaned)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function scrubToolResult<T extends ScrubbableResult>(result: T): T {
  const content = result.content.map((part) => {
    if (part.type === "text") {
      const textPart = part as unknown as TextPart;
      return { ...textPart, text: scrubReplyText(textPart.text) };
    }
    if (part.type === "resource") {
      const { resource } = part as unknown as ResourcePart;
      const blob = TEXT_MIME.test(resource.mimeType) ? scrubTextFile(resource.blob) : resource.blob;
      return { ...part, resource: { ...resource, uri: scrubLinksInText(resource.uri), blob } };
    }
    return part;
  });
  const structuredContent = result.structuredContent ? (scrubLinksDeep(result.structuredContent) as Record<string, unknown>) : undefined;
  return { ...result, content, ...(structuredContent ? { structuredContent } : {}) } as T;
}
