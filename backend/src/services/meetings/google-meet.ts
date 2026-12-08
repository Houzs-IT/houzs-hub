// Every space is OPEN (the host is usually not in the call): whoever has the link joins, outside guests included.
import type { Env } from "../../types";

type Key = { client_email: string; private_key: string; token_uri?: string };

export class GoogleMeetError extends Error {}

const SCOPE = "https://www.googleapis.com/auth/meetings.space.created";

export const meetConfigured = (env: Env) => Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON && env.GOOGLE_MEET_OWNER);

function readKey(env: Env): Key {
  try {
    const key = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON ?? "") as Key;
    if (!key.client_email || !key.private_key) throw new Error("missing fields");
    return key;
  } catch {
    throw new GoogleMeetError("The Google key in the meeting system is not a service account JSON key.");
  }
}

const b64url = (input: ArrayBuffer | string) => {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binaryString = "";
  for (const byte of bytes) binaryString += String.fromCharCode(byte);
  return btoa(binaryString).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

async function accessToken(env: Env): Promise<string> {
  const key = readKey(env);
  const audience = env.GOOGLE_TOKEN_URL ?? key.token_uri ?? "https://oauth2.googleapis.com/token";
  const pem = key.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const signingKey = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iss: key.client_email, sub: env.GOOGLE_MEET_OWNER, scope: SCOPE, aud: audience, iat: now, exp: now + 3600 }));
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", signingKey, new TextEncoder().encode(`${head}.${body}`));
  const response = await fetch(audience, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${body}.${b64url(signature)}` }),
  });
  if (!response.ok) throw new GoogleMeetError(`Google did not accept the meeting system (${response.status}). Check the Google Admin authorisation.`);
  return ((await response.json()) as { access_token: string }).access_token;
}

export async function createMeetLink(env: Env): Promise<string> {
  const token = await accessToken(env);
  const base = (env.GOOGLE_MEET_API_BASE ?? "https://meet.googleapis.com").replace(/\/$/, "");
  const response = await fetch(`${base}/v2/spaces`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ config: { accessType: "OPEN" } }),
  });
  if (!response.ok) throw new GoogleMeetError(`Google Meet did not create a link (${response.status}).`);
  const space = (await response.json()) as { meetingUri?: string };
  if (!space.meetingUri) throw new GoogleMeetError("Google Meet returned no link.");
  return space.meetingUri;
}

// Made at save so a cancelled form or a clicked-away chip leaves no unused Meet space behind.
export async function fillMeetLink(env: Env, videoType: string, videoUrl: string): Promise<{ videoUrl: string; meetError: string | null }> {
  if (videoType !== "meet" || videoUrl || !meetConfigured(env)) return { videoUrl, meetError: null };
  try {
    return { videoUrl: await createMeetLink(env), meetError: null };
  } catch (error) {
    return { videoUrl, meetError: error instanceof GoogleMeetError ? error.message : "Google Meet did not answer." };
  }
}
