import type { BillingData as Data } from "../../api/client";

export const NO_STATEMENT = "No statement yet";

const malaysiaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" });
export const thisMonth = () => malaysiaDay.format(Date.now()).slice(0, 7);

// With no card statement line, what was paid that month is not known, which is not zero.
export const hasStatement = (lines: Data["lines"], month: string) => lines.some((line) => line.txnDate.startsWith(month));

export const latestStatementMonth = (lines: Data["lines"]) => lines.map((line) => line.txnDate.slice(0, 7)).sort().at(-1);

export function listBillingMonths(data: Pick<Data, "lines" | "usage" | "moduleUsage" | "invoices">): string[] {
  const months = [
    thisMonth(),
    ...data.lines.map((line) => line.txnDate.slice(0, 7)),
    ...data.usage.map((usageRow) => usageRow.month),
    ...data.moduleUsage.map((usageRow) => usageRow.month),
    ...data.invoices.map((invoice) => invoice.invoiceDate.slice(0, 7)),
  ];
  return [...new Set(months.filter(Boolean))].sort().reverse();
}
