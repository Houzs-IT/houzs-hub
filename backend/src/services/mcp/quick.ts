import type { SignalStatuses } from "../health/signals.ts";
import { asRecord, asRecordList, asText, num, YMD, type UnknownRecord } from "./coerce.ts";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";
import type { PeriodWindow } from "./period-tools.ts";
import { sayDaySystem, SLOW_MS, summariseDaySystems, type DayRow } from "../health/digest-words.ts";

export { SLOW_MS };


// ISO timestamps sort as plain strings; localeCompare is far slower over 2,000+ health checks.
const cmp = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const DAY_MS = 86_400_000;

export function myToday(now: Date = new Date()): string {
  return new Date(now.getTime() + MALAYSIA_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

const STATUS_LABEL: Record<string, string> = {
  open: "open",
  in_progress: "inProgress",
  on_hold: "onHold",
  testing: "testing",
  waiting_reporter: "waitingReporter",
};

const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return Math.round((sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2) * 10) / 10;
};

const ageDays = (createdAt: unknown, nowMs: number): number => {
  const createdMs = Date.parse(asText(createdAt));
  return Number.isFinite(createdMs) ? Math.floor((nowMs - createdMs) / DAY_MS) : 0;
};

// Raised and done in one stretch of days, from GET /tickets/flow.
function summariseFlow(flow: unknown, system: string | null) {
  const flowRecord = asRecord(flow);
  const inSystem = (row: UnknownRecord) => !system || asText(row.sys) === system;
  const done = asRecordList(flowRecord.done).filter(inSystem);
  const countBy = (rows: UnknownRecord[], nameOf: (row: UnknownRecord) => string) => {
    const counts: Record<string, number> = {};
    for (const row of rows) counts[nameOf(row)] = (counts[nameOf(row)] ?? 0) + (row.n === undefined ? 1 : num(row.n));
    return Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
  };
  const newBySystem = countBy(asRecordList(flowRecord.opened).filter(inSystem), (row) => asText(row.sys));
  const hoursOf = (field: string) => done.map((row) => row[field]).filter((hours): hours is number => typeof hours === "number");
  return {
    new: Object.values(newBySystem).reduce((total, count) => total + count, 0),
    resolved: done.length,
    newBySystem,
    resolvedBySystem: countBy(done, (row) => asText(row.sys)),
    resolvedByPerson: countBy(done, (row) => asText(row.assignee) || "Unassigned"),
    medianHoursToResolve: median(hoursOf("hours")),
    medianItHoursToResolve: median(hoursOf("it_hours")),
  };
}

export type TicketFlows = { period: PeriodWindow; current: unknown; previous: unknown | null };

export function summariseTickets(report: unknown, stats: unknown, flows: TicketFlows, system: string | null, nowMs: number = Date.now()) {
  const reportRecord = asRecord(report);
  const sysOk = (row: UnknownRecord) => !system || asText(row.sys) === system;
  const open = asRecordList(reportRecord.open_tickets).filter(sysOk);

  const byStatus: Record<string, number> = { open: 0, inProgress: 0, onHold: 0, testing: 0, waitingReporter: 0 };
  const bySystem = new Map<string, { total: number; high: number; unassigned: number } & Record<string, number>>();
  const byAssignee = new Map<string, Record<string, number>>();
  for (const ticket of open) {
    const statusKey = STATUS_LABEL[asText(ticket.status)] ?? asText(ticket.status);
    byStatus[statusKey] = (byStatus[statusKey] ?? 0) + 1;
    const systemCode = asText(ticket.sys);
    const systemCounts = bySystem.get(systemCode) ?? ({ total: 0, high: 0, unassigned: 0 } as { total: number; high: number; unassigned: number } & Record<string, number>);
    systemCounts.total++;
    systemCounts[statusKey] = (systemCounts[statusKey] ?? 0) + 1;
    if (asText(ticket.priority) === "high") systemCounts.high++;
    if (!ticket.assignee) systemCounts.unassigned++;
    bySystem.set(systemCode, systemCounts);
    const who = asText(ticket.assignee) || "Unassigned";
    const assigneeCounts = byAssignee.get(who) ?? { total: 0 };
    assigneeCounts.total++;
    assigneeCounts[statusKey] = (assigneeCounts[statusKey] ?? 0) + 1;
    byAssignee.set(who, assigneeCounts);
  }

  const brief = (ticket: UnknownRecord) => ({
    code: asText(ticket.code),
    title: asText(ticket.title).slice(0, 120),
    system: asText(ticket.sys),
    status: asText(ticket.status),
    priority: asText(ticket.priority),
    assignee: asText(ticket.assignee) || null,
    ageDays: ageDays(ticket.created_at, nowMs),
  });
  const byAge = [...open].sort((a, b) => cmp(asText(a.created_at), asText(b.created_at)));
  const high = byAge.filter((ticket) => asText(ticket.priority) === "high");

  const statsRecord = asRecord(stats);

  return {
    window: { from: flows.period.current.from, to: flows.period.current.to },
    ...(system ? { system } : {}),
    openNow: {
      total: open.length,
      byStatus,
      highPriority: high.length,
      unassigned: open.filter((ticket) => !ticket.assignee).length,
      bySystem: Object.fromEntries([...bySystem.entries()].sort((a, b) => b[1].total - a[1].total)),
      byAssignee: Object.fromEntries([...byAssignee.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 20)),
      ...(system ? {} : { assignedToYou: num(statsRecord.my_active) }),
    },
    inWindow: summariseFlow(flows.current, system),
    previous: { from: flows.period.previous.from, to: flows.period.previous.to, ...(flows.previous === null ? { unavailable: "The period before could not be read just now." } : summariseFlow(flows.previous, system)) },
    oldestOpen: byAge.slice(0, 5).map(brief),
    highPriorityOpen: high.slice(0, 15).map(brief),
    note: "Days are Malaysia time, counted exactly from the first to the last day. previous is the same stretch before it, up to the same day. By person = who held the ticket when it was done. Open = open, in progress, on hold, testing or waiting on the reporter. Resolved = moved to Done or Closed. IT hours leave out time spent waiting on the reporter. Ticket ids open with fetch.",
  };
}

// Three missed reports, as on the System health page.
const STALE_REPORT_MINS = 15;

export function summariseHealth(body: unknown, nowMs: number = Date.now(), dayRows: DayRow[] = [], optimizing: { system: string; line: string; quietSince?: string | null }[] | null = null) {
  const healthRecord = asRecord(body);
  const targets = asRecordList(healthRecord.targets).filter((target) => num(target.active) === 1 || target.active === true);
  const checks = asRecordList(healthRecord.checks); // newest first
  const systemName = new Map(asRecordList(healthRecord.systems).map((x) => [asText(x.code), asText(x.name)]));
  const byTarget = new Map<number, UnknownRecord[]>();
  for (const check of checks) {
    const id = num(check.targetId);
    const targetChecks = byTarget.get(id) ?? [];
    targetChecks.push(check);
    byTarget.set(id, targetChecks);
  }
  const minsAgo = (iso: unknown) => {
    const checkedMs = Date.parse(asText(iso));
    return Number.isFinite(checkedMs) ? Math.round((nowMs - checkedMs) / 60_000) : null;
  };

  const databases = new Map(asRecordList(healthRecord.databases).map((database) => [num(database.targetId), database]));
  const down: UnknownRecord[] = [];
  const stuckDatabases: UnknownRecord[] = [];
  const databasesNotChecked: string[] = [];
  const slow: UnknownRecord[] = [];
  const noData: string[] = [];
  let up = 0;
  for (const target of targets) {
    const targetChecks = (byTarget.get(num(target.id)) ?? []).sort((x, y) => cmp(asText(y.checkedAt), asText(x.checkedAt)));
    const latestCheck = targetChecks[0];
    const name = asText(target.name);
    const system = target.systemCode ? systemName.get(asText(target.systemCode)) ?? asText(target.systemCode) : null;
    const database = databases.get(num(target.id));
    const isDatabaseStuck = asText(database?.state) === "stuck";
    if (isDatabaseStuck) stuckDatabases.push({ name, system, problem: asText(database?.text) });
    else if (database && asText(database.state) !== "ok") databasesNotChecked.push(name);
    if (!latestCheck) {
      noData.push(name);
      continue;
    }
    const okCount = targetChecks.filter((check) => num(check.ok) === 1).length;
    const uptime24hPct = Math.round((okCount / targetChecks.length) * 1000) / 10;
    if (num(latestCheck.ok) !== 1) {
      // Down since the first failure of the current run of failures.
      let since = asText(latestCheck.checkedAt);
      for (const check of targetChecks) {
        if (num(check.ok) === 1) break;
        since = asText(check.checkedAt);
      }
      down.push({ name, system, error: asText(latestCheck.error) || (latestCheck.status ? `HTTP ${asText(latestCheck.status)}` : "no answer"), downSince: since, lastCheckedMinsAgo: minsAgo(latestCheck.checkedAt), uptime24hPct });
    } else if (num(latestCheck.ms) > SLOW_MS) {
      slow.push({ name, system, ms: num(latestCheck.ms), lastCheckedMinsAgo: minsAgo(latestCheck.checkedAt), uptime24hPct });
    } else if (!isDatabaseStuck) {
      up++;
    }
  }

  const reports = asRecordList(asRecord(healthRecord.reports).latest).map((latestReport) => {
    const reportRecord = asRecord(latestReport.report);
    const problemChecks = asRecordList(reportRecord.checks).filter((check) => asText(check.status) === "warning" || asText(check.status) === "critical");
    return {
      system: systemName.get(asText(latestReport.systemCode)) ?? asText(latestReport.systemCode),
      ok: num(latestReport.ok) === 1 || latestReport.ok === true,
      receivedMinsAgo: minsAgo(latestReport.receivedAt),
      ...(problemChecks.length ? { problems: problemChecks.slice(0, 8).map((check) => ({ check: asText(check.label) || asText(check.key), status: asText(check.status), summary: asText(check.summary).slice(0, 160) })) } : {}),
      ...(asRecord(reportRecord.db).ok === false ? { database: "not OK" } : {}),
    };
  });

  const signals = asRecordList(healthRecord.signals).map((entry) => {
    const reportedMinsAgo = entry.receivedAt ? minsAgo(entry.receivedAt) : null;
    return {
      system: asText(entry.system),
      ...(asRecord(entry.signals) as SignalStatuses),
      ...(Object.keys(asRecord(entry.notes)).length ? { measuredByStaffBrowsers: asRecord(entry.notes) } : {}),
      // Old results must not read as how the system is now.
      ...(reportedMinsAgo !== null && reportedMinsAgo > STALE_REPORT_MINS ? { fromReportMinsAgo: reportedMinsAgo } : {}),
    };
  });
  const reportsNotOk = reports.filter((report) => !report.ok || report.problems);
  const yesterday = myToday(new Date(nowMs - DAY_MS));
  const yesterdayLines = summariseDaySystems(dayRows.filter((row) => row.day === yesterday)).map(sayDaySystem);
  const activeEntries = (optimizing ?? []).filter((entry) => !entry.quietSince);
  return {
    headline:
      down.length || slow.length || stuckDatabases.length
        ? `${stuckDatabases.length ? `Database connection stuck: ${stuckDatabases.map((database) => asText(database.name)).join(", ")}. ` : ""}${down.length} down, ${slow.length} slow, ${up} up (of ${targets.length} checked systems)`
        : `All ${up} checked systems are up${noData.length ? ` (${noData.length} not checked yet)` : ""}`,
    down,
    slow,
    stuckDatabases,
    upCount: up,
    ...(databasesNotChecked.length ? { databasesNotCheckedYet: databasesNotChecked } : {}),
    ...(noData.length ? { notCheckedYet: noData } : {}),
    systemReportsWithProblems: reportsNotOk,
    systemReportsOk: reports.filter((report) => report.ok && !report.problems).map((report) => report.system),
    ...(signals.length ? { signals } : {}),
    ...(yesterdayLines.length ? { yesterday: { day: yesterday, systems: yesterdayLines } } : {}),
    // Left out when the list could not be read: a zero would claim nothing is flagged.
    ...(optimizing ? { needsOptimizing: { count: activeEntries.length, quietSinceADayOrMore: optimizing.length - activeEntries.length, ...(activeEntries[0] ? { first: `${activeEntries[0].system}: ${activeEntries[0].line}` } : {}) } } : {}),
    note: `Checks run every 5 minutes. Slow = answered in more than ${SLOW_MS} ms. Uptime is over the last 24 hours. stuckDatabases = the page may open, but the system's database left questions unanswered, so its screens fail now and then; it is not counted as up. signals are the four golden signals from each system's own report and from what the staff's browsers measured (over 3 s is a wait); not_watched means the report has no check for it, or too few pages were opened to judge; not_measured means its report stopped, so nobody knows.`,
  };
}

export function pickFields(value: unknown, fields: string[]): unknown {
  if (!fields.length) return value;
  const keep = new Set(fields);
  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 20) return node;
    if (Array.isArray(node)) return node.map((child) => walk(child, depth + 1));
    if (node && typeof node === "object") {
      const kept: UnknownRecord = {};
      for (const [key, child] of Object.entries(node as UnknownRecord)) {
        if (keep.has(key)) kept[key] = child;
        else if (child && typeof child === "object") {
          const inner = walk(child, depth + 1);
          if (inner && typeof inner === "object" && Object.keys(inner as UnknownRecord).length) kept[key] = inner;
        }
      }
      return kept;
    }
    return node;
  };
  return walk(value, 0);
}

// ChatGPT company-knowledge / deep-research connectors call exactly these two: search {query}, fetch {id}.

export const TICKET_CODE = /^[A-Za-z0-9]{1,12}-[A-Za-z0-9-]{1,20}$/;

export type SearchHit = { id: string; title: string; url: string };

export function ticketSearchResults(body: unknown, origin: string): SearchHit[] {
  return asRecordList(asRecord(body).tickets)
    .filter((ticket) => asText(ticket.code))
    .map((ticket) => ({
      id: asText(ticket.code),
      title: `${asText(ticket.code)} · ${asText(ticket.title).slice(0, 100)} [${asText(ticket.status)}${ticket.priority ? `, ${asText(ticket.priority)}` : ""}${ticket.system_code ? `, ${asText(ticket.system_code)}` : ""}]`,
      url: `${origin}/tickets/${encodeURIComponent(asText(ticket.code))}`,
    }));
}

// The results list keeps the shape ChatGPT requires; the count beside it says when there are more.
export function ticketSearchReply(body: unknown, origin: string, words: string) {
  const results = ticketSearchResults(body, origin);
  const total = Math.max(num(asRecord(body).total), results.length);
  const query = JSON.stringify({ q: words, status: "all", sort: "relevance", page_size: results.length, page: 2 });
  const more = `Showing the ${results.length} best matches of ${total}. For the rest: erp_get with path /api/v1/dev/tickets and query ${query}, or export_excel with q.`;
  return { results, shown: results.length, total, ...(total > results.length ? { more } : {}) };
}

export function ticketDocument(body: unknown, origin: string, maxChars: number) {
  const detailRecord = asRecord(body);
  const ticket = asRecord(detailRecord.ticket);
  const code = asText(ticket.code);
  // The ticket row carries only assigneeId; the name is on the last assign event (the page shows the same).
  const assigns = asRecordList(detailRecord.events).filter((event) => asText(event.kind) === "assign");
  const assignee = ticket.assigneeId === null || ticket.assigneeId === undefined ? "" : asText(assigns[assigns.length - 1]?.toValue);
  const lines: string[] = [
    `${code}: ${asText(ticket.title)}`,
    `System: ${asText(ticket.system_name) || asText(ticket.systemCode)}${ticket.module ? ` / ${asText(ticket.module)}` : ""} · Type: ${asText(ticket.type)} · Priority: ${asText(ticket.priority)} · Status: ${asText(ticket.status)} · Assignee: ${assignee || (ticket.assigneeId ? "assigned" : "unassigned")}`,
    `Reported by ${asText(ticket.reporterName)}${ticket.reporterDepartment ? ` (${asText(ticket.reporterDepartment)})` : ""} on ${asText(ticket.createdAt)}${ticket.resolvedAt ? ` · resolved ${asText(ticket.resolvedAt)}` : ""}${ticket.closedAt ? ` · closed ${asText(ticket.closedAt)}` : ""}`,
    ...(ticket.pageUrl ? [`Page: ${asText(ticket.pageUrl)}`] : []),
    "",
    asText(ticket.description),
    "",
    "Timeline:",
  ];
  for (const event of asRecordList(detailRecord.events)) {
    const kind = asText(event.kind);
    const who = asText(event.authorName);
    const at = asText(event.createdAt);
    const internal = asText(event.visibility) === "internal" ? " (internal)" : "";
    const files = asRecordList(event.attachments).map((attachment) => asText(attachment.filename)).filter(Boolean);
    if (kind === "comment") lines.push(`- ${at} ${who}${internal}: ${asText(event.body)}${files.length ? ` [files: ${files.join(", ")}]` : ""}`);
    else if (event.fromValue !== undefined || event.toValue !== undefined) lines.push(`- ${at} ${who}${internal}: ${kind} ${asText(event.fromValue) || "-"} → ${asText(event.toValue) || "-"}`);
    else lines.push(`- ${at} ${who}${internal}: ${kind}${event.body ? ` ${asText(event.body)}` : ""}`);
  }
  let text = lines.join("\n");
  let cut = false;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    cut = true;
  }
  return {
    id: code,
    title: `${code} · ${asText(ticket.title)}`,
    text,
    url: `${origin}/tickets/${encodeURIComponent(code)}`,
    metadata: {
      system: asText(ticket.systemCode),
      status: asText(ticket.status),
      priority: asText(ticket.priority),
      type: asText(ticket.type),
      assignee: assignee || null,
      createdAt: asText(ticket.createdAt),
      updatedAt: asText(ticket.updatedAt),
      events: asRecordList(detailRecord.events).length,
      ...(cut ? { truncated: true } : {}),
    },
  };
}

export const PROMPTS = [
  {
    name: "ticket_desk_today",
    title: "IT desk overview",
    description: "Open tickets by system and person, what is new and resolved this month, the oldest and the high-priority ones.",
    arguments: [{ name: "system", description: "System code, e.g. HC (default: all systems)", required: false }],
  },
  {
    name: "systems_health_now",
    title: "Are our systems up?",
    description: "Which systems are down or slow right now, since when, and any problems the systems report about themselves.",
    arguments: [],
  },
  {
    name: "find_ticket",
    title: "Find a ticket",
    description: "Find a ticket by code or words in it and summarise where it stands.",
    arguments: [{ name: "query", description: "Ticket code (e.g. HC-123) or words from its title / reporter", required: true }],
  },
];

export function promptText(name: string, args: UnknownRecord): string | null {
  const readArg = (argName: string) => asText(args[argName]).trim();
  switch (name) {
    case "ticket_desk_today": {
      const systemCode = readArg("system");
      return `Give me an overview of the IT desk${systemCode ? ` for ${systemCode}` : ""}: use ticket_summary${systemCode ? ` with system "${systemCode}"` : ""}. Tell me how many tickets are open, in progress and waiting on the reporter, by system and by person; how many came in and were resolved this month; and list the oldest open tickets and every high-priority open ticket with its code.`;
    }
    case "systems_health_now":
      return "Are all our systems up right now? Use health_summary. List anything down (and since when) or slow, and any problems the systems report about themselves. If everything is fine, say so in one line.";
    case "find_ticket": {
      const searchText = readArg("query");
      if (!searchText) return "Find a ticket: ask me for a ticket code or a few words from it, then use search and fetch.";
      return `Find the ticket "${searchText}": use search {query: "${searchText.replace(/"/g, "'")}"}, then fetch the best match. Summarise what was reported, its status, who has it, and the latest updates.`;
    }
    default:
      return null;
  }
}
