import { asRecord, asRecordList, asText, num, YMD, type UnknownRecord } from "./coerce.ts";
import { MALAYSIA_UTC_OFFSET_MS as MY_MS } from "../malaysia-time.ts";
import { readSystemFilter, readWholeNumber } from "./ticket-filters.ts";

const cmp = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const DAY_MS = 86_400_000;

const tally = (rows: UnknownRecord[], key: (row: UnknownRecord) => string): Record<string, number> => {
  const totals: Record<string, number> = {};
  for (const row of rows) {
    const groupKey = key(row) || "(none)";
    totals[groupKey] = (totals[groupKey] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(totals).sort((x, y) => y[1] - x[1]));
};

const ticketUrl = (origin: string, code: string) => `${origin}/tickets/${encodeURIComponent(code)}`;
const myDay = (value: unknown): string => {
  const instantMs = Date.parse(asText(value));
  return Number.isFinite(instantMs) ? new Date(instantMs + MY_MS).toISOString().slice(0, 10) : "";
};

export function trimText(value: unknown, maxChars: number): string {
  const text = asText(value).replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

// Days are Malaysia time, inclusive, "week" starts Monday; the previous period is the same span one unit earlier (custom: the days straight before).

export const PERIODS = ["today", "week", "last_week", "month", "last_month", "quarter", "year", "custom"] as const;
export type Period = (typeof PERIODS)[number];
export const MAX_CUSTOM_DAYS = 366;

export type Span = { from: string; to: string; days: number; start: string; end: string };
// period is one of PERIODS, or the month asked for as YYYY-MM.
export type PeriodWindow = { period: string; current: Span; previous: Span };

const ymdMs = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const ymdOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
// 31 February reads as 3 March, so a day must come back as it went in.
const isRealDay = (ymd: string) => YMD.test(ymd) && Number.isFinite(ymdMs(ymd)) && ymdOf(ymdMs(ymd)) === ymd;
const addDays = (ymd: string, dayCount: number) => ymdOf(ymdMs(ymd) + dayCount * DAY_MS);
const lastDayOf = (year: number, monthIndex: number) => new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
// Shift a YYYY-MM-DD by whole months, clamping the day to the month's end (31 Mar - 1 month = 28/29 Feb).
export function addMonths(ymd: string, monthCount: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + monthCount, 1));
  const shiftedYear = shifted.getUTCFullYear();
  const shiftedMonthIndex = shifted.getUTCMonth();
  return ymdOf(Date.UTC(shiftedYear, shiftedMonthIndex, Math.min(day, lastDayOf(shiftedYear, shiftedMonthIndex))));
}

export function span(from: string, to: string): Span {
  return {
    from,
    to,
    days: Math.round((ymdMs(to) - ymdMs(from)) / DAY_MS) + 1,
    start: new Date(Date.parse(`${from}T00:00:00+08:00`)).toISOString(),
    end: new Date(Date.parse(`${addDays(to, 1)}T00:00:00+08:00`)).toISOString(),
  };
}

// A named month: this one so far against the same days before it, a past one against the whole month before.
function monthWindow(month: string, today: string): PeriodWindow | { error: string } {
  if (month > today.slice(0, 7)) return { error: `${month} has not started yet.` };
  const from = `${month}-01`;
  const previousFrom = addMonths(from, -1);
  const isRunning = month === today.slice(0, 7);
  return { period: month, current: span(from, isRunning ? today : addDays(addMonths(from, 1), -1)), previous: span(previousFrom, isRunning ? addMonths(today, -1) : addDays(from, -1)) };
}

export function periodWindow(periodRaw: unknown, fromRaw: unknown, toRaw: unknown, today: string, defaultPeriod: Period = "month"): PeriodWindow | { error: string } {
  const normalizedPeriod = asText(periodRaw).trim().toLowerCase().replace(/[\s-]+/g, "_");
  const fromIn = asText(fromRaw).trim();
  const toIn = asText(toRaw).trim();
  if (normalizedPeriod && normalizedPeriod !== "custom" && (fromIn || toIn)) return { error: "Give either period or from and to, not both. For your own dates use from and to alone." };
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(normalizedPeriod.replace("_", "-"))) return monthWindow(normalizedPeriod.replace("_", "-"), today);
  const period: Period = normalizedPeriod ? ((PERIODS as readonly string[]).includes(normalizedPeriod) ? (normalizedPeriod as Period) : ("" as Period)) : fromIn || toIn ? "custom" : defaultPeriod;
  if (!period) return { error: `Unknown period. Use one of: ${PERIODS.join(", ")}, or a month as YYYY-MM (custom needs from and to as YYYY-MM-DD).` };
  const [year, month] = today.split("-").map(Number);
  let from = today;
  let to = today;
  let prevFrom: string;
  let prevTo: string;
  switch (period) {
    case "today":
      prevFrom = prevTo = addDays(today, -1);
      break;
    case "week": {
      const weekdayFromMonday = (new Date(ymdMs(today)).getUTCDay() + 6) % 7; // Monday = 0
      from = addDays(today, -weekdayFromMonday);
      prevFrom = addDays(from, -7);
      prevTo = addDays(today, -7);
      break;
    }
    case "last_week": {
      const weekdayFromMonday = (new Date(ymdMs(today)).getUTCDay() + 6) % 7;
      to = addDays(today, -weekdayFromMonday - 1);
      from = addDays(to, -6);
      prevFrom = addDays(from, -7);
      prevTo = addDays(to, -7);
      break;
    }
    case "month":
      from = `${today.slice(0, 7)}-01`;
      prevFrom = addMonths(from, -1);
      prevTo = addMonths(today, -1);
      break;
    case "last_month":
      from = addMonths(`${today.slice(0, 7)}-01`, -1);
      to = ymdOf(Date.UTC(year, month - 1, 0));
      prevFrom = addMonths(from, -1);
      prevTo = ymdOf(Date.UTC(year, month - 2, 0));
      break;
    case "quarter": {
      const quarterStartMonth = Math.floor((month - 1) / 3) * 3;
      from = ymdOf(Date.UTC(year, quarterStartMonth, 1));
      prevFrom = addMonths(from, -3);
      prevTo = addMonths(today, -3);
      break;
    }
    case "year":
      from = `${year}-01-01`;
      prevFrom = `${year - 1}-01-01`;
      prevTo = addMonths(today, -12);
      break;
    case "custom": {
      if (!isRealDay(fromIn) || !isRealDay(toIn)) {
        return { error: "A custom period needs from and to as YYYY-MM-DD." };
      }
      if (fromIn > toIn) return { error: "from must be on or before to." };
      if (fromIn > today) return { error: "from must not be in the future." };
      from = fromIn;
      to = toIn > today ? today : toIn;
      const days = Math.round((ymdMs(toIn) - ymdMs(from)) / DAY_MS) + 1;
      if (days > MAX_CUSTOM_DAYS) return { error: `A custom period is at most ${MAX_CUSTOM_DAYS} days.` };
      // Days still to come are left out of both sides.
      prevFrom = addDays(from, -days);
      prevTo = addDays(to, -days);
      break;
    }
  }
  return { period, current: span(from, to), previous: span(prevFrom!, prevTo!) };
}

// from and to may each be left out: this month so far.
export function ticketPeriod(args: UnknownRecord, today: string): PeriodWindow | { error: string } {
  const isNamed = asText(args.period).trim() !== "";
  const from = asText(args.from).trim();
  const to = asText(args.to).trim();
  const chosen = isNamed || (!from && !to) ? periodWindow(args.period, args.from, args.to, today) : periodWindow("custom", from || `${today.slice(0, 7)}-01`, to || today, today);
  if ("error" in chosen) return chosen;
  if (chosen.current.from < addMonths(`${today.slice(0, 7)}-01`, -11)) return { error: "Ticket numbers reach back 12 months at most (this month included)." };
  return chosen;
}

// A 401 / 403 is the hub's own refusal.
export type ReadResult = { ok: true; value: unknown } | { ok: false; status: number; message: string; note?: string };
export type Read = (path: string, query?: Record<string, unknown>) => Promise<ReadResult>;
export type ToolDeps = { read: Read; origin: string; today: string; nowMs: number };
export type ToolOutcome =
  | { ok: true; body: unknown; target: string }
  | { ok: false; status: number; message: string; note: string; target: string };

const refused = (readResult: ReadResult): boolean => !readResult.ok && (readResult.status === 401 || readResult.status === 403);
export const noAccess = (what: string) => `You do not have access to ${what} in the hub.`;
const fail = (failedRead: Extract<ReadResult, { ok: false }>, what: string, target: string): ToolOutcome =>
  refused(failedRead)
    ? { ok: false, status: failedRead.status, message: noAccess(what), note: "no permission", target }
    : { ok: false, status: failedRead.status, message: failedRead.message, note: failedRead.note ?? "", target };

type Section<T> = T | { unavailable: string };
const section = <T,>(readResult: ReadResult, what: string, format: (answer: unknown) => T): Section<T> =>
  readResult.ok ? format(readResult.value) : { unavailable: refused(readResult) ? noAccess(what) : readResult.message };

export const ROUND4_ENDPOINTS: Record<string, string[]> = {
  tickets_overdue: ["/api/v1/dev/tickets/report"],
  ticket_digest: ["/api/v1/dev/tickets/digest"],
  data_gaps: ["/api/v1/dev/tickets/report", "/api/v1/dev/billing", "/api/v1/dev/accounts"],
};

// SLA targets in hours per priority, not counting Waiting Reporter time (frontend/src/lib/labels.ts SLA_HOURS; a test fails on drift).
export const SLA_HOURS: Record<string, number> = { high: 24, medium: 72, low: 168 };

// Past SLA as the Reports page counts it (imported tickets never count), plus every high-priority ticket nobody holds.
export function summariseOverdue(report: unknown, options: { systems: string[]; origin: string }, nowMs: number) {
  const sysOk = (ticket: UnknownRecord) => !options.systems.length || options.systems.includes(asText(ticket.sys));
  const open = asRecordList(asRecord(report).open_tickets).filter(sysOk);
  const used = (ticket: UnknownRecord) => (nowMs - Date.parse(asText(ticket.created_at))) / 3_600_000 - num(ticket.waiting_hours);
  const target = (ticket: UnknownRecord) => SLA_HOURS[asText(ticket.priority)] ?? SLA_HOURS.low;
  const past = open.filter((ticket) => !ticket.legacy && Number.isFinite(Date.parse(asText(ticket.created_at))) && used(ticket) > target(ticket));
  const row = (ticket: UnknownRecord) => ({
    code: asText(ticket.code),
    title: asText(ticket.title).slice(0, 120),
    system: asText(ticket.sys),
    module: asText(ticket.module) || null,
    priority: asText(ticket.priority),
    status: asText(ticket.status),
    assignee: asText(ticket.assignee) || null,
    raised: myDay(ticket.created_at),
    slaHours: target(ticket),
    hoursUsed: Math.round(used(ticket)),
    hoursOver: Math.round(used(ticket) - target(ticket)),
    url: ticketUrl(options.origin, asText(ticket.code)),
  });
  const pastRows = past.map(row).sort((a, b) => b.hoursOver - a.hoursOver);
  const urgent = open
    .filter((ticket) => asText(ticket.priority) === "high" && (ticket.assignee_id === null || ticket.assignee_id === undefined))
    .sort((a, b) => cmp(asText(a.created_at), asText(b.created_at)))
    .map(row);
  return {
    asOf: new Date(nowMs).toISOString(),
    ...(options.systems.length ? { systems: options.systems } : {}),
    openTickets: open.length,
    pastSla: {
      total: past.length,
      bySystem: tally(past, (ticket) => asText(ticket.sys)),
      byAssignee: tally(past, (ticket) => asText(ticket.assignee) || "Unassigned"),
      byPriority: tally(past, (ticket) => asText(ticket.priority)),
      tickets: pastRows.slice(0, 25),
    },
    urgentUnassigned: { total: urgent.length, bySystem: tally(urgent.map((u) => ({ sys: u.system })), (ticket) => asText(ticket.sys)), tickets: urgent.slice(0, 25) },
    slaTargetsHours: SLA_HOURS,
    note: "Past SLA is the Reports page's rule: hours since submitted, minus time in Waiting Reporter, over the priority's target (high 24 h, medium 3 d, low 7 d). Tickets imported from the old sheet never count. Urgent = high priority.",
  };
}

export const DIGEST_DEFAULT_LIMIT = 40;
export const DIGEST_MAX_LIMIT = 100;
export const DIGEST_SUMMARY_CHARS = 200;
export const DIGEST_COMMENT_CHARS = 200;

export function summariseDigest(body: unknown, prevBody: unknown | null, periodRange: PeriodWindow, origin: string) {
  const digestRecord = asRecord(body);
  const rows = asRecordList(digestRecord.tickets);
  const total = num(digestRecord.total);
  const groups = new Map<string, { system: string; name: string; tickets: UnknownRecord[] }>();
  for (const ticket of rows) {
    const code = asText(ticket.system_code);
    const group = groups.get(code) ?? { system: code, name: asText(ticket.system_name) || code, tickets: [] };
    group.tickets.push(ticket);
    groups.set(code, group);
  }
  const prevTotal = prevBody === null ? null : num(asRecord(prevBody).total);
  return {
    period: periodRange.period,
    from: periodRange.current.from,
    to: periodRange.current.to,
    raised: total,
    ...(prevTotal === null ? {} : { previousPeriod: { from: periodRange.previous.from, to: periodRange.previous.to, raised: prevTotal, change: total - prevTotal } }),
    shown: rows.length,
    ...(rows.length < total ? { note: `Showing the newest ${rows.length} of ${total}; narrow by system or a shorter period for the rest.` } : {}),
    bySystem: [...groups.values()]
      .sort((x, y) => y.tickets.length - x.tickets.length || cmp(x.system, y.system))
      .map((group) => ({
        system: group.system,
        name: group.name,
        count: group.tickets.length,
        tickets: group.tickets.map((ticket) => {
          const latestComment = asRecord(ticket.latest_comment);
          return {
            code: asText(ticket.code),
            title: asText(ticket.title).slice(0, 140),
            status: asText(ticket.status),
            priority: asText(ticket.priority),
            type: asText(ticket.type),
            module: asText(ticket.module) || null,
            reporter: asText(ticket.reporter_name) || null,
            assignee: asText(ticket.assignee_name) || null,
            raised: myDay(ticket.created_at),
            summary: trimText(ticket.description, DIGEST_SUMMARY_CHARS),
            latestComment: latestComment.body
              ? { by: asText(latestComment.author_name), at: myDay(latestComment.created_at), ...(asText(latestComment.visibility) === "internal" ? { internal: true } : {}), text: trimText(latestComment.body, DIGEST_COMMENT_CHARS) }
              : null,
            url: ticketUrl(origin, asText(ticket.code)),
          };
        }),
      })),
    guide: "Tickets raised in the period, newest first, grouped by system. summary = the start of what was reported; latestComment = the newest comment (internal ones are marked). Open a ticket in full with fetch {id: code}.",
  };
}

const ACTIVE_CHARGE = (charge: UnknownRecord) => !["not_active", "cancelled"].includes(asText(charge.status));

export function buildDataGaps(parts: { report: ReadResult; billing: ReadResult; accounts: ReadResult }, options: { systems: string[]; origin: string }) {
  const listWithTotal = <T,>(rows: T[]) => ({ total: rows.length, items: rows.slice(0, 15) });
  const tickets = section(parts.report, "IT tickets", (answer) => {
    const open = asRecordList(asRecord(answer).open_tickets).filter((ticket) => !options.systems.length || options.systems.includes(asText(ticket.sys)));
    const brief = (ticket: UnknownRecord) => ({ code: asText(ticket.code), title: asText(ticket.title).slice(0, 100), system: asText(ticket.sys), priority: asText(ticket.priority), status: asText(ticket.status), url: ticketUrl(options.origin, asText(ticket.code)) });
    const noAssignee = open.filter((ticket) => ticket.assignee_id === null || ticket.assignee_id === undefined);
    const noModule = open.filter((ticket) => !asText(ticket.module));
    return {
      openTickets: open.length,
      noAssignee: { ...listWithTotal(noAssignee.map(brief)), bySystem: tally(noAssignee, (ticket) => asText(ticket.sys)) },
      noModule: { ...listWithTotal(noModule.map(brief)), bySystem: tally(noModule, (ticket) => asText(ticket.sys)) },
      noSystem: { total: 0, note: "Every ticket has a system: it is required when a ticket is raised." },
    };
  });
  const billing = section(parts.billing, "system billing", (answer) => {
    const charges = asRecordList(asRecord(answer).charges).filter(ACTIVE_CHARGE);
    const brief = (charge: UnknownRecord) => ({ id: num(charge.id), registerId: asText(charge.registerId) || null, vendor: asText(charge.vendor), plan: asText(charge.plan) || null, company: asText(charge.company) || null, status: asText(charge.status) });
    const noSystem = (charge: UnknownRecord) => !asText(charge.systemCode) && !asRecordList(charge.splits).length && !num(charge.splitByUsage);
    return {
      activeCharges: charges.length,
      noAmount: listWithTotal(charges.filter((charge) => charge.amount === null || charge.amount === undefined).map(brief)),
      noCard: listWithTotal(charges.filter((charge) => !asText(charge.card)).map(brief)),
      noSystem: listWithTotal(charges.filter(noSystem).map(brief)),
      noAccount: listWithTotal(charges.filter((charge) => charge.accountId === null || charge.accountId === undefined).map(brief)),
      neverChecked: listWithTotal(charges.filter((charge) => !asText(charge.checkedOn)).map(brief)),
      notConfirmed: listWithTotal(charges.filter((charge) => ["to_confirm", "to_fill_in"].includes(asText(charge.status))).map(brief)),
      page: `${options.origin}/billing`,
    };
  });
  const accounts = section(parts.accounts, "account ownership", (answer) => {
    const rows = asRecordList(asRecord(answer).accounts);
    const brief = (account: UnknownRecord) => ({ id: num(account.id), name: asText(account.name), vendor: asText(account.vendor) || null, status: asText(account.status) });
    return {
      accounts: rows.length,
      noMainOwner: listWithTotal(rows.filter((account) => !asText(account.mainOwner).trim()).map(brief)),
      noItAccess: listWithTotal(rows.filter((account) => !asText(account.itAccess).trim()).map(brief)),
      noBillsTo: listWithTotal(rows.filter((account) => !asText(account.billsTo).trim()).map(brief)),
      page: `${options.origin}/billing?tab=accounts`,
    };
  });
  return {
    ...(options.systems.length ? { systems: options.systems } : {}),
    tickets,
    billing,
    accounts,
    assets: {
      notTracked:
        "The hub keeps no asset / device register and no expiry or renewal dates (domains, licences, SSL, subscriptions), so 'no expiry date' cannot be checked. System billing has a billing cycle (monthly / yearly) but no renewal date.",
    },
    note: "A part you may not open in the hub says so; the rest still answers. Lists show up to 15 each.",
  };
}

export async function runRound4Tool(name: string, args: UnknownRecord, deps: ToolDeps): Promise<ToolOutcome | null> {
  if (!Object.hasOwn(ROUND4_ENDPOINTS, name)) return null;
  const refuseFilter = (message: string, status = 400): ToolOutcome => ({ ok: false, status, message, note: "", target: name });
  const periodRange = periodWindow(args.period, args.from, args.to, deps.today, "week");
  if (name === "ticket_digest" && "error" in periodRange) return refuseFilter(periodRange.error);
  const systemFilter = await readSystemFilter(args.system, deps.read);
  if ("error" in systemFilter) return refuseFilter(systemFilter.error, systemFilter.status);
  const systems = systemFilter.codes;
  const systemsCsv = systems.join(",");
  const filtersUsed = systems.length ? { filtersUsed: { system: systemFilter.labels.join(", ") } } : {};
  switch (name) {
    case "tickets_overdue": {
      const target = `tickets_overdue${systemsCsv ? `:${systemsCsv}` : ""}`;
      const reportRead = await deps.read("/api/v1/dev/tickets/report", { range: "this" });
      if (!reportRead.ok) return fail(reportRead, "IT tickets", target);
      return { ok: true, body: { ...filtersUsed, ...summariseOverdue(reportRead.value, { systems, origin: deps.origin }, deps.nowMs) }, target };
    }
    case "ticket_digest": {
      if ("error" in periodRange) return refuseFilter(periodRange.error);
      const askedLimit = readWholeNumber("limit", args.limit, DIGEST_DEFAULT_LIMIT, DIGEST_MAX_LIMIT);
      if (typeof askedLimit !== "number") return refuseFilter(askedLimit.error);
      const limit = askedLimit || DIGEST_DEFAULT_LIMIT;
      const target = `ticket_digest:${periodRange.period}:${periodRange.current.from}..${periodRange.current.to}${systemsCsv ? `:${systemsCsv}` : ""}`;
      const digestQuery = (dateSpan: Span, ticketLimit: number) => ({ from: dateSpan.start, to: dateSpan.end, limit: ticketLimit, ...(systemsCsv ? { system: systemsCsv } : {}) });
      const [currentRead, previousRead] = await Promise.all([deps.read("/api/v1/dev/tickets/digest", digestQuery(periodRange.current, limit)), deps.read("/api/v1/dev/tickets/digest", digestQuery(periodRange.previous, 1))]);
      if (!currentRead.ok) return fail(currentRead, "IT tickets", target);
      return { ok: true, body: { ...filtersUsed, ...summariseDigest(currentRead.value, previousRead.ok ? previousRead.value : null, periodRange, deps.origin) }, target };
    }
    case "data_gaps": {
      const target = `data_gaps${systemsCsv ? `:${systemsCsv}` : ""}`;
      const [report, billing, accounts] = await Promise.all([
        deps.read("/api/v1/dev/tickets/report", { range: "this" }),
        deps.read("/api/v1/dev/billing"),
        deps.read("/api/v1/dev/accounts"),
      ]);
      return { ok: true, body: { ...filtersUsed, ...buildDataGaps({ report, billing, accounts }, { systems, origin: deps.origin }) }, target };
    }
    default:
      return null;
  }
}

const RO = { readOnlyHint: true, openWorldHint: false };
const PERIOD_PROPS = {
  period: { type: "string", description: "A month as YYYY-MM, or today | week (Monday to today) | last_week | month (default for most tools) | last_month | quarter | year | custom (give from and to). Malaysia days." },
  from: { type: "string", description: "YYYY-MM-DD, for period custom" },
  to: { type: "string", description: "YYYY-MM-DD, for period custom" },
};

export const ROUND4_TOOLS = [
  {
    name: "tickets_overdue",
    title: "Overdue and urgent unassigned tickets (quick answer)",
    description:
      "Open tickets past their SLA (the Reports page's rule: high 24 h, medium 3 d, low 7 d from submitted, not counting time waiting on the reporter) by system, assignee and priority, most overdue first; and every high-priority ticket nobody is assigned to. ONE call.",
    inputSchema: { type: "object", properties: { system: { type: "string", description: "System code or name, or a comma list, e.g. HC,Hookka. Default: all." } }, additionalProperties: false },
    annotations: RO,
  },
  {
    name: "ticket_digest",
    title: "Recent tickets in short (quick answer)",
    description:
      "What the recent IT tickets are about, grouped by system: for each ticket raised in the period, the subject, a ~200-character summary of what was reported, the latest comment (trimmed), status and assignee; with the count against the previous period. Default period: this week.",
    inputSchema: {
      type: "object",
      properties: {
        ...PERIOD_PROPS,
        system: { type: "string", description: "System code or name, or a comma list, e.g. HC,Hookka. Default: all." },
        limit: { type: "number", description: `Most tickets to list (newest first). Default ${DIGEST_DEFAULT_LIMIT}, at most ${DIGEST_MAX_LIMIT}.` },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "data_gaps",
    title: "Data gaps to fix (quick answer)",
    description:
      "Records missing something: open tickets with no assignee or no module (category); system-billing charges with no amount, card, system, linked account or check date, or not confirmed; outside accounts with no main owner, IT access or bills-to. Parts the person may not open say so. ONE call.",
    inputSchema: { type: "object", properties: { system: { type: "string", description: "System code or name, or a comma list. Default: all." } }, additionalProperties: false },
    annotations: RO,
  },
];
