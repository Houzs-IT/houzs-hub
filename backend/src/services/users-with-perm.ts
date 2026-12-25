import { eq } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import { effective, type Perm } from "./perms";

// Ids of the active people who hold any of these permissions, through a role or an override.
export async function findUsersWith(db: DB, ...wanted: Perm[]): Promise<number[]> {
  const rows = await db
    .select({ id: schema.users.id, permAllow: schema.users.permAllow, permDeny: schema.users.permDeny, permissions: schema.roles.permissions })
    .from(schema.users)
    .leftJoin(schema.userRoles, eq(schema.userRoles.userId, schema.users.id))
    .leftJoin(schema.roles, eq(schema.roles.key, schema.userRoles.roleKey))
    .where(eq(schema.users.active, 1));
  const people = new Map<number, { permAllow: string; permDeny: string; rolePerms: string[] }>();
  for (const { id, permAllow, permDeny, permissions } of rows) {
    const person = people.get(id) ?? { permAllow, permDeny, rolePerms: [] };
    if (permissions) person.rolePerms.push(permissions);
    people.set(id, person);
  }
  return [...people].filter(([, person]) => effective(person.rolePerms, person.permAllow, person.permDeny).some((perm) => wanted.includes(perm))).map(([id]) => id);
}
