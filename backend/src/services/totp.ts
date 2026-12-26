// Authenticator app codes (RFC 6238: SHA-1, 6 digits, 30 s), one-time recovery codes, and sealing the key at rest.

const STEP_SECONDS = 30;
const DIGITS = 6;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function toBase32(bytes: Uint8Array): string {
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function fromBase32(text: string): Uint8Array {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase()) {
    const index = B32.indexOf(ch);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return new Uint8Array(out);
}

export const generateSecret = () => toBase32(crypto.getRandomValues(new Uint8Array(20)));

async function computeCode(secret: Uint8Array, step: number): Promise<string> {
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  const at = mac[mac.length - 1] & 0x0f;
  const number = new DataView(mac.buffer).getUint32(at) & 0x7fffffff;
  return (number % 10 ** DIGITS).toString().padStart(DIGITS, "0");
}

export const computeCurrentCode = (secret: string, nowMs = Date.now()) => computeCode(fromBase32(secret), Math.floor(nowMs / 1000 / STEP_SECONDS));

// The 30-second step a code belongs to, one step of clock drift either way.
export async function matchStep(secret: string, code: string, nowMs = Date.now()): Promise<number | null> {
  const typed = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(typed)) return null;
  const bytes = fromBase32(secret);
  const now = Math.floor(nowMs / 1000 / STEP_SECONDS);
  for (let drift = -1; drift <= 1; drift++) {
    if ((await computeCode(bytes, now + drift)) === typed) return now + drift;
  }
  return null;
}

export const buildOtpauthUri = (secret: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?${new URLSearchParams({ secret, issuer, algorithm: "SHA1", digits: String(DIGITS), period: String(STEP_SECONDS) })}`;

const stripRecoveryCode = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, "");

export async function hashRecoveryCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stripRecoveryCode(code)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function generateRecoveryCodes(count = 10): Promise<{ plain: string[]; hashes: string[] }> {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const plain = Array.from({ length: count }, () => {
    const text = [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => alphabet[byte % alphabet.length]).join("");
    return `${text.slice(0, 4)}-${text.slice(4)}`;
  });
  return { plain, hashes: await Promise.all(plain.map(hashRecoveryCode)) };
}

const SEALED = "enc:v1:";
const encodeB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const decodeB64 = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));

async function loadSealingKey(raw: string | undefined): Promise<CryptoKey | null> {
  if (!raw?.trim()) return null;
  let bytes = new Uint8Array(0);
  try { bytes = decodeB64(raw.trim()); } catch { /* reported below */ }
  if (bytes.length !== 32) {
    console.warn("TOTP_ENCRYPTION_KEY is not base64 of 32 bytes; authenticator keys are NOT being sealed");
    return null;
  }
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Sealed to this user when the sealing key is set, else stored as it is.
export async function sealSecret(rawKey: string | undefined, userId: number, secret: string): Promise<string> {
  const key = await loadSealingKey(rawKey);
  if (!key) return secret;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`2step:${userId}`) }, key, new TextEncoder().encode(secret));
  return `${SEALED}${encodeB64(iv)}:${encodeB64(new Uint8Array(cipher))}`;
}

// Null when a sealed value cannot be opened: key unset or wrong, or sealed for another user.
export async function openSecret(rawKey: string | undefined, userId: number, stored: string): Promise<string | null> {
  if (!stored.startsWith(SEALED)) return stored;
  const key = await loadSealingKey(rawKey);
  const [iv, cipher] = stored.slice(SEALED.length).split(":");
  if (!key || !iv || !cipher) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decodeB64(iv), additionalData: new TextEncoder().encode(`2step:${userId}`) }, key, decodeB64(cipher));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
