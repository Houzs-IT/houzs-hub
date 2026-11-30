import { asc, count, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { schema, type DB } from "../../db/client";
import { EMAIL_RE, USERNAME_RE, hashPassword, randomPassword } from "../../services/crypto";
import { need } from "../../middleware/dev-auth";
import { PERMISSIONS, joinPerms, locksOut, parsePerms, type Account } from "../../services/perms";
import type { DevApp } from "../../types";

// No blanket check: every route carries its own need(...).
const admin = new Hono<DevApp>();

const usersTable = schema.users;
const rolesTable = schema.roles;
const userRolesTable = schema.userRoles;
const USER_COLS = {
  id: usersTable.id,
  email: usersTable.email,
  username: usersTable.username,
  name: usersTable.name,
  permAllow: usersTable.permAllow,
  permDeny: usersTable.permDeny,
  active: usersTable.active,
  lockedUntil: usersTable.lockedUntil,
  lastSeenAt: usersTable.lastSeenAt,
  createdAt: usersTable.createdAt,
};
type AccessFields = Omit<Account, "id">;
// JSON, not text[]: with fetch_types off the driver returns arrays as unparsed strings.
const rolesOf = (userId: typeof usersTable.id) =>
  sql<string[]>`coalesce((SELECT json_agg(${userRolesTable.roleKey} ORDER BY ${userRolesTable.roleKey}) FROM ${userRolesTable} WHERE ${userRolesTable.userId} = ${userId}), '[]'::json)`;
const userOut = <T extends { permAllow: string; permDeny: string }>(user: T) => ({
  ...user,
  permAllow: parsePerms(user.permAllow),
  permDeny: parsePerms(user.permDeny),
});

// Built in: admin (set-password.mjs --admin) and developer (new-account default); renamable, not deletable.
const BUILT_IN = new Set(["admin", "developer"]);

export const isUniqueViolation = (error: unknown) => {
  const err = error as { code?: string; cause?: { code?: string } };
  return (err.cause?.code ?? err.code) === "23505";
};

// ponytail: read-then-write without a lock, and it loads every user and role to
// check permissions in JS. Fine for a handful of admins and staff headcount.
async function lockout(
  db: DB,
  change: { user?: Partial<AccessFields> & { id: number }; role?: { key: string; permissions: string } },
) {
  const [users, roles] = await Promise.all([
    db
      .select({ id: usersTable.id, active: usersTable.active, roles: rolesOf(usersTable.id), permAllow: usersTable.permAllow, permDeny: usersTable.permDeny })
      .from(usersTable),
    db.select({ key: rolesTable.key, permissions: rolesTable.permissions }).from(rolesTable),
  ]);
  const rolePerms = Object.fromEntries(roles.map((x) => [x.key, x.permissions]));
  if (change.role) rolePerms[change.role.key] = change.role.permissions;
  return locksOut(
    users.map((u) => (u.id === change.user?.id ? { ...u, ...change.user } : u)),
    rolePerms,
  );
}
const LOCKOUT = "Someone active must still be able to manage roles";

async function parseRoles(db: DB, value: unknown): Promise<string[] | null> {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every((key): key is string => typeof key === "string")) return null;
  const keys = [...new Set(value)].sort();
  const found = await db.select({ key: rolesTable.key }).from(rolesTable).where(inArray(rolesTable.key, keys));
  return found.length === keys.length ? keys : null;
}
const UNKNOWN_ROLE = "Pick at least one role, and only roles that exist";

// ponytail: whole table on purpose; systems is bounded by the handful of integrated apps. Paginate if that stops being true.
admin.get("/systems", need("integrations"), async (c) => {
  const systemsTable = schema.systems;
  const rows = await c.get("db")
    .select({
      code: systemsTable.code,
      name: systemsTable.name,
      active: systemsTable.active,
      apiKeyHash: systemsTable.apiKeyHash,
      lastCallAt: systemsTable.lastCallAt,
      lastSendError: systemsTable.lastSendError,
      lastSendErrorAt: systemsTable.lastSendErrorAt,
    })
    .from(systemsTable)
    .orderBy(asc(systemsTable.name));
  return c.json({ systems: rows.map(({ apiKeyHash, ...systemRow }) => ({ ...systemRow, hasKey: !!apiKeyHash })) });
});

// Inactive users too, unlike /users which feeds the assignee picker.
// ponytail: whole table on purpose; users is bounded by IT staff headcount. Paginate if that stops being true.
admin.get("/users", need("users", "roles"), async (c) => {
  const users = await c.get("db").select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).orderBy(asc(usersTable.name));
  return c.json({ users: users.map(userOut) });
});

// The temporary password is returned once in this response and never stored in plain text.
admin.post("/users", need("users"), async (c) => {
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
    return c.json({ user: { ...userOut(user), roles }, password }, 201);
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "That email or username is already in use" }, 409);
    throw error;
  }
});

// Nobody changes their own roles, overrides or on/off, and no change may leave nobody able to manage roles.
admin.patch("/users/:id", need("users", "roles"), async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const set: Partial<Omit<AccessFields, "roles">> & { name?: string } = {};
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
  const hasUserFields = Object.keys(set).length > 0;
  if (!hasUserFields && !roles) return c.json({ error: "Nothing to change" }, 400);

  const touchesAccess = roles !== undefined || set.permAllow !== undefined || set.permDeny !== undefined;
  if (touchesAccess && !me.perms.includes("roles")) return c.json({ error: "You do not have permission for this" }, 403);
  if ((set.active !== undefined || set.name !== undefined) && !me.perms.includes("users")) {
    return c.json({ error: "You do not have permission for this" }, 403);
  }
  if (id === me.id && (touchesAccess || set.active !== undefined)) {
    return c.json({ error: "You cannot change your own roles, permissions or switch yourself off" }, 400);
  }
  const change = roles ? { id, ...set, roles } : { id, ...set };
  if ((touchesAccess || set.active !== undefined) && (await lockout(db, { user: change }))) {
    return c.json({ error: LOCKOUT }, 400);
  }

  const user = await db.transaction(async (tx) => {
    const [updated] = hasUserFields
      ? await tx.update(usersTable).set(set).where(eq(usersTable.id, id)).returning({ ...USER_COLS, roles: rolesOf(usersTable.id) })
      : await tx.select({ ...USER_COLS, roles: rolesOf(usersTable.id) }).from(usersTable).where(eq(usersTable.id, id));
    if (!updated || !roles) return updated;
    await tx.delete(userRolesTable).where(eq(userRolesTable.userId, id));
    await tx.insert(userRolesTable).values(roles.map((roleKey) => ({ userId: id, roleKey })));
    return { ...updated, roles };
  });
  if (!user) return c.json({ error: "User not found" }, 404);
  return c.json({ user: userOut(user) });
});

// ponytail: sessions are stateless cookies, so a reset does not sign the user
// out of browsers they are already in. Switching them off (active = 0) does.
admin.post("/users/:id/reset-password", need("users"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  const password = randomPassword();
  const [user] = await c.get("db")
    .update(usersTable)
    .set({ passwordHash: await hashPassword(password), mustChangePassword: 1, failedLogins: 0, lockedUntil: null })
    .where(eq(usersTable.id, id))
    .returning({ id: usersTable.id });
  if (!user) return c.json({ error: "User not found" }, 404);
  return c.json({ password });
});

// Ticket history keeps author_name; only account links are cleared, so their tickets become unassigned.
admin.delete("/users/:id", need("users"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "User not found" }, 404);
  if (id === c.get("user").id) return c.json({ error: "You cannot delete your own account" }, 400);
  if (await lockout(db, { user: { id, active: 0 } })) return c.json({ error: LOCKOUT }, 400);

  const deleted = await db.transaction(async (tx) => {
    await tx.update(schema.tickets).set({ assigneeId: null }).where(eq(schema.tickets.assigneeId, id));
    await tx.update(schema.ticketEvents).set({ userId: null }).where(eq(schema.ticketEvents.userId, id));
    return tx.delete(usersTable).where(eq(usersTable.id, id)).returning({ id: usersTable.id });
  });
  if (deleted.length === 0) return c.json({ error: "User not found" }, 404);
  return c.json({ ok: true });
});

// Readable with "users" too: the Users page lists role names.
// ponytail: whole table on purpose; roles is bounded by the few roles an IT team defines. Paginate if that stops being true.
admin.get("/roles", need("users", "roles"), async (c) => {
  const db = c.get("db");
  const [roles, counts] = await Promise.all([
    db.select().from(rolesTable).orderBy(asc(rolesTable.name)),
    db.select({ role: userRolesTable.roleKey, userCount: count() }).from(userRolesTable).groupBy(userRolesTable.roleKey),
  ]);
  const userCountByRole = Object.fromEntries(counts.map((x) => [x.role, x.userCount]));
  return c.json({
    permissions: PERMISSIONS,
    roles: roles.map((x) => ({
      key: x.key,
      name: x.name,
      permissions: parsePerms(x.permissions),
      users: userCountByRole[x.key] ?? 0,
      builtIn: BUILT_IN.has(x.key),
    })),
  });
});

const roleName = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 40) : "");

admin.post("/roles", need("roles"), async (c) => {
  const db = c.get("db");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = roleName(body.name);
  if (!name) return c.json({ error: "Give the role a name" }, 400);
  // Most roles work tickets, so a new role starts with IT on.
  const permissions = joinPerms(body.permissions ?? ["it"]);
  if (permissions === null) return c.json({ error: "Unknown permission" }, 400);

  // The key never changes after this, so renaming is free.
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "role";
  const taken = new Set((await db.select({ key: rolesTable.key }).from(rolesTable)).map((x) => x.key));
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}-${i}`;

  try {
    await db.insert(rolesTable).values({ key, name, permissions });
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A role with that name already exists" }, 409);
    throw error;
  }
  return c.json({ key }, 201);
});

admin.patch("/roles/:key", need("roles"), async (c) => {
  const db = c.get("db");
  const key = c.req.param("key");
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const set: { name?: string; permissions?: string } = {};
  if (body.name !== undefined) {
    set.name = roleName(body.name);
    if (!set.name) return c.json({ error: "Give the role a name" }, 400);
  }
  if (body.permissions !== undefined) {
    const joined = joinPerms(body.permissions);
    if (joined === null) return c.json({ error: "Unknown permission" }, 400);
    set.permissions = joined;
  }
  if (Object.keys(set).length === 0) return c.json({ error: "Nothing to change" }, 400);
  if (set.permissions !== undefined && (await lockout(db, { role: { key, permissions: set.permissions } }))) {
    return c.json({ error: LOCKOUT }, 400);
  }

  try {
    const [row] = await db.update(rolesTable).set(set).where(eq(rolesTable.key, key)).returning({ key: rolesTable.key });
    if (!row) return c.json({ error: "Role not found" }, 404);
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A role with that name already exists" }, 409);
    throw error;
  }
  return c.json({ ok: true });
});

admin.delete("/roles/:key", need("roles"), async (c) => {
  const db = c.get("db");
  const key = c.req.param("key");
  if (BUILT_IN.has(key)) return c.json({ error: "Admin and Developer are built in and cannot be deleted" }, 400);
  const [{ userCount }] = await db.select({ userCount: count() }).from(userRolesTable).where(eq(userRolesTable.roleKey, key));
  if (userCount) return c.json({ error: `Move its ${userCount} user(s) to another role first` }, 400);
  const [row] = await db.delete(rolesTable).where(eq(rolesTable.key, key)).returning({ key: rolesTable.key });
  if (!row) return c.json({ error: "Role not found" }, 404);
  return c.json({ ok: true });
});

export default admin;
