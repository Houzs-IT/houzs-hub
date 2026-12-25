// Whether the values in a proposal can work in the hub, asked before the person is: does the room, person, system or
// charge exist, and do the values fit each other. The hub's own route still decides when the action is carried out.
import { findCodeWord, formatDay } from "./staff-words.ts";
import { quoteTyped } from "./card-text.ts";
import { seriesStarts } from "../meetings/index.ts";
import { readFieldAt, type CatalogEntry } from "./write-catalog.ts";

type Values = Record<string, unknown>;
type Read = (path: string, query?: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;

const HOUR = 3_600_000;
const MALAYSIA_OFFSET = 8 * HOUR;
const nameSystem = (system: Values): string => quoteTyped(system.name || system.code);
const asValues = (value: unknown): Values => (value && typeof value === "object" && !Array.isArray(value) ? (value as Values) : {});
const asRows = (value: unknown): Values[] => (Array.isArray(value) ? value.map(asValues) : []);
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const isSet = (value: unknown): boolean => value !== undefined && value !== null && String(value).trim() !== "";

// A list the person may not open cannot be checked here, so it is left to the route.
async function readLists(read: Read, path: string, needed: string, query?: Record<string, unknown>): Promise<Values | null> {
  const reply = await read(path, query);
  const lists = asValues(reply.body);
  return reply.status === 200 && Array.isArray(lists[needed]) ? lists : null;
}

const listMissing = (wanted: readonly unknown[], rows: readonly Values[], field: string): unknown[] => {
  const known = new Set(rows.map((row) => String(row[field])));
  return wanted.filter((value) => !known.has(String(value)));
};

async function findTicketProblem(entry: CatalogEntry, body: Values, record: Values | null, read: Read, userId: number): Promise<string | null> {
  if (entry.id === "tickets_pickup" && record) {
    if (isSet(record.assigneeId) && record.assigneeId !== userId) return "someone else has already picked this ticket up.";
    if (record.status === "closed" || record.status === "rejected") return `this ticket is ${findCodeWord("ticket", "status", record.status)}, so it cannot be picked up.`;
  }
  if (isSet(body.system_code)) {
    const reply = await readLists(read, "/api/v1/dev/systems", "systems");
    const active = asRows(reply?.systems).filter((system) => system.active);
    if (reply && listMissing([body.system_code], active, "code").length) return `there is no system ${quoteTyped(body.system_code)}. Systems: ${active.map(nameSystem).join(", ")}.`;
  }
  // Someone who has left stays on a ticket they already had.
  if (isSet(body.assignee_id) && body.assignee_id !== record?.assigneeId) {
    const reply = await readLists(read, "/api/v1/dev/users", "users");
    if (reply && listMissing([body.assignee_id], asRows(reply.users), "id").length) return "that person is not an active IT Hub user. Pick someone from the team list.";
  }
  if (entry.id === "tickets_reorder") {
    const codes = asList(body.codes);
    const reply = await readLists(read, "/api/v1/dev/tickets", "tickets", { codes: codes.join(","), page_size: codes.length });
    const missing = reply ? listMissing(codes, asRows(reply.tickets), "code") : [];
    if (missing.length) return `no ticket ${missing.join(", ")} was found.`;
  }
  return null;
}

async function findHealthProblem(body: Values, read: Read): Promise<string | null> {
  if (!isSet(body.systemCode)) return null;
  const reply = await readLists(read, "/api/v1/dev/systems", "systems");
  const systems = asRows(reply?.systems);
  return reply && listMissing([body.systemCode], systems, "code").length ? `there is no system ${quoteTyped(body.systemCode)}. Systems: ${systems.map(nameSystem).join(", ")}.` : null;
}

const toCents = (amount: unknown): number => Math.round(Number(amount) * 100);

function findSplitProblem(splits: readonly Values[]): string | null {
  if (!splits.length) return null;
  if (splits.length === 1) return "a shared charge needs two systems or more.";
  if (new Set(splits.map((split) => split.systemCode)).size < splits.length) return "a system is in the split twice.";
  const percent = splits.reduce((sum, split) => sum + toCents(split.percent), 0) / 100;
  return percent === 100 ? null : `the shares add up to ${percent}%, not 100%.`;
}

async function findBillingProblem(entry: CatalogEntry, params: Readonly<Record<string, string>>, body: Values, read: Read): Promise<string | null> {
  const splitProblem = findSplitProblem(asRows(body.splits));
  if (splitProblem) return splitProblem;
  const lines = asRows(body.lines);
  if (entry.entity === "invoice" && lines.length) {
    const sum = lines.reduce((cents, line) => cents + toCents(line.amount), 0);
    if (sum !== toCents(body.total)) return `the lines add up to ${(sum / 100).toFixed(2)}, not the total ${(toCents(body.total) / 100).toFixed(2)}.`;
  }
  const isWorkspace = entry.entity === "workspace";
  if (!isWorkspace && !isSet(body.nickname) && !isSet(body.invoiceNo) && ![body.chargeId, body.accountId, body.statementLineId].some(isSet)) return null;
  const billing = await readLists(read, "/api/v1/dev/billing", "charges");
  if (!billing) return null;
  if (isWorkspace) {
    const isKnown = asRows(billing.workspaces).some((workspace) => workspace.vendor === body.vendor && workspace.workspaceId === body.workspaceId);
    return isKnown ? null : `there is no ${quoteTyped(body.vendor)} workspace ${quoteTyped(body.workspaceId)}.`;
  }
  const isOther = (row: Values) => String(row.id) !== params.id;
  const nickname = String(body.nickname ?? "").trim();
  if (nickname && asRows(billing.cards).some((card) => isOther(card) && card.nickname === nickname)) return `there is already a card called ${quoteTyped(nickname)}.`;
  const invoiceNo = String(body.invoiceNo ?? "").trim();
  if (invoiceNo && asRows(billing.invoices).some((invoice) => isOther(invoice) && invoice.invoiceNo === invoiceNo && invoice.vendor === String(body.vendor ?? "").trim())) return `invoice ${quoteTyped(invoiceNo)} from ${quoteTyped(body.vendor)} is already added.`;
  const links: [string, string, string][] = [["chargeId", "charges", "charge"], ["accountId", "accounts", "account"], ["statementLineId", "lines", "statement line"]];
  for (const [key, list, name] of links) {
    if (isSet(body[key]) && listMissing([body[key]], asRows(billing[list]), "id").length) return `no ${name} number ${String(body[key])} was found. Search for it first.`;
  }
  const paid = isSet(body.statementLineId) ? asRows(billing.invoices).find((invoice) => isOther(invoice) && invoice.statementLineId === body.statementLineId) : undefined;
  return paid ? `that statement line already pays invoice ${quoteTyped(paid.invoiceNo)}.` : null;
}

function findTimeProblem(body: Values, record: Values | null): string | null {
  const [start, end] = [body.start ?? record?.start, body.end ?? record?.end].map((time) => Date.parse(String(time)));
  if (end <= start) return "the meeting must end after it starts.";
  if (end - start > 24 * HOUR) return "a meeting can be at most one day long.";
  const isMoved = !record || start !== Date.parse(String(record.start)) || end !== Date.parse(String(record.end));
  return isMoved && end <= Date.now() ? "that time has passed. Pick a later one." : null;
}

function findRepeatProblem(body: Values): string | null {
  const repeat = String(body.repeat ?? "none");
  if (repeat === "none") return isSet(body.repeatUntil) ? "there is a date to repeat until but no repeat. Say how often the meeting repeats." : null;
  try {
    seriesStarts(Date.parse(String(body.start)), repeat, isSet(body.repeatUntil) ? String(body.repeatUntil) : null);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function findMeetingProblem(entry: CatalogEntry, body: Values, record: Values | null, read: Read): Promise<string | null> {
  const isBooking = entry.id === "meetings_create" || entry.id === "meetings_update";
  const timeProblem = isBooking ? (findTimeProblem(body, record) ?? findRepeatProblem(body)) : null;
  if (timeProblem) return timeProblem;
  if (entry.entity === "meeting_link" && Number(body.to ?? 24) <= Number(body.from ?? 0)) return "the link's hours must end after they start.";

  const rooms = [body.roomId, ...asList(body.rooms)].filter(isSet);
  const people = [...asList(body.attendees), ...asList(body.hosts)];
  const roomId = body.roomId === undefined ? record?.roomId : body.roomId;
  const videoUrl = body.videoUrl ?? readFieldAt(record, "video.url");
  const videoType = body.videoType ?? readFieldAt(record, "video.type");
  const needsLink = isBooking && !isSet(roomId) && !isSet(videoUrl);
  if (needsLink && videoType !== "meet") return "an online meeting needs a video link. Give one, or pick a room.";
  if (!needsLink && !rooms.length && !people.length) return null;

  const reply = await readLists(read, "/api/v1/meetings/bootstrap", "rooms");
  if (!reply) return null;
  if (needsLink && !reply.meetConnected) return "Google Meet is not connected, so the IT Hub cannot make the link. Give a video link, or pick a room.";
  const missingRooms = listMissing(rooms, asRows(reply.rooms), "id");
  if (missingRooms.length) return `that meeting room was not found. Rooms: ${asRows(reply.rooms).map((room) => quoteTyped(room.name)).join(", ") || "none"}.`;
  // Someone who has left stays on a meeting they were already in.
  const already = asList(record?.attendees).map(String);
  const missingPeople = listMissing(people.filter((key) => !already.includes(String(key))), asRows(reply.people), "key");
  return missingPeople.length ? `${missingPeople.length === 1 ? "one of the people is" : "some of the people are"} not in the meetings directory. Search for the person and pick them from it.` : null;
}

const findRoomProblem = (body: Values): string | null => {
  if (Number(body.openTo ?? 18) <= Number(body.openFrom ?? 9)) return "the room must close after it opens.";
  const backwards = asRows(body.closures).find((closure) => isSet(closure.to) && String(closure.to) < String(closure.from));
  return backwards ? `the closed dates ${formatDay(backwards.from) ?? ""} to ${formatDay(backwards.to) ?? ""} end before they start.` : null;
};

// The plain reason a proposal could never work, or null.
export async function findValueProblem(entry: CatalogEntry, params: Readonly<Record<string, string>>, body: Values, record: Values | null, read: Read, userId: number): Promise<string | null> {
  switch (entry.module) {
    case "tickets":
      return findTicketProblem(entry, body, record, read, userId);
    case "health":
      return findHealthProblem(body, read);
    case "billing":
      return findBillingProblem(entry, params, body, read);
    case "meetings":
      return entry.kind === "action" || entry.id === "meetings_link_update" ? null : findMeetingProblem(entry, body, record, read);
    case "meeting_rooms":
      return findRoomProblem(body);
    default:
      return null;
  }
}

const formatTime = (time: unknown): string => {
  const at = typeof time === "number" ? time : Date.parse(String(time));
  if (Number.isNaN(at)) return "";
  const local = new Date(at + MALAYSIA_OFFSET).toISOString();
  return `${formatDay(local.slice(0, 10)) ?? ""} ${local.slice(11, 16)}`;
};

// The booking route answers a clash with "conflict" and the details beside it; other people's meeting titles stay out.
export function describeClash(replyBody: unknown): string | null {
  const reply = asValues(replyBody);
  if (reply.error !== "conflict") return null;
  const conflict = asValues(reply.conflict);
  const busyCount = asRows(conflict.people).length;
  const reasons = [
    ...(conflict.room ? [`the room is already booked from ${formatTime(asValues(conflict.room).start)} to ${formatTime(asValues(conflict.room).end)}`] : []),
    ...(busyCount ? [`${busyCount} of the people in it ${busyCount === 1 ? "is" : "are"} already in another meeting at that time`] : []),
    ...asList(conflict.rules).map(String),
  ];
  const rooms = asRows(reply.suggestRooms).map((room) => quoteTyped(room.name));
  const ideas = [...(reply.suggestTime ? [`Next free time: ${formatTime(reply.suggestTime)}.`] : []), ...(rooms.length ? [`Free rooms at that time: ${rooms.join(", ")}.`] : [])];
  return [`${reasons.join("; ") || "that time clashes with another meeting"} (Malaysia time).`, ...ideas].join(" ");
}
