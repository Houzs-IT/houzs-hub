import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import type { Env } from "../../types";
import { DAY, busyBetween, conflictsIn, fmtDay, fmtTime, hasConflict, history, loadRooms, lockPeople, lockRoom, nameOf, notify, rows, toPgTextArray, type Draft, type Exec, type MeetingRow } from "./";
import { mailChanged, mailInvites } from "./meeting-mail";

export type MeetingDraftFields = {
  title: string;
  start: number;
  end: number;
  roomId: number | null;
  attendees: string[];
  videoType: string;
  videoUrl: string;
  guestEmails: string[];
  notes: string;
  reminders: { min: number; ch: string[] }[];
};

type BusyList = Awaited<ReturnType<typeof busyBetween>>;
type RoomList = Awaited<ReturnType<typeof loadRooms>>;
type SeriesMeeting = MeetingRow & { people: string[] };

const toIso = (epochMs: number): string => new Date(epochMs).toISOString();

const insertAttendees = async (tx: Exec, meetingId: number, attendees: string[], organizer: string): Promise<void> => {
  for (const attendee of attendees.filter((person) => person !== organizer)) await tx.execute(sql`INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (${meetingId}, ${attendee}) ON CONFLICT DO NOTHING`);
};

type CreateInput = { draft: MeetingDraftFields; actor: string; organizer: string; people: string[]; starts: number[]; seriesId: string | null; createdIn: string; now: number };
type CreateOutcome = { status: "ok"; ids: number[]; skipped: number } | { status: "clash" };

async function insertSeries(tx: Exec, input: CreateInput, rooms: RoomList): Promise<{ ids: number[]; skipped: number } | null> {
  const { draft, actor, organizer, people, starts, seriesId, createdIn, now } = input;
  const durationMs = draft.end - draft.start;
  const busy: BusyList = await busyBetween(tx, draft.start - DAY, starts[starts.length - 1] + durationMs + DAY, now);
  const ids: number[] = [];
  let skipped = 0;
  for (const startMs of starts) {
    const slot: Draft = { id: null, start: startMs, end: startMs + durationMs, roomId: draft.roomId, people };
    if (hasConflict(conflictsIn(busy, rooms, slot, now))) {
      if (startMs === draft.start) return null;
      skipped++;
      continue;
    }
    const [row] = await rows<{ id: number }>(
      tx,
      sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, notes, video_type, video_url, reminders, series_id, created_in, guest_emails)
          VALUES (${draft.title}, ${toIso(startMs)}::timestamptz, ${toIso(startMs + durationMs)}::timestamptz, ${draft.roomId}, ${organizer}, ${actor}, ${draft.notes}, ${draft.videoType}, ${draft.videoUrl},
                  ${JSON.stringify(draft.reminders)}::jsonb, ${seriesId}, ${createdIn}, ${toPgTextArray(draft.guestEmails)}::text[]) RETURNING id`,
    );
    await insertAttendees(tx, row.id, draft.attendees, organizer);
    await history(tx, row.id, actor, organizer === actor ? "booked it" : `booked it for ${organizer}`);
    busy.push({ id: row.id, title: draft.title, start: startMs, end: startMs + durationMs, room_id: draft.roomId, organizer, booked_by: actor, people });
    ids.push(row.id);
  }
  return { ids, skipped };
}

export async function createMeetings(env: Env, db: DB, input: CreateInput): Promise<CreateOutcome> {
  const { draft, actor, people } = input;
  const saved = await db.transaction(async (tx) => {
    await lockRoom(tx, draft.roomId);
    await lockPeople(tx, people);
    const rooms = await loadRooms(tx);
    const inserted = await insertSeries(tx, input, rooms);
    if (!inserted) return null;
    const room = rooms.find((r) => r.id === draft.roomId);
    const when = `${fmtDay(draft.start)} ${fmtTime(draft.start)}${room ? ` in ${room.name}` : ""}`;
    await notify(tx, people.filter((p) => p !== actor), `${await nameOf(tx, actor)} invited you to ${draft.title}, ${when}${inserted.ids.length > 1 ? ` (repeats, ${inserted.ids.length} meetings)` : ""}.`, inserted.ids[0]);
    return inserted;
  });
  if (!saved) return { status: "clash" };
  await mailInvites(env, db, saved.ids[0], people.filter((p) => p !== actor), actor, draft.guestEmails);
  return { status: "ok", ids: saved.ids, skipped: saved.skipped };
}

type UpdateInput = { meeting: SeriesMeeting; targets: MeetingRow[]; draft: MeetingDraftFields; actor: string; scope: "one" | "following"; people: string[]; now: number };
type UpdateOutcome = { status: "ok"; changed: number; skipped: number } | { status: "clash" };
type UpdateEffects = { changed: number; skipped: number; added: string[]; stay: string[]; shouldEmailStay: boolean };

async function applyToTargets(tx: Exec, input: UpdateInput, rooms: RoomList): Promise<{ changed: number; skipped: number } | null> {
  const { meeting, targets, draft, people, now } = input;
  const startShiftMs = draft.start - meeting.starts_at.getTime();
  const endShiftMs = draft.end - meeting.ends_at.getTime();
  const busy: BusyList = await busyBetween(tx, draft.start - DAY, targets[targets.length - 1].ends_at.getTime() + endShiftMs + DAY, now);
  let changed = 0;
  let skipped = 0;
  for (const target of targets) {
    const startMs = target.starts_at.getTime() + startShiftMs;
    const endMs = target.ends_at.getTime() + endShiftMs;
    if (hasConflict(conflictsIn(busy, rooms, { id: target.id, start: startMs, end: endMs, roomId: draft.roomId, people }, now))) {
      if (target.id === meeting.id) return null;
      skipped++;
      continue;
    }
    await tx.execute(sql`UPDATE meetings SET title = ${draft.title}, starts_at = ${toIso(startMs)}::timestamptz, ends_at = ${toIso(endMs)}::timestamptz, room_id = ${draft.roomId},
        notes = ${draft.notes}, video_type = ${draft.videoType}, video_url = ${draft.videoUrl}, reminders = ${JSON.stringify(draft.reminders)}::jsonb,
        guest_emails = ${toPgTextArray(draft.guestEmails)}::text[], updated_at = now() WHERE id = ${target.id}`);
    await tx.execute(sql`DELETE FROM meeting_attendees WHERE meeting_id = ${target.id}`);
    await insertAttendees(tx, target.id, draft.attendees, meeting.organizer);
    const busyEntry = busy.find((x) => x.id === target.id);
    if (busyEntry) Object.assign(busyEntry, { start: startMs, end: endMs, room_id: draft.roomId, people });
    changed++;
  }
  return { changed, skipped };
}

async function recordUpdate(tx: Exec, input: UpdateInput, rooms: RoomList): Promise<Pick<UpdateEffects, "added" | "stay" | "shouldEmailStay">> {
  const { meeting, draft, actor, scope, people } = input;
  const roomName = rooms.find((r) => r.id === draft.roomId)?.name;
  const moved = draft.start !== meeting.starts_at.getTime() || draft.end !== meeting.ends_at.getTime();
  const roomChanged = draft.roomId !== meeting.room_id;
  const isVideoLinkAdded = draft.videoUrl !== meeting.video_url && Boolean(draft.videoUrl);
  const what = moved ? `moved it to ${fmtDay(draft.start)} ${fmtTime(draft.start)} - ${fmtTime(draft.end)}` : roomChanged ? `changed the room to ${roomName ?? "no room"}` : isVideoLinkAdded ? "added a video link" : "changed the details";
  await history(tx, meeting.id, actor, scope === "following" ? `${what} (this and following)` : what);
  const actorName = await nameOf(tx, actor);
  const before = [meeting.organizer, ...meeting.people];
  const added = people.filter((p) => !before.includes(p));
  const removed = before.filter((p) => !people.includes(p));
  const stay = people.filter((p) => !added.includes(p) && p !== actor);
  const when = `${fmtDay(draft.start)} ${fmtTime(draft.start)}${roomName ? ` in ${roomName}` : ""}`;
  await notify(tx, added.filter((p) => p !== actor), `${actorName} invited you to ${draft.title}, ${when}.`, meeting.id);
  await notify(tx, removed.filter((p) => p !== actor), `${actorName} removed you from ${meeting.title}.`, meeting.id);
  await notify(tx, stay, moved || roomChanged ? `${actorName} moved ${draft.title} to ${when}.` : isVideoLinkAdded ? `${actorName} added a video link to ${draft.title}: ${draft.videoUrl}` : `${actorName} updated ${draft.title} (${when}).`, meeting.id);
  return { added, stay, shouldEmailStay: moved || roomChanged || isVideoLinkAdded };
}

export async function updateMeeting(env: Env, db: DB, input: UpdateInput): Promise<UpdateOutcome> {
  const { meeting, draft, actor, people } = input;
  const saved = await db.transaction(async (tx): Promise<UpdateEffects | null> => {
    await lockRoom(tx, draft.roomId);
    await lockPeople(tx, people);
    const rooms = await loadRooms(tx);
    const applied = await applyToTargets(tx, input, rooms);
    if (!applied) return null;
    return { ...applied, ...(await recordUpdate(tx, input, rooms)) };
  });
  if (!saved) return { status: "clash" };
  const newGuests = draft.guestEmails.filter((e) => !meeting.guest_emails.includes(e));
  await mailInvites(env, db, meeting.id, saved.added.filter((p) => p !== actor), actor, newGuests);
  if (saved.shouldEmailStay) await mailChanged(env, db, meeting.id, saved.stay, actor, { start: meeting.starts_at.getTime(), end: meeting.ends_at.getTime() }, draft.guestEmails.filter((e) => meeting.guest_emails.includes(e)));
  return { status: "ok", changed: saved.changed, skipped: saved.skipped };
}
