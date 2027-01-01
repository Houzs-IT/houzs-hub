import { asc, desc, eq, gte } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../db/client";
import { need } from "../../middleware/dev-auth";
import { runHealthChecks } from "../../services/health";
import { checkDatabases } from "../../services/health/database-check";
import { readDaysWithEvents } from "../../services/health/day-events";
import { rateDatabase } from "../../services/health/database-state";
import { readMaintenanceCodes } from "../../services/maintenance/health-codes";
import { readLatestReports } from "../../services/health/latest-reports";
import { readNeedsOptimizing } from "../../services/health/optimize";
import { listSystemSignals } from "../../services/health/signals";
import { readStaffSignalsOrNone } from "../../services/health/staff-waits";
import { mytNow, plusDays } from "../../services/mcp/proactive";
import { nowIso } from "../../services/tickets";
import type { DevApp } from "../../types";
import { audit } from "../../services/audit";
import { listHealthCodes } from "../../services/maintenance/systems";

const health = new Hono<DevApp>();
const targetsTable = schema.healthTargets;
const checksTable = schema.healthChecks;

const HTTPS = /^https:\/\/[^\s]+$/;

function readTarget(body: Record<string, unknown>, isNew: boolean): Record<string, unknown> | string {
  const out: Record<string, unknown> = {};
  if (isNew || "name" in body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 80) return "Give the system a name (80 characters at most)";
    out.name = name;
  }
  if (isNew || "checkUrl" in body) {
    const checkUrl = typeof body.checkUrl === "string" ? body.checkUrl.trim() : "";
    if (!HTTPS.test(checkUrl) || checkUrl.length > 500) return "Check address must start with https://";
    out.checkUrl = checkUrl;
  }
  if ("dbCheckUrl" in body) {
    const dbCheckUrl = typeof body.dbCheckUrl === "string" ? body.dbCheckUrl.trim() : "";
    if (dbCheckUrl && (!HTTPS.test(dbCheckUrl) || dbCheckUrl.length > 500)) return "Database check address must start with https://, or be empty";
    out.dbCheckUrl = dbCheckUrl || null;
  }
  if ("pageUrl" in body) {
    const pageUrl = typeof body.pageUrl === "string" ? body.pageUrl.trim() : "";
    if (pageUrl && (!HTTPS.test(pageUrl) || pageUrl.length > 500)) return "Health page address must start with https://, or be empty";
    out.pageUrl = pageUrl;
  }
  if ("systemCode" in body) out.systemCode = typeof body.systemCode === "string" && body.systemCode ? body.systemCode : null;
  if ("sort" in body) {
    const sortOrder = Number(body.sort);
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 999) return "Order must be a whole number";
    out.sort = sortOrder;
  }
  if ("active" in body) out.active = body.active ? 1 : 0;
  return out;
}

// ponytail: whole tables on purpose; a handful of systems. Paginate if that stops being true.
health.get("/", need("health_view", "health_edit"), async (c) => {
  const db = c.get("db");
  const since = new Date(Date.now() - 86400_000).toISOString();
  const reportsTable = schema.healthReports;
  const [targets, checks, systems, latest, history, staff] = await Promise.all([
    db.select().from(targetsTable).orderBy(asc(targetsTable.sort), asc(targetsTable.id)),
    db
      .select({ targetId: checksTable.targetId, checkedAt: checksTable.checkedAt, ok: checksTable.ok, status: checksTable.status, ms: checksTable.ms, version: checksTable.version, error: checksTable.error, dbAsked: checksTable.dbAsked, dbFailed: checksTable.dbFailed, dbMs: checksTable.dbMs, dbError: checksTable.dbError })
      .from(checksTable)
      .where(gte(checksTable.checkedAt, since))
      .orderBy(desc(checksTable.checkedAt)),
    db.select({ code: schema.systems.code, name: schema.systems.name }).from(schema.systems).orderBy(asc(schema.systems.name)),
    readLatestReports(db),
    db.select({ systemCode: reportsTable.systemCode, receivedAt: reportsTable.receivedAt, ok: reportsTable.ok }).from(reportsTable).where(gte(reportsTable.receivedAt, since)).orderBy(desc(reportsTable.receivedAt)),
    readStaffSignalsOrNone(db),
  ]);
  const databases = targets.filter((target) => target.active).map((target) => rateDatabase(target.id, checks, Date.now()));
  const { closed } = await readMaintenanceCodes(c.env, Date.now());
  return c.json({ underMaintenance: [...closed].flatMap(listHealthCodes), targets, checks, databases, systems, reports: { latest, history }, signals: listSystemSignals(targets, latest, systems, checks, staff) });
});

const DAYS_SHOWN = 30;

health.get("/days", need("health_view", "health_edit"), async (c) => {
  const today = mytNow().day;
  const from = plusDays(today, -DAYS_SHOWN);
  const to = plusDays(today, -1);
  return c.json({ from, to, rows: await readDaysWithEvents(c.get("db"), from, to) });
});

health.get("/optimize", need("health_view", "health_edit"), async (c) => c.json({ entries: await readNeedsOptimizing(c.get("db")) }));

// Somebody is waiting for this one: databases it does not reach are left to the five-minute run.
const CHECK_NOW_BUDGET_MS = 25_000;

health.post("/check-now", need("health_edit"), async (c) => {
  const checkedRows = await runHealthChecks(c.get("db"), c.env.HUB_ORIGIN);
  await checkDatabases(c.env, c.get("db"), checkedRows, { budgetMs: CHECK_NOW_BUDGET_MS }).catch((error) => console.error("[health-database]", error));
  return c.json({ ok: true });
});

const stamp = (name: string) => ({ updatedAt: nowIso(), updatedBy: name });

health.post("/targets", need("health_edit"), async (c) => {
  const parsedTarget = readTarget((await c.req.json().catch(() => ({}))) as Record<string, unknown>, true);
  if (typeof parsedTarget === "string") return c.json({ error: parsedTarget }, 400);
  const [row] = await c.get("db")
    .insert(targetsTable)
    .values({ ...(parsedTarget as object), name: parsedTarget.name as string, checkUrl: parsedTarget.checkUrl as string, createdAt: nowIso(), ...stamp(c.get("user").name) })
    .returning();
  await audit(c, { entity: "health_target", entityId: row.id, action: "create", after: row });
  return c.json({ target: row }, 201);
});

health.patch("/targets/:id", need("health_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "System not found" }, 404);
  const parsedTarget = readTarget((await c.req.json().catch(() => ({}))) as Record<string, unknown>, false);
  if (typeof parsedTarget === "string") return c.json({ error: parsedTarget }, 400);
  const [before] = await c.get("db").select().from(targetsTable).where(eq(targetsTable.id, id));
  const [row] = await c.get("db").update(targetsTable).set({ ...parsedTarget, ...stamp(c.get("user").name) }).where(eq(targetsTable.id, id)).returning();
  if (!row) return c.json({ error: "System not found" }, 404);
  await audit(c, { entity: "health_target", entityId: id, action: "update", before, after: row });
  return c.json({ target: row });
});

// Its results go with it (ON DELETE CASCADE); they exist only to describe this target.
health.delete("/targets/:id", need("health_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "System not found" }, 404);
  const deleted = await c.get("db").delete(targetsTable).where(eq(targetsTable.id, id)).returning();
  if (deleted.length === 0) return c.json({ error: "System not found" }, 404);
  await audit(c, { entity: "health_target", entityId: id, action: "delete", before: deleted[0] });
  return c.json({ ok: true });
});

export default health;
