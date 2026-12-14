// An hzmcp_ token is honoured ONLY with this header and the isolate's random secret, so a copied token cannot hit /api/* directly.
export const MCP_INNER_HEADER = "x-hub-mcp-inner";

let secret: string | null = null;
export function mcpInnerSecret(): string {
  if (!secret) {
    const secretBytes = new Uint8Array(32);
    crypto.getRandomValues(secretBytes);
    secret = Array.from(secretBytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return secret;
}

export function isMcpInner(value: string | undefined): boolean {
  if (!value || !secret || value.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < value.length; i++) diff |= value.charCodeAt(i) ^ secret.charCodeAt(i);
  return diff === 0;
}

// Inner GETs reuse the door's checked answer for a few seconds; every new AI-app request is still checked, so Disconnect stops the NEXT one.
export const VERIFIED_TTL_MS = 15_000;
const verified = new Map<string, { id: unknown; exp: number }>();

export function rememberVerified(token: string, id: unknown, now = Date.now()): void {
  if (verified.size > 500) {
    for (const [cachedToken, entry] of verified) if (entry.exp <= now) verified.delete(cachedToken);
  }
  verified.set(token, { id, exp: now + VERIFIED_TTL_MS });
}

export function recallVerified<T>(token: string, now = Date.now()): T | null {
  const entry = verified.get(token);
  if (!entry) return null;
  if (entry.exp <= now) {
    verified.delete(token);
    return null;
  }
  return entry.id as T;
}

export function forgetVerified(token?: string): void {
  if (token === undefined) verified.clear();
  else verified.delete(token);
}

// Keyed by the Request object so a client never outlives or crosses the tool call that opened it.
const lent = new WeakMap<Request, unknown>();

export function lendDb(req: Request, db: unknown): void {
  lent.set(req, db);
}

export function borrowDb<T>(req: Request): T | null {
  return (lent.get(req) as T | undefined) ?? null;
}

// The in-process call an Approve in the hub makes as the person: the route's own audit row then says the change came
// through the AI connector (approved in the hub), not the portal. Only this object can carry the mark; no header can.
const approvedCalls = new WeakSet<Request>();

export function markApprovedAction(req: Request): void {
  approvedCalls.add(req);
}

export function isApprovedAction(req: Request): boolean {
  return approvedCalls.has(req);
}

// get_file's own read of /api/v1/dev/attachments/:id: the one blocked prefix a connector token may land on.
// Only this object can carry the mark; a path the AI sends never can.
const fileReads = new WeakSet<Request>();

export function markFileRead(req: Request): void {
  fileReads.add(req);
}

export function isFileRead(req: Request): boolean {
  return fileReads.has(req);
}
