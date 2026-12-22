import { asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { PERMISSIONS, joinPerms, parsePerms } from "../../../services/perms";
import { need } from "../../../middleware/dev-auth";
import type { DevApp } from "../../../types";
import { audit } from "../../../services/audit";
import { BUILT_IN, LOCKOUT, isUniqueViolation, lockout, rolesTable, userRolesTable } from "./admin-shared";

const roles = new Hono<DevApp>();

// Readable with "users" too: the Users page lists role names.
// ponytail: whole table on purpose; roles is bounded by the few roles an IT team defines. Paginate if that stops being true.
roles.get("/roles", need("users", "roles"), async (c) => {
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

roles.post("/roles", need("roles"), async (c) => {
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
  await audit(c, { entity: "role", entityId: key, action: "create", after: { key, name, permissions: parsePerms(permissions) } });
  return c.json({ key }, 201);
});

roles.patch("/roles/:key", need("roles"), async (c) => {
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

  const [before] = await db.select().from(rolesTable).where(eq(rolesTable.key, key));
  try {
    const [row] = await db.update(rolesTable).set(set).where(eq(rolesTable.key, key)).returning();
    if (!row) return c.json({ error: "Role not found" }, 404);
    if (before) {
      await audit(c, {
        entity: "role",
        entityId: key,
        action: set.permissions !== undefined ? "permission_change" : "update",
        before: { name: before.name, permissions: parsePerms(before.permissions) },
        after: { name: row.name, permissions: parsePerms(row.permissions) },
      });
    }
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A role with that name already exists" }, 409);
    throw error;
  }
  return c.json({ ok: true });
});

roles.delete("/roles/:key", need("roles"), async (c) => {
  const db = c.get("db");
  const key = c.req.param("key");
  if (BUILT_IN.has(key)) return c.json({ error: "Admin and Developer are built in and cannot be deleted" }, 400);
  const [{ userCount }] = await db.select({ userCount: count() }).from(userRolesTable).where(eq(userRolesTable.roleKey, key));
  if (userCount) return c.json({ error: `Move its ${userCount} user(s) to another role first` }, 400);
  const [row] = await db.delete(rolesTable).where(eq(rolesTable.key, key)).returning();
  if (!row) return c.json({ error: "Role not found" }, 404);
  await audit(c, { entity: "role", entityId: key, action: "delete", before: { key, name: row.name, permissions: parsePerms(row.permissions) } });
  return c.json({ ok: true });
});

export default roles;
