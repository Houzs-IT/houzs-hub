import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../db/client";
import { ACCOUNT_STATUSES, type AccountStatus } from "../../db/schema";
import { need } from "../../middleware/dev-auth";
import { nowIso } from "../../services/tickets";
import type { DevApp } from "../../types";

const accounts = new Hono<DevApp>();
const accountsTable = schema.accounts;

const TEXT_FIELDS = ["companies", "vendor", "mainOwner", "control", "itAccess", "billsTo", "registerIds", "nextStep"] as const;
const MAX_TEXT = 1000;

type Fields = Partial<Record<(typeof TEXT_FIELDS)[number] | "name", string>> & { status?: AccountStatus };

function readFields(body: Record<string, unknown>, isNew: boolean): Fields | string {
  const parsedFields: Fields = {};
  if (isNew || "name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return "Give the account a name";
    if (name.length > 200) return "Name: 200 characters at most";
    parsedFields.name = name;
  }
  for (const field of TEXT_FIELDS) {
    if (!(field in body)) continue;
    if (typeof body[field] !== "string") return `${field} must be text`;
    const trimmedValue = (body[field] as string).trim();
    if (trimmedValue.length > MAX_TEXT) return `${field}: ${MAX_TEXT} characters at most`;
    parsedFields[field] = trimmedValue;
  }
  if ("status" in body) {
    if (!ACCOUNT_STATUSES.includes(body.status as AccountStatus)) return "Unknown status";
    parsedFields.status = body.status as AccountStatus;
  }
  return parsedFields;
}

// ponytail: whole table on purpose; bounded by the few dozen outside services the companies use. Paginate if that stops being true.
accounts.get("/", need("accounts_view", "accounts_edit"), async (c) => {
  const rows = await c.get("db").select().from(accountsTable).orderBy(asc(accountsTable.id));
  return c.json({ accounts: rows });
});

accounts.post("/", need("accounts_edit"), async (c) => {
  const fields = readFields((await c.req.json().catch(() => ({}))) as Record<string, unknown>, true);
  if (typeof fields === "string") return c.json({ error: fields }, 400);
  const now = nowIso();
  const [row] = await c.get("db")
    .insert(accountsTable)
    .values({ ...fields, name: fields.name!, createdAt: now, updatedAt: now, updatedBy: c.get("user").name })
    .returning();
  return c.json({ account: row }, 201);
});

accounts.patch("/:id", need("accounts_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Account not found" }, 404);
  const fields = readFields((await c.req.json().catch(() => ({}))) as Record<string, unknown>, false);
  if (typeof fields === "string") return c.json({ error: fields }, 400);
  const [row] = await c.get("db")
    .update(accountsTable)
    .set({ ...fields, updatedAt: nowIso(), updatedBy: c.get("user").name })
    .where(eq(accountsTable.id, id))
    .returning();
  if (!row) return c.json({ error: "Account not found" }, 404);
  return c.json({ account: row });
});

accounts.delete("/:id", need("accounts_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Account not found" }, 404);
  const deleted = await c.get("db").delete(accountsTable).where(eq(accountsTable.id, id)).returning({ id: accountsTable.id });
  if (deleted.length === 0) return c.json({ error: "Account not found" }, 404);
  return c.json({ ok: true });
});

export default accounts;
