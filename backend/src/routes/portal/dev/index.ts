import { and, asc, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../../db/client";
import { need, startSession } from "../../../middleware/dev-auth";
import { NEXT_SESSION_VERSION, TEMPORARY_PASSWORD_EXPIRED, endAiConnections, isTemporaryPasswordExpired } from "../../../services/account-sessions";
import { forgetVerified } from "../../../services/mcp/inner";
import { MIN_PASSWORD, hashPassword, verifyPassword } from "../../../services/crypto";
import { InputError, TooLargeError, streamAttachment } from "../../../services/tickets";
import type { DevApp } from "../../../types";
import { broadcastTicketChanges, getLiveRoom } from "../../../live";
import accounts from "../../billing/accounts";
import admin, { isUniqueViolation } from "../admin";
import billing from "../../billing";
import health from "../health";
import notifications from "../notifications";
import notices from "../notices";
import ticketsRouter from "./tickets";
import auditRoute from "./audit";
import myTwoStep from "./two-step";
import { audit, clientIp } from "../../../services/audit";
import { returnPasswordChangeGuess, takePasswordChangeGuess } from "../../../services/rate-limit";

const dev = new Hono<DevApp>();
dev.use("/tickets", need("it"));
dev.use("/tickets/*", need("it"));
dev.use("/tickets/*", broadcastTicketChanges);
dev.use("/attachments/*", need("it"));

dev.onError((err, c) => {
  if (err instanceof InputError) return c.json({ error: err.message }, 400);
  if (err instanceof TooLargeError) return c.json({ error: err.message }, 413);
  throw err;
});

dev.route("/admin", admin);
dev.route("/health", health);
dev.route("/accounts", accounts);
dev.route("/billing", billing);
dev.route("/notifications", notifications);
dev.route("/notices", notices);
dev.route("/me/two-step", myTwoStep);

dev.get("/live", need("it"), (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "Expected a WebSocket" }, 426);
  return getLiveRoom(c.env.LIVE).fetch(c.req.raw);
});

dev.get("/me", (c) => {
  const { id, name, email, username, roles, roleName, perms, mustChangePassword } = c.get("user");
  return c.json({ user: { id, name, email, username, roles, roleName, perms, mustChangePassword } });
});

export const EMAIL_ADMIN_ONLY = "Only an IT admin can change your email. Ask one to update it on the Users page.";

// Old ticket comments keep the name they were written under.
dev.patch("/me", async (c) => {
  const me = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; email?: unknown };
  const set: { name?: string } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 60) return c.json({ error: "Display name must be 1 to 60 characters" }, 400);
    set.name = name;
  }
  // The email names you in Meetings across every company, so only an admin may change it (Users page).
  if (body.email !== undefined) {
    const email = (typeof body.email === "string" ? body.email.trim().toLowerCase() : "") || null;
    if (email !== (me.email ?? null)) return c.json({ error: EMAIL_ADMIN_ONLY }, 403);
  }
  if (Object.keys(set).length === 0) return c.json({ error: "Nothing to change" }, 400);
  try {
    const [before] = await c.get("db").select({ name: schema.users.name, email: schema.users.email }).from(schema.users).where(eq(schema.users.id, me.id));
    const [user] = await c.get("db")
      .update(schema.users)
      .set(set)
      .where(eq(schema.users.id, me.id))
      .returning({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        username: schema.users.username,
      });
    await audit(c, { entity: "user", entityId: me.id, action: "update", before, after: set });
    return c.json({ user: { ...user, roles: me.roles, roleName: me.roleName, perms: me.perms } });
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "That email is already used by another account" }, 409);
    throw error;
  }
});

dev.post("/me/password", async (c) => {
  const me = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as { current?: unknown; next?: unknown };
  const current = typeof body.current === "string" ? body.current : "";
  const next = typeof body.next === "string" ? body.next : "";
  // A first sign-in just proved the handed-out password, and that session can do nothing else.
  const isFirstPassword = Boolean(me.mustChangePassword);
  if (isTemporaryPasswordExpired(me)) return c.json({ error: TEMPORARY_PASSWORD_EXPIRED }, 403);
  if (!isFirstPassword) {
    const refuseGuess = (note: string) => audit(c, { entity: "user", entityId: me.id, action: "password_change_failed", note, ip: clientIp(c) });
    const nowMs = Date.now();
    if (!(await takePasswordChangeGuess(c.get("db"), me.id, nowMs))) {
      await refuseGuess("Too many wrong current passwords");
      return c.json({ error: "Too many wrong passwords. Try again in 15 minutes, or ask an IT admin to reset it." }, 429);
    }
    if (!me.passwordHash || !(await verifyPassword(current, me.passwordHash))) {
      await refuseGuess("Wrong current password");
      return c.json({ error: "Your current password is wrong" }, 400);
    }
    await returnPasswordChangeGuess(c.get("db"), me.id, nowMs);
  }
  if (next.length < MIN_PASSWORD || next.length > 200) {
    return c.json({ error: `The new password needs at least ${MIN_PASSWORD} characters` }, 400);
  }
  // Whoever handed out the old one still knows it.
  if (me.passwordHash && (await verifyPassword(next, me.passwordHash))) {
    return c.json({ error: "The new password must be different from the one you have now" }, 400);
  }
  // Every other signed-in browser is signed out and every AI app disconnected; this browser gets a fresh session.
  const nextHash = await hashPassword(next);
  const { changed, aiAppsDisconnected } = await c.get("db").transaction(async (tx) => {
    const [changed] = await tx
      .update(schema.users)
      .set({ passwordHash: nextHash, mustChangePassword: 0, temporaryPasswordExpiresAt: null, sessionVersion: NEXT_SESSION_VERSION })
      .where(and(eq(schema.users.id, me.id), eq(schema.users.sessionVersion, me.sessionVersion)))
      .returning({ sessionVersion: schema.users.sessionVersion });
    return { changed, aiAppsDisconnected: changed ? await endAiConnections(tx, me.id) : 0 };
  });
  // Reset or signed out while this was on its way: that wins over a password sent from the old session.
  if (!changed) return c.json({ error: "Not signed in" }, 401);
  forgetVerified();
  if (!c.get("viaMcp")) await startSession(c, me.id, changed.sessionVersion);
  await audit(c, { entity: "user", entityId: me.id, action: "password_change", after: { password: "changed", mustChangePassword: 0, aiAppsDisconnected }, note: isFirstPassword ? "First password after a reset" : null });
  return c.json({ ok: true });
});

// Heartbeat: tabs check in every 60s; 150s of silence is away, 15 minutes drops them off the list.
// ponytail: 2 DB writes per tab per minute; carry presence over the LiveRoom
// socket (no DB at all) if tab counts grow.
const LISTED_MS = 15 * 60_000;

dev.post("/presence", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { page?: unknown };
  // Only same-site paths; the list links to them.
  const page = typeof body.page === "string" && /^\/(?!\/)/.test(body.page) ? body.page.slice(0, 200) : null;
  const db = c.get("db");
  const usersTable = schema.users;
  await db.update(usersTable).set({ viewingPage: page }).where(eq(usersTable.id, c.get("user").id));
  const now = Date.now();
  const rows = await db
    .select({ id: usersTable.id, page: usersTable.viewingPage, lastSeenAt: usersTable.lastSeenAt })
    .from(usersTable)
    .where(and(eq(usersTable.active, 1), gt(usersTable.lastSeenAt, new Date(now - LISTED_MS).toISOString())));
  // Idle time from the server clock, so a skewed laptop clock cannot misplace anyone.
  const online = rows.map((row) => ({ id: row.id, page: row.page, idleSeconds: Math.max(0, Math.round((now - Date.parse(row.lastSeenAt!)) / 1000)) }));
  return c.json({ online });
});

// ponytail: whole table on purpose; users is bounded by IT staff headcount. Paginate if that stops being true.
dev.get("/users", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select({ id: schema.users.id, name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.active, 1))
    .orderBy(asc(schema.users.name));
  return c.json({ users: rows });
});

// ponytail: whole table on purpose; systems is bounded by the handful of integrated apps. Paginate if that stops being true.
dev.get("/systems", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select({ code: schema.systems.code, name: schema.systems.name, active: schema.systems.active })
    .from(schema.systems)
    .orderBy(asc(schema.systems.code));
  return c.json({ systems: rows });
});

dev.route("/", auditRoute);
dev.route("/", ticketsRouter);

dev.get("/attachments/:id", async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Not found" }, 404);
  const [attachment] = await db.select().from(schema.ticketAttachments).where(eq(schema.ticketAttachments.id, id)).limit(1);
  if (!attachment) return c.json({ error: "Not found" }, 404);
  return streamAttachment(c.env, attachment, c.req.raw.headers);
});

export default dev;
