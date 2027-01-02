import { todayInMalaysia } from "../../lib/use-today";

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
function parseDate(text: string): string | null {
  text = text.trim();
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) return `${match[1]}-${match[2]!.padStart(2, "0")}-${match[3]!.padStart(2, "0")}`;
  match = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/); // Malaysian banks write day first
  if (match) return `${match[3]!.length === 2 ? `20${match[3]}` : match[3]}-${match[2]!.padStart(2, "0")}-${match[1]!.padStart(2, "0")}`;
  match = text.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-](\d{2,4})$/);
  if (match && MONTHS[match[2]!.toLowerCase()]) return `${match[3]!.length === 2 ? `20${match[3]}` : match[3]}-${MONTHS[match[2]!.toLowerCase()]}-${match[1]!.padStart(2, "0")}`;
  return null;
}
function parseAmount(text: string): number | null {
  const credit = /CR\b|^\(.*\)$|^-/i.test(text.trim());
  const amount = Number(text.replace(/RM|MYR|CR|DR|[(),\s-]/gi, ""));
  if (!text.trim() || !Number.isFinite(amount)) return null;
  return credit ? -amount : amount;
}
function splitRow(line: string): string[] {
  if (line.includes("\t")) return line.split("\t");
  const out: string[] = [];
  let currentCell = "";
  let quoted = false;
  for (const character of line) {
    if (character === '"') quoted = !quoted;
    else if (character === "," && !quoted) {
      out.push(currentCell);
      currentCell = "";
    } else currentCell += character;
  }
  out.push(currentCell);
  return out;
}

// PDF-copied rows: "24 SEP DESC SG 692.36" (no year) or "12/09/26 14/09/26 DESC USD152.26 627.05"; wrapped rows are rejoined.
const DATE = String.raw`\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3}(?:\s+\d{4})?`;
const PDF_ROW = new RegExp(String.raw`^(${DATE})(?:\s+(?:${DATE}))?\s+(.+)$`);
const AMOUNT = /^(\(?-?[\d,]+\.\d{2}\)?(?:\s*CR)?)$/i;
const ENDS_AMOUNT = /\s(\(?-?[\d,]+\.\d{2}\)?(?:\s*CR)?)$/i;
const FOREIGN = /^([A-Z]{3})\s?([\d,]+\.\d{2})$/;
const ENDS_FOREIGN = /\s([A-Z]{3})\s?([\d,]+\.\d{2})$/;

function pdfDate(text: string): string | null {
  const match = text.match(/^(\d{1,2})\s+([A-Za-z]{3})$/);
  const month = match && MONTHS[match[2]!.toLowerCase()];
  if (!match || !month) return parseDate(text);
  const day = match[1]!.padStart(2, "0");
  const year = Number(today().slice(0, 4));
  return `${`${year}-${month}-${day}` > today() ? year - 1 : year}-${month}-${day}`;
}

type Pending = { txnDate: string; description: string; amountMyr: number | null; notes: string };
function pdfRow(line: string): Pending | null {
  const match = line.match(PDF_ROW);
  const date = match && pdfDate(match[1]!.replace(/\s+/g, " "));
  if (!match || !date) return null;
  let rest = match[2]!;
  let amountMyr: number | null = null;
  let notes = "";
  const amount = rest.match(ENDS_AMOUNT);
  if (amount) {
    amountMyr = parseAmount(amount[1]!);
    rest = rest.slice(0, amount.index).trim();
    const foreign = rest.match(ENDS_FOREIGN);
    if (foreign) {
      notes = `${foreign[1]} ${foreign[2]}`;
      rest = rest.slice(0, foreign.index).trim();
    }
  }
  return rest ? { txnDate: date, description: rest, amountMyr, notes } : null;
}

type Parsed = { txnDate: string; description: string; amountMyr: number; notes: string };
export function parseStatement(text: string): { rows: Parsed[]; skipped: number } {
  const rows: Parsed[] = [];
  let skipped = 0;
  let open: Pending | null = null; // a wrapped row still waiting for its ringgit amount
  const close = () => {
    if (open) skipped += 1;
    open = null;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const foreign = line.match(FOREIGN);
    const last = rows[rows.length - 1];
    if (foreign && (open || (last && !last.notes))) {
      (open ?? last!).notes = `${foreign[1]} ${foreign[2]}`;
      continue;
    }
    const amount = open && AMOUNT.test(line) ? parseAmount(line) : null;
    if (open && amount !== null) {
      rows.push({ ...open, amountMyr: amount });
      open = null;
      continue;
    }
    close();
    const cells = splitRow(line).map((c) => c.trim());
    const date = parseDate(cells[0] ?? "");
    const csvAmount = parseAmount(cells[cells.length - 1] ?? "");
    const description = cells.slice(1, -1).join(" ").trim();
    if (date && csvAmount !== null && description) {
      rows.push({ txnDate: date, description, amountMyr: csvAmount, notes: "" });
      continue;
    }
    const row = pdfRow(line);
    if (!row) skipped += 1;
    else if (row.amountMyr === null) open = row;
    else rows.push({ ...row, amountMyr: row.amountMyr });
  }
  close();
  return { rows, skipped };
}

export const today = () => todayInMalaysia();
