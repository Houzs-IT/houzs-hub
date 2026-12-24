// The System billing lists export_excel can give besides tickets. Each is read through its page's own route, so the page's
// own permission decides who gets it.
import type { ExportColumn } from "./daily-tools.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";

type ListSpec = { path: string; title: string; dateField?: string; columns: ExportColumn[]; readRows: (reply: UnknownRecord) => UnknownRecord[] };

// The words the billing pages show for the stored codes.
const STATUS_WORDS: Record<string, string> = { confirmed: "Confirmed", to_confirm: "To confirm", to_fill_in: "To fill in", not_active: "Not active", cancelled: "Cancelled" };
const BILLED_WORDS: Record<string, string> = { monthly: "Monthly", yearly: "Yearly", credit: "Per credit", usage: "Per use" };
const ACCOUNT_WORDS: Record<string, string> = { yes: "Moved", partly: "Partly", not_yet: "Not yet", cant_move: "Can't move" };
const showWord = (words: Record<string, string>, code: unknown): string => words[asText(code)] ?? asText(code);

const systemNames = (reply: UnknownRecord): Map<string, string> => new Map(asRecordList(reply.systems).map((system) => [asText(system.code), asText(system.name)]));

function readCharges(reply: UnknownRecord): UnknownRecord[] {
  const names = systemNames(reply);
  const nameSystem = (code: unknown) => names.get(asText(code)) ?? asText(code);
  const describeSystem = (charge: UnknownRecord): string => {
    if (Number(charge.splitByUsage)) return "Shared by usage: the shares change each month, see System billing";
    const splits = asRecordList(charge.splits);
    return splits.length ? splits.map((split) => `${nameSystem(split.systemCode)} ${asText(split.percent)}%`).join(", ") : nameSystem(charge.systemCode);
  };
  return asRecordList(reply.charges).map((charge) => ({ ...charge, system: describeSystem(charge), status: showWord(STATUS_WORDS, charge.status), billed: showWord(BILLED_WORDS, charge.billed) }));
}

function readInvoices(reply: UnknownRecord): UnknownRecord[] {
  const charges = new Map(asRecordList(reply.charges).map((charge) => [Number(charge.id), charge]));
  const lines = new Map(asRecordList(reply.lines).map((line) => [Number(line.id), line]));
  return asRecordList(reply.invoices).map((invoice) => {
    const line = invoice.statementLineId ? lines.get(Number(invoice.statementLineId)) : undefined;
    const charge = charges.get(Number(invoice.chargeId));
    return { ...invoice, chargeSheetId: charge?.registerId, usedFor: charge?.usedFor, paidMyr: line?.amountMyr, paidOn: line?.txnDate };
  });
}

export const BILLING_LISTS: Record<string, ListSpec> = {
  charges: {
    path: "/api/v1/dev/billing",
    title: "Charges",
    readRows: readCharges,
    columns: [
      { key: "id", header: "No.", kind: "number" },
      { key: "registerId", header: "Sheet ID" },
      { key: "vendor", header: "Vendor" },
      { key: "usedFor", header: "What it is for" },
      { key: "system", header: "System" },
      { key: "company", header: "Company" },
      { key: "plan", header: "Plan" },
      { key: "amount", header: "Latest bill", kind: "money" },
      { key: "currency", header: "Currency" },
      { key: "billed", header: "Billed" },
      { key: "card", header: "Card" },
      { key: "status", header: "Status" },
      { key: "checkedOn", header: "Checked on", kind: "date" },
    ],
  },
  invoices: {
    path: "/api/v1/dev/billing",
    title: "Invoices",
    dateField: "invoiceDate",
    readRows: readInvoices,
    columns: [
      { key: "id", header: "No.", kind: "number" },
      { key: "vendor", header: "Vendor" },
      { key: "invoiceNo", header: "Invoice no." },
      { key: "invoiceDate", header: "Invoice date", kind: "date" },
      { key: "total", header: "Total", kind: "money" },
      { key: "currency", header: "Currency" },
      { key: "chargeSheetId", header: "Charge" },
      { key: "usedFor", header: "What it is for" },
      { key: "paidMyr", header: "Card line (RM)", kind: "money" },
      { key: "paidOn", header: "Card line date", kind: "date" },
    ],
  },
  accounts: {
    path: "/api/v1/dev/accounts",
    title: "Account ownership",
    readRows: (reply) => asRecordList(reply.accounts).map((account) => ({ ...account, status: showWord(ACCOUNT_WORDS, account.status) })),
    columns: [
      { key: "id", header: "No.", kind: "number" },
      { key: "name", header: "Account" },
      { key: "vendor", header: "Vendor" },
      { key: "companies", header: "Companies" },
      { key: "mainOwner", header: "Main owner" },
      { key: "itAccess", header: "IT access" },
      { key: "billsTo", header: "Bills to" },
      { key: "status", header: "Status" },
      { key: "nextStep", header: "Next step" },
    ],
  },
};

const isGiven = (value: unknown): boolean => value !== undefined && value !== null && value !== "";

// A ticket filter cannot narrow these lists, so it is refused instead of giving the whole list as if it had.
export function refuseListFilters(list: string, args: UnknownRecord): string | null {
  const allowed = ["list", "fields", "part", ...(BILLING_LISTS[list].dateField ? ["from", "to"] : [])];
  const extra = Object.keys(args).filter((name) => isGiven(args[name]) && !allowed.includes(name));
  return extra.length ? `The ${list} list cannot be filtered by ${extra.join(", ")}. Leave ${extra.length === 1 ? "it" : "them"} out to get the whole list.` : null;
}

export function readListRows(list: string, reply: unknown, from: string, to: string): UnknownRecord[] {
  const { dateField, readRows } = BILLING_LISTS[list];
  const rows = readRows(asRecord(reply));
  return dateField ? rows.filter((row) => (!from || asText(row[dateField]) >= from) && (!to || asText(row[dateField]) <= to)) : rows;
}
