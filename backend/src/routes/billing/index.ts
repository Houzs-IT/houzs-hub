import { and, asc, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { schema } from "../../db/client";
import { BILLING_SYSTEM_CODES, BILLING_SYSTEMS } from "../../db/schema";
import { need } from "../../middleware/dev-auth";
import type { DevApp } from "../../types";
import { audit } from "../../services/audit";
import cardsRoute from "./cards";
import chargesRoute from "./charges";
import { chargeOut, lineOut, type Body } from "./billing-shared";
import invoicesRoute, { refsRoute } from "./invoices";
import { syncAnthropicCosts, UsageSetupError } from "../../services/anthropic-usage";

const billing = new Hono<DevApp>();
const chargesTable = schema.charges;
const cardsTable = schema.cards;
const statementLinesTable = schema.statementLines;
const chargeSplitsTable = schema.chargeSplits;

// ponytail: whole tables on purpose; bounded by the few dozen services and cards the companies pay for. Paginate if that stops being true.
billing.get("/", need("billing_view", "billing_edit"), async (c) => {
  const db = c.get("db");
  // ponytail: statement lines grow by a few dozen a month; whole table is fine for years. Page by month if that stops being true.
  const moduleUsageTable = schema.moduleUsage;
  const [charges, splits, cards, accounts, lines, invoices, invoiceLines, projectRefs, workspaces, usage, modules] = await Promise.all([
    db.select().from(chargesTable).orderBy(asc(chargesTable.registerId), asc(chargesTable.id)),
    db.select().from(chargeSplitsTable),
    db.select().from(cardsTable).orderBy(asc(cardsTable.nickname)),
    db.select({ id: schema.accounts.id, name: schema.accounts.name }).from(schema.accounts).orderBy(asc(schema.accounts.name)),
    db.select().from(statementLinesTable).orderBy(desc(statementLinesTable.txnDate), desc(statementLinesTable.id)),
    // ponytail: invoices grow by a dozen or so a month, like statement lines; whole tables for now.
    db.select().from(schema.invoices).orderBy(desc(schema.invoices.invoiceDate), desc(schema.invoices.id)),
    db.select().from(schema.invoiceLines).orderBy(asc(schema.invoiceLines.id)),
    db.select().from(schema.projectRefs).orderBy(asc(schema.projectRefs.ref)),
    db.select().from(schema.vendorWorkspaces).orderBy(asc(schema.vendorWorkspaces.vendor), asc(schema.vendorWorkspaces.name)),
    db
      .select({
        month: sql<string>`substr(${schema.usageCosts.day}, 1, 7)`,
        vendor: schema.usageCosts.vendor,
        workspaceId: schema.usageCosts.workspaceId,
        usd: sql<string>`sum(${schema.usageCosts.usd})`,
        currency: schema.usageCosts.currency,
      })
      .from(schema.usageCosts)
      .groupBy(sql`1`, schema.usageCosts.vendor, schema.usageCosts.workspaceId, schema.usageCosts.currency),
    db
      .select({
        month: sql<string>`substr(${moduleUsageTable.day}, 1, 7)`,
        vendor: moduleUsageTable.vendor,
        sourceSystem: moduleUsageTable.sourceSystem,
        systemCode: moduleUsageTable.systemCode,
        module: moduleUsageTable.module,
        usd: sql<string>`sum(${moduleUsageTable.usd})`,
        calls: sql<string>`sum(${moduleUsageTable.calls})`,
        receivedAt: sql<string>`max(${moduleUsageTable.receivedAt})`,
      })
      .from(moduleUsageTable)
      .groupBy(sql`1`, moduleUsageTable.vendor, moduleUsageTable.sourceSystem, moduleUsageTable.systemCode, moduleUsageTable.module),
  ]);
  return c.json({
    charges: charges.map((r) => chargeOut(r, splits)),
    systems: BILLING_SYSTEMS.map(([code, name]) => ({ code, name })),
    cards,
    accounts,
    lines: lines.map(lineOut),
    invoices: invoices.map((r) => ({ ...r, total: Number(r.total) })),
    invoiceLines: invoiceLines.map((r) => ({ ...r, amount: Number(r.amount) })),
    projectRefs,
    workspaces,
    usage: usage.map((u) => ({ ...u, usd: Number(u.usd) })),
    moduleUsage: modules.map((m) => ({ ...m, usd: Number(m.usd), calls: Number(m.calls) })),
  });
});

billing.route("/", chargesRoute);
billing.route("/", cardsRoute);

billing.post("/usage/refresh", need("billing_edit"), async (c) => {
  try {
    return c.json(await syncAnthropicCosts(c.env, c.get("db")));
  } catch (error) {
    if (error instanceof UsageSetupError) return c.json({ error: error.message }, 400);
    console.error("[anthropic-usage]", error);
    return c.json({ error: "Could not read Anthropic's cost report. Try again later." }, 502);
  }
});

// Only updatedBy changes: updatedAt is when the vendor last read it (shown as "read ... ago").
billing.patch("/workspaces", need("billing_edit"), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Body;
  if (typeof body.vendor !== "string" || typeof body.workspaceId !== "string") return c.json({ error: "Unknown workspace" }, 400);
  if (body.systemCode !== "" && !BILLING_SYSTEM_CODES.includes(body.systemCode as string)) return c.json({ error: "Unknown system" }, 400);
  const workspacesTable = schema.vendorWorkspaces;
  const [before] = await c.get("db").select().from(workspacesTable).where(and(eq(workspacesTable.vendor, body.vendor), eq(workspacesTable.workspaceId, body.workspaceId)));
  const [row] = await c.get("db")
    .update(workspacesTable)
    .set({ systemCode: body.systemCode as string, updatedBy: c.get("user").name })
    .where(and(eq(workspacesTable.vendor, body.vendor), eq(workspacesTable.workspaceId, body.workspaceId)))
    .returning();
  if (!row) return c.json({ error: "Unknown workspace" }, 404);
  await audit(c, { entity: "workspace", entityId: `${row.vendor}:${row.workspaceId}`, action: "update", before, after: row });
  return c.json({ workspace: row });
});

billing.route("/invoices", invoicesRoute);
billing.route("/refs", refsRoute);

export default billing;
