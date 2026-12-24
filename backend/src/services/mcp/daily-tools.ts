import { asRecord, asRecordList, num, type UnknownRecord } from "./coerce.ts";
import { MALAYSIA_UTC_OFFSET_MS as MY_MS } from "../malaysia-time.ts";
import { ALL_PAGES_MAX_ROWS } from "./all-pages.ts";
import { summariseOverdue } from "./period-tools.ts";

const asText = (value: unknown): string => (value === undefined || value === null ? "" : value instanceof Date ? value.toISOString() : String(value));
const cmp = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const DAY_MS = 86_400_000;

const ageDays = (createdAt: unknown, nowMs: number): number => {
  const createdMs = Date.parse(asText(createdAt));
  return Number.isFinite(createdMs) ? Math.floor((nowMs - createdMs) / DAY_MS) : 0;
};

export function myDay(value: unknown): string {
  const instantMs = Date.parse(asText(value));
  return Number.isFinite(instantMs) ? new Date(instantMs + MY_MS).toISOString().slice(0, 10) : "";
}

const tally = (rows: UnknownRecord[], key: (row: UnknownRecord) => string, weight: (row: UnknownRecord) => number = () => 1): Record<string, number> => {
  const totals: Record<string, number> = {};
  for (const row of rows) {
    const groupKey = key(row) || "(none)";
    totals[groupKey] = (totals[groupKey] ?? 0) + weight(row);
  }
  return Object.fromEntries(Object.entries(totals).sort((x, y) => y[1] - x[1]));
};

const ticketUrl = (origin: string, code: string) => `${origin}/tickets/${encodeURIComponent(code)}`;

const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };
const byUrgency = (first: UnknownRecord, second: UnknownRecord) => (PRIORITY_ORDER[asText(first.priority)] ?? 3) - (PRIORITY_ORDER[asText(second.priority)] ?? 3) || cmp(asText(first.created_at), asText(second.created_at));

const listTicket = (ticket: UnknownRecord, nowMs: number, origin: string) => ({
  code: asText(ticket.code),
  title: asText(ticket.title).slice(0, 120),
  system: asText(ticket.system_code),
  type: asText(ticket.type),
  status: asText(ticket.status),
  priority: asText(ticket.priority),
  assignee: asText(ticket.assignee_name) || null,
  reporter: asText(ticket.reporter_name) || null,
  ageDays: ageDays(ticket.created_at, nowMs),
  url: ticketUrl(origin, asText(ticket.code)),
});

// "Overdue" always means past the SLA (summariseOverdue); a ticket open longer than this many days is only old.
export const OLD_TICKET_DAYS = 3;

export function summariseTicketsToday(report: unknown, options: { today: string; olderThanDays: number; system: string | null; origin: string }, nowMs: number = Date.now()) {
  const reportRecord = asRecord(report);
  const sysOk = (row: UnknownRecord) => !options.system || asText(row.sys) === options.system;
  const open = asRecordList(reportRecord.open_tickets).filter(sysOk);
  const openedFlow = asRecordList(reportRecord.flow_opened).filter((x) => sysOk(x) && asText(x.k) === options.today);
  const doneToday = asRecordList(reportRecord.done).filter((x) => sysOk(x) && asText(x.period) === "now" && asText(x.k) === options.today);
  const openedTodayOpen = open.filter((ticket) => myDay(ticket.created_at) === options.today);
  const brief = (ticket: UnknownRecord) => ({
    code: asText(ticket.code),
    title: asText(ticket.title).slice(0, 120),
    system: asText(ticket.sys),
    type: asText(ticket.type),
    module: asText(ticket.module) || null,
    status: asText(ticket.status) || null,
    priority: asText(ticket.priority),
    assignee: asText(ticket.assignee) || null,
    ageDays: ticket.created_at ? ageDays(ticket.created_at, nowMs) : undefined,
    url: ticketUrl(options.origin, asText(ticket.code)),
  });
  const urgent = open.filter((ticket) => asText(ticket.priority) === "high").sort((a, b) => cmp(asText(a.created_at), asText(b.created_at)));
  const old = open.filter((ticket) => ageDays(ticket.created_at, nowMs) > options.olderThanDays).sort((a, b) => cmp(asText(a.created_at), asText(b.created_at)));
  const openedTotal = openedFlow.reduce((total, flowRow) => total + num(flowRow.n), 0);
  return {
    day: options.today,
    ...(options.system ? { system: options.system } : {}),
    openedToday: {
      total: openedTotal,
      bySystem: tally(openedFlow, (x) => asText(x.sys), (x) => num(x.n)),
      byType: tally(openedFlow, (x) => asText(x.type), (x) => num(x.n)),
      stillOpen: openedTodayOpen.length,
      titles: openedTodayOpen.slice(0, 15).map(brief),
    },
    resolvedToday: {
      total: doneToday.length,
      bySystem: tally(doneToday, (x) => asText(x.sys)),
      byType: tally(doneToday, (x) => asText(x.type)),
      titles: doneToday.slice(0, 15).map(brief),
    },
    openNow: {
      total: open.length,
      bySystem: tally(open, (ticket) => asText(ticket.sys)),
      byType: tally(open, (ticket) => asText(ticket.type)),
      byModule: Object.fromEntries(Object.entries(tally(open, (ticket) => asText(ticket.module))).slice(0, 15)),
      byStatus: tally(open, (ticket) => asText(ticket.status)),
    },
    urgent: { total: urgent.length, tickets: urgent.slice(0, 15).map(brief) },
    overdue: { total: summariseOverdue(report, { systems: options.system ? [options.system] : [], origin: options.origin }, nowMs).pastSla.total, rule: "Past the Reports page's SLA. tickets_overdue lists them." },
    openOverNDays: { days: options.olderThanDays, total: old.length, tickets: old.slice(0, 15).map(brief) },
    note: `Days are Malaysia time. Urgent = high priority. Overdue = past the SLA: high 24 h, medium 3 days, low 7 days, not counting time waiting on the reporter; tickets imported from the old sheet never count. openOverNDays = open more than ${options.olderThanDays} days, whether overdue or not. Category = type (bug / development) and module. "Opened today" counts every ticket raised today; the titles list those still open.`,
  };
}

export const AGE_BUCKETS = [
  { label: "0-2 days", max: 2 },
  { label: "3-7 days", max: 7 },
  { label: "8-30 days", max: 30 },
  { label: "over 30 days", max: Infinity },
];

// `total` is the list's own count of every match; breakdowns cover the rows read, and the reply says when that is fewer.
export function summariseTicketList(body: unknown, options: { olderThanDays: number; origin: string; filters: UnknownRecord }, nowMs: number = Date.now()) {
  const listRecord = asRecord(body);
  const rows = asRecordList(listRecord.tickets);
  const total = num(listRecord.total);
  const aged = rows.filter((ticket) => ageDays(ticket.created_at, nowMs) >= options.olderThanDays);
  const byAge: Record<string, number> = Object.fromEntries(AGE_BUCKETS.map((bucket) => [bucket.label, 0]));
  for (const ticket of aged) {
    const age = ageDays(ticket.created_at, nowMs);
    byAge[(AGE_BUCKETS.find((bucket) => age <= bucket.max) ?? AGE_BUCKETS[AGE_BUCKETS.length - 1]).label]++;
  }
  return {
    filters: options.filters,
    matching: options.olderThanDays > 0 ? aged.length : total,
    ...(options.olderThanDays > 0 ? { olderThanDays: options.olderThanDays, matchingAnyAge: total } : {}),
    ...(rows.length < total ? { note: `Counted from the oldest ${rows.length} of ${total} matching tickets.` } : {}),
    byStatus: tally(aged, (ticket) => asText(ticket.status)),
    byPriority: tally(aged, (ticket) => asText(ticket.priority)),
    bySystem: tally(aged, (ticket) => asText(ticket.system_code)),
    byAge,
    byAssignee: Object.fromEntries(Object.entries(tally(aged, (ticket) => asText(ticket.assignee_name) || "Unassigned")).slice(0, 20)),
    oldest: aged.slice(0, 10).map((ticket) => listTicket(ticket, nowMs, options.origin)),
    sla: "Tickets keep no due date: olderThanDays means open longer than N days. For past SLA (the Reports page's rule) use tickets_overdue.",
  };
}

export function summariseMyTickets(body: unknown, origin: string, nowMs: number = Date.now()) {
  const listRecord = asRecord(body);
  const rows = asRecordList(listRecord.tickets);
  const total = num(listRecord.total) || rows.length;
  return {
    assignedToMe: total,
    byStatus: tally(rows, (ticket) => asText(ticket.status)),
    byPriority: tally(rows, (ticket) => asText(ticket.priority)),
    waitingOnReporter: rows.filter((ticket) => asText(ticket.status) === "waiting_reporter").length,
    openOver7Days: rows.filter((ticket) => ageDays(ticket.created_at, nowMs) > 7).length,
    tickets: [...rows].sort(byUrgency).slice(0, 30).map((ticket) => listTicket(ticket, nowMs, origin)),
    ...(rows.length < total ? { note: `Listing ${rows.length} of ${total}.` } : {}),
  };
}

export function myDayRange(day: string): { from: string; to: string } {
  const start = Date.parse(`${day}T00:00:00+08:00`);
  return { from: new Date(start).toISOString(), to: new Date(start + DAY_MS).toISOString() };
}

const hhmm = (iso: unknown): string => {
  const instantMs = Date.parse(asText(iso));
  return Number.isFinite(instantMs) ? new Date(instantMs + MY_MS).toISOString().slice(11, 16) : "";
};

const briefMeeting = (meeting: UnknownRecord, roomNames?: ReadonlyMap<number, string>) => ({
  id: num(meeting.id),
  title: asText(meeting.title).slice(0, 120),
  time: `${hhmm(meeting.start)}-${hhmm(meeting.end)}`,
  status: asText(meeting.status),
  roomId: meeting.roomId ?? null,
  ...(roomNames && meeting.roomId ? { room: nameRoom(meeting, roomNames) } : {}),
  organizer: asText(meeting.organizer) || null,
  attendees: Array.isArray(meeting.attendees) ? (meeting.attendees as unknown[]).length : 0,
  video: asRecord(meeting.video).url ? "yes" : "no",
});

const onDay = (meeting: UnknownRecord, range: { from: string; to: string }) => asText(meeting.start) < range.to && asText(meeting.end) > range.from;

const nameRoom = (meeting: UnknownRecord, roomNames: ReadonlyMap<number, string>): string => roomNames.get(num(meeting.roomId)) ?? `room ${asText(meeting.roomId)}`;
// Two rooms may carry one name, so those also show their number.
export function readRoomNames(reply: unknown): Map<number, string> {
  const rooms = asRecordList(asRecord(reply).names);
  const isShared = (name: unknown) => rooms.filter((room) => room.name === name).length > 1;
  return new Map(rooms.map((room) => [num(room.id), isShared(room.name) ? `${asText(room.name)} (room ${num(room.id)})` : asText(room.name)]));
}

export function summariseFreeRooms(reply: unknown, asked: { date: string; from: string; to: string; seats: number }) {
  const rooms = asRecordList(asRecord(reply).rooms);
  const showTimes = (room: UnknownRecord) => asRecordList(room.freeTimes).map((free) => `${hhmm(free.start)}-${hhmm(free.end).replace("00:00", "24:00")}`);
  const describeRoom = (room: UnknownRecord) => ({ roomId: num(room.id), room: asText(room.name), place: [room.location, room.floor].map(asText).filter(Boolean).join(", "), seats: num(room.seats), equipment: room.equipment ?? [], ...(room.maxHours ? { longestBookingHours: num(room.maxHours) } : {}), freeTimes: showTimes(room) });
  const isAvailable = (room: UnknownRecord) => (asked.from ? asRecord(room.asked).isFree === true : asRecordList(room.freeTimes).length > 0);
  const reasonOf = (room: UnknownRecord) => asText(asRecord(room.asked).reason) || asText(room.closedReason) || "No free time left that day.";
  const free = rooms.filter(isAvailable);
  return {
    day: asked.date,
    ...(asked.from ? { time: `${asked.from}-${asked.to}` } : {}),
    ...(asked.seats ? { seatsNeeded: asked.seats } : {}),
    freeRooms: free.length,
    free: free.map((room) => ({ ...describeRoom(room), ...(asRecord(room.asked).isOutsideHours ? { note: "Outside the room's opening hours." } : {}) })),
    notFree: rooms.filter((room) => !isAvailable(room)).map((room) => ({ ...describeRoom(room), reason: reasonOf(room) })),
    note: `Times are Malaysia time.${rooms.length ? "" : asked.seats ? " No room has that many seats." : " The hub has no open meeting room."}`,
  };
}

// /meetings/mine returns meetings from a day ago on, /calendar everything visible that day; the names come from /rooms/free.
export function summariseMeetingsDay(mine: unknown, calendar: unknown, day: string, roomNames: ReadonlyMap<number, string> = new Map()) {
  const dayRange = myDayRange(day);
  const ownMeetings = asRecordList(asRecord(mine).meetings).filter((meeting) => onDay(meeting, dayRange)).sort((a, b) => cmp(asText(a.start), asText(b.start)));
  const rooms = asRecordList(asRecord(calendar).meetings)
    .filter((meeting) => onDay(meeting, dayRange) && meeting.roomId !== null && meeting.roomId !== undefined)
    .sort((a, b) => cmp(asText(a.start), asText(b.start)));
  return {
    day,
    myMeetings: ownMeetings.length,
    mine: ownMeetings.slice(0, 20).map((meeting) => briefMeeting(meeting, roomNames)),
    roomBookings: rooms.length,
    roomBookingsByRoom: tally(rooms, (meeting) => nameRoom(meeting, roomNames)),
    rooms: rooms.slice(0, 30).map((meeting) => briefMeeting(meeting, roomNames)),
    note: "Times are Malaysia time. For the rooms that are free, use free_rooms.",
  };
}

export type BriefPart = { ok: true; value: unknown } | { ok: false; message: string };

export function buildDailyBrief(
  parts: { mine: BriefPart; unassignedHigh: BriefPart; meetings: BriefPart; notifications: BriefPart },
  day: string,
  origin: string,
  nowMs: number = Date.now(),
) {
  const section = <T,>(part: BriefPart, read: (answer: unknown) => T): T | { unavailable: string } => (part.ok ? read(part.value) : { unavailable: part.message });
  const top5 = (rows: UnknownRecord[]) => rows.slice(0, 5).map((ticket) => listTicket(ticket, nowMs, origin));
  const dayRange = myDayRange(day);
  return {
    day,
    myOpenTickets: section(parts.mine, (answer) => {
      const rows = asRecordList(asRecord(answer).tickets);
      return {
        count: num(asRecord(answer).total) || rows.length,
        highPriority: rows.filter((ticket) => asText(ticket.priority) === "high").length,
        waitingOnReporter: rows.filter((ticket) => asText(ticket.status) === "waiting_reporter").length,
        openOver7Days: rows.filter((ticket) => ageDays(ticket.created_at, nowMs) > 7).length,
        top: top5([...rows].sort(byUrgency)),
      };
    }),
    unassignedHighPriority: section(parts.unassignedHigh, (answer) => ({ count: num(asRecord(answer).total) || asRecordList(asRecord(answer).tickets).length, top: top5(asRecordList(asRecord(answer).tickets)) })),
    myMeetingsToday: section(parts.meetings, (answer) => {
      const dayMeetings = asRecordList(asRecord(answer).meetings)
        .filter((meeting) => onDay(meeting, dayRange))
        .sort((a, b) => cmp(asText(a.start), asText(b.start)));
      return { count: dayMeetings.length, top: dayMeetings.slice(0, 5).map((meeting) => briefMeeting(meeting)) };
    }),
    unreadNotifications: section(parts.notifications, (answer) => {
      const rows = asRecordList(asRecord(answer).notifications);
      return {
        count: num(asRecord(answer).total) || rows.length,
        top: rows.slice(0, 5).map((notification) => ({ ticket: asText(notification.ticket_code), title: asText(notification.ticket_title).slice(0, 100), what: asText(notification.kind), by: asText(notification.author_name), at: asText(notification.created_at) })),
      };
    }),
    note: "openOver7Days is age only, not overdue: tickets_overdue gives the ones past their SLA. Ticket codes open with fetch.",
  };
}

export const EXPORT_ROW_CAP = ALL_PAGES_MAX_ROWS;

export type ExportColumn = { key: string; header: string; kind?: "text" | "number" | "money" | "date" };

export const TICKET_EXPORT_COLUMNS: ExportColumn[] = [
  { key: "code", header: "Code" },
  { key: "system_code", header: "System" },
  { key: "title", header: "Title" },
  { key: "type", header: "Type" },
  { key: "priority", header: "Priority" },
  { key: "status", header: "Status" },
  { key: "assignee_name", header: "Assignee" },
  { key: "reporter_name", header: "Reporter" },
  { key: "reporter_department", header: "Reporter department" },
  { key: "created_at", header: "Created (MYT)", kind: "date" },
  { key: "updated_at", header: "Updated (MYT)", kind: "date" },
  { key: "legacy_code", header: "Legacy code" },
];

export function pickColumns(allColumns: ExportColumn[], fields: unknown): ExportColumn[] {
  const wantedNames = Array.isArray(fields) ? (fields as unknown[]).map((field) => asText(field).trim().toLowerCase()).filter(Boolean) : [];
  if (!wantedNames.length) return allColumns;
  const picked = allColumns.filter((column) => wantedNames.includes(column.key.toLowerCase()) || wantedNames.includes(column.header.toLowerCase()));
  return picked.length ? picked : allColumns;
}

// Requested fields that match no column, so the answer can say so instead of quietly leaving them out.
export function unknownFields(allColumns: ExportColumn[], fields: unknown): string[] {
  if (!Array.isArray(fields)) return [];
  const known = new Set(allColumns.flatMap((column) => [column.key.toLowerCase(), column.header.toLowerCase()]));
  return (fields as unknown[]).map((field) => asText(field).trim()).filter((field) => field && !known.has(field.toLowerCase()));
}

// Malaysia days, inclusive; empty bounds = open.
export function inCreatedRange(row: UnknownRecord, from: string, to: string): boolean {
  const day = myDay(row.created_at);
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

export function exportFileName(listName: string, day: string): string {
  return `hub-${listName.replace(/[^a-z0-9-]/gi, "")}-${day}.xlsx`;
}

export const RATE_LIMITS = { perMinute: 60, perDay: 3000 };

// The person's slots for one tool call: this minute first, then today, so a call refused for the minute leaves the day alone.
export function callSlots(userId: number, nowMs: number = Date.now(), limits = RATE_LIMITS): { key: string; limit: number; ttlMs: number }[] {
  return [
    { key: `call:u${userId}:min:${Math.floor(nowMs / 60_000)}`, limit: limits.perMinute, ttlMs: 2 * 60_000 },
    { key: `call:u${userId}:day:${new Date(nowMs + MY_MS).toISOString().slice(0, 10)}`, limit: limits.perDay, ttlMs: 2 * 86_400_000 },
  ];
}

// takeSlots' answer for callSlots: -1 = go ahead, 0 = this minute is full, 1 = today is full.
export function slotRefusal(fullIndex: number, limits = RATE_LIMITS): string | null {
  if (fullIndex === 0) return rateLimitMessage({ minute: limits.perMinute, day: 0 }, limits);
  if (fullIndex === 1) return rateLimitMessage({ minute: 0, day: limits.perDay }, limits);
  return null;
}

// The limiter could not be read: refuse rather than run unlimited.
export const LIMITER_DOWN = "The AI connector could not check its usage limits just now, so nothing was run. Try again in a minute.";

export function rateLimitMessage(counts: { minute: number; day: number }, limits = RATE_LIMITS): string | null {
  if (counts.day >= limits.perDay) return `Daily limit reached: ${limits.perDay} AI Connector lookups today (Malaysia time). Try again tomorrow.`;
  if (counts.minute >= limits.perMinute) return `Too many requests - wait a minute (limit ${limits.perMinute} lookups a minute).`;
  return null;
}

export const DAILY_BRIEF_PROMPT = {
  name: "daily-brief",
  title: "What do I need to look at today?",
  description: "Your open tickets (high priority and the oldest first), unassigned high-priority tickets, your meetings today and unread notifications.",
  arguments: [] as { name: string; description: string; required: boolean }[],
};

export const DAILY_BRIEF_TEXT =
  "What do I need to look at today? Use daily_brief. Start with anything of mine that is high priority or open more than 7 days, then unassigned high-priority tickets, my meetings today (with times) and unread notifications. Give ticket codes with links. If a part says I do not have access, say so in one line.";
