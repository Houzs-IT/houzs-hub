import { and, eq, inArray, like } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import { BILLING_SYSTEM_CODES } from "../../db/schema";
import { systemForKey } from "../../middleware/system-auth";
import { nowIso } from "../../services/tickets";
import { usageSystemFor } from "./ai-usage";
import type { Env } from "../../types";

// Each company is a vendor workspace "<sender>:<id>", so IT picks its system once; a billing-system code is picked for them.
// Each month sent replaces that month for the sender, so re-sending this month every day is safe.
const sysUsageCosts = new Hono<{ Bindings: Env }>();

const MAX_BYTES = 64 * 1024;
const MAX_MONTHS = 13;
const MAX_ROWS = 100;
const MONTH_RE = /^\d{4}-\d{2}$/;
const VENDORS = ["Meta (WhatsApp Business)"];
const CURRENCIES = ["MYR", "USD"];

// Houzs Connect pays Meta for every company; any other sender may only pick a system it reports for. The rest is IT's pick.
const readUsageSystem = (sender: string, code: string): string =>
  BILLING_SYSTEM_CODES.includes(code) && (sender === "CONNECT" || usageSystemFor(sender, code) === code) ? code : "";

const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const str = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

sysUsageCosts.post("/", async (c) => {
  const system = await systemForKey(c);
  if (system instanceof Response) return system;
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: "Report too large (64 KB at most)" }, 413);
  let raw: Record<string, unknown> | null;
  try {
    raw = asRecord(JSON.parse(text));
  } catch {
    return c.json({ error: "Report must be JSON" }, 400);
  }
  if (!raw) return c.json({ error: "Report must be a JSON object" }, 400);
  const vendor = str(raw.vendor, 80);
  if (!VENDORS.includes(vendor)) return c.json({ error: `vendor must be one of: ${VENDORS.join(", ")}` }, 400);
  const currency = str(raw.currency, 3).toUpperCase();
  if (!CURRENCIES.includes(currency)) return c.json({ error: `currency must be one of: ${CURRENCIES.join(", ")}` }, 400);
  if (!Array.isArray(raw.months) || raw.months.length > MAX_MONTHS) return c.json({ error: `months must be a list of at most ${MAX_MONTHS}` }, 400);

  const prefix = `${system.code}:`;
  const now = nowIso();
  const days: string[] = [];
  const workspaces = new Map<string, { name: string; systemCode: string }>();
  const costs = new Map<string, { day: string; workspaceId: string; usd: number }>();
  for (const [i, rawMonth] of raw.months.entries()) {
    const monthEntry = asRecord(rawMonth);
    if (!monthEntry || typeof monthEntry.month !== "string" || !MONTH_RE.test(monthEntry.month)) return c.json({ error: `months[${i}]: month must be YYYY-MM` }, 400);
    if (!Array.isArray(monthEntry.rows) || monthEntry.rows.length > MAX_ROWS) return c.json({ error: `months[${i}]: rows must be a list of at most ${MAX_ROWS}` }, 400);
    // A month is kept on its first day: usage is only ever read by month.
    const day = `${monthEntry.month}-01`;
    days.push(day);
    for (const [rowIndex, rawRow] of monthEntry.rows.entries()) {
      const row = asRecord(rawRow);
      const id = str(row?.id, 80);
      const cost = Number(row?.cost);
      if (!row || !id || !Number.isFinite(cost) || cost < 0 || cost > 1e7) return c.json({ error: `months[${i}].rows[${rowIndex}]: needs an id and a cost of 0 or more` }, 400);
      const workspaceId = prefix + id;
      const code = str(row.code, 20).toUpperCase();
      workspaces.set(workspaceId, { name: str(row.name, 120) || id, systemCode: readUsageSystem(system.code, code) });
      const key = `${day}|${workspaceId}`;
      costs.set(key, { day, workspaceId, usd: (costs.get(key)?.usd ?? 0) + cost });
    }
  }

  const usageCostsTable = schema.usageCosts;
  const vendorWorkspacesTable = schema.vendorWorkspaces;
  await getDb(c.env).transaction(async (tx) => {
    for (const [workspaceId, workspace] of workspaces) {
      // The system IT picked is kept; only a new workspace takes the guess.
      await tx
        .insert(vendorWorkspacesTable)
        .values({ vendor, workspaceId, name: workspace.name, systemCode: workspace.systemCode, updatedAt: now })
        .onConflictDoUpdate({ target: [vendorWorkspacesTable.vendor, vendorWorkspacesTable.workspaceId], set: { name: workspace.name, updatedAt: now } });
    }
    if (days.length) await tx.delete(usageCostsTable).where(and(eq(usageCostsTable.vendor, vendor), like(usageCostsTable.workspaceId, `${prefix}%`), inArray(usageCostsTable.day, days)));
    const rows = [...costs.values()].map((r) => ({ ...r, vendor, currency, usd: r.usd.toFixed(6) }));
    if (rows.length) await tx.insert(usageCostsTable).values(rows);
  });
  return c.json({ ok: true, months: days.length, rows: costs.size }, 201);
});

export default sysUsageCosts;
