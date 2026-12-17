import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { schema, type DB } from "../../db/client";
import { BILLING_SYSTEM_CODES, CHARGE_BILLED, CHARGE_STATUSES, CURRENCIES } from "../../db/schema";
import { need } from "../../middleware/dev-auth";
import { nowIso } from "../../services/tickets";
import type { DevApp } from "../../types";
import { audit, auditMany } from "../../services/audit";
import { DATE_RE, chargeOut, lineOut, stamp, text, type Body, type Read, type Split } from "./billing-shared";

const charges = new Hono<DevApp>();
const chargesTable = schema.charges;
const statementLinesTable = schema.statementLines;
const chargeSplitsTable = schema.chargeSplits;

function readCharge(body: Body, isNew: boolean): Read<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (isNew && !("vendor" in body)) return "Give the vendor";
  const errors = [
    text(body, "vendor", out, { required: "Give the vendor", max: 200 }),
    ...["registerId", "company", "system", "serviceType", "usedFor", "plan", "card", "keyName", "projectRef", "module", "notes"].map((field) =>
      text(body, field, out),
    ),
  ].filter(Boolean);
  if (errors.length) return errors[0] as string;
  if ("amount" in body) {
    if (body.amount === null || body.amount === "") out.amount = null;
    else {
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount < 0 || amount > 1e9) return "Amount must be a number of 0 or more";
      out.amount = amount.toFixed(2);
    }
  }
  if ("currency" in body) {
    if (!CURRENCIES.includes(body.currency as (typeof CURRENCIES)[number])) return "Currency: USD or MYR";
    out.currency = body.currency;
  }
  if ("billed" in body) {
    if (!CHARGE_BILLED.includes(body.billed as (typeof CHARGE_BILLED)[number])) return "Billed: monthly, yearly, per credit, per use or blank";
    out.billed = body.billed;
  }
  if ("status" in body) {
    if (!CHARGE_STATUSES.includes(body.status as (typeof CHARGE_STATUSES)[number])) return "Unknown status";
    out.status = body.status;
  }
  if ("checkedOn" in body) {
    if (body.checkedOn === null || body.checkedOn === "") out.checkedOn = null;
    else if (typeof body.checkedOn === "string" && DATE_RE.test(body.checkedOn)) out.checkedOn = body.checkedOn;
    else return "Last checked must be a date";
  }
  if ("systemCode" in body) {
    if (body.systemCode !== "" && !BILLING_SYSTEM_CODES.includes(body.systemCode as string)) return "Unknown system";
    out.systemCode = body.systemCode;
  }
  if ("splitByUsage" in body) out.splitByUsage = body.splitByUsage ? 1 : 0;
  if ("splits" in body) {
    const parsedSplits = readSplits(body.splits);
    if (typeof parsedSplits === "string") return parsedSplits;
    out.splits = parsedSplits;
    // A charge is either one system's or shared; never both.
    if (parsedSplits.length) out.systemCode = "";
  } else if (typeof out.systemCode === "string" && out.systemCode) out.splits = [];
  // Split by usage replaces a fixed system or % split.
  if (out.splitByUsage === 1) {
    out.systemCode = "";
    out.splits = [];
  }
  if ("accountId" in body) {
    if (body.accountId === null || body.accountId === "") out.accountId = null;
    else if (Number.isInteger(Number(body.accountId))) out.accountId = Number(body.accountId);
    else return "Unknown account";
  }
  return out;
}

// Empty, or two or more different systems whose shares add up to 100.
function readSplits(rawSplits: unknown): Read<Split[]> {
  if (!Array.isArray(rawSplits)) return "Splits must be a list";
  if (rawSplits.length === 0) return [];
  if (rawSplits.length === 1) return "A shared charge needs two systems or more";
  const out: Split[] = [];
  for (const raw of rawSplits) {
    const split = (raw ?? {}) as Body;
    if (!BILLING_SYSTEM_CODES.includes(split.systemCode as string)) return "Unknown system in the split";
    if (out.some((x) => x.systemCode === split.systemCode)) return "A system is in the split twice";
    const percent = Number(split.percent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100) return "Each share must be more than 0% and at most 100%";
    out.push({ systemCode: split.systemCode as string, percent: Math.round(percent * 100) / 100 });
  }
  const total = out.reduce((a, x) => a + x.percent, 0);
  if (Math.abs(total - 100) > 0.001) return `The shares add up to ${Math.round(total * 100) / 100}%, not 100%`;
  return out;
}

function readLine(body: Body, isNew: boolean): Read<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (isNew || "txnDate" in body) {
    if (typeof body.txnDate !== "string" || !DATE_RE.test(body.txnDate)) return "Date must be a date";
    out.txnDate = body.txnDate;
  }
  if (isNew || "amountMyr" in body) {
    const amountMyr = Number(body.amountMyr);
    // Negative is allowed: refunds show on statements as credits.
    if (body.amountMyr === "" || body.amountMyr === null || !Number.isFinite(amountMyr) || Math.abs(amountMyr) > 1e9) return "Amount must be a number";
    out.amountMyr = amountMyr.toFixed(2);
  }
  if ("checkedByHand" in body) out.checkedByHand = body.checkedByHand ? 1 : 0;
  const errors = ["card", "description", "registerId", "notes"].map((field) => text(body, field, out)).filter(Boolean);
  return errors.length ? (errors[0] as string) : out;
}

charges.post("/lines", need("billing_edit"), async (c) => {
  const parsedLine = readLine((await c.req.json().catch(() => ({}))) as Body, true);
  if (typeof parsedLine === "string") return c.json({ error: parsedLine }, 400);
  const [row] = await c.get("db")
    .insert(statementLinesTable)
    .values({ ...(parsedLine as object), txnDate: parsedLine.txnDate as string, amountMyr: parsedLine.amountMyr as string, createdAt: nowIso(), ...stamp(c) })
    .returning();
  await audit(c, { entity: "statement_line", entityId: row!.id, action: "create", after: lineOut(row!) });
  return c.json({ line: lineOut(row!) }, 201);
});

// All or nothing.
charges.post("/lines/bulk", need("billing_edit"), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { lines?: unknown };
  if (!Array.isArray(body.lines) || body.lines.length === 0) return c.json({ error: "No lines to add" }, 400);
  if (body.lines.length > 500) return c.json({ error: "500 lines at most at a time" }, 400);
  const rows = [];
  for (const [i, raw] of body.lines.entries()) {
    const parsedLine = readLine((raw ?? {}) as Body, true);
    if (typeof parsedLine === "string") return c.json({ error: `Line ${i + 1}: ${parsedLine}` }, 400);
    rows.push({ ...(parsedLine as object), txnDate: parsedLine.txnDate as string, amountMyr: parsedLine.amountMyr as string, createdAt: nowIso(), ...stamp(c) });
  }
  const inserted = await c.get("db").insert(statementLinesTable).values(rows).returning();
  await auditMany(c, inserted.map((line) => ({ entity: "statement_line", entityId: line.id, action: "create", after: lineOut(line), note: "Pasted in with others" })));
  return c.json({ lines: inserted.map(lineOut) }, 201);
});

charges.patch("/lines/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Line not found" }, 404);
  const parsedLine = readLine((await c.req.json().catch(() => ({}))) as Body, false);
  if (typeof parsedLine === "string") return c.json({ error: parsedLine }, 400);
  const [before] = await c.get("db").select().from(statementLinesTable).where(eq(statementLinesTable.id, id));
  const [row] = await c.get("db").update(statementLinesTable).set({ ...parsedLine, ...stamp(c) }).where(eq(statementLinesTable.id, id)).returning();
  if (!row) return c.json({ error: "Line not found" }, 404);
  await audit(c, { entity: "statement_line", entityId: id, action: "update", before, after: row });
  return c.json({ line: lineOut(row) });
});

charges.delete("/lines/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Line not found" }, 404);
  const deleted = await c.get("db").delete(statementLinesTable).where(eq(statementLinesTable.id, id)).returning();
  if (deleted.length === 0) return c.json({ error: "Line not found" }, 404);
  await audit(c, { entity: "statement_line", entityId: id, action: "delete", before: lineOut(deleted[0]) });
  return c.json({ ok: true });
});

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
async function withSplits(tx: Tx, row: typeof chargesTable.$inferSelect, splits: Split[] | undefined) {
  if (splits) {
    await tx.delete(chargeSplitsTable).where(eq(chargeSplitsTable.chargeId, row.id));
    if (splits.length) await tx.insert(chargeSplitsTable).values(splits.map((s) => ({ chargeId: row.id, systemCode: s.systemCode, percent: s.percent.toFixed(2) })));
  }
  return chargeOut(row, await tx.select().from(chargeSplitsTable).where(eq(chargeSplitsTable.chargeId, row.id)));
}

async function loadCharge(db: DB, id: number) {
  const [row] = await db.select().from(chargesTable).where(eq(chargesTable.id, id));
  return row ? chargeOut(row, await db.select().from(chargeSplitsTable).where(eq(chargeSplitsTable.chargeId, id))) : null;
}

charges.post("/charges", need("billing_edit"), async (c) => {
  const parsedCharge = readCharge((await c.req.json().catch(() => ({}))) as Body, true);
  if (typeof parsedCharge === "string") return c.json({ error: parsedCharge }, 400);
  const { splits, ...fields } = parsedCharge as Record<string, unknown> & { splits?: Split[] };
  const now = nowIso();
  const charge = await c.get("db").transaction(async (tx) => {
    const [row] = await tx
      .insert(chargesTable)
      .values({ ...fields, vendor: fields.vendor as string, createdAt: now, ...stamp(c) })
      .returning();
    return withSplits(tx, row!, splits);
  });
  await audit(c, { entity: "charge", entityId: charge.id, action: "create", after: charge });
  return c.json({ charge }, 201);
});

charges.patch("/charges/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Charge not found" }, 404);
  const parsedCharge = readCharge((await c.req.json().catch(() => ({}))) as Body, false);
  if (typeof parsedCharge === "string") return c.json({ error: parsedCharge }, 400);
  const { splits, ...fields } = parsedCharge as Record<string, unknown> & { splits?: Split[] };
  const before = await loadCharge(c.get("db"), id);
  const charge = await c.get("db").transaction(async (tx) => {
    const [row] = await tx.update(chargesTable).set({ ...fields, ...stamp(c) }).where(eq(chargesTable.id, id)).returning();
    return row ? withSplits(tx, row, splits) : null;
  });
  if (!charge) return c.json({ error: "Charge not found" }, 404);
  await audit(c, { entity: "charge", entityId: id, action: "update", before, after: charge });
  return c.json({ charge });
});

charges.delete("/charges/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Charge not found" }, 404);
  const before = await loadCharge(c.get("db"), id);
  const deleted = await c.get("db").delete(chargesTable).where(eq(chargesTable.id, id)).returning({ id: chargesTable.id });
  if (deleted.length === 0) return c.json({ error: "Charge not found" }, 404);
  await audit(c, { entity: "charge", entityId: id, action: "delete", before });
  return c.json({ ok: true });
});

export default charges;
