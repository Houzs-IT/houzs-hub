// Tokens are stored as SHA-256 hashes only.
import type { McpDb } from "./db";

type Db = McpDb;

export const MCP_TOKEN_PREFIX = "hbmcp_";
export const MCP_REFRESH_PREFIX = "hbmcpr_";
export const ACCESS_TTL_MS = 24 * 60 * 60 * 1000;
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;

export const MCP_ADMIN_PERMISSION = "users";


export function randomToken(bytes = 32): string {
  const randomBytes = new Uint8Array(bytes);
  crypto.getRandomValues(randomBytes);
  return btoa(String.fromCharCode(...randomBytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pkceS256(verifier: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const str = (record: Record<string, unknown>, ...keys: string[]): string => {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null) return String(value);
  }
  return "";
};


export async function hasMcpAccess(db: Db, userId: number, isAdmin: boolean): Promise<boolean> {
  if (isAdmin) return true;
  const row = await db.prepare("SELECT user_id FROM mcp_access WHERE user_id = ?").bind(userId).first();
  return !!row;
}


export type McpClient = { clientId: string; clientName: string; redirectUris: string[] };

export async function getClient(db: Db, clientId: string): Promise<McpClient | null> {
  const row = await db.prepare("SELECT client_id, client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = ?").bind(clientId).first<Record<string, unknown>>();
  if (!row) return null;
  let uris: string[] = [];
  try {
    uris = JSON.parse(str(row, "redirect_uris")) as string[];
  } catch {
    uris = [];
  }
  return { clientId: str(row, "client_id"), clientName: str(row, "client_name") || "AI app", redirectUris: uris };
}

// The AI apps this hub connects to, by the host they send people back to. Their OAuth callbacks:
// Claude https://claude.ai/api/mcp/auth_callback (and claude.com), ChatGPT https://chatgpt.com/connector_platform_oauth_redirect.
const KNOWN_APP_HOSTS: Record<string, string> = { "claude.ai": "Claude", "claude.com": "Claude", "chatgpt.com": "ChatGPT" };

// Native apps on the person's own computer (Claude Code): RFC 8252 loopback redirects, http on exactly these two hosts.
// Matched on the text as sent: the URL parser would turn 0x7f.1 or 2130706433 into 127.0.0.1, and only these two spellings count.
const LOOPBACK = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:[/?]|$)/;
export const LOCAL_APP_LABEL = "Local app on your computer (e.g. Claude Code), unverified";

// https on a known host, or http on loopback (any port). Never user:password@ or a fragment. Checked at register and authorize.
export function validRedirectUri(redirectUri: string): boolean {
  return redirectKind(redirectUri) !== null;
}

function redirectKind(redirectUri: string): "known" | "loopback" | null {
  try {
    const url = new URL(redirectUri);
    if (url.username || url.password || url.hash || redirectUri.includes("#")) return null;
    if (url.protocol === "https:" && !url.port && Object.hasOwn(KNOWN_APP_HOSTS, url.hostname)) return "known";
    if (url.protocol === "http:" && LOOPBACK.test(redirectUri) && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return "loopback";
    return null;
  } catch {
    return null;
  }
}

export async function registerClient(db: Db, name: string, redirectUris: string[]): Promise<McpClient> {
  const clientId = `mcpc_${randomToken(18)}`;
  const clientName = (name || "AI app").slice(0, 80);
  await db
    .prepare("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)")
    .bind(clientId, clientName, JSON.stringify(redirectUris), new Date().toISOString())
    .run();
  return { clientId, clientName, redirectUris };
}

// The name shown to people comes from where the app sends them back, never from client_name (the app picks that itself).
export function appIdentity(redirectUris: string[], clientName = ""): { label: string; verified: boolean; claimedName: string } {
  const apps = new Set<string>();
  for (const redirectUri of redirectUris) {
    try {
      const url = new URL(redirectUri);
      apps.add(url.protocol === "https:" && !url.port ? (KNOWN_APP_HOSTS[url.hostname] ?? "") : "");
    } catch {
      apps.add("");
    }
  }
  const [only] = [...apps];
  const verified = apps.size === 1 && Boolean(only);
  const local = redirectUris.length > 0 && redirectUris.every((redirectUri) => redirectKind(redirectUri) === "loopback");
  return { label: verified ? only : local ? LOCAL_APP_LABEL : "Unverified app", verified, claimedName: clientName.slice(0, 80) };
}

// For lists: redirect_uris as stored (JSON text).
export function appLabel(clientName: string, redirectUrisJson = "[]"): string {
  let uris: string[] = [];
  try {
    const parsed = JSON.parse(redirectUrisJson || "[]") as unknown;
    uris = Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    uris = [];
  }
  const identity = appIdentity(uris, clientName);
  if (identity.verified) return identity.label;
  return `${identity.label}${identity.claimedName ? ` (calls itself "${identity.claimedName}")` : ""}`;
}


export type AuthRequest = { id: string; clientId: string; redirectUri: string; state: string; codeChallenge: string };

export async function createAuthRequest(db: Db, request: Omit<AuthRequest, "id">): Promise<string> {
  const id = `mcpa_${randomToken(18)}`;
  await db
    .prepare("INSERT INTO mcp_auth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, request.clientId, request.redirectUri, request.state, request.codeChallenge, new Date(Date.now() + CODE_TTL_MS).toISOString())
    .run();
  return id;
}

export async function getAuthRequest(db: Db, id: string): Promise<AuthRequest | null> {
  const row = await db
    .prepare("SELECT id, client_id, redirect_uri, state, code_challenge FROM mcp_auth_requests WHERE id = ? AND expires_at > ?")
    .bind(id, new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!row) return null;
  return { id: str(row, "id"), clientId: str(row, "client_id"), redirectUri: str(row, "redirect_uri"), state: str(row, "state"), codeChallenge: str(row, "code_challenge") };
}

// Single use: whoever deletes the row owns the decision.
export async function takeAuthRequest(db: Db, id: string): Promise<AuthRequest | null> {
  const row = await db
    .prepare("DELETE FROM mcp_auth_requests WHERE id = ? AND expires_at > ? RETURNING id, client_id, redirect_uri, state, code_challenge")
    .bind(id, new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!row) return null;
  return { id: str(row, "id"), clientId: str(row, "client_id"), redirectUri: str(row, "redirect_uri"), state: str(row, "state"), codeChallenge: str(row, "code_challenge") };
}


export async function createCode(db: Db, codeRequest: { clientId: string; userId: number; redirectUri: string; codeChallenge: string }): Promise<string> {
  const code = randomToken(32);
  await db
    .prepare(
      `INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at, used)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
    )
    .bind(await sha256Hex(code), codeRequest.clientId, codeRequest.userId, codeRequest.redirectUri, codeRequest.codeChallenge, new Date(Date.now() + CODE_TTL_MS).toISOString())
    .run();
  return code;
}

export async function readCodeOwner(db: Db, code: string): Promise<number | null> {
  const row = await db.prepare("SELECT user_id FROM mcp_oauth_codes WHERE code_hash = ?").bind(await sha256Hex(code)).first<Record<string, unknown>>();
  return row ? Number(str(row, "user_id")) : null;
}

// Single use: the UPDATE claims the code; a replay finds used = 1 and fails.
export async function consumeCode(db: Db, code: string): Promise<{ clientId: string; userId: number; redirectUri: string; codeChallenge: string } | null> {
  const row = await db
    .prepare(
      `UPDATE mcp_oauth_codes SET used = 1
        WHERE code_hash = ? AND used = 0 AND expires_at > ?
        RETURNING client_id, user_id, redirect_uri, code_challenge`,
    )
    .bind(await sha256Hex(code), new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!row) return null;
  return { clientId: str(row, "client_id"), userId: Number(str(row, "user_id")), redirectUri: str(row, "redirect_uri"), codeChallenge: str(row, "code_challenge") };
}


export type IssuedTokens = { accessToken: string; refreshToken: string; expiresIn: number; tokenId: string };

export async function issueTokens(db: Db, userId: number, clientId: string): Promise<IssuedTokens> {
  const accessToken = MCP_TOKEN_PREFIX + randomToken(32);
  const refreshToken = MCP_REFRESH_PREFIX + randomToken(32);
  const tokenId = `mcpt_${randomToken(12)}`;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO mcp_tokens (id, user_id, client_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tokenId,
      userId,
      clientId,
      await sha256Hex(accessToken),
      new Date(now + ACCESS_TTL_MS).toISOString(),
      await sha256Hex(refreshToken),
      new Date(now + REFRESH_TTL_MS).toISOString(),
      new Date(now).toISOString(),
    )
    .run();
  return { accessToken, refreshToken, expiresIn: Math.floor(ACCESS_TTL_MS / 1000), tokenId };
}

// Rotate: the old refresh token stops working the moment a new pair is issued.
export async function refreshTokens(db: Db, refreshToken: string, clientId: string): Promise<(IssuedTokens & { userId: number }) | null> {
  const refreshHash = await sha256Hex(refreshToken);
  const row = await db
    .prepare("SELECT id, user_id, client_id FROM mcp_tokens WHERE refresh_hash = ? AND revoked_at IS NULL AND refresh_expires_at > ?")
    .bind(refreshHash, new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!row || str(row, "client_id") !== clientId) return null;
  const accessToken = MCP_TOKEN_PREFIX + randomToken(32);
  const newRefresh = MCP_REFRESH_PREFIX + randomToken(32);
  const now = Date.now();
  const updatedRow = await db
    .prepare(
      `UPDATE mcp_tokens SET access_hash = ?, access_expires_at = ?, refresh_hash = ?, refresh_expires_at = ?
        WHERE id = ? AND refresh_hash = ? AND revoked_at IS NULL
        RETURNING id`,
    )
    .bind(await sha256Hex(accessToken), new Date(now + ACCESS_TTL_MS).toISOString(), await sha256Hex(newRefresh), new Date(now + REFRESH_TTL_MS).toISOString(), str(row, "id"), refreshHash)
    .first();
  if (!updatedRow) return null;
  return { accessToken, refreshToken: newRefresh, expiresIn: Math.floor(ACCESS_TTL_MS / 1000), tokenId: str(row, "id"), userId: Number(str(row, "user_id")) };
}

export type McpTokenRow = { tokenId: string; userId: number; clientId: string };

// Access is re-checked by the caller.
export async function resolveAccessToken(db: Db, token: string): Promise<McpTokenRow | null> {
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const tokenRecord = await db
    .prepare(
      `SELECT id, user_id, client_id, last_used_at FROM mcp_tokens
        WHERE access_hash = ? AND revoked_at IS NULL AND access_expires_at > ?
        LIMIT 1`,
    )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!tokenRecord) return null;
  const row: McpTokenRow = { tokenId: str(tokenRecord, "id"), userId: Number(str(tokenRecord, "user_id")), clientId: str(tokenRecord, "client_id") };
  const last = str(tokenRecord, "last_used_at");
  if (!last || Date.now() - Date.parse(last) > 60_000) {
    try {
      await db.prepare("UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?").bind(new Date().toISOString(), row.tokenId).run();
    } catch {
      /* cosmetic */
    }
  }
  return row;
}

export async function revokeToken(db: Db, tokenId: string, userId: number | null): Promise<number> {
  const revokeResult = await db
    .prepare(`UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL ${userId === null ? "" : "AND user_id = ?"} RETURNING id`)
    .bind(new Date().toISOString(), tokenId, ...(userId === null ? [] : [userId]))
    .all();
  return revokeResult.results.length;
}

export async function revokeUserTokens(db: Db, userId: number): Promise<number> {
  const revokeResult = await db
    .prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL RETURNING id")
    .bind(new Date().toISOString(), userId)
    .all();
  return revokeResult.results.length;
}


export type Slot = { key: string; limit: number; ttlMs: number };

// Takes one slot from each counter, in order, in ONE statement: a counter at its limit takes nothing and stops the rest.
// Returns the index of the first full counter, or -1 when every slot was taken.
export function takeSlotsSql(count: number): string {
  return `WITH ${slotStepsSql(count).join(",\n")} SELECT ${slotPicksSql(count)}`;
}

function slotStepsSql(count: number): string[] {
  return Array.from({ length: count }, (_unused, index) => {
    const source = index === 0 ? "SELECT ?::text, 1, ?::timestamptz" : `SELECT ?::text, 1, ?::timestamptz WHERE EXISTS (SELECT 1 FROM s${index - 1})`;
    return `s${index} AS (INSERT INTO mcp_counters (key, n, expires_at) ${source}
      ON CONFLICT (key) DO UPDATE SET n = mcp_counters.n + 1 WHERE mcp_counters.n < ?::int RETURNING n)`;
  });
}

const slotPicksSql = (count: number): string => Array.from({ length: count }, (_unused, index) => `(SELECT n FROM s${index}) AS s${index}`).join(", ");
const slotValues = (slots: Slot[], now: number): unknown[] => slots.flatMap((slot) => [slot.key, new Date(now + slot.ttlMs).toISOString(), slot.limit]);

// Registration is open (RFC 7591) but cheap to abuse: per address and for the whole hub, per hour.
export const REGISTER_LIMITS = { perIpPerHour: 10, allPerHour: 100 };

export function registerSlots(ip: string, nowMs: number = Date.now()): Slot[] {
  const hour = Math.floor(nowMs / 3_600_000);
  return [
    { key: `register:ip:${ip.slice(0, 64)}:hour:${hour}`, limit: REGISTER_LIMITS.perIpPerHour, ttlMs: 2 * 3_600_000 },
    { key: `register:all:hour:${hour}`, limit: REGISTER_LIMITS.allPerHour, ttlMs: 2 * 3_600_000 },
  ];
}

export async function takeSlots(db: Db, slots: Slot[], now = Date.now()): Promise<number> {
  if (!slots.length) return -1;
  const taken = await db.prepare(takeSlotsSql(slots.length)).bind(...slotValues(slots, now)).first<Record<string, unknown>>();
  // About one call in fifty sweeps finished windows, so the table stays small without a cron.
  if (Math.random() < 0.02) await db.prepare("DELETE FROM mcp_counters WHERE expires_at < ?").bind(new Date(now).toISOString()).run();
  return slots.findIndex((_slot, index) => taken?.[`s${index}`] === null || taken?.[`s${index}`] === undefined);
}


export async function logCall(
  db: Db,
  callEntry: { tokenId: string; userId: number; clientId: string; tool: string; target: string; status: number; ok: boolean; note: string; ms: number },
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO mcp_calls (id, token_id, user_id, client_id, tool, target, status, ok, note, ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(`mcpl_${randomToken(12)}`, callEntry.tokenId, callEntry.userId, callEntry.clientId, callEntry.tool, callEntry.target.slice(0, 500), callEntry.status, callEntry.ok ? 1 : 0, callEntry.note.slice(0, 300), callEntry.ms, new Date().toISOString())
      .run();
  } catch (error) {
    console.warn("[mcp] call log failed:", error instanceof Error ? error.message : String(error));
  }
}
