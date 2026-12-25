import { inArray, sql } from "drizzle-orm";
import { schema, type DB } from "../../../db/client";
import { locksOut, parsePerms, type Account } from "../../../services/perms";
import { loadUser } from "../../../middleware/dev-auth";

export const usersTable = schema.users;
export const rolesTable = schema.roles;
export const userRolesTable = schema.userRoles;
export const USER_COLS = {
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
export type AccessFields = Omit<Account, "id">;
// JSON, not text[]: with fetch_types off the driver returns arrays as unparsed strings.
export const rolesOf = (userId: typeof usersTable.id) =>
  sql<string[]>`coalesce((SELECT json_agg(${userRolesTable.roleKey} ORDER BY ${userRolesTable.roleKey}) FROM ${userRolesTable} WHERE ${userRolesTable.userId} = ${userId}), '[]'::json)`;
export const userOut = <T extends { permAllow: string; permDeny: string }>(user: T) => ({
  ...user,
  permAllow: parsePerms(user.permAllow),
  permDeny: parsePerms(user.permDeny),
});

// Built in: admin (set-password.mjs --admin) and developer (new-account default); renamable, not deletable.
export const BUILT_IN = new Set(["admin", "developer"]);

export const isUniqueViolation = (error: unknown) => {
  const err = error as { code?: string; cause?: { code?: string } };
  return (err.cause?.code ?? err.code) === "23505";
};

// ponytail: read-then-write without a lock, and it loads every user and role to
// check permissions in JS. Fine for a handful of admins and staff headcount.
export async function lockout(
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
export const LOCKOUT = "Someone active must still be able to manage roles";

export async function parseRoles(db: DB, value: unknown): Promise<string[] | null> {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (!value.every((key): key is string => typeof key === "string")) return null;
  const keys = [...new Set(value)].sort();
  const found = await db.select({ key: rolesTable.key }).from(rolesTable).where(inArray(rolesTable.key, keys));
  return found.length === keys.length ? keys : null;
}
export const UNKNOWN_ROLE = "Pick at least one role, and only roles that exist";

// A "Manage users" admin must not take over or switch off someone who can do more than they can.
export const OUTRANKED = "This user has permissions you do not have. Ask someone who has all of them.";
// "Get notifications" is a choice, not a power. The Admin role does not carry it, so counting it kept every admin
// from resetting or switching off a Developer.
export const hasPermsBeyond = (targetPerms: readonly string[], callerPerms: readonly string[]): boolean =>
  targetPerms.some((permission) => permission !== "notifications" && !callerPerms.includes(permission));
export async function outranksCaller(db: DB, targetId: number, callerPerms: readonly string[]): Promise<boolean> {
  const target = await loadUser(db, targetId);
  return target !== null && hasPermsBeyond(target.perms, callerPerms);
}
