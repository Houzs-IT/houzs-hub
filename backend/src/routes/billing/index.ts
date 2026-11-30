import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { schema, type DB } from "../../db/client";
import { BILLING_SYSTEM_CODES, BILLING_SYSTEMS, CHARGE_BILLED, CHARGE_STATUSES, CURRENCIES } from "../../db/schema";
import { need } from "../../middleware/dev-auth";
import { nowIso } from "../../services/tickets";
import type { DevApp } from "../../types";
import { isUniqueViolation } from "../portal/admin";
import invoicesRoute, { refsRoute } from "./invoices";
import { syncAnthropicCosts, UsageSetupError } from "../../services/anthropic-usage";

const billing = new Hono<DevApp>();
const chargesTable = schema.charges;
const cardsTable = schema.cards;
const statementLinesTable = schema.statementLines;
const chargeSplitsTable = schema.chargeSplits;

const MAX_TEXT = 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type Body = Record<string, unknown>;
type Read<T> = T | string;
type Split = { systemCode: string; percent: number };

function text(body: Body, key: string, out: Record<string, unknown>, opts: { required?: string; max?: number } = {}): string | null {
  if (!(key in body)) return null;
  if (typeof body[key] !== "string") return `${key} must be text`;
  const trimmedValue = (body[key] as string).trim();
  if (opts.required && !trimmedValue) return opts.required;
  if (trimmedValue.length > (opts.max ?? MAX_TEXT)) return `${key}: ${opts.max ?? MAX_TEXT} characters at most`;
  out[key] = trimmedValue;
  return null;
}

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

function readCard(body: Body, isNew: boolean): Read<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (isNew && !("nickname" in body)) return "Give the card a nickname";
  const errors = [
    text(body, "nickname", out, { required: "Give the card a nickname", max: 60 }),
    ...["bank", "holder", "company", "notes"].map((field) => text(body, field, out)),
  ].filter(Boolean);
  if (errors.length) return errors[0] as string;
  if ("last4" in body) {
    const last4 = typeof body.last4 === "string" ? body.last4.trim() : "";
    if (!/^(\d{4})?$/.test(last4)) return "Last 4 digits: exactly 4 digits, never the full card number";
    out.last4 = last4;
  }
  if ("statementDay" in body) {
    if (body.statementDay === null || body.statementDay === "") out.statementDay = null;
    else {
      const statementDay = Number(body.statementDay);
      if (!Number.isInteger(statementDay) || statementDay < 1 || statementDay > 31) return "Statement day: 1 to 31";
      out.statementDay = statementDay;
    }
  }
  return out;
}

type SplitRow = { chargeId: number; systemCode: string; percent: string };
const chargeOut = <T extends { id: number; amount: string | null }>(charge: T, splits: SplitRow[]) => ({
  ...charge,
  amount: charge.amount === null ? null : Number(charge.amount),
  splits: splits.filter((s) => s.chargeId === charge.id).map((s) => ({ systemCode: s.systemCode, percent: Number(s.percent) })),
});
const stamp = (c: { get(key: "user"): { name: string } }) => ({ updatedAt: nowIso(), updatedBy: c.get("user").name });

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

const lineOut = <T extends { amountMyr: string }>(line: T) => ({ ...line, amountMyr: Number(line.amountMyr) });

billing.post("/lines", need("billing_edit"), async (c) => {
  const parsedLine = readLine((await c.req.json().catch(() => ({}))) as Body, true);
  if (typeof parsedLine === "string") return c.json({ error: parsedLine }, 400);
  const [row] = await c.get("db")
    .insert(statementLinesTable)
    .values({ ...(parsedLine as object), txnDate: parsedLine.txnDate as string, amountMyr: parsedLine.amountMyr as string, createdAt: nowIso(), ...stamp(c) })
    .returning();
  return c.json({ line: lineOut(row!) }, 201);
});

// All or nothing.
billing.post("/lines/bulk", need("billing_edit"), async (c) => {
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
  return c.json({ lines: inserted.map(lineOut) }, 201);
});

billing.patch("/lines/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Line not found" }, 404);
  const parsedLine = readLine((await c.req.json().catch(() => ({}))) as Body, false);
  if (typeof parsedLine === "string") return c.json({ error: parsedLine }, 400);
  const [row] = await c.get("db").update(statementLinesTable).set({ ...parsedLine, ...stamp(c) }).where(eq(statementLinesTable.id, id)).returning();
  if (!row) return c.json({ error: "Line not found" }, 404);
  return c.json({ line: lineOut(row) });
});

billing.delete("/lines/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Line not found" }, 404);
  const deleted = await c.get("db").delete(statementLinesTable).where(eq(statementLinesTable.id, id)).returning({ id: statementLinesTable.id });
  if (deleted.length === 0) return c.json({ error: "Line not found" }, 404);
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

billing.post("/charges", need("billing_edit"), async (c) => {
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
  return c.json({ charge }, 201);
});

billing.patch("/charges/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Charge not found" }, 404);
  const parsedCharge = readCharge((await c.req.json().catch(() => ({}))) as Body, false);
  if (typeof parsedCharge === "string") return c.json({ error: parsedCharge }, 400);
  const { splits, ...fields } = parsedCharge as Record<string, unknown> & { splits?: Split[] };
  const charge = await c.get("db").transaction(async (tx) => {
    const [row] = await tx.update(chargesTable).set({ ...fields, ...stamp(c) }).where(eq(chargesTable.id, id)).returning();
    return row ? withSplits(tx, row, splits) : null;
  });
  if (!charge) return c.json({ error: "Charge not found" }, 404);
  return c.json({ charge });
});

billing.delete("/charges/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Charge not found" }, 404);
  const deleted = await c.get("db").delete(chargesTable).where(eq(chargesTable.id, id)).returning({ id: chargesTable.id });
  if (deleted.length === 0) return c.json({ error: "Charge not found" }, 404);
  return c.json({ ok: true });
});

billing.post("/cards", need("billing_edit"), async (c) => {
  const parsedCard = readCard((await c.req.json().catch(() => ({}))) as Body, true);
  if (typeof parsedCard === "string") return c.json({ error: parsedCard }, 400);
  const now = nowIso();
  try {
    const [row] = await c.get("db")
      .insert(cardsTable)
      .values({ ...(parsedCard as object), nickname: parsedCard.nickname as string, createdAt: now, ...stamp(c) })
      .returning();
    return c.json({ card: row }, 201);
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A card with that nickname already exists" }, 409);
    throw error;
  }
});

// Renaming a card renames it on its charges too, so they stay attached.
billing.patch("/cards/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Card not found" }, 404);
  const parsedCard = readCard((await c.req.json().catch(() => ({}))) as Body, false);
  if (typeof parsedCard === "string") return c.json({ error: parsedCard }, 400);
  try {
    const row = await c.get("db").transaction(async (tx) => {
      const [old] = await tx.select({ nickname: cardsTable.nickname }).from(cardsTable).where(eq(cardsTable.id, id));
      if (!old) return null;
      const [updated] = await tx.update(cardsTable).set({ ...parsedCard, ...stamp(c) }).where(eq(cardsTable.id, id)).returning();
      if (typeof parsedCard.nickname === "string" && parsedCard.nickname !== old.nickname) {
        await tx.update(chargesTable).set({ card: parsedCard.nickname }).where(eq(chargesTable.card, old.nickname));
      }
      return updated;
    });
    if (!row) return c.json({ error: "Card not found" }, 404);
    return c.json({ card: row });
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "A card with that nickname already exists" }, 409);
    throw error;
  }
});

// Refused while any charge still names the card, so no bill is left pointing at nothing.
billing.delete("/cards/:id", need("billing_edit"), async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Card not found" }, 404);
  const [card] = await db.select({ nickname: cardsTable.nickname }).from(cardsTable).where(eq(cardsTable.id, id));
  if (!card) return c.json({ error: "Card not found" }, 404);
  const [{ chargeCount }] = await db.select({ chargeCount: count() }).from(chargesTable).where(eq(chargesTable.card, card.nickname));
  if (chargeCount > 0) return c.json({ error: `${chargeCount} charge(s) still use this card. Move them to another card first.` }, 400);
  await db.delete(cardsTable).where(eq(cardsTable.id, id));
  return c.json({ ok: true });
});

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
  const [row] = await c.get("db")
    .update(workspacesTable)
    .set({ systemCode: body.systemCode as string, updatedBy: c.get("user").name })
    .where(and(eq(workspacesTable.vendor, body.vendor), eq(workspacesTable.workspaceId, body.workspaceId)))
    .returning();
  if (!row) return c.json({ error: "Unknown workspace" }, 404);
  return c.json({ workspace: row });
});

billing.route("/invoices", invoicesRoute);
billing.route("/refs", refsRoute);

export default billing;
