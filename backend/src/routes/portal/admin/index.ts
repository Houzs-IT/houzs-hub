import { asc } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../../db/client";
import { need } from "../../../middleware/dev-auth";
import type { DevApp } from "../../../types";
import { IT_SYSTEM } from "../meetings";
import rolesRoute from "./roles";
import usersRoute from "./users";

export { isUniqueViolation } from "./admin-shared";

// No blanket check: every route carries its own need(...).
const admin = new Hono<DevApp>();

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
  return c.json({
    systems: rows.map(({ apiKeyHash, ...systemRow }) => ({ ...systemRow, hasKey: !!apiKeyHash, isHub: systemRow.code === IT_SYSTEM })),
  });
});

admin.route("/", usersRoute);
admin.route("/", rolesRoute);

export default admin;
