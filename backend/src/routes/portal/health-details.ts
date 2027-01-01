import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../db/client";
import { need } from "../../middleware/dev-auth";
import { audit } from "../../services/audit";
import { askToClose, canItClose, checkCloseRequest, readRecentRequests } from "../../services/health/close-requests";
import type { DevApp } from "../../types";

const healthDetails = new Hono<DevApp>();
const detailsTable = schema.healthDetails;

healthDetails.get("/", need("health_view", "health_edit"), async (c) => {
  const system = c.req.query("system") ?? "";
  const db = c.get("db");
  const [[row], requests] = await Promise.all([db.select().from(detailsTable).where(eq(detailsTable.systemCode, system)), readRecentRequests(db, system)]);
  if (!row) return c.json({ receivedAt: null, sections: {}, requests });
  const { transfers } = row.details.sections;
  const sections = transfers ? { ...row.details.sections, transfers: { ...transfers, rows: transfers.rows.map((transfer) => ({ ...transfer, can_close: transfer.can_close === true && canItClose(system, String(transfer.key)) })) } } : row.details.sections;
  return c.json({ receivedAt: row.receivedAt, sections, requests });
});

healthDetails.post("/close-transfer", need("health_edit"), async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  const [system, transfer, through] = [body?.system, body?.transfer, body?.through].map((value) => (typeof value === "string" ? value : ""));
  const db = c.get("db");
  const [row] = await db.select().from(detailsTable).where(eq(detailsTable.systemCode, system));
  const checked = checkCloseRequest(system, transfer, through, row?.details ?? null);
  if ("error" in checked) return c.json({ error: checked.error }, checked.status);
  const user = c.get("user");
  const request = await askToClose(db, { systemCode: system, transfer, label: checked.label, through: new Date(through).toISOString(), askedBy: user.id, askedName: user.name });
  if (!request) return c.json({ error: "Somebody already asked this. Wait for the system to confirm." }, 409);
  await audit(c, { entity: "health_transfer", entityId: `${system}:${transfer}`, action: "mark as dealt with", after: { request: request.id, open: checked.open, through: request.through } });
  return c.json({ request }, 201);
});

export default healthDetails;
