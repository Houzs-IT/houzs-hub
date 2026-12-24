import { sql, type SQL } from "drizzle-orm";
import type { DB } from "../../db/client";
import { MALAYSIA_UTC_OFFSET_MS as TZ_OFFSET_MS } from "../malaysia-time.ts";

// Every booking passes these rules wherever it comes from, so a guest cannot get what staff cannot. Malaysia has no DST: local is UTC+8.

export const MIN = 60_000;
export const HOUR = 3600_000;
export const DAY = 86400_000;

export const MEETING_LIMITS = {
  maxFilesPerUpload: 10,
  maxFileBytes: 25 * 1024 * 1024,
  maxMeetingDurationMs: 24 * HOUR,
  maxAttendees: 200,
  maxGuestEmails: 50,
  maxReminders: 5,
  maxCalendarSpanMs: 62 * DAY,
  maxDirectoryPeople: 5000,
  guestBookingsPerDay: 2,
  guestLeadTimeMs: 4 * HOUR,
  guestSlotMinStepMs: 30 * MIN,
  slotGridMs: 15 * MIN,
  minEndedDurationMs: 5 * MIN,
  reminderLookaheadMs: 7 * DAY,
} as const;

export const NOT_CANCELLED = sql`status <> 'cancelled'`;

export class MeetingInputError extends Error {}

export type Exec = Pick<DB, "execute">;
// getDb turns fetch_types off, so timestamptz columns arrive as text ("2026-11-24 02:00:00+00").
const DATE_COLS = new Set(["starts_at", "ends_at", "started_at", "ended_at", "created_at", "updated_at", "read_at", "at", "synced_at", "sent_at"]);
const pgDate = (text: string) => new Date(text.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"));
export const rows = async <T>(db: Exec, query: SQL): Promise<T[]> => {
  const resultRows = (await db.execute(query)) as unknown as Record<string, unknown>[];
  for (const row of resultRows)
    for (const column of Object.keys(row)) {
      const cellValue = row[column];
      if (typeof cellValue !== "string") continue;
      if (DATE_COLS.has(column)) row[column] = pgDate(cellValue);
      else if (INT_ARRAYS.has(column)) row[column] = pgArray(cellValue).map(Number);
      else if (TEXT_ARRAYS.has(column)) row[column] = pgArray(cellValue);
      else if (column === "guest" || column === "reminders") row[column] = JSON.parse(cellValue);
    }
  return resultRows as unknown as T[];
};
const INT_ARRAYS = new Set(["open_days", "room_ids", "days"]);
const TEXT_ARRAYS = new Set(["equipment", "host_keys", "guest_emails", "to_emails"]);
function pgArray(text: string): string[] {
  const inner = text.replace(/^\{|\}$/g, "");
  if (!inner) return [];
  const elements: string[] = [];
  let current = "";
  let isQuoted = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (isQuoted) {
      if (ch === "\\") current += inner[++i];
      else if (ch === '"') isQuoted = false;
      else current += ch;
    } else if (ch === '"') isQuoted = true;
    else if (ch === ",") {
      elements.push(current);
      current = "";
    } else current += ch;
  }
  elements.push(current);
  return elements;
}

const local = (epochMs: number) => new Date(epochMs + TZ_OFFSET_MS);
export const localDay = (epochMs: number) => local(epochMs).getUTCDay();
const localHours = (epochMs: number) => local(epochMs).getUTCHours() + local(epochMs).getUTCMinutes() / 60;
export const localIso = (epochMs: number) => local(epochMs).toISOString().slice(0, 10);
const localDayStart = (epochMs: number) => Date.parse(`${localIso(epochMs)}T00:00:00+08:00`);
export const atLocal = (iso: string, hour: number, minute = 0) => Date.parse(`${iso}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+08:00`);
// A time without a zone would be read as UTC on the Worker, 8 hours off Malaysia time.
const HAS_UTC_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;
export const isValidTime = (value: unknown): value is string | number =>
  (typeof value === "number" || (typeof value === "string" && HAS_UTC_OFFSET.test(value.trim()))) && Number.isFinite(new Date(value).getTime());

export type Room = {
  id: number;
  name: string;
  location: string;
  address: string;
  floor: string;
  seats: number;
  equipment: string[];
  open_days: number[];
  open_from: number;
  open_to: number;
  color: string;
  buffer_min: number;
  max_hours: number;
  advance_days: number;
  active: boolean;
  closures: { id: number; from: string; to: string; reason: string }[];
};

export type MeetingRow = {
  id: number;
  title: string;
  starts_at: Date;
  ends_at: Date;
  room_id: number | null;
  organizer: string;
  booked_by: string;
  notes: string;
  video_type: string;
  video_url: string;
  reminders: unknown;
  status: string;
  started_at: Date | null;
  ended_at: Date | null;
  series_id: string | null;
  created_in: string;
  link_id: number | null;
  guest: { name: string; phone: string; email: string; company: string } | null;
  guest_emails: string[];
};

export type Busy = { id: number; title: string; start: number; end: number; room_id: number | null; organizer: string; booked_by: string; people: string[] };

// scheduled -> live -> ended by the clock, unless someone pressed Start or End first.
export function effStatus(meeting: { status: string; starts_at: Date; ends_at: Date }, now: number): string {
  if (meeting.status === "cancelled" || meeting.status === "ended") return meeting.status;
  if (now >= meeting.ends_at.getTime()) return "ended";
  if (meeting.status === "live" || now >= meeting.starts_at.getTime()) return "live";
  return "scheduled";
}

export const isEnded = (meeting: { status: string; starts_at: Date; ends_at: Date }, now: number): boolean => effStatus(meeting, now) === "ended";

// Scoped by company: an email someone can set on their own account proves nothing about who they are in another system.
export function personKey(system: string, externalId: string): string {
  return `${system}:${externalId}`;
}

export async function loadRooms(db: Exec, onlyActive = false): Promise<Room[]> {
  const roomRows = await rows<Omit<Room, "closures">>(
    db,
    sql`SELECT id, name, location, address, floor, seats, equipment, open_days, open_from, open_to, color, buffer_min, max_hours, advance_days, active
        FROM meeting_rooms ${onlyActive ? sql`WHERE active` : sql``} ORDER BY location, name`,
  );
  const closureRows = await rows<{ id: number; room_id: number; from_date: string | Date; to_date: string | Date; reason: string }>(
    db,
    sql`SELECT id, room_id, from_date::text AS from_date, to_date::text AS to_date, reason FROM meeting_room_closures ORDER BY from_date`,
  );
  return roomRows.map((room) => ({
    ...room,
    closures: closureRows.filter((closure) => closure.room_id === room.id).map((closure) => ({ id: closure.id, from: String(closure.from_date).slice(0, 10), to: String(closure.to_date).slice(0, 10), reason: closure.reason })),
  }));
}

export function inHours(room: Room, start: number, end: number): boolean {
  return room.open_days.includes(localDay(start)) && localHours(start) >= room.open_from && (localHours(end) || 24) <= room.open_to && localIso(start) === localIso(end - 1);
}

function roomRules(room: Room, start: number, end: number, now: number): string[] {
  const violations: string[] = [];
  if (!room.active) violations.push(`${room.name} is not open for booking.`);
  if (localIso(start) !== localIso(end - 1)) violations.push("A booking must start and end on the same day.");
  for (const closure of room.closures) {
    const closureStart = atLocal(closure.from, 0);
    const closureEnd = atLocal(closure.to, 0) + DAY;
    if (start < closureEnd && closureStart < end) violations.push(`${room.name} is closed ${closure.from === closure.to ? closure.from : `${closure.from} to ${closure.to}`}${closure.reason ? ` (${closure.reason})` : ""}.`);
  }
  if (room.max_hours && end - start > room.max_hours * HOUR) violations.push(`${room.name} can be booked for at most ${room.max_hours} hours at a time.`);
  if (room.advance_days && start > localDayStart(now) + (room.advance_days + 1) * DAY) violations.push(`${room.name} can be booked at most ${room.advance_days} days ahead.`);
  return violations;
}

// Live meetings overlapping [from, to), with their people. Cancelled and finished ones never block.
export async function busyBetween(db: Exec, from: number, to: number, now: number): Promise<Busy[]> {
  const meetingRows = await rows<MeetingRow>(
    db,
    sql`SELECT id, title, starts_at, ends_at, room_id, organizer, booked_by, status FROM meetings
        WHERE ${NOT_CANCELLED} AND starts_at < ${new Date(to).toISOString()}::timestamptz AND ends_at > ${new Date(from).toISOString()}::timestamptz`,
  );
  const live = meetingRows.filter((meeting) => !isEnded(meeting, now));
  if (!live.length) return [];
  const attendees = await rows<{ meeting_id: number; person_key: string }>(
    db,
    sql`SELECT meeting_id, person_key FROM meeting_attendees WHERE meeting_id IN ${live.map((meeting) => meeting.id)}`,
  );
  return live.map((meeting) => ({
    id: meeting.id,
    title: meeting.title,
    start: meeting.starts_at.getTime(),
    end: meeting.ends_at.getTime(),
    room_id: meeting.room_id,
    organizer: meeting.organizer,
    booked_by: meeting.booked_by,
    people: [meeting.organizer, ...attendees.filter((attendee) => attendee.meeting_id === meeting.id).map((attendee) => attendee.person_key)],
  }));
}

export type Draft = { id: number | null; start: number; end: number; roomId: number | null; people: string[] };
export type Conflict = {
  room: { id: number; title: string; start: number; end: number; organizer: string } | null;
  people: { key: string; meeting: { id: number | null; title: string; start: number; end: number } }[];
  rules: string[];
};

export function conflictsIn(busy: Busy[], rooms: Room[], draft: Draft, now: number): Conflict {
  const room = draft.roomId ? rooms.find((candidate) => candidate.id === draft.roomId) ?? null : null;
  const bufferMs = (room?.buffer_min ?? 0) * MIN;
  const others = busy.filter((slot) => slot.id !== draft.id);
  const roomHit = room ? others.find((slot) => slot.room_id === room.id && slot.start < draft.end + bufferMs && draft.start - bufferMs < slot.end) ?? null : null;
  const people: Conflict["people"] = [];
  for (const personKeyValue of new Set(draft.people)) {
    const hit = others.find((slot) => slot.people.includes(personKeyValue) && slot.start < draft.end && draft.start < slot.end);
    if (hit) people.push({ key: personKeyValue, meeting: { id: hit.id, title: hit.title, start: hit.start, end: hit.end } });
  }
  return {
    room: roomHit && { id: roomHit.id, title: roomHit.title, start: roomHit.start, end: roomHit.end, organizer: roomHit.organizer },
    people,
    rules: room ? roomRules(room, draft.start, draft.end, now) : [],
  };
}

type Who = { organizer: string; booked_by: string; room_id: number | null; people: string[] };

export const mayChangeMeeting = (meeting: Pick<Who, "organizer" | "booked_by">, actor: string) => meeting.organizer === actor || meeting.booked_by === actor;

export const inMeeting = (meeting: Pick<Who, "organizer" | "booked_by" | "people">, actor: string) => mayChangeMeeting(meeting, actor) || meeting.people.includes(actor);

// An online meeting (no room) is private to the people in it; a room booking stays visible to everyone so the room calendar works.
export const maySeeMeeting = (meeting: Who, actor: string) => meeting.room_id !== null || inMeeting(meeting, actor);

// Files, notes and history: only the people in the meeting, even for a room booking (an HR or disciplinary meeting must not leak).
export const mayReadMeetingContent = inMeeting;

export const meetingVisibleSql = (key: string): SQL =>
  sql`(m.room_id IS NOT NULL OR m.organizer = ${key} OR m.booked_by = ${key} OR EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.person_key = ${key}))`;

export const inMeetingSql = (key: string): SQL =>
  sql`(m.organizer = ${key} OR m.booked_by = ${key} OR EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.person_key = ${key}))`;

type MeetingDetails = { title: string; notes: string | null; attendees: string[]; video: { type: string; url: string }; guest: unknown; guestEmails: string[]; reminders: unknown; linkId: unknown };

export const TAKEN_SLOT_TITLE = "Booked";

// A meeting as someone outside it sees it on the room calendar: when the room is taken and who booked it, nothing else.
export function forViewer<T extends MeetingDetails>(publicMeeting: T, inside: boolean): T & { detailsHidden?: true } {
  return inside ? publicMeeting : { ...publicMeeting, detailsHidden: true, title: TAKEN_SLOT_TITLE, notes: null, attendees: [], video: { type: "none", url: "" }, guest: null, guestEmails: [], reminders: [], linkId: null };
}

// A clash says when someone is busy; what they are busy with, and which meeting it is, is only for people in that meeting.
export function hideClashTitles(conflict: Conflict, busy: readonly Busy[], actor: string): Conflict {
  const isInside = (id: number | null) => busy.some((slot) => slot.id === id && inMeeting(slot, actor));
  return {
    ...conflict,
    room: conflict.room && (isInside(conflict.room.id) ? conflict.room : { ...conflict.room, title: TAKEN_SLOT_TITLE }),
    people: conflict.people.map((person) => (isInside(person.meeting.id) ? person : { ...person, meeting: { ...person.meeting, id: null, title: TAKEN_SLOT_TITLE } })),
  };
}

// When each of these people is busy, and nothing about why: what a colleague needs to find a common time.
export const busyTimes = (busy: readonly Busy[], people: readonly string[]): { key: string; start: string; end: string }[] =>
  people.flatMap((key) => busy.filter((slot) => slot.people.includes(key)).map((slot) => ({ key, start: new Date(slot.start).toISOString(), end: new Date(slot.end).toISOString() })));

export const hasConflict = (conflict: Conflict) => Boolean(conflict.room || conflict.people.length || conflict.rules.length);

export function freeRooms(busy: Busy[], rooms: Room[], draft: Draft, now: number, seatsNeeded: number): Room[] {
  return rooms
    .filter((room) => room.active && room.id !== draft.roomId && room.seats >= seatsNeeded)
    .filter((room) => !hasConflict(conflictsIn(busy, rooms, { ...draft, roomId: room.id, people: [] }, now)))
    .sort((a, b) => a.seats - b.seats);
}

export function nextFreeTime(busy: Busy[], rooms: Room[], draft: Draft, now: number): number | null {
  const durationMs = draft.end - draft.start;
  const dayEnd = atLocal(localIso(draft.start), 21);
  for (let candidateStart = draft.start + 15 * MIN; candidateStart + durationMs <= dayEnd; candidateStart += 15 * MIN) {
    if (candidateStart < now) continue;
    if (!hasConflict(conflictsIn(busy, rooms, { ...draft, start: candidateStart, end: candidateStart + durationMs }, now))) return candidateStart;
  }
  return null;
}

export function seriesStarts(start: number, repeat: string, untilIso: string | null): number[] {
  if (!repeat || repeat === "none") return [start];
  const until = atLocal(untilIso ?? localIso(start + 56 * DAY), 0) + DAY;
  const starts: number[] = repeat === "monthly" ? monthlyStarts(start, until) : [];
  let occurrenceStart = start;
  for (let stepCount = 0; repeat !== "monthly" && stepCount < 200 && occurrenceStart < until; stepCount++) {
    const dayOfWeek = localDay(occurrenceStart);
    if (repeat !== "weekdays" || (dayOfWeek > 0 && dayOfWeek < 6)) starts.push(occurrenceStart);
    occurrenceStart += repeat === "weekly" ? 7 * DAY : DAY;
  }
  if (!starts.length) throw new MeetingInputError("The repeat ends before the first meeting. Pick a later end date.");
  if (starts.length > 120) throw new MeetingInputError("A repeat can create at most 120 meetings. Pick an earlier end date.");
  return starts;
}

// Same date every month at the same Malaysia time; a month without that date (the 31st, Feb 30) is skipped, like Google Calendar.
function monthlyStarts(start: number, until: number): number[] {
  const [year, month, dayOfMonth] = localIso(start).split("-").map(Number);
  const timeOfDayMs = start - atLocal(localIso(start), 0);
  const starts: number[] = [];
  for (let monthOffset = 0; monthOffset < 200; monthOffset++) {
    const candidateDay = new Date(Date.UTC(year, month - 1 + monthOffset, dayOfMonth));
    if (candidateDay.getUTCDate() !== dayOfMonth) continue;
    const occurrenceStart = atLocal(candidateDay.toISOString().slice(0, 10), 0) + timeOfDayMs;
    if (occurrenceStart >= until) break;
    starts.push(occurrenceStart);
  }
  return starts;
}

export function fmtTime(epochMs: number): string {
  const localDate = local(epochMs);
  let hour = localDate.getUTCHours();
  const minute = localDate.getUTCMinutes();
  const meridiem = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  return `${hour}:${String(minute).padStart(2, "0")} ${meridiem}`;
}
export function fmtDay(epochMs: number): string {
  const localDate = local(epochMs);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][localDate.getUTCDay()]} ${localDate.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][localDate.getUTCMonth()]}`;
}

export async function notify(db: Exec, keys: string[], text: string, meetingId: number | null) {
  const uniqueKeys = [...new Set(keys.filter(Boolean))];
  for (const personKeyValue of uniqueKeys) await db.execute(sql`INSERT INTO meeting_notifications (person_key, meeting_id, text) VALUES (${personKeyValue}, ${meetingId}, ${text})`);
}

export async function history(db: Exec, meetingId: number, who: string, text: string) {
  await db.execute(sql`INSERT INTO meeting_history (meeting_id, who, text) VALUES (${meetingId}, ${who}, ${text})`);
}

// Holds the room's row until the transaction ends, so two people saving the same slot at once go one after the other.
export async function lockRoom(tx: Exec, roomId: number | null) {
  if (roomId) await tx.execute(sql`SELECT id FROM meeting_rooms WHERE id = ${roomId} FOR UPDATE`);
}

// The advisory-lock keys for the people of a booking: each once, in one fixed order (no deadlock between two bookings).
export function personLockKeys(people: string[]): string[] {
  return [...new Set(people.filter(Boolean))].sort().map((personKeyValue) => `hub-meeting-person:${personKeyValue}`);
}

// lockRoom serialises bookings of one ROOM; bookings sharing a PERSON (online meetings have no room) need this, taken after lockRoom.
export async function lockPeople(tx: Exec, people: string[]) {
  for (const lockKey of personLockKeys(people)) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
}

export const toPgIntArray = (numbers: number[]) => sql`string_to_array(${numbers.map((value) => String(Math.trunc(value))).join(",")}, ',')::int[]`;
export const toPgTextArray = (texts: string[]) => sql`string_to_array(${texts.map((text) => text.replace(/,/g, " ")).join(",")}, ',')::text[]`;

export async function nameOf(db: Exec, key: string): Promise<string> {
  const [person] = await rows<{ name: string }>(db, sql`SELECT name FROM meeting_people WHERE person_key = ${key} ORDER BY synced_at DESC LIMIT 1`);
  return person?.name ?? key;
}
