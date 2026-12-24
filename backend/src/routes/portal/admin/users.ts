import { asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../../db/client";
import { EMAIL_RE, USERNAME_RE, hashPassword, randomPassword } from "../../../services/crypto";
import { need } from "../../../middleware/dev-auth";
import { joinPerms } from "../../../services/perms";
import { sendMail } from "../../../services/mailer";
import { escapeHtml } from "../../../services/mcp/html";
import type { DevApp, Env } from "../../../types";
import { audit } from "../../../services/audit";
import {
  LOCKOUT,
  OUTRANKED,
  UNKNOWN_ROLE,
  USER_COLS,
  isUniqueViolation,
  lockout,
  outranksCaller,
  parseRoles,
  rolesOf,
  userOut,
  userRolesTable,
  usersTable,
  type AccessFields,
} from "./admin-shared";

const users = new Hono<DevApp>();

const auditedUser = <T extends { permAllow: string; permDeny: string; lastSeenAt?: string | null; lockedUntil?: string | null }>(user: T) => {
  const { lastSeenAt, ...kept } = userOut(user);
  return kept;
};

// Inactive users too, unlike /users which feeds the assignee picker.
// ponytail: whole table on purpose; users is bounded by IT staff headcount. Paginate if that stops being true.
users.get("/users", need("users", "roles"), async (c) => {
  const users = await c.get("db").select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).orderBy(asc(usersTable.name));
  return c.json({ users: users.map(userOut) });
});

// The temporary password is returned once in this response and never stored in plain text.
users.post("/users", need("users"), async (c) => {
  const db = c.get("db");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const email = (typeof body.email === "string" ? body.email.trim().toLowerCase() : "") || null;
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 60) : username;
  if (email && !EMAIL_RE.test(email)) return c.json({ error: "Enter a valid email address or leave it empty" }, 400);
  if (!USERNAME_RE.test(username)) return c.json({ error: "Username: 2 to 32 of a-z, 0-9, dot, dash, underscore" }, 400);
  const roles = await parseRoles(db, body.roles ?? ["developer"]);
  if (!roles) return c.json({ error: UNKNOWN_ROLE }, 400);
  // Otherwise someone who may only manage users could create an admin.
  if (roles.join() !== "developer" && !c.get("user").perms.includes("roles")) {
    return c.json({ error: "Only someone who can manage roles can give a new user a role other than Developer" }, 403);
  }

  const password = randomPassword();
  try {
    const passwordHash = await hashPassword(password);
    const user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(usersTable)
        .values({ email, username, name, passwordHash, mustChangePassword: 1 })
        .returning(USER_COLS);
      if (!created) throw new Error("Creating the user returned no row");
      await tx.insert(userRolesTable).values(roles.map((roleKey) => ({ userId: created.id, roleKey })));
      return created;
    });
    await audit(c, { entity: "user", entityId: user.id, action: "create", after: { ...auditedUser(user), roles, handover: "shown once to the admin", mustChangePassword: 1 } });
    return c.json({ user: { ...userOut(user), roles }, password }, 201);
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "That email or username is already in use" }, 409);
    throw error;
  }
});

// Nobody changes their own roles, overrides or on/off, and no change may leave nobody able to manage roles.
users.patch("/users/:id", need("users", "roles"), async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const set: Partial<Omit<AccessFields, "roles">> & { name?: string; email?: string | null } = {};
  let roles: string[] | undefined;

  if (body.roles !== undefined) {
    const parsed = await parseRoles(db, body.roles);
    if (!parsed) return c.json({ error: UNKNOWN_ROLE }, 400);
    roles = parsed;
  }
  for (const permissionField of ["permAllow", "permDeny"] as const) {
    if (body[permissionField] === undefined) continue;
    const joined = joinPerms(body[permissionField]);
    if (joined === null) return c.json({ error: "Unknown permission" }, 400);
    set[permissionField] = joined;
  }
  if (body.active !== undefined) set.active = body.active ? 1 : 0;
  if (typeof body.name === "string" && body.name.trim()) set.name = body.name.trim().slice(0, 60);
  // Only an admin sets an email: it names the person in Meetings and is a sign-in name.
  if (body.email !== undefined) {
    const email = (typeof body.email === "string" ? body.email.trim().toLowerCase() : "") || null;
    if (email && !EMAIL_RE.test(email)) return c.json({ error: "Enter a valid email address or leave it empty" }, 400);
    set.email = email;
  }
  const hasUserFields = Object.keys(set).length > 0;
  if (!hasUserFields && !roles) return c.json({ error: "Nothing to change" }, 400);

  const touchesAccess = roles !== undefined || set.permAllow !== undefined || set.permDeny !== undefined;
  if (touchesAccess && !me.perms.includes("roles")) return c.json({ error: "You do not have permission for this" }, 403);
  if ((set.active !== undefined || set.name !== undefined || set.email !== undefined) && !me.perms.includes("users")) {
    return c.json({ error: "You do not have permission for this" }, 403);
  }
  if (id === me.id && (touchesAccess || set.active !== undefined)) {
    return c.json({ error: "You cannot change your own roles, permissions or switch yourself off" }, 400);
  }
  // An email is a sign-in name and where a new password goes, so it is guarded like the account itself.
  if ((set.active === 0 || set.email !== undefined) && (await outranksCaller(db, id, me.perms))) return c.json({ error: OUTRANKED }, 403);
  const change = roles ? { id, ...set, roles } : { id, ...set };
  if ((touchesAccess || set.active !== undefined) && (await lockout(db, { user: change }))) {
    return c.json({ error: LOCKOUT }, 400);
  }

  const [before] = await db.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).where(eq(usersTable.id, id));
  if (set.email === null && before && !before.username) return c.json({ error: "This user has no username, so their email cannot be removed" }, 400);
  const saveUser = () => db.transaction(async (tx) => {
    const [updated] = hasUserFields
      ? await tx.update(usersTable).set(set).where(eq(usersTable.id, id)).returning({ ...USER_COLS, roles: rolesOf(usersTable.id) })
      : await tx.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).where(eq(usersTable.id, id));
    if (!updated || !roles) return updated;
    await tx.delete(userRolesTable).where(eq(userRolesTable.userId, id));
    await tx.insert(userRolesTable).values(roles.map((roleKey) => ({ userId: id, roleKey })));
    return { ...updated, roles };
  });
  let user: Awaited<ReturnType<typeof saveUser>>;
  try {
    user = await saveUser();
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "That email is already used by another account" }, 409);
    throw error;
  }
  if (!user) return c.json({ error: "User not found" }, 404);
  if (before) {
    const action = touchesAccess ? "permission_change" : set.active !== undefined ? (set.active ? "switch_on" : "switch_off") : "update";
    await audit(c, { entity: "user", entityId: id, action, before: auditedUser(before), after: auditedUser(user) });
    if (before.email && before.email !== user.email && id !== me.id) await tellOldAddress(c.env, before.email, before.name);
  }
  return c.json({ user: userOut(user) });
});

// Whoever loses their address on an account hears of it at that address, so a quiet change does not stay quiet.
async function tellOldAddress(env: Env, oldEmail: string, name: string): Promise<void> {
  const text = `The email address on your Houzs IT Hub account (${name}) was changed or removed by an admin, so this address no longer signs in or receives its passwords.\n\nIf you did not expect this, tell the IT team.`;
  const mail = { to: oldEmail, subject: "Your Houzs IT Hub email was changed", text, html: `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>` };
  const mailResult = await sendMail(env, mail).catch((error: unknown) => ({ sent: false as const, reason: error instanceof Error ? error.message : String(error) }));
  if (!mailResult.sent) console.warn("[users] the notice to the old address was not sent:", mailResult.reason);
}

// True only when the mail service took it. Then whoever pressed Reset never sees the password.
async function mailNewPassword(env: Env, user: { email: string | null; username: string | null }, password: string): Promise<boolean> {
  if (!user.email) return false;
  const text = `Your Houzs IT Hub password was reset.\n\nSign in as: ${user.username ?? user.email}\nTemporary password: ${password}\n\nThe hub asks you to choose your own password straight after. If you did not ask for this, tell the IT team.`;
  try {
    const mailResult = await sendMail(env, { to: user.email, subject: "Your Houzs IT Hub password was reset", text, html: `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>` });
    return mailResult.sent;
  } catch {
    return false;
  }
}

// The new password is handed out once; the user's existing sessions end (session_version goes up).
users.post("/users/:id/reset-password", need("users"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  if (await outranksCaller(db, id, c.get("user").perms)) return c.json({ error: OUTRANKED }, 403);
  const password = randomPassword();
  const [user] = await db
    .update(usersTable)
    .set({ passwordHash: await hashPassword(password), mustChangePassword: 1, failedLogins: 0, lockedUntil: null, sessionVersion: sql`${usersTable.sessionVersion} + 1` })
    .where(eq(usersTable.id, id))
    .returning({ id: usersTable.id, email: usersTable.email, username: usersTable.username });
  if (!user) return c.json({ error: "User not found" }, 404);
  const isEmailed = await mailNewPassword(c.env, user, password);
  await audit(c, { entity: "user", entityId: id, action: "password_reset", after: { handover: isEmailed ? `emailed to ${user.email}` : "shown once to the admin", mustChangePassword: 1, failedLogins: 0, lockedUntil: null, sessions: "signed out" } });
  return c.json(isEmailed ? { emailedTo: user.email } : { password });
});

// Ticket history keeps author_name; only account links are cleared, so their tickets become unassigned.
users.delete("/users/:id", need("users"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  if (id === c.get("user").id) return c.json({ error: "You cannot delete your own account" }, 400);
  if (await outranksCaller(db, id, c.get("user").perms)) return c.json({ error: OUTRANKED }, 403);
  if (await lockout(db, { user: { id, active: 0 } })) return c.json({ error: LOCKOUT }, 400);

  const [before] = await db.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).where(eq(usersTable.id, id));
  const deleted = await db.transaction(async (tx) => {
    await tx.update(schema.tickets).set({ assigneeId: null }).where(eq(schema.tickets.assigneeId, id));
    await tx.update(schema.ticketEvents).set({ userId: null }).where(eq(schema.ticketEvents.userId, id));
    return tx.delete(usersTable).where(eq(usersTable.id, id)).returning({ id: usersTable.id });
  });
  if (deleted.length === 0) return c.json({ error: "User not found" }, 404);
  await audit(c, { entity: "user", entityId: id, action: "delete", before: before ? auditedUser(before) : { id } });
  return c.json({ ok: true });
});

export default users;
