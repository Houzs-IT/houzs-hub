import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../../db/client";
import { EMAIL_RE, USERNAME_RE, hashPassword, randomPassword } from "../../../services/crypto";
import { need } from "../../../middleware/dev-auth";
import { NEXT_SESSION_VERSION, TEMPORARY_PASSWORD_DAYS, endAiConnections, temporaryPasswordExpiry } from "../../../services/account-sessions";
import { forgetVerified } from "../../../services/mcp/inner";
import { joinPerms } from "../../../services/perms";
import { sendMail } from "../../../services/mailer";
import { escapeHtml } from "../../../services/mcp/html";
import { hubOrigin } from "../../../services/hub-origin";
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
import { findGroupReportSystems } from "./group-report-holders";
import { findTwoStepUsers, removeTwoStep } from "../../../services/two-step";
import { findUsersWith } from "../../../services/users-with-perm";
import { isMaintenanceOwner, OWNER_PROTECTED } from "../../../services/maintenance/owners";

const users = new Hono<DevApp>();

const auditedUser = <T extends { permAllow: string; permDeny: string; lastSeenAt?: string | null; lockedUntil?: string | null }>(user: T) => {
  const { lastSeenAt, ...kept } = userOut(user);
  return kept;
};

// Inactive users too, unlike /users which feeds the assignee picker.
// ponytail: whole table on purpose; users is bounded by IT staff headcount. Paginate if that stops being true.
users.get("/users", need("users", "roles"), async (c) => {
  const db = c.get("db");
  const rows = await db.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).orderBy(asc(usersTable.name));
  const held = await findGroupReportSystems(db);
  const resetters = await findUsersWith(db, "users");
  const withTwoStep = await findTwoStepUsers(db);
  return c.json({
    users: rows.map((row) => ({ ...userOut(row), groupReportSystems: held.get(row.id) ?? [], hasTwoStep: withTwoStep.has(row.id) })),
    // Nobody else could let this person back in if they forgot their own password.
    isOnlyPasswordResetter: resetters.length === 1 && resetters[0] === c.get("user").id,
  });
});

class MailNotSent extends Error {}

// The person is mailed how to sign in; whoever adds them sees the password only when it could never be emailed, like a
// reset. It is returned once and never stored in plain text.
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
  const mailTo = c.env.RESEND_API_KEY ? email : null;
  try {
    const passwordHash = await hashPassword(password);
    const user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(usersTable)
        .values({ email, username, name, passwordHash, mustChangePassword: 1, temporaryPasswordExpiresAt: temporaryPasswordExpiry() })
        .returning(USER_COLS);
      if (!created) throw new Error("Creating the user returned no row");
      await tx.insert(userRolesTable).values(roles.map((roleKey) => ({ userId: created.id, roleKey })));
      // Inside the transaction: an account whose sign-in details never left is not made.
      if (mailTo && !(await mailNewPassword(c.env, `${hubOrigin(c)}/login`, mailTo, username, password, "new"))) throw new MailNotSent();
      return created;
    });
    await audit(c, { entity: "user", entityId: user.id, action: "create", after: { ...auditedUser(user), roles, handover: mailTo ? `emailed to ${mailTo}` : "shown once to the admin", mustChangePassword: 1 } });
    return c.json({ user: { ...userOut(user), roles }, ...(mailTo ? { emailedTo: mailTo } : { password }) }, 201);
  } catch (error) {
    if (error instanceof MailNotSent) {
      return c.json({ error: `The sign-in details could not be emailed to ${mailTo}, so the account was not made. Try again in a minute, or leave the email empty and give them the password yourself.` }, 502);
    }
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
  if (id !== me.id && (set.active !== undefined || set.email !== undefined) && isMaintenanceOwner(c.env, id)) return c.json({ error: OWNER_PROTECTED }, 403);
  if ((set.active !== undefined || set.email !== undefined) && (await outranksCaller(db, id, me.perms))) return c.json({ error: OUTRANKED }, 403);
  const change = roles ? { id, ...set, roles } : { id, ...set };
  if ((touchesAccess || set.active !== undefined) && (await lockout(db, { user: change }))) {
    return c.json({ error: LOCKOUT }, 400);
  }

  const [before] = await db.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).where(eq(usersTable.id, id));
  if (set.email === null && before && !before.username) return c.json({ error: "This user has no username, so their email cannot be removed" }, 400);
  // Off or on again, the person signs in afresh: nothing from before the switch comes back with the account.
  const isSwitched = before !== undefined && set.active !== undefined && set.active !== before.active;
  let aiAppsDisconnected = 0;
  const saveUser = () => db.transaction(async (tx) => {
    const [updated] = hasUserFields
      ? await tx.update(usersTable).set(isSwitched ? { ...set, sessionVersion: NEXT_SESSION_VERSION } : set).where(eq(usersTable.id, id)).returning({ ...USER_COLS, roles: rolesOf(usersTable.id) })
      : await tx.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).where(eq(usersTable.id, id));
    if (isSwitched) aiAppsDisconnected = await endAiConnections(tx, id);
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
  if (isSwitched) forgetVerified();
  if (before) {
    const action = touchesAccess ? "permission_change" : set.active !== undefined ? (set.active ? "switch_on" : "switch_off") : "update";
    const lostAddress = before.email !== user.email ? before.email : null;
    const notice = lostAddress ? { oldAddressNotice: (await tellOldAddress(c.env, lostAddress, before.name)) ? "sent" : "not sent" } : {};
    await audit(c, { entity: "user", entityId: id, action, before: auditedUser(before), after: { ...auditedUser(user), ...notice, ...(isSwitched ? { sessions: "signed out", aiAppsDisconnected } : {}) } });
  }
  return c.json({ user: userOut(user) });
});

async function isMailSent(env: Env, mail: Parameters<typeof sendMail>[1]): Promise<boolean> {
  const mailResult = await sendMail(env, mail).catch((error: unknown) => ({ sent: false as const, reason: error instanceof Error ? error.message : String(error) }));
  if (!mailResult.sent) console.warn("[users] mail not sent:", mailResult.reason);
  return mailResult.sent;
}

// Whoever loses their address on an account hears of it at that address, so a quiet change does not stay quiet.
function tellOldAddress(env: Env, oldEmail: string, name: string): Promise<boolean> {
  const text = `The email address on your Houzs IT Hub account (${name}) was changed or removed, so this address no longer signs in or receives its passwords.\n\nIf you did not expect this, tell the IT team.`;
  return isMailSent(env, { to: oldEmail, subject: "Your Houzs IT Hub email was changed", text, html: `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>` });
}

const PASSWORD_MAILS = {
  reset: { subject: "Your Houzs IT Hub password was reset", opening: "Your Houzs IT Hub password was reset." },
  new: { subject: "Your Houzs IT Hub account", opening: "An account was made for you on the Houzs IT Hub." },
};

function mailNewPassword(env: Env, signInUrl: string, email: string, signInName: string, password: string, reason: keyof typeof PASSWORD_MAILS): Promise<boolean> {
  const { subject, opening } = PASSWORD_MAILS[reason];
  const text = `${opening}\n\nSign in at: ${signInUrl}\nSign in as: ${signInName}\nTemporary password: ${password}\n\nIt works for ${TEMPORARY_PASSWORD_DAYS} days, and the hub asks you to choose your own password straight after signing in. If you did not ask for this, tell the IT team.`;
  const link = escapeHtml(signInUrl);
  const html = `<p>${escapeHtml(text).replace(/\n/g, "<br>").replace(link, `<a href="${link}">${link}</a>`)}</p>`;
  return isMailSent(env, { to: email, subject, text, html });
}

// The user's browsers are signed out (session_version goes up) and their AI apps disconnected. Whoever pressed Reset sees the password only when it could
// never be emailed: no address, or no mail service. A mail that fails changes nothing, or a hiccup would hand them the password.
users.post("/users/:id/reset-password", need("users"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  if (id === c.get("user").id) return c.json({ error: "You cannot reset your own password here. Change it on My account." }, 400);
  if (isMaintenanceOwner(c.env, id)) return c.json({ error: OWNER_PROTECTED }, 403);
  if (await outranksCaller(db, id, c.get("user").perms)) return c.json({ error: OUTRANKED }, 403);
  const [user] = await db.select({ email: usersTable.email, username: usersTable.username }).from(usersTable).where(eq(usersTable.id, id));
  if (!user) return c.json({ error: "User not found" }, 404);
  const password = randomPassword();
  const passwordHash = await hashPassword(password);
  const mailTo = c.env.RESEND_API_KEY ? user.email : null;
  if (mailTo && !(await mailNewPassword(c.env, `${hubOrigin(c)}/login`, mailTo, user.username ?? mailTo, password, "reset"))) {
    return c.json({ error: `The new password could not be emailed to ${mailTo}, so nothing was changed. Try again in a minute, or correct their email first.` }, 502);
  }
  const aiAppsDisconnected = await db.transaction(async (tx) => {
    await tx
      .update(usersTable)
      .set({ passwordHash, mustChangePassword: 1, temporaryPasswordExpiresAt: temporaryPasswordExpiry(), failedLogins: 0, lockedUntil: null, sessionVersion: NEXT_SESSION_VERSION })
      .where(eq(usersTable.id, id));
    return endAiConnections(tx, id);
  });
  forgetVerified();
  await audit(c, { entity: "user", entityId: id, action: "password_reset", after: { handover: mailTo ? `emailed to ${mailTo}` : "shown once to the admin", mustChangePassword: 1, failedLogins: 0, lockedUntil: null, sessions: "signed out", aiAppsDisconnected } });
  return c.json(mailTo ? { emailedTo: mailTo } : { password });
});

// For somebody who lost the phone with their authenticator app: their password is enough again.
users.post("/users/:id/two-step-off", need("users"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  if (id === c.get("user").id) return c.json({ error: "Turn your own 2-step sign-in off on My account." }, 400);
  if (isMaintenanceOwner(c.env, id)) return c.json({ error: OWNER_PROTECTED }, 403);
  if (await outranksCaller(db, id, c.get("user").perms)) return c.json({ error: OUTRANKED }, 403);
  if (!(await removeTwoStep(db, id))) return c.json({ error: "2-step sign-in is not on for this user" }, 404);
  await audit(c, { entity: "user", entityId: id, action: "two_step_off", note: "Turned off by an admin" });
  return c.json({ ok: true });
});

// Ticket history keeps author_name; only account links are cleared, so their tickets become unassigned.
users.delete("/users/:id", need("users"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  if (id === c.get("user").id) return c.json({ error: "You cannot delete your own account" }, 400);
  if (isMaintenanceOwner(c.env, id)) return c.json({ error: OWNER_PROTECTED }, 403);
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
