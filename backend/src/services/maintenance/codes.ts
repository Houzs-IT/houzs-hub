import { sha256Hex } from "../crypto";

const toHex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

// 128 bits. Every system compares the hash of exactly these characters, so the code is never reshaped.
export async function makeTesterCode(): Promise<{ code: string; hash: string }> {
  const code = toHex(crypto.getRandomValues(new Uint8Array(16)));
  return { code, hash: await sha256Hex(code) };
}

// 160 bits, without letters that read as digits: this one is written down and typed in by hand.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const tidyEmergencyCode = (typed: string): string => typed.toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
export const hashEmergencyCode = (typed: string): Promise<string> => sha256Hex(`emergency:${tidyEmergencyCode(typed)}`);

export async function makeEmergencyCode(): Promise<{ code: string; hash: string }> {
  const letters = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => ALPHABET[byte % 32]).join("");
  return { code: letters.match(/.{4}/g)!.join("-"), hash: await hashEmergencyCode(letters) };
}
