import { asc, eq, lt } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { sign, verify } from "hono/jwt";
import { getDb, schema } from "../db/client";
import { effective, type Perm } from "../services/perms";
import type { DevApp, DevUser, Env } from "../types";
import type { DB } from "../db/client";
import { MCP_TOKEN_PREFIX, hasMcpAccess, resolveAccessToken, MCP_ADMIN_PERMISSION } from "../services/mcp/store";
import { MCP_INNER_HEADER, borrowDb, isApprovedAction, isFileRead, isMcpInner, recallVerified } from "../services/mcp/inner";
import { classifyPath, isBlockedPath } from "../services/mcp/access";
import { mcpDbOf } from "../services/mcp/db";
import { MCP_ACTION_HEADER, takeConfirmedAction } from "../services/mcp/write-actions";

const COOKIE = "hub_session";
const SESSION_DAYS = 7;

function secret(env: Env) {
  if (!env.SESSION_SECRET) throw new Error("SESSION_SECRET is not set");
  return env.SESSION_SECRET;
}

// A session ends early when the user signs out (its jti goes into revoked_sessions), when their password is
// changed or reset (users.session_version goes up) or when they are switched off (active = 0).
export async function startSession<E extends { Bindings: Env }>(c: Context<E>, userId: number, sessionVersion: number) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const token = await sign({ sub: userId, exp, sv: sessionVersion, jti: crypto.randomUUID() }, secret(c.env), "HS256");
  setCookie(c, COOKIE, token, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: SESSION_DAYS * 86400 });
}

export const ACCOUNT_DISABLED = "Your account has been disabled. Ask an IT admin to turn it back on.";

export type SessionClaims = { userId: number; version: number; jti: string | null; expiresAt: number };

export async function readSession<E extends { Bindings: Env }>(c: Context<E>): Promise<SessionClaims | null> {
  const token = getCookie(c, COOKIE);
  const payload = token ? await verify(token, secret(c.env), "HS256").catch(() => null) : null;
  const id = Number(payload?.sub);
  if (!payload || !Number.isInteger(id)) return null;
  // A cookie from before session versions carries none and counts as version 0, the column's starting value.
  const version = Number.isInteger(payload.sv) ? Number(payload.sv) : 0;
  const jti = typeof payload.jti === "string" ? payload.jti : null;
  return { userId: id, version, jti, expiresAt: Number(payload.exp) };
}

export async function isSessionRevoked(db: DB, jti: string | null): Promise<boolean> {
  if (!jti) return false;
  const [revoked] = await db.select({ jti: schema.revokedSessions.jti }).from(schema.revokedSessions).where(eq(schema.revokedSessions.jti, jti)).limit(1);
  return Boolean(revoked);
}

export async function revokeSession(db: DB, session: SessionClaims): Promise<void> {
  if (!session.jti) return;
  const expiresAt = new Date((Number.isFinite(session.expiresAt) ? session.expiresAt : Date.now() / 1000 + SESSION_DAYS * 86400) * 1000).toISOString();
  await db.insert(schema.revokedSessions).values({ jti: session.jti, expiresAt }).onConflictDoNothing();
  await db.delete(schema.revokedSessions).where(lt(schema.revokedSessions.expiresAt, new Date().toISOString()));
}

export function endSession(c: Context) {
  deleteCookie(c, COOKIE, { path: "/", secure: true });
}

export const need = (...perms: Perm[]) =>
  createMiddleware<DevApp>(async (c, next) => {
    if (!perms.some((p) => c.get("user").perms.includes(p))) {
      return c.json({ error: "You do not have permission for this" }, 403);
    }
    await next();
  });

export async function loadUser(db: DB, id: number): Promise<DevUser | null> {
  const rows = await db
    .select({ user: schema.users, role: schema.roles })
    .from(schema.users)
    .leftJoin(schema.userRoles, eq(schema.userRoles.userId, schema.users.id))
    .leftJoin(schema.roles, eq(schema.roles.key, schema.userRoles.roleKey))
    .where(eq(schema.users.id, id))
    .orderBy(asc(schema.roles.name));
  const [first] = rows;
  if (!first) return null;
  const roles = rows.flatMap(({ role }) => (role ? [role] : []));
  return {
    ...first.user,
    roles: roles.map(({ key }) => key),
    roleName: roles.map(({ name }) => name).join(", "),
    perms: effective(roles.map(({ permissions }) => permissions), first.user.permAllow, first.user.permDeny),
  };
}

export const devAuth = createMiddleware<DevApp>(async (c, next) => {
  // hbmcp_ token: honoured only on the connector's in-process call, reads only plus one confirmed action's write.
  // Runs as the real person, so the route's own need(...) still decides.
  const bearer = /^Bearer\s+(.+)$/i.exec(c.req.header("Authorization") ?? "")?.[1]?.trim() ?? "";
  if (bearer.startsWith(MCP_TOKEN_PREFIX)) {
    if (!isMcpInner(c.req.header(MCP_INNER_HEADER))) return c.json({ error: "AI Connector tokens only work through the connector" }, 403);
    // The raw path, before Hono decodes it: the connector never sends percent-encoding, so any "%" is refused.
    const landedPath = new URL(c.req.url).pathname;
    if (landedPath.includes("%")) return c.json({ error: "Invalid path" }, 400);
    // The blocklist again, on the path this request actually landed on (after URL normalisation), not the one the AI typed.
    const fileRead = isFileRead(c.req.raw) && landedPath.startsWith("/api/v1/dev/attachments/");
    if (!fileRead && (isBlockedPath(landedPath) || !classifyPath(landedPath).ok)) return c.json({ error: "Not available through the AI connector" }, 403);
    const isWrite = c.req.method !== "GET" && c.req.method !== "HEAD";
    const actionId = c.req.header(MCP_ACTION_HEADER);
    if (isWrite && !actionId) return c.json({ error: "The AI Connector is read-only" }, 403);
    const db = borrowDb<DB>(c.req.raw) ?? getDb(c.env);
    // Verified at this tool call's door (routes/mcp/connector/ rememberVerified): reuse it; anything else is checked in full.
    const recalled = recallVerified<{ tokenId: string; user: DevUser }>(bearer);
    let user = recalled?.user ?? null;
    let tokenId = recalled?.tokenId ?? "";
    if (!user) {
      const store = mcpDbOf(db);
      const row = await resolveAccessToken(store, bearer);
      if (!row) return c.json({ error: "Not signed in" }, 401);
      user = await loadUser(db, row.userId);
      if (!user || !user.active || user.mustChangePassword || !(await hasMcpAccess(store, user.id, user.perms.includes(MCP_ADMIN_PERMISSION)))) {
        return c.json({ error: "Not signed in" }, 401);
      }
      tokenId = row.tokenId;
    }
    if (isWrite && !takeConfirmedAction(actionId, tokenId, c.req.method, c.req.path)) {
      return c.json({ error: "The AI Connector is read-only" }, 403);
    }
    c.set("user", user);
    c.set("db", db);
    c.set("viaMcp", true);
    await next();
    return;
  }

  const session = await readSession(c);
  if (session === null) return c.json({ error: "Not signed in" }, 401);

  const db = getDb(c.env);
  const user = await loadUser(db, session.userId);
  if (!user || (await isSessionRevoked(db, session.jti))) return c.json({ error: "Not signed in" }, 401);
  // Before the version check: switching off also raises the version, and the person has to hear why they are out.
  if (!user.active) return c.json({ error: ACCOUNT_DISABLED, code: "account_disabled" }, 401);
  if (user.sessionVersion !== session.version) return c.json({ error: "Not signed in" }, 401);
  // With a handed-out password, only reading who you are and setting your own password are allowed.
  const path = c.req.path;
  if (user.mustChangePassword && !(path.endsWith("/me") && c.req.method === "GET") && !path.endsWith("/me/password")) {
    return c.json({ error: "Choose your own password first", code: "must_change_password" }, 403);
  }
  // At most one write a minute per user, so reads stay reads.
  const now = new Date();
  if (!user.lastSeenAt || now.getTime() - Date.parse(user.lastSeenAt) > 60_000) {
    await db.update(schema.users).set({ lastSeenAt: now.toISOString() }).where(eq(schema.users.id, user.id));
  }

  c.set("user", user);
  c.set("db", db);
  if (isApprovedAction(c.req.raw)) c.set("aiApproved", true);
  await next();
});
