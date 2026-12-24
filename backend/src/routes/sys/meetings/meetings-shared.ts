import { sql } from "drizzle-orm";
import type { Context } from "hono";
import type { DB } from "../../../db/client";
import {
  DAY,
  MEETING_LIMITS,
  MeetingInputError,
  NOT_CANCELLED,
  busyBetween,
  conflictsIn,
  effStatus,
  freeRooms,
  hasConflict,
  hideClashTitles,
  loadRooms,
  mayChangeMeeting,
  maySeeMeeting,
  meetingVisibleSql,
  nextFreeTime,
  personKey,
  rows,
  type Draft,
  type MeetingRow,
  isValidTime,
} from "../../../services/meetings";
import { bookingCode, type LinkRow } from "../../../services/meetings/guest-booking";
import type { SysApp } from "../../../types";

export type RouteContext = Context<SysApp>;
const MEETING_GONE_ERROR = "That meeting is not there any more.";
export type MeetingWithPeople = MeetingRow & { people: string[] };
const VIDEO = new Set(["none", "meet", "zoom", "link"]);
export const REPEAT = new Set(["none", "daily", "weekdays", "weekly", "monthly"]);
const CHANNELS = new Set(["erp", "email", "wa"]);

export { bookingCode };

const readHeader = (c: RouteContext, name: string, max = 200) => (c.req.header(name) ?? "").trim().slice(0, max);
export const canManage = (c: RouteContext) => readHeader(c, "X-Can-Manage-Rooms") === "1";
export const isIsoDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
export { isValidTime };
export const msToIso = (epochMs: number) => new Date(epochMs).toISOString();

// Adds the person to the directory when they are new. Once they are in it, only the ERP's own staff list (PUT /directory)
// changes the address their mail goes to or brings back someone it switched off; a header on one call never does.
export async function loadActorKey(c: RouteContext, db: DB): Promise<string> {
  const system = c.get("systemCode");
  const externalId = c.get("reporterId");
  if (externalId === "guest" || externalId === "system") throw new MeetingInputError("This call needs a signed-in person.");
  const name = readHeader(c, "X-Person-Name") || `User ${externalId}`;
  const email = readHeader(c, "X-Person-Email") || null;
  const key = personKey(system, externalId);
  await db.execute(sql`INSERT INTO meeting_people (system_code, external_id, person_key, name, email, company, department, active, synced_at)
    VALUES (${system}, ${externalId}, ${key}, ${name}, ${email}, ${readHeader(c, "X-Person-Company")}, ${readHeader(c, "X-Person-Department")}, true, now())
    ON CONFLICT (system_code, external_id) DO UPDATE SET person_key = EXCLUDED.person_key, name = EXCLUDED.name, email = COALESCE(NULLIF(meeting_people.email, ''), EXCLUDED.email),
      company = CASE WHEN EXCLUDED.company <> '' THEN EXCLUDED.company ELSE meeting_people.company END,
      department = CASE WHEN EXCLUDED.department <> '' THEN EXCLUDED.department ELSE meeting_people.department END,
      synced_at = now()`);
  return key;
}

export type Person = { key: string; name: string; email: string | null; company: string; department: string };
// Everyone can be invited by name, so names, companies and departments go to every signed-in person; an email address only
// to its owner. Invitations are sent from the stored address, never from the page.
// ponytail: bootstrap sends the whole directory; at a few thousand people add a search endpoint and load names on demand.
export async function directory(db: DB, actor: string): Promise<Person[]> {
  // One person can come from several systems; the newest row wins for their details.
  return rows<Person>(
    db,
    sql`SELECT DISTINCT ON (person_key) person_key AS key, name, CASE WHEN person_key = ${actor} THEN email END AS email, company, department
        FROM meeting_people WHERE active ORDER BY person_key, synced_at DESC`,
  );
}

export function publicMeeting(meeting: MeetingRow & { people?: string[] }, now: number) {
  return {
    id: meeting.id,
    title: meeting.title,
    start: meeting.starts_at.toISOString(),
    end: meeting.ends_at.toISOString(),
    roomId: meeting.room_id,
    organizer: meeting.organizer,
    bookedBy: meeting.booked_by,
    attendees: (meeting.people ?? []).filter((p) => p !== meeting.organizer),
    notes: meeting.notes,
    video: { type: meeting.video_type, url: meeting.video_url },
    reminders: meeting.reminders,
    status: effStatus(meeting, now),
    startedAt: meeting.started_at?.toISOString() ?? null,
    endedAt: meeting.ended_at?.toISOString() ?? null,
    seriesId: meeting.series_id,
    createdIn: meeting.created_in,
    linkId: meeting.link_id,
    guest: meeting.guest,
    guestEmails: meeting.guest_emails ?? [],
  };
}

export async function withPeople(db: DB, meetingRows: MeetingRow[]) {
  if (!meetingRows.length) return [] as (MeetingRow & { people: string[] })[];
  const attendeeRows = await rows<{ meeting_id: number; person_key: string }>(db, sql`SELECT meeting_id, person_key FROM meeting_attendees WHERE meeting_id IN ${meetingRows.map((meeting) => meeting.id)}`);
  return meetingRows.map((meeting) => ({ ...meeting, people: attendeeRows.filter((a) => a.meeting_id === meeting.id).map((a) => a.person_key) }));
}

export const MEETING_COLS = sql`id, title, starts_at, ends_at, room_id, organizer, booked_by, notes, video_type, video_url, reminders, status, started_at, ended_at, series_id, created_in, link_id, guest, guest_emails`;

export async function getMeeting(db: DB, id: number): Promise<MeetingWithPeople | null> {
  const [meeting] = await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE id = ${id} AND ${NOT_CANCELLED}`);
  if (!meeting) return null;
  return (await withPeople(db, [meeting]))[0] ?? null;
}

export async function loadMeetingFor(
  c: RouteContext,
  db: DB,
  id: number,
  rule: (meeting: MeetingWithPeople, actor: string) => boolean,
  deniedMessage?: string,
): Promise<{ meeting: MeetingWithPeople; actor: string } | Response> {
  const actor = await loadActorKey(c, db);
  const meeting = await getMeeting(db, id);
  if (!meeting) return c.json({ error: MEETING_GONE_ERROR }, 404);
  if (!rule(meeting, actor)) return deniedMessage ? c.json({ error: deniedMessage }, 403) : c.json({ error: MEETING_GONE_ERROR }, 404);
  return { meeting, actor };
}

export async function loadSeriesFollowing(db: DB, meeting: Pick<MeetingRow, "series_id" | "starts_at">): Promise<MeetingRow[]> {
  return rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE series_id = ${meeting.series_id} AND ${NOT_CANCELLED} AND starts_at >= ${meeting.starts_at.toISOString()}::timestamptz ORDER BY starts_at`);
}

export function readDraft(body: Record<string, unknown>) {
  const title = String(body.title ?? "").trim().slice(0, 200) || "(No title)";
  if (!isValidTime(body.start) || !isValidTime(body.end)) throw new MeetingInputError("Pick a start and end time, each with a time zone (Z or +08:00).");
  const start = new Date(body.start as string).getTime();
  const end = new Date(body.end as string).getTime();
  if (end <= start) throw new MeetingInputError("The meeting must end after it starts.");
  if (end - start > MEETING_LIMITS.maxMeetingDurationMs) throw new MeetingInputError("A meeting can be at most one day long.");
  const roomId = body.roomId == null || body.roomId === "" ? null : Number(body.roomId);
  if (roomId !== null && !Number.isInteger(roomId)) throw new MeetingInputError("Unknown room.");
  const attendees = Array.isArray(body.attendees) ? [...new Set(body.attendees.map(String).map((s) => s.trim()).filter(Boolean))].slice(0, MEETING_LIMITS.maxAttendees) : [];
  const videoType = VIDEO.has(String(body.videoType)) ? String(body.videoType) : "none";
  const videoUrl = String(body.videoUrl ?? "").trim().slice(0, 500);
  if (videoUrl && !/^https:\/\//i.test(videoUrl)) throw new MeetingInputError("A video link must start with https://");
  const reminders = (Array.isArray(body.reminders) ? body.reminders : [])
    .slice(0, MEETING_LIMITS.maxReminders)
    .map((reminder) => ({
      min: Math.max(5, Math.min(10080, Math.trunc(Number((reminder as { min?: unknown }).min) || 15))),
      ch: (Array.isArray((reminder as { ch?: unknown }).ch) ? ((reminder as { ch: unknown[] }).ch.map(String) as string[]) : ["erp"]).filter((x) => CHANNELS.has(x)),
    }));
  const guestEmails = Array.isArray(body.guestEmails) ? [...new Set(body.guestEmails.map((x) => String(x).trim().toLowerCase()).filter(Boolean))] : [];
  const badEmail = guestEmails.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (badEmail) throw new MeetingInputError(`${badEmail} is not an email address.`);
  if (guestEmails.length > MEETING_LIMITS.maxGuestEmails) throw new MeetingInputError(`At most ${MEETING_LIMITS.maxGuestEmails} outside guests.`);
  return { title, start, end, roomId, attendees, videoType, videoUrl, guestEmails, notes: String(body.notes ?? "").slice(0, 5000), reminders };
}

export async function conflictReply(c: RouteContext, db: DB, actor: string, meetingDraft: Draft, now: number) {
  const rooms = await loadRooms(db);
  const busy = await busyBetween(db, meetingDraft.start - DAY, meetingDraft.end + DAY, now);
  const conflict = conflictsIn(busy, rooms, meetingDraft, now);
  if (!hasConflict(conflict)) return null;
  const suggestedMs = nextFreeTime(busy, rooms, meetingDraft, now);
  return c.json(
    {
      error: "conflict",
      conflict: hideClashTitles(conflict, busy, actor),
      suggestTime: suggestedMs === null ? null : msToIso(suggestedMs),
      suggestRooms: freeRooms(busy, rooms, meetingDraft, now, meetingDraft.people.length).slice(0, 3).map((r) => ({ id: r.id, name: r.name, seats: r.seats, floor: r.floor, equipment: r.equipment })),
    },
    409,
  );
}

// The rules live in services/meetings/index.ts (pinned by test/meeting-access.test.mjs).
export const mayChange = mayChangeMeeting;
export const maySee = maySeeMeeting;
export const visibleTo = meetingVisibleSql;

export function readRoom(roomInput: Record<string, unknown>) {
  const name = String(roomInput.name ?? "").trim().slice(0, 80);
  if (!name) throw new MeetingInputError("Give the room a name.");
  const seats = Math.trunc(Number(roomInput.seats));
  if (!(seats >= 1 && seats <= 500)) throw new MeetingInputError("Seats must be between 1 and 500.");
  const days = (Array.isArray(roomInput.days) ? roomInput.days : [1, 2, 3, 4, 5]).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const from = Math.trunc(Number(roomInput.openFrom ?? 9));
  const to = Math.trunc(Number(roomInput.openTo ?? 18));
  if (!(from >= 0 && from < to && to <= 24)) throw new MeetingInputError("Opening hours must close after they open.");
  const closures = (Array.isArray(roomInput.closures) ? roomInput.closures : [])
    .slice(0, 100)
    .map((x) => x as Record<string, unknown>)
    .filter((x) => isIsoDate(x.from))
    .map((x) => ({ from: x.from as string, to: isIsoDate(x.to) && (x.to as string) >= (x.from as string) ? (x.to as string) : (x.from as string), reason: String(x.reason ?? "").slice(0, 120) }));
  const color = /^#[0-9a-fA-F]{6}$/.test(String(roomInput.color)) ? String(roomInput.color) : "#0b8043";
  return {
    name,
    location: String(roomInput.location ?? "").trim().slice(0, 80),
    address: String(roomInput.address ?? "").trim().slice(0, 300),
    floor: String(roomInput.floor ?? "").trim().slice(0, 80),
    seats,
    equipment: (Array.isArray(roomInput.equipment) ? roomInput.equipment : []).map((e) => String(e).trim().slice(0, 40)).filter(Boolean).slice(0, 20),
    days: [...new Set(days)],
    from,
    to,
    color,
    buffer: Math.max(0, Math.min(120, Math.trunc(Number(roomInput.bufferMin) || 0))),
    maxHours: Math.max(0, Math.min(24, Math.trunc(Number(roomInput.maxHours) || 0))),
    advance: Math.max(0, Math.min(730, Math.trunc(Number(roomInput.advanceDays) || 0))),
    active: roomInput.active !== false,
    closures,
  };
}

export type { LinkRow };
export const LINK_COLS = sql`id, code, name, room_ids, length_min, days, from_hour, to_hour, until::text AS until, host_keys, created_in, active, created_by, audience`;
