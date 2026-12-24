import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import { BILLING_SYSTEM_CODES } from "../../db/schema";
import { systemForKey } from "../../middleware/system-auth";
import { nowIso } from "../../services/tickets";
import type { Env } from "../../types";

// Each day sent replaces that day for the sender, so re-sending the last week is safe.
// A company the sender may report for (AI_USAGE_COMPANIES, e.g. "2990" from Houzs ERP) counts for that system; any other is the sender's own.
const sysAiUsage = new Hono<{ Bindings: Env }>();

const MAX_BYTES = 256 * 1024;
const MAX_DAYS = 40;
const MAX_ROWS = 500;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const VENDORS = ["Anthropic"];

// The other billing systems a sender may report for: Houzs ERP also runs 2990s. A company not listed counts for the sender.
export const AI_USAGE_COMPANIES: Record<string, readonly string[]> = { HC: ["2990"] };
export const usageSystemFor = (sender: string, company: string): string =>
  BILLING_SYSTEM_CODES.includes(company) && (company === sender || (AI_USAGE_COMPANIES[sender] ?? []).includes(company)) ? company : sender;

const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

sysAiUsage.post("/", async (c) => {
  const system = await systemForKey(c);
  if (system instanceof Response) return system;
  if (!BILLING_SYSTEM_CODES.includes(system.code)) return c.json({ error: `System ${system.code} has no billing` }, 400);
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: "Report too large (256 KB at most)" }, 413);
  let raw: Record<string, unknown> | null;
  try {
    raw = asRecord(JSON.parse(text));
  } catch {
    return c.json({ error: "Report must be JSON" }, 400);
  }
  if (!raw) return c.json({ error: "Report must be a JSON object" }, 400);
  const vendor = typeof raw.vendor === "string" ? raw.vendor : "";
  if (!VENDORS.includes(vendor)) return c.json({ error: `vendor must be one of: ${VENDORS.join(", ")}` }, 400);
  if (!Array.isArray(raw.days) || raw.days.length > MAX_DAYS) return c.json({ error: `days must be a list of at most ${MAX_DAYS}` }, 400);

  const now = nowIso();
  const days: string[] = [];
  // Rows for the same day, company and module are added together.
  const sums = new Map<string, { day: string; systemCode: string; module: string; usd: number; calls: number }>();
  for (const [i, rawDay] of raw.days.entries()) {
    const dayEntry = asRecord(rawDay);
    if (!dayEntry || typeof dayEntry.day !== "string" || !DAY_RE.test(dayEntry.day)) return c.json({ error: `days[${i}]: day must be YYYY-MM-DD` }, 400);
    if (!Array.isArray(dayEntry.rows) || dayEntry.rows.length > MAX_ROWS) return c.json({ error: `days[${i}]: rows must be a list of at most ${MAX_ROWS}` }, 400);
    days.push(dayEntry.day);
    for (const [rowIndex, rawRow] of dayEntry.rows.entries()) {
      const row = asRecord(rawRow);
      const module = typeof row?.module === "string" ? row.module.trim().slice(0, 60) : "";
      const usd = Number(row?.usd);
      if (!row || !module || !Number.isFinite(usd) || usd < 0 || usd > 1e6) return c.json({ error: `days[${i}].rows[${rowIndex}]: needs a module and a usd of 0 or more` }, 400);
      const company = typeof row.company === "string" ? row.company.trim().toUpperCase() : "";
      const systemCode = usageSystemFor(system.code, company);
      const calls = Number.isInteger(row.calls) && (row.calls as number) >= 0 ? (row.calls as number) : 0;
      const key = `${dayEntry.day}|${systemCode}|${module}`;
      const usageTotal = sums.get(key) ?? { day: dayEntry.day, systemCode, module, usd: 0, calls: 0 };
      usageTotal.usd += usd;
      usageTotal.calls += calls;
      sums.set(key, usageTotal);
    }
  }

  const rows = [...sums.values()].map((usageTotal) => ({ ...usageTotal, vendor, sourceSystem: system.code, usd: usageTotal.usd.toFixed(6), receivedAt: now }));
  const moduleUsageTable = schema.moduleUsage;
  await getDb(c.env).transaction(async (tx) => {
    if (days.length) await tx.delete(moduleUsageTable).where(and(eq(moduleUsageTable.vendor, vendor), eq(moduleUsageTable.sourceSystem, system.code), inArray(moduleUsageTable.day, days)));
    for (let i = 0; i < rows.length; i += 1000) await tx.insert(moduleUsageTable).values(rows.slice(i, i + 1000));
  });
  return c.json({ ok: true, days: days.length, rows: rows.length }, 201);
});

export default sysAiUsage;
