
export type InvoiceLineKind = "charge" | "tax" | "discount" | "rounding";
export type ReadLine = { description: string; projectRef: string; amount: number; kind: InvoiceLineKind };
export type ReadInvoice = {
  vendor: string;
  invoiceNo: string;
  invoiceDate: string;
  periodFrom: string | null;
  periodTo: string | null;
  billTo: string;
  total: number | null;
  currency: "USD" | "MYR";
  lines: ReadLine[];
  warnings: string[];
};

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
const VENDORS: [RegExp, string][] = [
  [/Supabase Pte/i, "Supabase"],
  [/Cloudflare, Inc/i, "Cloudflare"],
  [/Anthropic, PBC/i, "Anthropic"],
  [/Channex\.io/i, "Channex"],
];
const VENDOR_MAIL = /@(supabase|cloudflare|anthropic|stripe)\./i;
const PROJECT_REF = /^[a-z]{20}$/; // Supabase project IDs
const AMT = String.raw`([\d,]+\.\d{2})`;
const num = (s: string) => Number(s.replace(/,/g, ""));

function date(text: string): string | null {
  let match = text.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  if (match && MONTHS[match[1]!.toLowerCase()]) return `${match[3]}-${MONTHS[match[1]!.toLowerCase()]}-${match[2]!.padStart(2, "0")}`;
  match = text.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/);
  if (match && MONTHS[match[2]!.toLowerCase()]) return `${match[3]}-${MONTHS[match[2]!.toLowerCase()]}-${match[1]!.padStart(2, "0")}`;
  match = text.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  return match ? `${match[3]}-${match[2]!.padStart(2, "0")}-${match[1]!.padStart(2, "0")}` : null;
}

// Unmapped PDF font glyphs arrive as control characters standing for hyphens, dashes and brackets: read as spaces.
const clean = (line: string) => line.replace(/[\u0000-\u001f�]/g, " ").replace(/\s+$/, "");

export function readInvoiceText(text: string): ReadInvoice {
  const rows = text.split("\n").map(clean).filter((line) => line.trim());
  const all = rows.join("\n");
  const out: ReadInvoice = { vendor: "", invoiceNo: "", invoiceDate: "", periodFrom: null, periodTo: null, billTo: "", total: null, currency: "USD", lines: [], warnings: [] };

  out.vendor = VENDORS.find(([re]) => re.test(all))?.[1] ?? "";

  for (const row of rows) {
    const no = row.match(/Invoice\s+(?:number|no\.?|#)\s*:?\s+(.+)$/i);
    if (no && !out.invoiceNo) out.invoiceNo = no[1]!.trim().replace(/\s+/g, "-");
    const dateMatch = row.match(/(?:Invoice date|Date of issue|Invoice Date)\s*:?\s+(.+)$/i);
    if (dateMatch && !out.invoiceDate) out.invoiceDate = date(dateMatch[1]!) ?? "";
    const periodMatch = row.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})\W+([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s+(\d{4})/);
    if (periodMatch && !out.periodFrom && MONTHS[periodMatch[1]!.toLowerCase()] && MONTHS[periodMatch[3]!.toLowerCase()]) {
      const [m1, m2] = [MONTHS[periodMatch[1]!.toLowerCase()]!, MONTHS[periodMatch[3]!.toLowerCase()]!];
      const y2 = Number(periodMatch[5]);
      out.periodFrom = `${m1 > m2 ? y2 - 1 : y2}-${m1}-${periodMatch[2]!.padStart(2, "0")}`;
      out.periodTo = `${y2}-${m2}-${periodMatch[4]!.padStart(2, "0")}`;
    }
    const totalMatch = row.match(new RegExp(String.raw`^Amount due\s+(RM|MYR|USD|\$)\s?${AMT}`, "i"));
    if (totalMatch) {
      out.total = num(totalMatch[2]!);
      out.currency = /RM|MYR/i.test(totalMatch[1]!) ? "MYR" : "USD";
    }
  }

  // The billing email tells apart two accounts with the same holder name.
  const at = rows.findIndex((row) => /Bill to/i.test(row));
  if (at >= 0) {
    const after = rows[at]!.replace(/^.*Bill to:?/i, "").trim();
    const next = rows[at + 1] ?? "";
    const name = after && !/Invoice/i.test(after) ? after : (next.split(/\s{2,}/).pop() ?? "").trim();
    const mail = all.match(/[\w.+-]+@[\w-]+\.[\w.]+/g)?.find((address) => !VENDOR_MAIL.test(address)) ?? "";
    out.billTo = [name, mail].filter(Boolean).join(" · ");
  }

  if (out.vendor === "Channex") readChannexHeader(rows, out);

  out.lines = readLines(rows);
  // Channex prints a Type column between the description and the quantity.
  if (out.vendor === "Channex") out.lines = out.lines.map((line) => ({ ...line, description: line.description.replace(/\s+(Subscription|Usage)$/, "") }));
  const sum = out.lines.reduce((a, l) => a + l.amount, 0);
  if (out.total !== null) {
    const diff = Math.round((out.total - sum) * 100) / 100;
    // Vendors round each line, so the lines can be a cent or two off their own total.
    if (out.lines.length && diff !== 0 && Math.abs(diff) <= 0.05) out.lines.push({ description: "Rounding", projectRef: "", amount: diff, kind: "rounding" });
    else if (!out.lines.length || diff !== 0) {
      if (out.lines.length) out.warnings.push(`The lines came to ${sum.toFixed(2)}, not the total ${out.total.toFixed(2)}, so the invoice is kept as one line.`);
      out.lines = [{ description: out.vendor ? `${out.vendor} invoice` : "Invoice total", projectRef: "", amount: out.total, kind: "charge" }];
    }
  }
  if (!out.vendor) out.warnings.push("Vendor not recognised: pick it.");
  if (!out.invoiceNo) out.warnings.push("Invoice number not found: type it.");
  if (!out.invoiceDate) out.warnings.push("Invoice date not found: type it.");
  if (out.total === null) out.warnings.push("Total not found: type it.");
  out.lines = out.lines.map((l) => ({ ...l, amount: Math.round(l.amount * 100) / 100 }));
  return out;
}

// Channex labels its header "Invoice:", "Date:" and "Total:", beside the address it bills to.
function readChannexHeader(rows: string[], out: ReadInvoice) {
  for (const [index, row] of rows.entries()) {
    const no = row.match(/^(.*?)\s*Invoice:\s+(\S+)/);
    if (no && !out.invoiceNo) {
      out.invoiceNo = no[2]!;
      out.billTo = no[1]!.trim() || rows[index - 1]?.trim() || "";
    }
    const dateMatch = row.match(/\bDate:\s+(.+)$/);
    if (dateMatch && !out.invoiceDate) out.invoiceDate = date(dateMatch[1]!) ?? "";
    const totalMatch = row.match(new RegExp(String.raw`\bTotal:\s+\$${AMT}`));
    if (totalMatch) out.total = num(totalMatch[1]!);
    const periodMatch = row.match(/^(\d{1,2} [A-Za-z]{3} \d{4})\s+-\s+(\d{1,2} [A-Za-z]{3} \d{4})$/);
    if (periodMatch) {
      out.periodFrom = date(periodMatch[1]!);
      out.periodTo = date(periodMatch[2]!);
    }
  }
}

// A Supabase project row can be split across a page break (ID at the bottom of one page, numbers at the top of the next).
function readLines(rows: string[]): ReadLine[] {
  const lines: ReadLine[] = [];
  let product = "";
  let pendingRef = "";
  const row = new RegExp(String.raw`^(.+?)\s{2,}([\d,]+(?:\.\d+)?)\s{2,}\$[\d,]*\.?\d+(?:\s{2,}\d+%)?\s{2,}(-?)\$${AMT}$`);
  const refRest = new RegExp(String.raw`^([\d,]+(?:\.\d+)?)\s{2,}\$[\d,]*\.?\d+(?:\s{2,}\d+%)?\s{2,}(-?)\$${AMT}$`);
  const heading = new RegExp(String.raw`^([A-Za-z][^$]*?)\s{2,}\$${AMT}$`);
  const add = (description: string, projectRef: string, amount: number, kind: InvoiceLineKind) => {
    if (amount !== 0) lines.push({ description, projectRef, amount, kind });
  };

  for (const rowText of rows) {
    const trimmed = rowText.trim();
    if (/^(Subtotal|Total|Amount due|Description\s{2,})/i.test(trimmed)) continue;
    if (PROJECT_REF.test(trimmed)) {
      pendingRef = trimmed;
      continue;
    }
    if (pendingRef) {
      const match = trimmed.match(refRest);
      if (match) {
        add(product, pendingRef, num(match[3]!) * (match[2] ? -1 : 1), "charge");
        pendingRef = "";
        continue;
      }
      if (!/^Page|\d+ of \d+$/i.test(trimmed)) pendingRef = "";
    }
    const tax = trimmed.match(new RegExp(String.raw`^(.*?)\s+\d+(?:\.\d+)?%\s*on\s*\$[\d,.]+\s+\$${AMT}$`, "i"));
    if (tax) {
      add(tax[1]!.replace(/\s+/g, " ").trim() || "Tax", "", num(tax[2]!), "tax");
      continue;
    }
    const disc = trimmed.match(new RegExp(String.raw`^(Discount.*?)\s{2,}-\$${AMT}$`, "i"));
    if (disc) {
      add(product ? `${product}: ${disc[1]}` : disc[1]!, "", -num(disc[2]!), "discount");
      continue;
    }
    const match = trimmed.match(row);
    if (match) {
      // "Workers CPU ms (first 30M are included)" reads as "Workers CPU ms".
      const desc = match[1]!.replace(/\s+/g, " ").replace(/\s*\(?\s*first\b.*included\)?$/i, "").trim();
      const amount = num(match[4]!) * (match[3] ? -1 : 1);
      if (PROJECT_REF.test(desc)) add(product, desc, amount, "charge");
      else add(desc, "", amount, "charge");
      continue;
    }
    const headingMatch = trimmed.match(heading);
    if (headingMatch) product = headingMatch[1]!.replace(/\s+/g, " ").trim();
  }
  return lines;
}
