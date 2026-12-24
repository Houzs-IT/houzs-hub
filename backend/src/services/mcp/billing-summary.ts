// What each system costs in one month, by the same rules as the System billing page (frontend/src/pages/billing/systems).
// Paid, billed and fixed plans are three different figures, and each currency stands alone: none are ever added together.
import { asRecord, asRecordList, asText, num, type UnknownRecord } from "./coerce.ts";
import { noAccess, trimText, type Read, type ToolOutcome } from "./period-tools.ts";

const PATH = "/api/v1/dev/billing";
const NO_SYSTEM = "(no system yet)";
const MIN_SHARE = 0.01; // below 1% a charge is money, not one of a system's services
const OPEN_STATUSES = ["to_confirm", "to_fill_in"];
const MOST_LISTED = 15;
// What people call a system, when it is not the Billing page's own name for it.
const NICKNAMES: Record<string, string> = { "houzs century": "HC", "houzs hub": "HUB", hub: "HUB", none: NO_SYSTEM, "no system": NO_SYSTEM };

type Share = { code: string; part: number };
type Money = Record<string, number>;
type Billing = { charges: UnknownRecord[]; systems: UnknownRecord[]; lines: UnknownRecord[]; invoices: UnknownRecord[]; workspaces: UnknownRecord[]; usage: UnknownRecord[]; moduleUsage: UnknownRecord[] };

const roundCents = (amount: number): number => Math.round((amount + Number.EPSILON) * 100) / 100;
const roundMoney = (money: Money): Money => Object.fromEntries(Object.entries(money).map(([currency, amount]) => [currency, roundCents(amount)]).filter(([, amount]) => amount !== 0));
const addMoney = (money: Money, currency: string, amount: number): void => {
  money[currency] = (money[currency] ?? 0) + amount;
};
const sumOf = (rows: UnknownRecord[], key: string): number => rows.reduce((total, row) => total + num(row[key]), 0);
const isLive = (charge: UnknownRecord): boolean => asText(charge.status) !== "cancelled";
const monthOf = (day: unknown): string => asText(day).slice(0, 7);
const shiftMonth = (month: string, by: number): string => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + by, 1)).toISOString().slice(0, 7);

function readBilling(reply: unknown): Billing {
  const tables = asRecord(reply);
  const readTable = (key: string) => asRecordList(tables[key]);
  return { charges: readTable("charges"), systems: readTable("systems"), lines: readTable("lines"), invoices: readTable("invoices"), workspaces: readTable("workspaces"), usage: readTable("usage"), moduleUsage: readTable("moduleUsage") };
}

// The vendor's real cost per workspace, moved between systems by what each system's own log says it was used for.
function shareByUsage(billing: Billing, vendor: string, month: string): Share[] {
  const ofVendor = (row: UnknownRecord) => asText(row.vendor) === vendor && asText(row.month) === month;
  const systemOf = new Map(billing.workspaces.filter((workspace) => asText(workspace.vendor) === vendor).map((workspace) => [asText(workspace.workspaceId), asText(workspace.systemCode) || NO_SYSTEM]));
  const costs: Money = {};
  const parts: Money = {};
  for (const row of billing.usage.filter(ofVendor)) addMoney(costs, systemOf.get(asText(row.workspaceId)) ?? NO_SYSTEM, num(row.usd));
  for (const [source, cost] of Object.entries(costs)) {
    const estimates = billing.moduleUsage.filter((row) => ofVendor(row) && asText(row.sourceSystem) === source);
    const estimated = sumOf(estimates, "usd");
    if (source === NO_SYSTEM || estimated <= 0) addMoney(parts, source, cost);
    else for (const estimate of estimates) addMoney(parts, asText(estimate.systemCode), (cost * num(estimate.usd)) / estimated);
  }
  const total = Object.values(parts).reduce((sum, part) => sum + part, 0);
  return total > 0 ? Object.entries(parts).map(([code, part]) => ({ code, part: part / total })) : [{ code: NO_SYSTEM, part: 1 }];
}

function sharesOf(billing: Billing, charge: UnknownRecord, month: string): Share[] {
  if (num(charge.splitByUsage)) return shareByUsage(billing, asText(charge.vendor), month);
  const splits = asRecordList(charge.splits);
  if (splits.length) return splits.map((split) => ({ code: asText(split.systemCode), part: num(split.percent) / 100 }));
  return [{ code: asText(charge.systemCode) || NO_SYSTEM, part: 1 }];
}

// A yearly plan counts as a twelfth.
function fixedPerMonth(charge: UnknownRecord): number {
  if (!isLive(charge) || charge.amount === null) return 0;
  return charge.billed === "monthly" ? num(charge.amount) : charge.billed === "yearly" ? num(charge.amount) / 12 : 0;
}

function pickMonth(asked: string, billing: Billing, today: string): { month: string } | { error: string } {
  const thisMonth = today.slice(0, 7);
  const word = asked.trim().toLowerCase().replace(/[\s-]+(?=month)/g, "_");
  if (!word) return { month: billing.lines.map((line) => monthOf(line.txnDate)).filter((month) => month <= thisMonth).sort().at(-1) ?? thisMonth };
  if (word === "month" || word === "this_month") return { month: thisMonth };
  if (word === "last_month") return { month: shiftMonth(thisMonth, -1) };
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(word)) return { error: "Give the month as YYYY-MM (e.g. 2026-11), this_month or last_month." };
  return word > thisMonth ? { error: `${word} has not started yet.` } : { month: word };
}

function pickSystem(asked: string, billing: Billing): { code: string } | { error: string } {
  const wanted = asked.trim().toLowerCase();
  if (!wanted) return { code: "" };
  if (Object.hasOwn(NICKNAMES, wanted)) return { code: NICKNAMES[wanted] };
  const exact = billing.systems.filter((system) => [system.code, system.name].some((label) => asText(label).toLowerCase() === wanted));
  const close = exact.length ? exact : billing.systems.filter((system) => asText(system.name).toLowerCase().includes(wanted));
  if (close.length === 1) return { code: asText(close[0].code) };
  return { error: `${close.length ? "More than one system matches" : "No system is called"} "${trimText(asked, 40)}". Use one of: ${billing.systems.map((system) => `${asText(system.code)} (${asText(system.name)})`).join(", ")}, or none.` };
}

export function summariseBilling(reply: unknown, asked: { month: string; system: string }, today: string): { ok: true; month: string; body: UnknownRecord } | { ok: false; error: string } {
  const billing = readBilling(reply);
  const pickedMonth = pickMonth(asked.month, billing, today);
  if ("error" in pickedMonth) return { ok: false, error: pickedMonth.error };
  const pickedSystem = pickSystem(asked.system, billing);
  if ("error" in pickedSystem) return { ok: false, error: pickedSystem.error };
  const { month } = pickedMonth;
  const only = pickedSystem.code;
  const before = shiftMonth(month, -1);
  // A month still running is compared with the same days of the month before.
  const isRunning = month === today.slice(0, 7);
  const cutDay = isRunning ? today.slice(8) : "31";
  const linesIn = (key: string) => billing.lines.filter((line) => monthOf(line.txnDate) === key && (key !== before || asText(line.txnDate).slice(8) <= cutDay));
  const nowLines = linesIn(month);
  const beforeLines = linesIn(before);
  // With no card statement at all, what was paid is not known, which is not the same as zero.
  const hasStatement = (key: string) => billing.lines.some((line) => monthOf(line.txnDate) === key);
  const showPaid = (amount: number) => (hasStatement(month) ? roundCents(amount) : null);
  const showPaidBefore = (amount: number) => (hasStatement(before) ? roundCents(amount) : null);
  // As on the page: when two charges carry one sheet ID, the later one takes the line.
  const chargeByRegister = new Map(billing.charges.filter((charge) => charge.registerId).map((charge) => [asText(charge.registerId), charge]));
  const paidOn = (charge: UnknownRecord, lines: UnknownRecord[]) => sumOf(lines.filter((line) => chargeByRegister.get(asText(line.registerId)) === charge), "amountMyr");
  const unmatchedIn = (lines: UnknownRecord[]) => lines.filter((line) => !chargeByRegister.has(asText(line.registerId)));
  const nowInvoices = billing.invoices.filter((invoice) => monthOf(invoice.invoiceDate) === month);
  const chargeIds = new Set(billing.charges.map((charge) => num(charge.id)));
  const billedOf = (invoices: UnknownRecord[]) => {
    const money: Money = {};
    for (const invoice of invoices) addMoney(money, asText(invoice.currency), num(invoice.total));
    return money;
  };

  const parts = billing.charges.map((charge) => {
    const nowShares = sharesOf(billing, charge, month);
    return { charge, nowShares, beforeShares: sharesOf(billing, charge, before), paid: paidOn(charge, nowLines), paidBefore: paidOn(charge, beforeLines), billed: billedOf(nowInvoices.filter((invoice) => num(invoice.chargeId) === num(charge.id))) };
  });
  const partIn = (shares: Share[], code: string) => shares.filter((share) => share.code === code).reduce((sum, share) => sum + share.part, 0);
  const totalFor = (code: string, name: string) => {
    const total = { services: 0, toConfirm: 0, paid: 0, paidBefore: 0, usage: 0, fixed: {} as Money, billed: {} as Money };
    for (const { charge, nowShares, beforeShares, paid, paidBefore, billed } of parts) {
      const part = partIn(nowShares, code);
      if (part >= MIN_SHARE && isLive(charge)) total.services += 1;
      if (part >= MIN_SHARE && OPEN_STATUSES.includes(asText(charge.status))) total.toConfirm += 1;
      total.paid += paid * part;
      total.paidBefore += paidBefore * partIn(beforeShares, code);
      if (charge.billed === "credit" || charge.billed === "usage") total.usage += paid * part;
      addMoney(total.fixed, asText(charge.currency), fixedPerMonth(charge) * part);
      for (const [currency, amount] of Object.entries(billed)) addMoney(total.billed, currency, amount * part);
    }
    return {
      code: code === NO_SYSTEM ? null : code,
      system: name,
      services: total.services,
      ...(total.toConfirm ? { toConfirm: total.toConfirm } : {}),
      paidRM: showPaid(total.paid),
      paidBeforeRM: showPaidBefore(total.paidBefore),
      ofWhichPerUseRM: showPaid(total.usage),
      billed: roundMoney(total.billed),
      fixedPlansPerMonth: roundMoney(total.fixed),
    };
  };

  const systems = [...billing.systems.map((system) => totalFor(asText(system.code), asText(system.name))), totalFor(NO_SYSTEM, "No system yet")];
  const shown = systems.filter((system) => (only ? (system.code ?? NO_SYSTEM) === only : system.services || system.paidRM || system.paidBeforeRM || Object.keys(system.billed).length)).sort((left, right) => (right.paidRM ?? 0) - (left.paidRM ?? 0));
  const invoiceOfLine = new Set(billing.invoices.map((invoice) => num(invoice.statementLineId)));
  const unmatched = unmatchedIn(nowLines);
  const notChecked = nowLines.filter((line) => !invoiceOfLine.has(num(line.id)) && !num(line.checkedByHand));
  const fixedAll: Money = {};
  for (const charge of billing.charges) addMoney(fixedAll, asText(charge.currency), fixedPerMonth(charge));
  const services = parts
    .flatMap(({ charge, nowShares, paid, paidBefore, beforeShares, billed }) => {
      const part = only ? partIn(nowShares, only) : 1;
      const partBefore = only ? partIn(beforeShares, only) : 1;
      const hasCost = (paid || Object.keys(billed).length > 0 || isLive(charge)) && part > 0;
      if (!hasCost && !(paidBefore && partBefore)) return [];
      return {
        chargeId: num(charge.id),
        vendor: asText(charge.vendor),
        for: asText(charge.usedFor),
        status: asText(charge.status),
        ...(only && part < 1 ? { sharePercent: roundCents(part * 100) } : {}),
        paidRM: showPaid(paid * part),
        paidBeforeRM: showPaidBefore(paidBefore * partBefore),
        billed: roundMoney(Object.fromEntries(Object.entries(billed).map(([currency, amount]) => [currency, amount * part]))),
        plan: charge.amount === null ? null : { amount: num(charge.amount), currency: asText(charge.currency), billed: asText(charge.billed) || "not known" },
      };
    })
    .sort((left, right) => (right.paidRM ?? 0) - (left.paidRM ?? 0));

  return {
    ok: true,
    month,
    body: {
      month,
      ...(isRunning ? { monthSoFar: `Up to ${today}. Card statements arrive later, so paid can still grow.` } : {}),
      comparedWith: isRunning ? `${before}, day 1 to ${Number(cutDay)}` : before,
      ...(only
        ? {}
        : {
            total: {
              services: billing.charges.filter(isLive).length,
              paidRM: showPaid(sumOf(nowLines, "amountMyr")),
              paidBeforeRM: showPaidBefore(sumOf(beforeLines, "amountMyr")),
              billed: roundMoney(billedOf(nowInvoices)),
              fixedPlansPerMonth: roundMoney(fixedAll),
            },
          }),
      systems: shown,
      topServices: { total: services.length, list: services.slice(0, MOST_LISTED) },
      ...(only
        ? {}
        : {
            notMatched: {
              paidRM: showPaid(sumOf(unmatched, "amountMyr")),
              lines: unmatched.length,
              list: unmatched.slice(0, MOST_LISTED).map((line) => ({ lineId: num(line.id), date: asText(line.txnDate), description: trimText(line.description, 80), amountRM: num(line.amountMyr) })),
              billed: roundMoney(billedOf(nowInvoices.filter((invoice) => !chargeIds.has(num(invoice.chargeId))))),
            },
            linesNotChecked: notChecked.length,
          }),
      ...(hasStatement(month) && hasStatement(before)
        ? {}
        : { noStatement: `The hub has no card statement line for ${[month, before].filter((key) => !hasStatement(key)).join(" or ")}, so what was paid then is not known. Do not say nothing was paid.` }),
      note: "paid = card statement lines, in ringgit. billed = vendor invoices dated in the month. fixedPlansPerMonth = what the plans on record should cost, a yearly plan as a twelfth. They are three views of the same costs: never add them together, and never add two currencies.",
    },
  };
}

export async function runBillingSummary(args: UnknownRecord, deps: { read: Read; today: string }): Promise<ToolOutcome> {
  const target = "billing_summary";
  const reply = await deps.read(PATH);
  if (!reply.ok) return { ok: false, status: reply.status, message: reply.status === 401 || reply.status === 403 ? noAccess("system billing") : reply.message, note: reply.note ?? "", target };
  const summary = summariseBilling(reply.value, { month: asText(args.month), system: asText(args.system) }, deps.today);
  if (!summary.ok) return { ok: false, status: 400, message: summary.error, note: "", target };
  return { ok: true, body: summary.body, target: `${target}:${summary.month}${args.system ? `:${asText(args.system).slice(0, 40)}` : ""}` };
}

export const BILLING_SUMMARY_TOOL = {
  name: "billing_summary",
  title: "What each system costs in a month (quick answer)",
  description:
    "What the company's systems cost in one month, from System billing: paid on the cards (RM), billed by vendors and fixed plans, each by system and by service, against the month before; and the card lines matched to nothing. ONE call. Give a system for its own services.",
  inputSchema: {
    type: "object",
    properties: {
      month: { type: "string", description: "YYYY-MM, this_month or last_month. Default: the latest month with a card statement, as on the Billing page." },
      system: { type: "string", description: "One system, by code or name as on the Billing page (e.g. HC, Hookka, IT Hub), or none for costs with no system. Default: all." },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};
