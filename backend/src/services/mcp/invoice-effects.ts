// Saving an invoice that is linked to a charge also changes that charge (routes/billing/invoices.ts applyLinks). The card
// says so, and the same lines are worked out again before the save: if they differ, someone changed the charge since.
import { joinSentences, own, say, type Sentence } from "./card-text.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import type { CatalogEntry } from "./write-catalog.ts";

type Read = (path: string) => Promise<{ status: number; body: unknown }>;
export type InvoiceEffects = { ok: true; lines: Sentence[] } | { ok: false; status: number };

// Stored to the cent, rounded the way the route does it.
const roundAsSaved = (amount: unknown): number => Number(Number(amount).toFixed(2));
const showDay = (day: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(asText(day)) ? own(asText(day)) : asText(day));
const CURRENCY = /^[A-Z]{3}$/;
function showMoney(amount: unknown, currency: unknown): Sentence {
  if (amount === null || amount === undefined || amount === "") return say`(empty)`;
  const code = asText(currency);
  const figure = own(roundAsSaved(amount).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  return say`${code === "MYR" ? own("RM") : CURRENCY.test(code) ? own(code) : code} ${figure}`;
}
// Two charges may share a vendor, a service and even a sheet ID, so the charge's own number is always there.
function describeCharge(charge: UnknownRecord): Sentence {
  const name = [charge.vendor, charge.serviceType || charge.plan].map(asText).filter(Boolean).join(" ");
  const registerId = asText(charge.registerId);
  return say`${name} (${registerId ? say`${registerId}, ` : say``}no. ${own(String(Number(charge.id)))})`;
}

// The route takes the newest by date, then by id; a new invoice always has the highest id.
function isNewest(invoices: readonly UnknownRecord[], chargeId: number, invoiceId: number, invoiceDate: string): boolean {
  return invoices
    .filter((invoice) => Number(invoice.chargeId) === chargeId && Number(invoice.id) !== invoiceId)
    .every((invoice) => asText(invoice.invoiceDate) < invoiceDate || (asText(invoice.invoiceDate) === invoiceDate && Number(invoice.id) < invoiceId));
}

export async function describeInvoiceEffects(entry: CatalogEntry, params: Readonly<Record<string, string>>, body: UnknownRecord, read: Read): Promise<InvoiceEffects> {
  const isInvoiceSave = entry.id === "billing_invoice_create" || entry.id === "billing_invoice_update";
  if (!isInvoiceSave || body.chargeId === undefined || body.chargeId === null) return { ok: true, lines: [] };
  const reply = await read("/api/v1/dev/billing");
  if (reply.status !== 200) return { ok: false, status: reply.status };
  const billing = asRecord(reply.body);
  const charge = asRecordList(billing.charges).find((candidate) => Number(candidate.id) === Number(body.chargeId));
  if (!charge) return { ok: true, lines: [] };
  const name = describeCharge(charge);
  const lines: Sentence[] = [];
  const invoiceId = params.id ? Number(params.id) : Number.MAX_SAFE_INTEGER;
  if (isNewest(asRecordList(billing.invoices), Number(charge.id), invoiceId, asText(body.invoiceDate))) {
    lines.push(say`Also changes the charge ${name}, because this is its newest invoice: amount ${showMoney(charge.amount, charge.currency)} → ${showMoney(body.total, body.currency)}, checked on ${charge.checkedOn ? showDay(charge.checkedOn) : own("(empty)")} → ${showDay(body.invoiceDate)}.`);
  } else {
    lines.push(say`The amount of the charge ${name} stays ${showMoney(charge.amount, charge.currency)}: a newer invoice is on file for it.`);
  }
  const statementLine = asRecordList(billing.lines).find((line) => body.statementLineId !== null && Number(line.id) === Number(body.statementLineId));
  if (statementLine && asText(charge.registerId) && statementLine.registerId !== charge.registerId) {
    lines.push(say`Also matches the card statement line of ${showDay(statementLine.txnDate)}, ${asText(statementLine.description)}, ${showMoney(statementLine.amountMyr, "MYR")} to that charge${asText(statementLine.registerId) ? say`, instead of ${asText(statementLine.registerId)}` : say``}.`);
  }
  const knownRefs = new Set(asRecordList(billing.projectRefs).map((projectRef) => asText(projectRef.ref)));
  const newRefs = [...new Set(asRecordList(body.lines).map((line) => asText(line.projectRef).trim()).filter((ref) => ref && !knownRefs.has(ref)))];
  if (newRefs.length) lines.push(say`Also adds the project ${own(newRefs.length === 1 ? "ID" : "IDs")} ${joinSentences(newRefs.map((ref) => say`${ref}`))} under that charge.`);
  return { ok: true, lines };
}
