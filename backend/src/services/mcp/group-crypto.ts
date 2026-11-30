// The additional data binds each value to its storage place (e.g. "hookka:refresh"), so a copied ciphertext does not open.

export const MIN_KEY_LENGTH = 16;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const toBase64Url = (binary: ArrayBuffer | Uint8Array): string => {
  const bytes = binary instanceof Uint8Array ? binary : new Uint8Array(binary);
  let binaryString = "";
  for (const byte of bytes) binaryString += String.fromCharCode(byte);
  return btoa(binaryString).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromBase64Url = (encoded: string): Uint8Array => {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};

export const keyConfigured = (secret: string | undefined): secret is string => typeof secret === "string" && secret.length >= MIN_KEY_LENGTH;

async function aesKey(secret: string): Promise<CryptoKey> {
  if (!keyConfigured(secret)) throw new Error("GROUP_REPORT_KEY is not configured");
  const rawKey = await crypto.subtle.digest("SHA-256", textEncoder.encode(secret));
  return crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(secret: string, plaintext: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: textEncoder.encode(aad) }, await aesKey(secret), textEncoder.encode(plaintext));
  return `v1.${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

export async function unseal(secret: string, sealed: string, aad: string): Promise<string> {
  const [version, iv, ciphertext] = sealed.split(".");
  if (version !== "v1" || !iv || !ciphertext) throw new Error("Not a sealed value");
  const plaintextBytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(iv), additionalData: textEncoder.encode(aad) }, await aesKey(secret), fromBase64Url(ciphertext));
  return textDecoder.decode(plaintextBytes);
}
