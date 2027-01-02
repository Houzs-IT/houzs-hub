import type { BillingData as Data, ChargeRow } from "../../api/client";
import { money } from "../../lib/format";
import { buildXlsx, type Cell, type Sheet } from "./xlsx";
import { areaRank, BILLED, featureArea, moduleLabel, NONE, sharesOf, STATUS } from "./BillingCharge";
import { hasStatement, NO_STATEMENT } from "./billing-months";
import { allSystemsOf, fixedPerMonth, live, type T, type Unmatched } from "./billing-systems-data";
import { monthName, monthOf } from "./BillingStatements";

export type ExportInput = {
  data: Data;
  month: string;
  before: string;
  paid: (c: ChargeRow, m: string) => number;
  totalsFor: (code: string) => T;
  unmatched: Unmatched;
};

const change = (now: number, before: number) => (now && before ? now / before - 1 : null);
const head = (labels: string[]): Cell[] => labels.map((v) => ({ v, s: "head" }));
const paidCell = (data: Data, month: string, amount: number | null, style: "rm" | "rmBold" = "rm"): Cell => (hasStatement(data.lines, month) ? { v: amount, s: style } : NO_STATEMENT);

function summary({ data, month, before, totalsFor, unmatched }: ExportInput): Sheet {
  const { rows, all, services, noSystem, notChecked, toConfirm } = allSystemsOf(data, month, totalsFor, unmatched);
  const monthLabel = monthName(month);
  return {
    name: "Summary",
    widths: [30, 12, 20, 20, 10, 20, 20, 22, 12],
    rows: [
      [{ v: `System billing - ${monthLabel}`, s: "title" }],
      [{ v: `Exported ${new Date().toLocaleString("en-MY")} from the Houzs IT Hub. Amounts paid are from the card statements; fixed plans from each charge's latest bill.`, s: "note" }],
      [],
      [{ v: `Paid in ${monthLabel}`, s: "bold" }, paidCell(data, month, all.paid), "on the company cards"],
      [{ v: "Fixed plans a month", s: "bold" }, { v: all.usd, s: "usd" }, all.myr ? { v: all.myr, s: "rm" } : null, "from latest bills, yearly ones ÷ 12"],
      [{ v: "Per credit / per use", s: "bold" }, paidCell(data, month, all.use), `paid in ${monthLabel}`],
      [{ v: "Not checked", s: "bold" }, hasStatement(data.lines, month) ? notChecked : NO_STATEMENT, `statement lines in ${monthLabel} with no invoice${noSystem ? ` · ${noSystem} charge(s) with no system` : ""}`],
      [],
      [{ v: "By system", s: "bold" }],
      head(["System", "Services", `Paid ${monthLabel} (RM)`, `${monthName(before)} (RM)`, "Change", "Fixed a month (USD)", "Fixed a month (RM)", "Per credit / use (RM)", "To confirm"]),
      ...rows.map(({ name, t }): Cell[] => [
        name,
        t.services,
        paidCell(data, month, t.paid),
        paidCell(data, before, t.before),
        { v: change(t.paid, t.before), s: "pct" },
        { v: t.usd, s: "usd" },
        { v: t.myr, s: "rm" },
        paidCell(data, month, t.use),
        t.open || null,
      ]),
      ["Statement lines not matched", unmatched.lines || null, paidCell(data, month, unmatched.now), paidCell(data, before, unmatched.before)],
      [
        { v: "Total", s: "bold" },
        { v: services, s: "bold" },
        paidCell(data, month, all.paid, "rmBold"),
        paidCell(data, before, all.before, "rmBold"),
        { v: change(all.paid, all.before), s: "pctBold" },
        { v: all.usd, s: "usdBold" },
        { v: all.myr, s: "rmBold" },
        paidCell(data, month, all.use, "rmBold"),
        { v: toConfirm, s: "bold" },
      ],
    ],
  };
}

function vendors({ data, month, before, paid, unmatched }: ExportInput): Sheet {
  const short = (monthKey: string) => monthName(monthKey).split(" ")[0]!;
  const groups = new Map<string, ChargeRow[]>();
  for (const charge of data.charges) {
    const vendor = charge.vendor.trim() || "No vendor";
    groups.set(vendor, [...(groups.get(vendor) ?? []), charge]);
  }
  const sum = (chargeList: ChargeRow[], getAmount: (charge: ChargeRow) => number) => chargeList.reduce((a, charge) => a + getAmount(charge), 0);
  const fixed = (usd: number, myr: number, bold = false): Cell => {
    if (usd && myr) return { v: `${money(usd)} + ${money(myr, "MYR")}`, s: bold ? "rightBold" : "right" };
    if (usd) return { v: usd, s: bold ? "usdBold" : "usd" };
    if (myr) return { v: myr, s: bold ? "rmBold" : "rm" };
    return { v: "-", s: bold ? "rightBold" : "right" };
  };
  const vendorRows = [...groups]
    .map(([vendor, vendorCharges]) => ({
      vendor,
      vendorCharges,
      now: sum(vendorCharges, (charge) => paid(charge, month)),
      was: sum(vendorCharges, (charge) => paid(charge, before)),
      usd: sum(vendorCharges, (charge) => fixedPerMonth(charge).usd),
      myr: sum(vendorCharges, (charge) => fixedPerMonth(charge).myr),
    }))
    // Only cancelled charges and nothing paid in either month: nothing to report.
    .filter((v) => v.vendorCharges.some(live) || v.now || v.was)
    .sort((x, y) => y.now - x.now || x.vendor.localeCompare(y.vendor));
  const total = vendorRows.reduce((a, v) => a + v.now, unmatched.now);
  const totalBefore = vendorRows.reduce((a, v) => a + v.was, unmatched.before);
  const share = (amount: number): Cell => (total && amount ? { v: amount / total, s: "pct" } : { v: "-", s: "right" });

  const rows: Cell[][] = [
    [{ v: `By vendor - ${monthName(month)}`, s: "title" }],
    [],
    head(["Vendor", `Paid ${short(month)}`, "Share", short(before), "Fixed a month"]),
    ...vendorRows.map((v): Cell[] => [v.vendor, paidCell(data, month, v.now), share(v.now), paidCell(data, before, v.was), fixed(v.usd, v.myr)]),
  ];
  if (unmatched.now || unmatched.before) rows.push(["Statement lines not matched", paidCell(data, month, unmatched.now), share(unmatched.now), paidCell(data, before, unmatched.before), { v: "-", s: "right" }]);
  rows.push([
    { v: `Total, all ${vendorRows.length} vendors`, s: "bold" },
    paidCell(data, month, total, "rmBold"),
    null,
    paidCell(data, before, totalBefore, "rmBold"),
    fixed(sum(vendorRows.flatMap((v) => v.vendorCharges), (charge) => fixedPerMonth(charge).usd), sum(vendorRows.flatMap((v) => v.vendorCharges), (charge) => fixedPerMonth(charge).myr), true),
  ]);
  return { name: "By vendor", widths: [34, 16, 9, 16, 24], rows };
}

function charges({ data, month, before, paid }: ExportInput): Sheet {
  const systemName = (code: string) => (code === NONE ? "No system yet" : (data.systems.find((s) => s.code === code)?.name ?? code));
  const rows = [...data.charges].sort((a, b) => a.registerId.localeCompare(b.registerId) || a.vendor.localeCompare(b.vendor));
  return {
    name: "Charges",
    widths: [9, 14, 40, 24, 30, 14, 36, 28, 20, 12, 12, 9, 12, 18, 18],
    rows: [
      head(["Sheet ID", "Vendor", "What it is for", "System", "Shared", "Module", "Project / API ID", "Key name", "Billing", "Card", "Latest bill", "Currency", "Status", `Paid ${monthName(month)} (RM)`, `Paid ${monthName(before)} (RM)`]),
      ...rows.map((charge): Cell[] => {
        const shares = sharesOf(charge, data, month);
        const system = charge.splitByUsage ? "Shared, split by usage" : shares.length > 1 ? "Shared, split by %" : systemName(shares[0]?.code ?? NONE);
        const shared = shares.length > 1 ? shares.map((s) => `${systemName(s.code)} ${Math.round(s.part * 1000) / 10}%`).join(" · ") : "";
        return [
          charge.registerId,
          charge.vendor,
          charge.usedFor,
          system,
          shared,
          charge.module || "Whole system",
          charge.projectRef,
          charge.keyName,
          BILLED[charge.billed],
          charge.card,
          charge.amount === null ? null : { v: charge.amount, s: "num" },
          charge.amount === null ? "" : charge.currency,
          STATUS[charge.status].label,
          paidCell(data, month, paid(charge, month) || null),
          paidCell(data, before, paid(charge, before) || null),
        ];
      }),
    ],
  };
}

function aiUsage({ data, month }: ExportInput): Sheet {
  const systemName = (code: string) => data.systems.find((s) => s.code === code)?.name ?? (code || "Not set");
  const workspaces = data.workspaces.filter((workspace) => workspace.vendor === "Anthropic");
  const usdOf = (id: string) => data.usage.filter((u) => u.vendor === "Anthropic" && u.month === month && u.workspaceId === id).reduce((a, u) => a + u.usd, 0);
  const total = workspaces.reduce((a, workspace) => a + usdOf(workspace.workspaceId), 0);
  const rows: Cell[][] = [
    [{ v: `Anthropic cost, ${monthName(month)}`, s: "title" }],
    [{ v: "Each workspace's total is Anthropic's real cost. Modules split it by the system's own log of its AI calls.", s: "note" }],
    [],
    head(["Workspace / module / feature", "System", "Calls", "Cost (USD)", "Share"]),
  ];
  for (const workspace of workspaces) {
    const cost = usdOf(workspace.workspaceId);
    if (!cost) continue;
    rows.push([{ v: workspace.name || "Default workspace", s: "bold" }, systemName(workspace.systemCode), null, { v: cost, s: "usdBold" }, { v: total ? cost / total : null, s: "pctBold" }]);
    const est = data.moduleUsage.filter((m) => m.vendor === "Anthropic" && m.sourceSystem === workspace.systemCode && m.month === month);
    const estTotal = est.reduce((a, m) => a + m.usd, 0);
    if (!workspace.systemCode || estTotal <= 0) continue;
    const groups = new Map<string, typeof est>();
    for (const m of est) groups.set(`${m.systemCode}|${featureArea(m.module)}`, [...(groups.get(`${m.systemCode}|${featureArea(m.module)}`) ?? []), m]);
    const usdOf2 = (items: typeof est) => items.reduce((x, m) => x + m.usd, 0);
    for (const [groupKey, items] of [...groups].sort(([a, x], [b, y]) => areaRank(a.split("|")[1]!) - areaRank(b.split("|")[1]!) || usdOf2(y) - usdOf2(x))) {
      const [sys, area] = groupKey.split("|") as [string, string];
      const calls = items.reduce((x, m) => x + m.calls, 0);
      rows.push([`    ${area}`, systemName(sys), calls, { v: (cost * usdOf2(items)) / estTotal, s: "usd" }, { v: usdOf2(items) / estTotal, s: "pct" }]);
      for (const m of [...items].sort((a, b) => b.usd - a.usd)) {
        rows.push([`        ${moduleLabel(m.module)}`, systemName(m.systemCode), m.calls, { v: (cost * m.usd) / estTotal, s: "usd" }, { v: m.usd / estTotal, s: "pct" }]);
      }
    }
  }
  rows.push([{ v: "Total", s: "bold" }, null, null, { v: total, s: "usdBold" }, { v: total ? 1 : null, s: "pctBold" }]);
  return { name: "AI usage", widths: [36, 16, 8, 14, 9], rows };
}

function invoices({ data, month }: ExportInput): Sheet {
  const monthInvoices = data.invoices.filter((i) => monthOf(i.invoiceDate) === month).sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate));
  const lineById = new Map(data.lines.map((line) => [line.id, line]));
  const regOf = (id: number | null) => data.charges.find((c) => c.id === id)?.registerId ?? "";
  const ids = new Set(monthInvoices.map((i) => i.id));
  const projects = data.invoiceLines.filter((invoiceLine) => ids.has(invoiceLine.invoiceId) && invoiceLine.projectRef && invoiceLine.kind === "charge");
  const rows: Cell[][] = [
    head(["Vendor", "Invoice no.", "Invoice date", "Charge", "Amount", "Currency", "Card line (RM)", "Card line date", "Matched"]),
    ...monthInvoices.map((i): Cell[] => {
      const line = i.statementLineId ? lineById.get(i.statementLineId) : undefined;
      return [i.vendor, i.invoiceNo, i.invoiceDate, regOf(i.chargeId), { v: i.total, s: "num" }, i.currency, line ? { v: line.amountMyr, s: "rm" } : null, line?.txnDate ?? "", line ? "Yes" : "Not found yet"];
    }),
  ];
  if (projects.length) {
    const invNo = new Map(monthInvoices.map((i) => [i.id, i]));
    rows.push([], [{ v: "Project lines on these invoices", s: "bold" }], head(["Invoice no.", "Project ID", "Project name", "In use", "Amount", "Currency"]));
    // An invoice lists a project once per item (compute, storage...); one row per project.
    const sums = new Map<string, { invoiceId: number; ref: string; amount: number }>();
    for (const invoiceLine of projects) {
      const sumKey = `${invoiceLine.invoiceId}|${invoiceLine.projectRef}`;
      const projectSum = sums.get(sumKey) ?? { invoiceId: invoiceLine.invoiceId, ref: invoiceLine.projectRef, amount: 0 };
      projectSum.amount += invoiceLine.amount;
      sums.set(sumKey, projectSum);
    }
    for (const projectSum of sums.values()) {
      const projectRef = data.projectRefs.find((x) => x.ref === projectSum.ref);
      const inv = invNo.get(projectSum.invoiceId)!;
      rows.push([inv.invoiceNo, projectSum.ref, projectRef?.name || "Not named", projectRef && !projectRef.inUse ? "No" : "Yes", { v: projectSum.amount, s: "num" }, inv.currency]);
    }
  }
  if (!monthInvoices.length) rows.push([{ v: `No invoices dated ${monthName(month)}.`, s: "note" }]);
  return { name: "Invoices", widths: [14, 22, 26, 10, 12, 10, 16, 14, 14], rows };
}

function statementLines({ data, month }: ExportInput): Sheet {
  const monthLines = data.lines.filter((line) => monthOf(line.txnDate) === month).sort((a, b) => a.txnDate.localeCompare(b.txnDate) || a.id - b.id);
  const byRegister = new Map(data.charges.filter((charge) => charge.registerId).map((charge) => [charge.registerId, charge]));
  const invoiceOf = new Map(data.invoices.filter((i) => i.statementLineId).map((i) => [i.statementLineId!, i.invoiceNo]));
  return {
    name: "Statement lines",
    widths: [12, 8, 40, 14, 10, 16, 18, 16, 30],
    rows: [
      head(["Date", "Card", "Description", "Amount (RM)", "Charge", "Vendor", "Invoice", "Checked by hand", "Notes"]),
      ...monthLines.map((line): Cell[] => {
        const charge = byRegister.get(line.registerId);
        return [line.txnDate, line.card, line.description, { v: line.amountMyr, s: "rm" }, charge ? line.registerId : "(not matched)", charge?.vendor ?? "", invoiceOf.get(line.id) ?? "", line.checkedByHand ? "Yes" : "No", line.notes];
      }),
      ...(monthLines.length ? [] : [[{ v: `No card statement lines in ${monthName(month)}.`, s: "note" } as Cell]]),
    ],
  };
}

export function billingWorkbook(input: ExportInput): Sheet[] {
  return [summary(input), vendors(input), charges(input), aiUsage(input), invoices(input), statementLines(input)];
}

export function downloadBillingExport(input: ExportInput) {
  const blob = buildXlsx(billingWorkbook(input));
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `System billing - ${monthName(input.month)}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
