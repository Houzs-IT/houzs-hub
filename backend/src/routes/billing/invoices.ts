import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { schema, type DB } from "../../db/client";
import { CURRENCIES, INVOICE_LINE_KINDS } from "../../db/schema";
import { need } from "../../middleware/dev-auth";
import { nowIso } from "../../services/tickets";
import type { DevApp } from "../../types";
import { isUniqueViolation } from "../portal/admin";
import { audit } from "../../services/audit";

// The page reads the PDF and sends the result as JSON in `data` plus the PDF as `file`; the hub only checks and stores.
const invoicesRoute = new Hono<DevApp>();
const invoicesTable = schema.invoices;
const invoiceLinesTable = schema.invoiceLines;
const chargesTable = schema.charges;
const statementLinesTable = schema.statementLines;
const projectRefsTable = schema.projectRefs;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
type Body = Record<string, unknown>;
type Line = { description: string; projectRef: string; amount: string; kind: (typeof INVOICE_LINE_KINDS)[number] };
type Fields = {
  vendor: string;
  invoiceNo: string;
  invoiceDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  billTo: string;
  total: string;
  currency: string;
  chargeId: number | null;
  statementLineId: number | null;
  notes: string;
};

const trimmedText = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const money = (value: unknown) => {
  const amount = Number(value);
  return value === "" || value === null || !Number.isFinite(amount) || Math.abs(amount) > 1e9 ? null : amount;
};
const optDate = (value: unknown) => (typeof value === "string" && DATE_RE.test(value) ? value : null);
const optId = (value: unknown) => (value === null || value === "" || value === undefined ? null : Number.isInteger(Number(value)) ? Number(value) : NaN);

function readInvoice(body: Body): { fields: Fields; lines: Line[] } | string {
  const vendor = trimmedText(body.vendor, 200);
  const invoiceNo = trimmedText(body.invoiceNo, 100);
  if (!vendor) return "Give the vendor";
  if (!invoiceNo) return "Give the invoice number";
  if (typeof body.invoiceDate !== "string" || !DATE_RE.test(body.invoiceDate)) return "Invoice date must be a date";
  const total = money(body.total);
  if (total === null) return "Total must be a number";
  if (!CURRENCIES.includes(body.currency as (typeof CURRENCIES)[number])) return "Currency: USD or MYR";
  const chargeId = optId(body.chargeId);
  const statementLineId = optId(body.statementLineId);
  if (Number.isNaN(chargeId)) return "Unknown charge";
  if (Number.isNaN(statementLineId)) return "Unknown statement line";
  if (!Array.isArray(body.lines)) return "Lines must be a list";
  if (body.lines.length > 200) return "200 lines at most";
  const lines: Line[] = [];
  for (const [i, raw] of body.lines.entries()) {
    const lineInput = (raw ?? {}) as Body;
    const amount = money(lineInput.amount);
    if (amount === null) return `Line ${i + 1}: amount must be a number`;
    if (!INVOICE_LINE_KINDS.includes(lineInput.kind as Line["kind"])) return `Line ${i + 1}: unknown kind`;
    lines.push({ description: trimmedText(lineInput.description, 300), projectRef: trimmedText(lineInput.projectRef, 100), amount: amount.toFixed(2), kind: lineInput.kind as Line["kind"] });
  }
  // The lines are the invoice split up, so they must come to its total (to the cent).
  const sum = lines.reduce((a, l) => a + Number(l.amount), 0);
  if (lines.length && Math.abs(sum - total) > 0.005) return `The lines add up to ${sum.toFixed(2)}, not the total ${total.toFixed(2)}`;
  return {
    fields: {
      vendor,
      invoiceNo,
      invoiceDate: body.invoiceDate,
      periodFrom: optDate(body.periodFrom),
      periodTo: optDate(body.periodTo),
      billTo: trimmedText(body.billTo, 300),
      total: total.toFixed(2),
      currency: body.currency as string,
      chargeId,
      statementLineId,
      notes: trimmedText(body.notes, 1000),
    },
    lines,
  };
}

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
class InputErr extends Error {}

async function applyLinks(tx: Tx, id: number, fields: Fields, lines: Line[], user: string) {
  const now = nowIso();
  if (fields.statementLineId !== null) {
    const [line] = await tx.select({ id: statementLinesTable.id }).from(statementLinesTable).where(eq(statementLinesTable.id, fields.statementLineId));
    if (!line) throw new InputErr("That statement line no longer exists");
  }
  const [charge] = fields.chargeId === null ? [] : await tx.select().from(chargesTable).where(eq(chargesTable.id, fields.chargeId));
  if (fields.chargeId !== null && !charge) throw new InputErr("That charge no longer exists");
  if (!charge) return;

  // The statement line is matched through the invoice from now on.
  if (fields.statementLineId !== null && charge.registerId) {
    await tx.update(statementLinesTable).set({ registerId: charge.registerId, updatedAt: now, updatedBy: user }).where(eq(statementLinesTable.id, fields.statementLineId));
  }
  // New project IDs belong to this invoice's charge until a person says otherwise.
  const refs = [...new Set(lines.map((l) => l.projectRef).filter(Boolean))];
  for (const ref of refs) {
    await tx.insert(projectRefsTable).values({ ref, vendor: fields.vendor, chargeId: charge.id, updatedAt: now, updatedBy: user }).onConflictDoNothing();
  }
  // The newest invoice for a charge is its Latest bill.
  const [newest] = await tx
    .select({ id: invoicesTable.id })
    .from(invoicesTable)
    .where(eq(invoicesTable.chargeId, charge.id))
    .orderBy(desc(invoicesTable.invoiceDate), desc(invoicesTable.id))
    .limit(1);
  if (newest?.id === id) {
    await tx.update(chargesTable).set({ amount: fields.total, currency: fields.currency, checkedOn: fields.invoiceDate, updatedAt: now, updatedBy: user }).where(eq(chargesTable.id, charge.id));
  }
}

async function loadInvoice(db: DB, id: number) {
  const [invoice] = await db.select().from(invoicesTable).where(eq(invoicesTable.id, id));
  if (!invoice) return null;
  const lines = await db.select({ description: invoiceLinesTable.description, projectRef: invoiceLinesTable.projectRef, amount: invoiceLinesTable.amount, kind: invoiceLinesTable.kind }).from(invoiceLinesTable).where(eq(invoiceLinesTable.invoiceId, id));
  return { ...invoice, lines };
}

const refuse = (error: unknown) => {
  if (error instanceof InputErr) return { error: error.message, status: 400 as const };
  if (isUniqueViolation(error)) {
    // The query builder wraps the database's error, and its own message quotes the whole statement, statement_line_id included.
    const { constraint_name: constraint = "" } = ((error as Error).cause ?? error) as { constraint_name?: string };
    return constraint.includes("statement_line")
      ? { error: "That statement line already pays another invoice", status: 409 as const }
      : { error: "This invoice is already added", status: 409 as const };
  }
  return null;
};

async function readBody(c: { req: { header(name: string): string | undefined; formData(): Promise<FormData>; json(): Promise<unknown> } }) {
  if (Number(c.req.header("Content-Length")) > MAX_PDF_BYTES + 512 * 1024) return "The PDF is larger than 10 MB";
  if ((c.req.header("Content-Type") ?? "").includes("multipart/form-data")) {
    const form = await c.req.formData();
    const invoiceJson = form.get("data");
    const file = form.get("file");
    let body: Body = {};
    try {
      body = typeof invoiceJson === "string" ? (JSON.parse(invoiceJson) as Body) : {};
    } catch {
      return "Unreadable invoice data";
    }
    if (file !== null && typeof file !== "string") {
      if (file.size > MAX_PDF_BYTES) return "The PDF is larger than 10 MB";
      if (file.type !== "application/pdf") return "Only PDF invoices";
      return { body, file };
    }
    return { body, file: null };
  }
  return { body: ((await c.req.json().catch(() => ({}))) ?? {}) as Body, file: null };
}

invoicesRoute.post("/", need("billing_edit"), async (c) => {
  const input = await readBody(c);
  if (typeof input === "string") return c.json({ error: input }, 400);
  const parsedInvoice = readInvoice(input.body);
  if (typeof parsedInvoice === "string") return c.json({ error: parsedInvoice }, 400);
  const user = c.get("user").name;
  const now = nowIso();
  let fileKey: string | null = null;
  if (input.file) {
    const safe = input.file.name.replace(/[^\w.\-]+/g, "_").slice(-80) || "invoice.pdf";
    fileKey = `invoices/${crypto.randomUUID()}-${safe}`;
    await c.env.FILES.put(fileKey, input.file.stream(), { httpMetadata: { contentType: "application/pdf" } });
  }
  try {
    const id = await c.get("db").transaction(async (tx) => {
      const [row] = await tx
        .insert(invoicesTable)
        .values({ ...parsedInvoice.fields, fileKey, fileName: input.file?.name.slice(0, 200) ?? "", createdAt: now, updatedAt: now, updatedBy: user })
        .returning({ id: invoicesTable.id });
      if (parsedInvoice.lines.length) await tx.insert(invoiceLinesTable).values(parsedInvoice.lines.map((l) => ({ ...l, invoiceId: row!.id })));
      await applyLinks(tx, row!.id, parsedInvoice.fields, parsedInvoice.lines, user);
      return row!.id;
    });
    await audit(c, { entity: "invoice", entityId: id, action: "create", after: await loadInvoice(c.get("db"), id) });
    return c.json({ id }, 201);
  } catch (error) {
    if (fileKey) await c.env.FILES.delete(fileKey);
    const refusal = refuse(error);
    if (refusal) return c.json({ error: refusal.error }, refusal.status);
    throw error;
  }
});

invoicesRoute.patch("/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Invoice not found" }, 404);
  const parsedInvoice = readInvoice(((await c.req.json().catch(() => ({}))) ?? {}) as Body);
  if (typeof parsedInvoice === "string") return c.json({ error: parsedInvoice }, 400);
  const user = c.get("user").name;
  const before = await loadInvoice(c.get("db"), id);
  try {
    const found = await c.get("db").transaction(async (tx) => {
      const [row] = await tx.update(invoicesTable).set({ ...parsedInvoice.fields, updatedAt: nowIso(), updatedBy: user }).where(eq(invoicesTable.id, id)).returning({ id: invoicesTable.id });
      if (!row) return false;
      await tx.delete(invoiceLinesTable).where(eq(invoiceLinesTable.invoiceId, id));
      if (parsedInvoice.lines.length) await tx.insert(invoiceLinesTable).values(parsedInvoice.lines.map((l) => ({ ...l, invoiceId: id })));
      await applyLinks(tx, id, parsedInvoice.fields, parsedInvoice.lines, user);
      return true;
    });
    if (!found) return c.json({ error: "Invoice not found" }, 404);
    await audit(c, { entity: "invoice", entityId: id, action: "update", before, after: await loadInvoice(c.get("db"), id) });
    return c.json({ ok: true });
  } catch (error) {
    const refusal = refuse(error);
    if (refusal) return c.json({ error: refusal.error }, refusal.status);
    throw error;
  }
});

// The statement line keeps the charge it was matched to; only the invoice and its PDF go.
invoicesRoute.delete("/:id", need("billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Invoice not found" }, 404);
  const before = await loadInvoice(c.get("db"), id);
  const [row] = await c.get("db").delete(invoicesTable).where(eq(invoicesTable.id, id)).returning({ fileKey: invoicesTable.fileKey });
  if (!row) return c.json({ error: "Invoice not found" }, 404);
  await audit(c, { entity: "invoice", entityId: id, action: "delete", before });
  if (row.fileKey) await c.env.FILES.delete(row.fileKey);
  return c.json({ ok: true });
});

invoicesRoute.get("/:id/file", need("billing_view", "billing_edit"), async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.text("Not found", 404);
  const [row] = await c.get("db").select({ fileKey: invoicesTable.fileKey, fileName: invoicesTable.fileName }).from(invoicesTable).where(eq(invoicesTable.id, id));
  const pdfObject = row?.fileKey ? await c.env.FILES.get(row.fileKey) : null;
  if (!pdfObject) return c.text("Not found", 404);
  return new Response(pdfObject.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${(row!.fileName || "invoice.pdf").replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
});

export default invoicesRoute;

export const refsRoute = new Hono<DevApp>();

refsRoute.patch("/:ref", need("billing_edit"), async (c) => {
  const ref = c.req.param("ref");
  const body = ((await c.req.json().catch(() => ({}))) ?? {}) as Body;
  const set: Partial<typeof projectRefsTable.$inferInsert> = { updatedAt: nowIso(), updatedBy: c.get("user").name };
  if ("name" in body) set.name = trimmedText(body.name, 200);
  if ("inUse" in body) set.inUse = body.inUse ? 1 : 0;
  if ("chargeId" in body) {
    const id = optId(body.chargeId);
    if (Number.isNaN(id)) return c.json({ error: "Unknown charge" }, 400);
    set.chargeId = id;
  }
  const [before] = await c.get("db").select().from(projectRefsTable).where(eq(projectRefsTable.ref, ref));
  const [row] = await c.get("db").update(projectRefsTable).set(set).where(eq(projectRefsTable.ref, ref)).returning();
  if (!row) return c.json({ error: "Project ID not found" }, 404);
  await audit(c, { entity: "project_ref", entityId: ref, action: "update", before, after: row });
  return c.json({ ref: row });
});
