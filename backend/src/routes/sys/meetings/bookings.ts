import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { SysApp } from "../../../types";
import { getDb, type DB } from "../../../db/client";
import { MEETING_LIMITS, effStatus, history, isEnded, forViewer, inMeetingSql, mayReadMeetingContent, rows, seriesStarts, type MeetingRow } from "../../../services/meetings";
import { cancelMeeting } from "../../../services/meetings/cancel-meeting";
import { fillMeetLink } from "../../../services/meetings/google-meet";
import { detectFileType, fileDownloadHeaders } from "../../../services/meetings/meeting-files";
import { createMeetings, updateMeeting } from "../../../services/meetings/save-meeting";
import { MEETING_COLS, REPEAT, canManage, conflictReply, getMeeting, isIsoDate, loadActorKey, loadMeetingFor, loadSeriesFollowing, mayChange, maySee, msToIso, publicMeeting, readDraft, withPeople, type MeetingWithPeople } from "./meetings-shared";
import { audit, auditMany } from "../../../services/audit";

const router = new Hono<SysApp>();

const auditedMeeting = (meeting: MeetingWithPeople | null) => {
  if (!meeting) return null;
  const { status, startedAt, endedAt, ...kept } = publicMeeting(meeting, Date.now());
  return { ...kept, status: meeting.status, startedAt, endedAt };
};

const ADDRESS = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[^\s@<>"'(),;:]+/g;
// Who each email went to: a colleague by name, since their address is theirs; an outside guest by the address typed in.
async function nameRecipients<T extends { to: string[]; error: string | null }>(db: DB, emails: T[], guestAddresses: string[]): Promise<T[]> {
  const addresses = [...new Set(emails.flatMap((email) => email.to))];
  if (!addresses.length) return emails;
  const known = await rows<{ email: string; name: string }>(db, sql`SELECT lower(email) AS email, name FROM meeting_people WHERE lower(email) IN ${addresses.map((address) => address.toLowerCase())}`);
  const nameOf = new Map(known.map((person) => [person.email, person.name]));
  const guests = new Set(guestAddresses.map((address) => address.toLowerCase()));
  // An address on neither list was a colleague's before it changed, or a guest's who was taken off.
  const showRecipient = (address: string) => nameOf.get(address.toLowerCase()) ?? (guests.has(address.toLowerCase()) ? address : "someone whose address has changed");
  return emails.map((email) => ({ ...email, to: email.to.map(showRecipient), error: email.error?.replace(ADDRESS, showRecipient) ?? null }));
}

router.get("/meetings/:id{[0-9]+}", async (c) => {
  const db = getDb(c.env);
  const loaded = await loadMeetingFor(c, db, Number(c.req.param("id")), maySee);
  if (loaded instanceof Response) return loaded;
  const { meeting, actor } = loaded;
  // Files, notes and history are for the people in the meeting only; others see the slot.
  const inside = mayReadMeetingContent(meeting, actor);
  const [historyRows, files] = inside
    ? await Promise.all([
        rows<{ at: Date; who: string; text: string }>(db, sql`SELECT at, who, text FROM meeting_history WHERE meeting_id = ${meeting.id} ORDER BY at`),
        rows<{ id: number; file_name: string; size_bytes: number; mime_type: string }>(db, sql`SELECT id, file_name, size_bytes, mime_type FROM meeting_files WHERE meeting_id = ${meeting.id} ORDER BY id`),
      ])
    : [[], []];
  const emails = mayChange(meeting, actor)
    ? await nameRecipients(db, (await rows<{ kind: string; to_emails: string[]; sent_at: Date | null; attempts: number; last_error: string | null }>(
        db,
        sql`SELECT kind, to_emails, sent_at, attempts, last_error FROM meeting_mail WHERE meeting_id = ${meeting.id} ORDER BY id`,
      )).map((e) => ({ kind: e.kind, to: e.to_emails, sentAt: e.sent_at ? new Date(e.sent_at).toISOString() : null, attempts: e.attempts, error: e.last_error })), [...meeting.guest_emails, ...(meeting.guest?.email ? [meeting.guest.email] : [])])
    : undefined;
  return c.json({ meeting: { ...forViewer(publicMeeting(meeting, Date.now()), inside), emails }, history: historyRows.map((h) => ({ at: h.at.toISOString(), who: h.who, text: h.text })), files });
});

const PAST_TIME_ERROR = "That time has passed. Pick a later one.";
const JOIN_LINK_ERROR = "An online meeting needs a video link. Paste one, or pick a room.";

function missingJoinLinkError(draft: { roomId: number | null; videoUrl: string }, meetError: string | null): string | null {
  if (draft.roomId !== null || draft.videoUrl) return null;
  return meetError ? `${meetError} ${JOIN_LINK_ERROR}` : JOIN_LINK_ERROR;
}

router.post("/meetings", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const meetingDraft = readDraft(body);
  // Only a room manager books on someone else's behalf; anyone else is always the organiser of their own meeting.
  const requestedOrganizer = typeof body.organizer === "string" ? body.organizer.trim() : "";
  const organizer = requestedOrganizer && canManage(c) ? requestedOrganizer : actor;
  const repeat = REPEAT.has(String(body.repeat)) ? String(body.repeat) : "none";
  const starts = seriesStarts(meetingDraft.start, repeat, isIsoDate(body.repeatUntil) ? body.repeatUntil : null);
  const now = Date.now();
  if (meetingDraft.end <= now) return c.json({ error: PAST_TIME_ERROR }, 400);
  const people = [organizer, ...meetingDraft.attendees.filter((a) => a !== organizer)];
  const seriesId = starts.length > 1 ? crypto.randomUUID() : null;

  // The first meeting must be clear; later ones in a series that clash are skipped and counted.
  const blocked = await conflictReply(c, db, actor, { id: null, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now);
  if (blocked) return blocked;
  const meet = await fillMeetLink(c.env, meetingDraft.videoType, meetingDraft.videoUrl);
  meetingDraft.videoUrl = meet.videoUrl;
  const joinLinkError = missingJoinLinkError(meetingDraft, meet.meetError);
  if (joinLinkError) return c.json({ error: joinLinkError }, 400);

  const created = await createMeetings(c.env, db, { draft: meetingDraft, actor, organizer, people, starts, seriesId, createdIn: c.get("systemCode"), now });
  if (created.status === "clash") return (await conflictReply(c, db, actor, { id: null, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now)) ?? c.json({ error: "conflict" }, 409);
  const createdMeetings = created.ids.length ? await withPeople(db, await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE id IN ${created.ids}`)) : [];
  await auditMany(c, createdMeetings.map((createdMeeting) => ({ entity: "meeting", entityId: createdMeeting.id, action: "create", after: auditedMeeting(createdMeeting), note: seriesId ? `Series ${seriesId}` : null })), db);
  return c.json({ ok: true, ids: created.ids, created: created.ids.length, skipped: created.skipped, meetError: meet.meetError }, 201);
});

router.patch("/meetings/:id{[0-9]+}", async (c) => {
  const db = getDb(c.env);
  const loaded = await loadMeetingFor(c, db, Number(c.req.param("id")), mayChange, "Only the organiser can change this meeting.");
  if (loaded instanceof Response) return loaded;
  const { meeting, actor } = loaded;
  const now = Date.now();
  if (isEnded(meeting, now)) return c.json({ error: "This meeting has ended." }, 409);
  if (meeting.guest && meeting.link_id) return c.json({ error: "A guest booking is changed by the guest, or cancelled." }, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const meetingDraft = readDraft({ ...publicMeeting(meeting, now), roomId: meeting.room_id, videoType: meeting.video_type, videoUrl: meeting.video_url, attendees: meeting.people, guestEmails: meeting.guest_emails, ...body });
  const isTimeChanged = meetingDraft.start !== meeting.starts_at.getTime() || meetingDraft.end !== meeting.ends_at.getTime();
  if (isTimeChanged && meetingDraft.end <= now) return c.json({ error: PAST_TIME_ERROR }, 400);
  const scope = body.scope === "following" && meeting.series_id ? "following" : "one";
  const people = [meeting.organizer, ...meetingDraft.attendees.filter((a) => a !== meeting.organizer)];

  const blocked = await conflictReply(c, db, actor, { id: meeting.id, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now);
  if (blocked) return blocked;
  const meet = await fillMeetLink(c.env, meetingDraft.videoType, meetingDraft.videoUrl);
  meetingDraft.videoUrl = meet.videoUrl;
  const joinLinkError = missingJoinLinkError(meetingDraft, meet.meetError);
  if (joinLinkError) return c.json({ error: joinLinkError }, 400);

  const targets = scope === "following" ? await loadSeriesFollowing(db, meeting) : [meeting];

  const updated = await updateMeeting(c.env, db, { meeting, targets, draft: meetingDraft, actor, scope, people, now });
  if (updated.status === "clash") return (await conflictReply(c, db, actor, { id: meeting.id, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now)) ?? c.json({ error: "conflict" }, 409);
  await audit(c, { entity: "meeting", entityId: meeting.id, action: "update", before: auditedMeeting(meeting), after: auditedMeeting(await getMeeting(db, meeting.id)), note: scope === "following" ? `This and following: ${updated.changed} changed` : null }, db);
  return c.json({ ok: true, changed: updated.changed, skipped: updated.skipped, meetError: meet.meetError });
});

router.post("/meetings/:id{[0-9]+}/cancel", async (c) => {
  const db = getDb(c.env);
  const loaded = await loadMeetingFor(c, db, Number(c.req.param("id")), mayChange, "Only the organiser can cancel this meeting.");
  if (loaded instanceof Response) return loaded;
  const { meeting, actor } = loaded;
  const body = (await c.req.json().catch(() => ({}))) as { scope?: string };
  const ids = body.scope === "following" && meeting.series_id ? (await loadSeriesFollowing(db, meeting)).map((seriesMeeting) => seriesMeeting.id) : [meeting.id];
  await cancelMeeting(c.env, db, { meeting, ids, by: { kind: "staff", actor } });
  await auditMany(c, ids.map((id) => ({ entity: "meeting", entityId: id, action: "cancel", before: id === meeting.id ? auditedMeeting(meeting) : null, after: { status: "cancelled" } })), db);
  return c.json({ ok: true, cancelled: ids.length });
});

router.post("/meetings/:id{[0-9]+}/:act{start|end}", async (c) => {
  const db = getDb(c.env);
  const loaded = await loadMeetingFor(c, db, Number(c.req.param("id")), mayChange, "Only the organiser can start or end this meeting.");
  if (loaded instanceof Response) return loaded;
  const { meeting, actor } = loaded;
  const now = Date.now();
  if (isEnded(meeting, now)) return c.json({ error: "This meeting has already ended." }, 409);
  if (c.req.param("act") === "start") {
    if (effStatus(meeting, now) === "live" && meeting.started_at) return c.json({ ok: true });
    await db.execute(sql`UPDATE meetings SET status = 'live', started_at = now(), updated_at = now() WHERE id = ${meeting.id}`);
    await history(db, meeting.id, actor, "started it");
    await audit(c, { entity: "meeting", entityId: meeting.id, action: "start", before: { status: meeting.status }, after: { status: "live" } }, db);
  } else {
    // Ending early frees the room from now: the end time moves to now.
    const end = Math.max(meeting.starts_at.getTime() + MEETING_LIMITS.minEndedDurationMs, Math.min(meeting.ends_at.getTime(), now));
    await db.execute(sql`UPDATE meetings SET status = 'ended', ended_at = now(), ends_at = ${msToIso(end)}::timestamptz, updated_at = now() WHERE id = ${meeting.id}`);
    await history(db, meeting.id, actor, "ended it");
    await audit(c, { entity: "meeting", entityId: meeting.id, action: "end", before: { status: meeting.status, end: meeting.ends_at.toISOString() }, after: { status: "ended", end: msToIso(end) } }, db);
  }
  return c.json({ ok: true });
});

router.post("/meetings/:id{[0-9]+}/files", async (c) => {
  const db = getDb(c.env);
  const loaded = await loadMeetingFor(c, db, Number(c.req.param("id")), mayReadMeetingContent, "Only people in this meeting can add files.");
  if (loaded instanceof Response) return loaded;
  const { meeting, actor } = loaded;
  const form = await c.req.formData().catch(() => null);
  const files = (form?.getAll("files") ?? []).filter((f): f is File => f instanceof File);
  if (!files.length) return c.json({ error: "No file was sent." }, 400);
  if (files.length > MEETING_LIMITS.maxFilesPerUpload) return c.json({ error: `At most ${MEETING_LIMITS.maxFilesPerUpload} files at a time.` }, 400);
  const tooBig = files.find((f) => f.size > MEETING_LIMITS.maxFileBytes);
  if (tooBig) return c.json({ error: `${tooBig.name} is larger than ${MEETING_LIMITS.maxFileBytes / 1024 / 1024} MB.` }, 413);
  const saved: { id: number; file_name: string }[] = [];
  for (const file of files) {
    const key = `meetings/${meeting.id}/${crypto.randomUUID()}`;
    const fileType = detectFileType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
    await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: fileType } });
    const [row] = await rows<{ id: number }>(db, sql`INSERT INTO meeting_files (meeting_id, r2_key, file_name, mime_type, size_bytes, uploaded_by)
      VALUES (${meeting.id}, ${key}, ${file.name.slice(0, 200)}, ${fileType}, ${file.size}, ${actor}) RETURNING id`);
    saved.push({ id: row.id, file_name: file.name });
  }
  await history(db, meeting.id, actor, `added ${saved.length === 1 ? saved[0].file_name : `${saved.length} files`}`);
  await audit(c, { entity: "meeting", entityId: meeting.id, action: "file_add", after: { files: saved.map((file) => file.file_name) } }, db);
  return c.json({ ok: true, files: saved }, 201);
});

// Only the people in the meeting (inMeetingSql), not everyone who can see a room booking.
router.get("/meetings/:id{[0-9]+}/files/:fid{[0-9]+}", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const [fileRow] = await rows<{ r2_key: string; file_name: string; mime_type: string }>(
    db,
    sql`SELECT f.r2_key, f.file_name, f.mime_type FROM meeting_files f JOIN meetings m ON m.id = f.meeting_id
        WHERE f.id = ${Number(c.req.param("fid"))} AND f.meeting_id = ${Number(c.req.param("id"))} AND m.status <> 'cancelled' AND ${inMeetingSql(key)}`,
  );
  if (!fileRow) return c.json({ error: "File not found" }, 404);
  const storedFile = await c.env.FILES.get(fileRow.r2_key);
  if (!storedFile) return c.json({ error: "File not found" }, 404);
  return new Response(storedFile.body, { headers: fileDownloadHeaders(fileRow.file_name, fileRow.mime_type) });
});

export const bookingRoutes = router;
