import { sha256Hex } from "../crypto";

const toHex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

// 128 bits. Every system compares the hash of exactly these characters, so the code is never reshaped.
export async function makeTesterCode(): Promise<{ code: string; hash: string }> {
  const code = toHex(crypto.getRandomValues(new Uint8Array(16)));
  return { code, hash: await sha256Hex(code) };
}
