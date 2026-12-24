// PURE: no database, no network. routes/mcp/group-report.ts calls each system's own `company_report` tool through
// that system's MCP connector, AS THE ADMIN who connected it (their grant, their RBAC there), and hands the answers here.

import { asRecord, type UnknownRecord } from "./coerce.ts";
import { escapeHtml } from "./html.ts";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";

export type CompanyCall = { company: string; args: (month: string) => UnknownRecord; shape: Shape };
export type GroupSystem = { key: string; name: string; mcpUrl: string; calls: CompanyCall[]; isOff?: boolean };
export type Shape = "hookka" | "houzs" | "conts" | "dream_crafter" | "hris";

// company_report args differ per system: Hookka and Conts {period: "month", month}, Houzs and HRIS {period: "YYYY-MM"}.
export const GROUP_SYSTEMS: GroupSystem[] = [
  { key: "hookka", name: "Hookka", mcpUrl: "https://erp.hookka.com/api/mcp", calls: [{ company: "Hookka", shape: "hookka", args: (yearMonth) => ({ period: "month", month: yearMonth }) }] },
  {
    key: "houzs",
    name: "Houzs ERP",
    mcpUrl: "https://erp.houzscentury.com/api/mcp",
    calls: [
      { company: "Houzs Century", shape: "houzs", args: (yearMonth) => ({ period: yearMonth }) },
      { company: "2990s", shape: "houzs", args: (yearMonth) => ({ period: yearMonth, company: "2990" }) },
    ],
  },
  {
    key: "conts",
    name: "The Conts ERP",
    mcpUrl: "https://erp.theconts.com/api/mcp",
    calls: [
      { company: "The Conts", shape: "conts", args: (yearMonth) => ({ period: "month", month: yearMonth }) },
      { company: "Dream Crafter", shape: "dream_crafter", args: (yearMonth) => ({ period: "month", month: yearMonth, company: "Dream Crafter" }) },
    ],
  },
  // HRMS refuses this connection for now. Take isOff away once it accepts it: nothing else needs to change.
  { key: "hris", name: "HRIS", isOff: true, mcpUrl: "https://api.hrms.houzscentury.com/mcp", calls: [{ company: "People (HRIS, every company)", shape: "hris", args: (yearMonth) => ({ period: yearMonth }) }] },
];

// A sign-in belongs to the address it was made at. After a system moves, the old one is never sent to the new address.
export function movedRefusal(system: GroupSystem, signedInAt: string): string | null {
  if (URL.canParse(signedInAt) && new URL(signedInAt).origin === new URL(system.mcpUrl).origin) return null;
  return `${system.name} has moved to a new address. Click Reconnect and sign in there once.`;
}

export const OFF_NOTE = "Not part of the group report for now. Nothing to do here.";
export const systemsInReport = (): GroupSystem[] => GROUP_SYSTEMS.filter((system) => !system.isOff);

export const systemByKey = (key: string): GroupSystem | undefined => GROUP_SYSTEMS.find((system) => system.key === key);

const asRecordList = (value: unknown): UnknownRecord[] => (Array.isArray(value) ? (value as UnknownRecord[]).filter((entry) => entry && typeof entry === "object") : []);
const str = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
// A number only when the system sent one: missing / null / not a number = not available.
const toNumberOrNull = (value: unknown): number | null => (value === null || value === undefined || value === "" || typeof value === "object" || !Number.isFinite(Number(value)) ? null : Number(value));

const YM = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const isMonth = (value: unknown): value is string => typeof value === "string" && YM.test(value);

export function shiftMonth(ym: string, by: number): string {
  const [year, month] = ym.split("-").map(Number) as [number, number];
  const monthIndex = year * 12 + (month - 1) + by;
  return `${Math.floor(monthIndex / 12)}-${String((monthIndex % 12) + 1).padStart(2, "0")}`;
}

const mytParts = (nowMs: number) => {
  const malaysiaTime = new Date(nowMs + MALAYSIA_UTC_OFFSET_MS);
  return { ym: malaysiaTime.toISOString().slice(0, 7), day: malaysiaTime.getUTCDate(), hour: malaysiaTime.getUTCHours() };
};

// The month a manual build may ask for: a whole month up to this one (Malaysia time).
export function validReportMonth(month: unknown, nowMs: number = Date.now()): month is string {
  return isMonth(month) && month <= mytParts(nowMs).ym && month >= "2020-01";
}

// The scheduled report: on the 1st of the month from 09:00 Malaysia time, last month; else null.
export function monthlyDue(nowMs: number = Date.now()): string | null {
  const parts = mytParts(nowMs);
  return parts.day === 1 && parts.hour >= 9 ? shiftMonth(parts.ym, -1) : null;
}

export function monthLabel(ym: string): string {
  const [year, month] = ym.split("-").map(Number) as [number, number];
  return `${["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][month - 1]} ${year}`;
}

export const METRICS = [
  { key: "revenue", label: "Revenue" },
  { key: "grossProfit", label: "Gross profit" },
  { key: "netProfit", label: "Net profit" },
  { key: "cash", label: "Net cash flow" },
  { key: "receivables", label: "Owed to us (AR)" },
  { key: "payables", label: "We owe (AP)" },
  { key: "headcount", label: "Headcount" },
] as const;
export type MetricKey = (typeof METRICS)[number]["key"];
export type Metric = { value: number | null; previous: number | null };
type Metrics = Record<MetricKey, Metric>;

// Only revenue from the books means the same thing everywhere, so only that is added up.
const BOOKS = "from the books";
const REVENUE_FROM: Record<Shape, string> = { hookka: BOOKS, houzs: BOOKS, conts: "reservation income, before owners are paid", dream_crafter: "sales invoices", hris: "" };

// A system that does not report a metric leaves it empty (never 0).
export const DEFINITIONS: Record<MetricKey, string> = {
  revenue: "Sales for the month from the books (Hookka, Houzs, 2990s: the P&L); The Conts: reservation income on the Dashboard; Dream Crafter: sales invoices dated in the month. The group total adds up only revenue from the books.",
  grossProfit: "Revenue minus cost of sales, from the books.",
  netProfit: "Profit after all costs, from the books.",
  cash: "Net cash flow for the month (operating + investing + financing), where the system keeps a cash flow.",
  receivables: "What customers owe today (the AR ageing at the time of the report; no month-before figure).",
  payables: "What we owe suppliers today (the AP ageing at the time of the report; no month-before figure).",
  headcount: "People at the end of the month: Hookka active workers; when HRIS is connected, its staff across every company it holds (not added to Hookka's, the two may overlap).",
};

export type Extra = { label: string; value: string };
export type Normalised = { metrics: Metrics; revenueFrom: string; extras: Extra[]; notes: string[]; rows?: { company: string; cells: Extra[] }[] };

const blank = (): Metrics => Object.fromEntries(METRICS.map((metric) => [metric.key, { value: null, previous: null }])) as Metrics;
const rmText = (amount: number | null) => (amount === null ? "-" : `RM ${amount.toLocaleString("en-MY", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`);

export function normalise(shape: Shape, answer: unknown): Normalised {
  const answerRecord = asRecord(answer);
  const metrics = blank();
  const revenueFrom = REVENUE_FROM[shape];
  const extras: Extra[] = [];
  const notes: string[] = [];
  const setMetric = (key: MetricKey, value: unknown, previous?: unknown) => {
    metrics[key] = { value: toNumberOrNull(value), previous: toNumberOrNull(previous) };
  };
  if (shape === "hookka") {
    const profitAndLoss = asRecord(answerRecord.profitAndLoss);
    const previousPeriod = asRecord(answerRecord.previousPeriod);
    setMetric("revenue", profitAndLoss.revenueRm, previousPeriod.revenueRm);
    setMetric("grossProfit", profitAndLoss.grossProfitRm, previousPeriod.grossProfitRm);
    setMetric("netProfit", profitAndLoss.netProfitRm, previousPeriod.netProfitRm);
    if (answerRecord.cashFlow) setMetric("cash", asRecord(answerRecord.cashFlow).netRm, asRecord(answerRecord.cashFlow).previousNetRm);
    if (answerRecord.receivablesNow) setMetric("receivables", asRecord(answerRecord.receivablesNow).owedToUsRm);
    if (answerRecord.payablesNow) setMetric("payables", asRecord(answerRecord.payablesNow).weOweRm);
    setMetric("headcount", asRecord(answerRecord.headcount).now, asRecord(answerRecord.headcount).previous);
    if (toNumberOrNull(profitAndLoss.grossMarginPct) !== null) extras.push({ label: "Gross margin", value: `${toNumberOrNull(profitAndLoss.grossMarginPct)}%` });
    if (answerRecord.production) extras.push({ label: "Production revenue", value: rmText(toNumberOrNull(asRecord(answerRecord.production).productionRevenueRm)) });
    if (answerRecord.balanceSheet) extras.push({ label: "Inventory at month end", value: rmText(toNumberOrNull(asRecord(answerRecord.balanceSheet).inventoryRm)) });
    if (answerRecord.receivablesNow) extras.push({ label: "Owed to us over 60 days", value: rmText(toNumberOrNull(asRecord(answerRecord.receivablesNow).over60DaysRm)) });
    if (Array.isArray(answerRecord.monthsWithoutFigures) && answerRecord.monthsWithoutFigures.length) notes.push(`No ledger figures yet for ${(answerRecord.monthsWithoutFigures as unknown[]).join(", ")}.`);
    if (answerRecord.estimated) notes.push(str(answerRecord.estimated));
  } else if (shape === "houzs") {
    const profitAndLoss = answerRecord.profitAndLoss === null || answerRecord.profitAndLoss === undefined ? null : asRecord(answerRecord.profitAndLoss);
    if (profitAndLoss) {
      const previousPnl = asRecord(profitAndLoss.previous);
      setMetric("revenue", profitAndLoss.salesRm, previousPnl.salesRm);
      setMetric("grossProfit", profitAndLoss.grossProfitRm, previousPnl.grossProfitRm);
      setMetric("netProfit", profitAndLoss.netProfitRm, previousPnl.netProfitRm);
      if (toNumberOrNull(profitAndLoss.grossMarginPct) !== null) extras.push({ label: "Gross margin", value: `${toNumberOrNull(profitAndLoss.grossMarginPct)}%` });
    } else notes.push("The P&L is not readable with this login (it needs finance access there).");
    if (answerRecord.receivables) setMetric("receivables", asRecord(answerRecord.receivables).totalRm);
    if (answerRecord.payables) setMetric("payables", asRecord(answerRecord.payables).totalRm);
    if (answerRecord.salesOrders) {
      const salesOrders = asRecord(answerRecord.salesOrders);
      extras.push({ label: "Sales orders taken", value: `${rmText(toNumberOrNull(salesOrders.salesRm))}${toNumberOrNull(salesOrders.previousRm) !== null ? ` (month before ${rmText(toNumberOrNull(salesOrders.previousRm))})` : ""}` });
    }
    if (answerRecord.afterSales) extras.push({ label: "Service cases past deadline", value: str(asRecord(answerRecord.afterSales).pastDeadline) });
  } else if (shape === "conts") {
    const headline = asRecord(answerRecord.headline);
    const now = asRecord(headline.thisPeriod);
    const before = asRecord(headline.previous);
    setMetric("revenue", now.reservationIncomeRm, before.reservationIncomeRm);
    if (toNumberOrNull(now.occupancyPct) !== null) extras.push({ label: "Occupancy", value: `${toNumberOrNull(now.occupancyPct)}%${toNumberOrNull(before.occupancyPct) !== null ? ` (month before ${toNumberOrNull(before.occupancyPct)}%)` : ""}` });
    if (toNumberOrNull(now.activeUnits) !== null) extras.push({ label: "Active units", value: str(now.activeUnits) });
    if (answerRecord.ownerStatements) extras.push({ label: "Net payout to owners", value: rmText(toNumberOrNull(asRecord(answerRecord.ownerStatements).netPayoutToOwnersRm)) });
    if (answerRecord.reservations) extras.push({ label: "Reservations / nights", value: `${str(asRecord(answerRecord.reservations).reservations)} / ${str(asRecord(answerRecord.reservations).nights)}` });
    notes.push("The Conts' company report has no P&L lines, so gross and net profit are not reported.");
  } else if (shape === "dream_crafter") {
    const sales = asRecord(answerRecord.sales);
    const purchases = asRecord(answerRecord.purchases);
    if (answerRecord.sales) setMetric("revenue", sales.totalRm, asRecord(sales.previous).totalRm);
    if (answerRecord.purchases) extras.push({ label: "Purchase invoices", value: `${rmText(toNumberOrNull(purchases.totalRm))}${toNumberOrNull(asRecord(purchases.previous).totalRm) !== null ? ` (month before ${rmText(toNumberOrNull(asRecord(purchases.previous).totalRm))})` : ""}` });
    if (toNumberOrNull(answerRecord.grossDifferenceRm) !== null) extras.push({ label: "Sales minus purchases (not gross profit)", value: rmText(toNumberOrNull(answerRecord.grossDifferenceRm)) });
    if (answerRecord.sales) extras.push({ label: "Sales still unpaid (this month's invoices)", value: rmText(toNumberOrNull(sales.stillOpenRm)) });
  } else if (shape === "hris") {
    const group = asRecord(answerRecord.group);
    const people = asRecord(group.people);
    // Start of the month = end of the month before: end − joined + left.
    const end = toNumberOrNull(people.headcountEnd);
    const start = end === null ? null : end - (toNumberOrNull(people.joined) ?? 0) + (toNumberOrNull(people.left) ?? 0);
    setMetric("headcount", end, start);
    const payroll = asRecord(group.payroll);
    if (toNumberOrNull(payroll.employerCostRM) !== null) extras.push({ label: "Payroll, employer cost", value: `${rmText(toNumberOrNull(payroll.employerCostRM))}${toNumberOrNull(asRecord(payroll.previous).employerCostRM) !== null ? ` (month before ${rmText(toNumberOrNull(asRecord(payroll.previous).employerCostRM))})` : ""}` });
    else if (typeof group.payroll === "string") notes.push(`Payroll: ${group.payroll}`);
    if (toNumberOrNull(people.joined) !== null) extras.push({ label: "Joined / left", value: `${toNumberOrNull(people.joined)} / ${toNumberOrNull(people.left) ?? 0}` });
    if (toNumberOrNull(people.turnoverPct) !== null) extras.push({ label: "Turnover", value: `${toNumberOrNull(people.turnoverPct)}%` });
    if (toNumberOrNull(asRecord(group.claims).approvedRM) !== null) extras.push({ label: "Claims approved", value: rmText(toNumberOrNull(asRecord(group.claims).approvedRM)) });
    if (toNumberOrNull(asRecord(group.overtime).approvedHours) !== null) extras.push({ label: "Overtime approved", value: `${toNumberOrNull(asRecord(group.overtime).approvedHours)} h` });
    const rows = asRecordList(answerRecord.companies).map((company) => {
      const companyPeople = asRecord(company.people);
      const companyPayroll = asRecord(company.payroll);
      return {
        company: str(company.company),
        cells: [
          { label: "Headcount", value: toNumberOrNull(companyPeople.headcountEnd) === null ? (typeof company.people === "string" ? "no access" : "-") : str(companyPeople.headcountEnd) },
          { label: "Joined / left", value: toNumberOrNull(companyPeople.joined) === null ? "-" : `${toNumberOrNull(companyPeople.joined)} / ${toNumberOrNull(companyPeople.left) ?? 0}` },
          { label: "Payroll (employer cost)", value: toNumberOrNull(companyPayroll.employerCostRM) === null ? (typeof company.payroll === "string" ? "no access" : "-") : rmText(toNumberOrNull(companyPayroll.employerCostRM)) },
        ],
      };
    });
    return { metrics, revenueFrom, extras, notes, rows };
  }
  return { metrics, revenueFrom, extras, notes };
}

export type Outcome =
  | { status: "ok"; answer: unknown }
  | { status: "not_connected" }
  | { status: "no_access"; message: string }
  | { status: "error"; message: string };

export type CompanySection = { company: string; system: string; status: Outcome["status"]; message: string; data: Normalised | null };

export function answerOf(reply: { content?: { type: string; text?: string }[]; structuredContent?: UnknownRecord; isError?: boolean }): Outcome {
  const replyText = (reply.content ?? []).map((part) => part.text ?? "").join("\n");
  if (reply.isError) return /access|permission|not available to your role|forbidden|not allowed/i.test(replyText) ? { status: "no_access", message: replyText.slice(0, 240) || "No access." } : { status: "error", message: replyText.slice(0, 240) || "The system answered with an error." };
  if (reply.structuredContent && reply.structuredContent.truncated !== true) return { status: "ok", answer: reply.structuredContent };
  try {
    return { status: "ok", answer: JSON.parse(replyText) };
  } catch {
    const jsonStart = replyText.indexOf("{");
    if (jsonStart >= 0) {
      try {
        return { status: "ok", answer: JSON.parse(replyText.slice(jsonStart)) };
      } catch {
        /* fall through */
      }
    }
  }
  return { status: "error", message: "The answer could not be read." };
}

export type GroupReport = {
  month: string;
  previousMonth: string;
  builtAt: string;
  totals: Record<MetricKey, Metric & { companies: number }>;
  companies: CompanySection[];
  systems: { key: string; name: string; status: "connected" | "not_connected" | "partial" | "error" }[];
  leftOut: string[];
};

export function buildGroupReport(month: string, outcomes: Record<string, Record<string, Outcome>>, builtAt: string): GroupReport {
  const companies: CompanySection[] = [];
  const systems: GroupReport["systems"] = [];
  for (const system of systemsInReport()) {
    const systemOutcomes = outcomes[system.key];
    const states: string[] = [];
    for (const call of system.calls) {
      const outcome: Outcome = systemOutcomes?.[call.company] ?? { status: "not_connected" };
      states.push(outcome.status);
      companies.push({
        company: call.company,
        system: system.name,
        status: outcome.status,
        message:
          outcome.status === "not_connected"
            ? `${system.name} is not connected to the group report.`
            : outcome.status === "no_access"
              ? `No access with the connected login: ${outcome.message}`
              : outcome.status === "error"
                ? `${system.name} did not answer: ${outcome.message}`
                : "",
        data: outcome.status === "ok" ? normalise(call.shape, outcome.answer) : null,
      });
    }
    systems.push({ key: system.key, name: system.name, status: !systemOutcomes ? "not_connected" : states.every((state) => state === "ok") ? "connected" : states.some((state) => state === "ok") ? "partial" : "error" });
  }
  // Previous totals only when every company also reports the month before; headcount is not summed (HRIS and Hookka may count the same people).
  const totals = {} as GroupReport["totals"];
  for (const { key } of METRICS) {
    const have = companies.filter((company) => company.data && company.data.metrics[key].value !== null && (key !== "revenue" || company.data.revenueFrom === BOOKS)).map((company) => company.data!.metrics[key]);
    if (key === "headcount") {
      totals[key] = { value: null, previous: null, companies: have.length };
      continue;
    }
    const value = have.length ? round2(have.reduce((sum, metric) => sum + (metric.value ?? 0), 0)) : null;
    const previous = have.length && have.every((metric) => metric.previous !== null) ? round2(have.reduce((sum, metric) => sum + (metric.previous ?? 0), 0)) : null;
    totals[key] = { value, previous, companies: have.length };
  }
  return { month, previousMonth: shiftMonth(month, -1), builtAt, totals, companies, systems, leftOut: GROUP_SYSTEMS.filter((system) => system.isOff).map((system) => system.name) };
}

const round2 = (amount: number) => Math.round(amount * 100) / 100;

export { escapeHtml };
const escapeValue = (value: unknown) => escapeHtml(str(value));

export function fmt(key: MetricKey, amount: number | null): string {
  if (amount === null) return "-";
  return key === "headcount" ? Math.round(amount).toLocaleString("en-MY") : `RM ${amount.toLocaleString("en-MY", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function vsPrevious(key: MetricKey, metric: Metric): string {
  if (metric.value === null) return "";
  if (key === "receivables" || key === "payables") return "today";
  if (metric.previous === null) return "no month-before figure";
  const diff = metric.value - metric.previous;
  const pct = metric.previous !== 0 ? `${diff >= 0 ? "+" : ""}${(Math.round((diff / Math.abs(metric.previous)) * 1000) / 10).toFixed(1)}%` : diff === 0 ? "no change" : "new";
  return `vs ${fmt(key, metric.previous)} (${pct})`;
}

const FONT = "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif";
const TH = "text-align:left;padding:6px 8px;border-bottom:1px solid #D0D7DE;font-size:12px;color:#57606A;font-weight:600;white-space:nowrap";
const TD = "padding:6px 8px;border-bottom:1px solid #EAEEF2;font-size:13px;vertical-align:top";

function cell(key: MetricKey, metric: Metric, remark = ""): string {
  const smallLines = [vsPrevious(key, metric), remark].filter(Boolean).map((line) => `<br><span style="color:#57606A;font-size:11px">${escapeValue(line)}</span>`);
  return `<td style="${TD}">${escapeValue(fmt(key, metric.value))}${smallLines.join("")}</td>`;
}

// Said beside a revenue figure that is not from the books, so nobody reads it as sales.
const describeRevenue = (key: MetricKey, data: Normalised): string => (key === "revenue" && data.metrics.revenue.value !== null && data.revenueFrom !== BOOKS ? data.revenueFrom : "");

const labelMetric = (metric: (typeof METRICS)[number], data: Normalised): string => {
  const source = describeRevenue(metric.key, data);
  return source ? `${metric.label} (${source})` : metric.label;
};

function describeRevenueTotal(report: GroupReport): string {
  const leftOut = report.companies.filter((company) => company.data && describeRevenue("revenue", company.data)).map((company) => company.company);
  return `${BOOKS} only${leftOut.length ? `, without ${leftOut.join(" and ")}` : ""}`;
}

const leftOutLine = (report: GroupReport): string => `Not connected, so not in this report: ${report.leftOut.join(", ")}.`;

export function renderReportHtml(report: GroupReport, options: { hubUrl: string }): string {
  const head = METRICS.map((metric) => `<th style="${TH}">${escapeValue(metric.label)}</th>`).join("");
  const summaryRows = report.companies
    .map((company) => {
      if (!company.data) return `<tr><td style="${TD}"><strong>${escapeValue(company.company)}</strong><br><span style="color:#57606A;font-size:11px">${escapeValue(company.system)}</span></td><td style="${TD};color:#9A6700" colspan="${METRICS.length}">${escapeValue(company.message)}</td></tr>`;
      return `<tr><td style="${TD}"><strong>${escapeValue(company.company)}</strong><br><span style="color:#57606A;font-size:11px">${escapeValue(company.system)}</span></td>${METRICS.map((metric) => cell(metric.key, company.data!.metrics[metric.key], describeRevenue(metric.key, company.data!))).join("")}</tr>`;
    })
    .join("");
  const totalRow = `<tr style="background:#F6F8FA"><td style="${TD}"><strong>Group total</strong><br><span style="color:#57606A;font-size:11px">companies reporting each figure</span></td>${METRICS.map((metric) => {
    const total = report.totals[metric.key];
    if (metric.key === "headcount") return `<td style="${TD};color:#57606A;font-size:11px">not added up across systems</td>`;
    const counted = `${total.companies} compan${total.companies === 1 ? "y" : "ies"}`;
    return cell(metric.key, total, metric.key === "revenue" ? `${counted}, ${describeRevenueTotal(report)}` : counted);
  }).join("")}</tr>`;

  const sections = report.companies
    .map((company) => {
      const title = `<h2 style="font-size:16px;margin:24px 0 6px">${escapeValue(company.company)} <span style="color:#57606A;font-weight:400;font-size:13px">· ${escapeValue(company.system)}</span></h2>`;
      if (!company.data) return `${title}<p style="margin:0;color:#9A6700;font-size:14px">${escapeValue(company.message)}</p>`;
      const companyData = company.data;
      const lines = METRICS.filter((metric) => companyData.metrics[metric.key].value !== null).map((metric) => `<tr><td style="${TD}">${escapeValue(labelMetric(metric, companyData))}</td><td style="${TD}">${escapeValue(fmt(metric.key, companyData.metrics[metric.key].value))}</td><td style="${TD};color:#57606A">${escapeValue(vsPrevious(metric.key, companyData.metrics[metric.key]))}</td></tr>`);
      const extra = companyData.extras.map((x) => `<tr><td style="${TD}">${escapeValue(x.label)}</td><td style="${TD}" colspan="2">${escapeValue(x.value)}</td></tr>`);
      const table = lines.length || extra.length ? `<table role="presentation" style="border-collapse:collapse;width:100%;max-width:640px">${lines.join("")}${extra.join("")}</table>` : `<p style="margin:0;color:#57606A;font-size:13px">No figures came back for this month.</p>`;
      const rows = companyData.rows?.length
        ? `<div style="overflow-x:auto"><table role="presentation" style="border-collapse:collapse;margin-top:8px;min-width:420px"><tr><th style="${TH}">Company</th>${companyData.rows[0]!.cells.map((x) => `<th style="${TH}">${escapeValue(x.label)}</th>`).join("")}</tr>${companyData.rows.map((row) => `<tr><td style="${TD}">${escapeValue(row.company)}</td>${row.cells.map((x) => `<td style="${TD}">${escapeValue(x.value)}</td>`).join("")}</tr>`).join("")}</table></div>`
        : "";
      const notes = companyData.notes.length ? `<p style="margin:6px 0 0;color:#57606A;font-size:12px">${companyData.notes.map(escapeValue).join(" ")}</p>` : "";
      return `${title}${table}${rows}${notes}`;
    })
    .join("");

  const defs = METRICS.map((metric) => `<li><strong>${escapeValue(metric.label)}</strong>: ${escapeValue(DEFINITIONS[metric.key])}</li>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Group report ${escapeValue(report.month)}</title></head>
<body style="margin:0;background:#F4F5F7;font-family:${FONT};color:#1F2328">
<div style="max-width:960px;margin:0 auto;padding:20px 16px">
<h1 style="font-size:22px;margin:0 0 4px">Group report: ${escapeValue(monthLabel(report.month))}</h1>
<p style="margin:0 0 16px;color:#57606A;font-size:13px">Compared with ${escapeValue(monthLabel(report.previousMonth))}. Built ${escapeValue(report.builtAt.slice(0, 16).replace("T", " "))} UTC from each system's own company report, with the connected admin's own access there. Money in RM.</p>
<div style="background:#fff;border:1px solid #D0D7DE;border-radius:10px;padding:12px 14px">
<h2 style="font-size:16px;margin:0 0 8px">Group summary</h2>
<div style="overflow-x:auto"><table role="presentation" style="border-collapse:collapse;min-width:820px"><tr><th style="${TH}">Company</th>${head}</tr>${summaryRows}${totalRow}</table></div>
</div>
<div style="background:#fff;border:1px solid #D0D7DE;border-radius:10px;padding:0 14px 14px;margin-top:12px">${sections}</div>
<div style="margin-top:12px;color:#57606A;font-size:12px"><p style="margin:0 0 4px"><strong>Definitions</strong> (revenue differs by company, as said here):</p><ul style="margin:0;padding-left:18px;line-height:1.5">${defs}</ul>
${report.leftOut.length ? `<p style="margin:8px 0 0">${escapeValue(leftOutLine(report))}</p>` : ""}
<p style="margin:8px 0 0">- means the system does not report that figure, or not to this login. <a href="${escapeValue(options.hubUrl)}/group-report" style="color:#0969DA">Open the group report in IT Hub</a>.</p></div>
</div></body></html>`;
}

export function renderReportText(report: GroupReport, options: { hubUrl: string }): string {
  const lines = [`Group report: ${monthLabel(report.month)} (vs ${monthLabel(report.previousMonth)})`, ""];
  for (const company of report.companies) {
    lines.push(`${company.company} (${company.system})`);
    if (!company.data) lines.push(`  ${company.message}`);
    else for (const metric of METRICS) if (company.data.metrics[metric.key].value !== null) lines.push(`  ${labelMetric(metric, company.data)}: ${fmt(metric.key, company.data.metrics[metric.key].value)} ${vsPrevious(metric.key, company.data.metrics[metric.key])}`.trimEnd());
    lines.push("");
  }
  if (report.leftOut.length) lines.push(leftOutLine(report), "");
  lines.push(`Open it in IT Hub: ${options.hubUrl}/group-report`);
  return lines.join("\n");
}
