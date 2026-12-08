import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { SysApp } from "../../../types";
import { getDb } from "../../../db/client";
import { busyBetween, conflictsIn, effStatus, fmtDay, fmtTime, hasConflict, history, loadRooms, lockRoom, lockPeople, forViewer, inMeetingSql, mayReadMeetingContent, notify, rows, seriesStarts, toPgTextArray, type Draft, type MeetingRow } from "../../../services/meetings";
import { fillMeetLink } from "../../../services/meetings/google-meet";
import { mailCancelled, mailChanged, mailInvites } from "../../../services/meetings/meeting-mail";
import { DAY, MAX_FILE, MIN, REPEAT, MEETING_COLS, conflictReply, getMeeting, isIsoDate, loadActorKey, mayChange, maySee, msToIso, nameOf, publicMeeting, readDraft } from "./meetings-shared";

const router = new Hono<SysApp>();

router.get("/meetings/:id{[0-9]+}", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const meeting = await getMeeting(db, Number(c.req.param("id")));
  if (!meeting || !maySee(meeting, actor)) return c.json({ error: "That meeting is not there any more." }, 404);
  // Files, notes and history are for the people in the meeting only; others see the slot.
  const inside = mayReadMeetingContent(meeting, actor);
  const [historyRows, files] = inside
    ? await Promise.all([
        rows<{ at: Date; who: string; text: string }>(db, sql`SELECT at, who, text FROM meeting_history WHERE meeting_id = ${meeting.id} ORDER BY at`),
        rows<{ id: number; file_name: string; size_bytes: number; mime_type: string }>(db, sql`SELECT id, file_name, size_bytes, mime_type FROM meeting_files WHERE meeting_id = ${meeting.id} ORDER BY id`),
      ])
    : [[], []];
  const emails = mayChange(meeting, actor)
    ? (await rows<{ kind: string; to_emails: string[]; sent_at: Date | null; attempts: number; last_error: string | null }>(
        db,
        sql`SELECT kind, to_emails, sent_at, attempts, last_error FROM meeting_mail WHERE meeting_id = ${meeting.id} ORDER BY id`,
      )).map((e) => ({ kind: e.kind, to: e.to_emails, sentAt: e.sent_at ? new Date(e.sent_at).toISOString() : null, attempts: e.attempts, error: e.last_error }))
    : undefined;
  return c.json({ meeting: { ...forViewer(publicMeeting(meeting, Date.now()), inside), emails }, history: historyRows.map((h) => ({ at: h.at.toISOString(), who: h.who, text: h.text })), files });
});

const PAST_TIME_ERROR = "That time has passed. Pick a later one.";

router.post("/meetings", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const meetingDraft = readDraft(body);
  const organizer = typeof body.organizer === "string" && body.organizer.trim() ? body.organizer.trim() : actor;
  const repeat = REPEAT.has(String(body.repeat)) ? String(body.repeat) : "none";
  const starts = seriesStarts(meetingDraft.start, repeat, isIsoDate(body.repeatUntil) ? body.repeatUntil : null);
  const durationMs = meetingDraft.end - meetingDraft.start;
  const now = Date.now();
  if (meetingDraft.end <= now) return c.json({ error: PAST_TIME_ERROR }, 400);
  const people = [organizer, ...meetingDraft.attendees.filter((a) => a !== organizer)];
  const seriesId = starts.length > 1 ? crypto.randomUUID() : null;

  // The first meeting must be clear; later ones in a series that clash are skipped and counted.
  const blocked = await conflictReply(c, db, { id: null, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now);
  if (blocked) return blocked;
  const meet = await fillMeetLink(c.env, meetingDraft.videoType, meetingDraft.videoUrl);
  meetingDraft.videoUrl = meet.videoUrl;

  const result = await db.transaction(async (tx) => {
    await lockRoom(tx, meetingDraft.roomId);
    await lockPeople(tx, people);
    const rooms = await loadRooms(tx);
    const busy = await busyBetween(tx, meetingDraft.start - DAY, starts[starts.length - 1] + durationMs + DAY, now);
    const ids: number[] = [];
    let skipped = 0;
    for (const startMs of starts) {
      const draft: Draft = { id: null, start: startMs, end: startMs + durationMs, roomId: meetingDraft.roomId, people };
      if (hasConflict(conflictsIn(busy, rooms, draft, now))) {
        if (startMs === meetingDraft.start) return { clash: true as const };
        skipped++;
        continue;
      }
      const [row] = await rows<{ id: number }>(
        tx,
        sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, notes, video_type, video_url, reminders, series_id, created_in, guest_emails)
            VALUES (${meetingDraft.title}, ${msToIso(startMs)}::timestamptz, ${msToIso(startMs + durationMs)}::timestamptz, ${meetingDraft.roomId}, ${organizer}, ${actor}, ${meetingDraft.notes}, ${meetingDraft.videoType}, ${meetingDraft.videoUrl},
                    ${JSON.stringify(meetingDraft.reminders)}::jsonb, ${seriesId}, ${c.get("systemCode")}, ${toPgTextArray(meetingDraft.guestEmails)}::text[]) RETURNING id`,
      );
      for (const a of meetingDraft.attendees.filter((x) => x !== organizer)) await tx.execute(sql`INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (${row.id}, ${a}) ON CONFLICT DO NOTHING`);
      await history(tx, row.id, actor, organizer === actor ? "booked it" : `booked it for ${organizer}`);
      busy.push({ id: row.id, title: meetingDraft.title, start: startMs, end: startMs + durationMs, room_id: meetingDraft.roomId, organizer, people });
      ids.push(row.id);
    }
    const room = rooms.find((r) => r.id === meetingDraft.roomId);
    const when = `${fmtDay(meetingDraft.start)} ${fmtTime(meetingDraft.start)}${room ? ` in ${room.name}` : ""}`;
    await notify(tx, people.filter((p) => p !== actor), `${await nameOf(tx, actor)} invited you to ${meetingDraft.title}, ${when}${ids.length > 1 ? ` (repeats, ${ids.length} meetings)` : ""}.`, ids[0]);
    return { ids, skipped };
  });
  if ("clash" in result) return (await conflictReply(c, db, { id: null, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now))!;
  await mailInvites(c.env, db, result.ids[0], people.filter((p) => p !== actor), actor, meetingDraft.guestEmails);
  return c.json({ ok: true, ids: result.ids, created: result.ids.length, skipped: result.skipped, meetError: meet.meetError }, 201);
});

router.patch("/meetings/:id{[0-9]+}", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const meeting = await getMeeting(db, Number(c.req.param("id")));
  if (!meeting) return c.json({ error: "That meeting is not there any more." }, 404);
  if (!mayChange(meeting, actor)) return c.json({ error: "Only the organiser can change this meeting." }, 403);
  const now = Date.now();
  if (effStatus(meeting, now) === "ended") return c.json({ error: "This meeting has ended." }, 409);
  if (meeting.guest && meeting.link_id) return c.json({ error: "A guest booking is changed by the guest, or cancelled." }, 409);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const meetingDraft = readDraft({ ...publicMeeting(meeting, now), roomId: meeting.room_id, videoType: meeting.video_type, videoUrl: meeting.video_url, attendees: meeting.people, guestEmails: meeting.guest_emails, ...body });
  const isTimeChanged = meetingDraft.start !== meeting.starts_at.getTime() || meetingDraft.end !== meeting.ends_at.getTime();
  if (isTimeChanged && meetingDraft.end <= now) return c.json({ error: PAST_TIME_ERROR }, 400);
  const scope = body.scope === "following" && meeting.series_id ? "following" : "one";
  const people = [meeting.organizer, ...meetingDraft.attendees.filter((a) => a !== meeting.organizer)];

  const blocked = await conflictReply(c, db, { id: meeting.id, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now);
  if (blocked) return blocked;
  const meet = await fillMeetLink(c.env, meetingDraft.videoType, meetingDraft.videoUrl);
  meetingDraft.videoUrl = meet.videoUrl;

  const startShiftMs = meetingDraft.start - meeting.starts_at.getTime();
  const endShiftMs = meetingDraft.end - meeting.ends_at.getTime();
  const targets =
    scope === "following"
      ? await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE series_id = ${meeting.series_id} AND status <> 'cancelled' AND starts_at >= ${meeting.starts_at.toISOString()}::timestamptz ORDER BY starts_at`)
      : [meeting];

  const updateResult = await db.transaction(async (tx) => {
    await lockRoom(tx, meetingDraft.roomId);
    await lockPeople(tx, people);
    const rooms = await loadRooms(tx);
    const last = targets[targets.length - 1];
    const busy = await busyBetween(tx, meetingDraft.start - DAY, last.ends_at.getTime() + endShiftMs + DAY, now);
    let changed = 0;
    let skipped = 0;
    for (const target of targets) {
      const startMs = target.starts_at.getTime() + startShiftMs;
      const endMs = target.ends_at.getTime() + endShiftMs;
      if (hasConflict(conflictsIn(busy, rooms, { id: target.id, start: startMs, end: endMs, roomId: meetingDraft.roomId, people }, now))) {
        if (target.id === meeting.id) return { clash: true as const };
        skipped++;
        continue;
      }
      await tx.execute(sql`UPDATE meetings SET title = ${meetingDraft.title}, starts_at = ${msToIso(startMs)}::timestamptz, ends_at = ${msToIso(endMs)}::timestamptz, room_id = ${meetingDraft.roomId},
        notes = ${meetingDraft.notes}, video_type = ${meetingDraft.videoType}, video_url = ${meetingDraft.videoUrl}, reminders = ${JSON.stringify(meetingDraft.reminders)}::jsonb,
        guest_emails = ${toPgTextArray(meetingDraft.guestEmails)}::text[], updated_at = now() WHERE id = ${target.id}`);
      await tx.execute(sql`DELETE FROM meeting_attendees WHERE meeting_id = ${target.id}`);
      for (const a of meetingDraft.attendees.filter((x) => x !== meeting.organizer)) await tx.execute(sql`INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (${target.id}, ${a}) ON CONFLICT DO NOTHING`);
      const busyEntry = busy.find((x) => x.id === target.id);
      if (busyEntry) Object.assign(busyEntry, { start: startMs, end: endMs, room_id: meetingDraft.roomId, people });
      changed++;
    }
    const roomName = rooms.find((r) => r.id === meetingDraft.roomId)?.name;
    const moved = startShiftMs !== 0 || endShiftMs !== 0;
    const roomChanged = meetingDraft.roomId !== meeting.room_id;
    const what = moved ? `moved it to ${fmtDay(meetingDraft.start)} ${fmtTime(meetingDraft.start)} - ${fmtTime(meetingDraft.end)}` : roomChanged ? `changed the room to ${roomName ?? "no room"}` : meetingDraft.videoUrl !== meeting.video_url && meetingDraft.videoUrl ? "added a video link" : "changed the details";
    await history(tx, meeting.id, actor, scope === "following" ? `${what} (this and following)` : what);
    const actorName = await nameOf(tx, actor);
    const before = [meeting.organizer, ...meeting.people];
    const added = people.filter((p) => !before.includes(p));
    const removed = before.filter((p) => !people.includes(p));
    const stay = people.filter((p) => !added.includes(p) && p !== actor);
    const when = `${fmtDay(meetingDraft.start)} ${fmtTime(meetingDraft.start)}${roomName ? ` in ${roomName}` : ""}`;
    await notify(tx, added.filter((p) => p !== actor), `${actorName} invited you to ${meetingDraft.title}, ${when}.`, meeting.id);
    await notify(tx, removed.filter((p) => p !== actor), `${actorName} removed you from ${meeting.title}.`, meeting.id);
    await notify(tx, stay, moved || roomChanged ? `${actorName} moved ${meetingDraft.title} to ${when}.` : meetingDraft.videoUrl !== meeting.video_url && meetingDraft.videoUrl ? `${actorName} added a video link to ${meetingDraft.title}: ${meetingDraft.videoUrl}` : `${actorName} updated ${meetingDraft.title} (${when}).`, meeting.id);
    return { changed, skipped, added, stay, emailStay: moved || roomChanged || (meetingDraft.videoUrl !== meeting.video_url && Boolean(meetingDraft.videoUrl)) };
  });
  if ("clash" in updateResult) return (await conflictReply(c, db, { id: meeting.id, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now))!;
  const newGuests = meetingDraft.guestEmails.filter((e) => !meeting.guest_emails.includes(e));
  await mailInvites(c.env, db, meeting.id, updateResult.added.filter((p) => p !== actor), actor, newGuests);
  if (updateResult.emailStay) await mailChanged(c.env, db, meeting.id, updateResult.stay, actor, { start: meeting.starts_at.getTime(), end: meeting.ends_at.getTime() }, meetingDraft.guestEmails.filter((e) => meeting.guest_emails.includes(e)));
  return c.json({ ok: true, changed: updateResult.changed, skipped: updateResult.skipped, meetError: meet.meetError });
});

router.post("/meetings/:id{[0-9]+}/cancel", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const meeting = await getMeeting(db, Number(c.req.param("id")));
  if (!meeting) return c.json({ error: "That meeting is not there any more." }, 404);
  if (!mayChange(meeting, actor)) return c.json({ error: "Only the organiser can cancel this meeting." }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { scope?: string };
  const ids =
    body.scope === "following" && meeting.series_id
      ? (await rows<{ id: number }>(db, sql`SELECT id FROM meetings WHERE series_id = ${meeting.series_id} AND status <> 'cancelled' AND starts_at >= ${meeting.starts_at.toISOString()}::timestamptz`)).map((r) => r.id)
      : [meeting.id];
  await db.transaction(async (tx) => {
    await tx.execute(sql`UPDATE meetings SET status = 'cancelled', updated_at = now() WHERE id IN ${ids}`);
    await history(tx, meeting.id, actor, ids.length > 1 ? `cancelled it and ${ids.length - 1} later meetings` : "cancelled it");
    const actorName = await nameOf(tx, actor);
    await notify(tx, [meeting.organizer, ...meeting.people].filter((p) => p !== actor), `${actorName} cancelled ${meeting.title} (${fmtDay(meeting.starts_at.getTime())} ${fmtTime(meeting.starts_at.getTime())})${ids.length > 1 ? " and the later meetings in the series" : ""}.`, meeting.id);
  });
  await mailCancelled(c.env, db, meeting.id, [meeting.organizer, ...meeting.people].filter((p) => p !== actor), await nameOf(db, actor), meeting.guest?.email ?? null, meeting.guest_emails);
  return c.json({ ok: true, cancelled: ids.length });
});

router.post("/meetings/:id{[0-9]+}/:act{start|end}", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const meeting = await getMeeting(db, Number(c.req.param("id")));
  if (!meeting) return c.json({ error: "That meeting is not there any more." }, 404);
  if (!mayChange(meeting, actor)) return c.json({ error: "Only the organiser can start or end this meeting." }, 403);
  const now = Date.now();
  const effectiveStatus = effStatus(meeting, now);
  if (effectiveStatus === "ended") return c.json({ error: "This meeting has already ended." }, 409);
  if (c.req.param("act") === "start") {
    if (effectiveStatus === "live" && meeting.started_at) return c.json({ ok: true });
    await db.execute(sql`UPDATE meetings SET status = 'live', started_at = now(), updated_at = now() WHERE id = ${meeting.id}`);
    await history(db, meeting.id, actor, "started it");
  } else {
    // Ending early frees the room from now: the end time moves to now.
    const end = Math.max(meeting.starts_at.getTime() + 5 * MIN, Math.min(meeting.ends_at.getTime(), now));
    await db.execute(sql`UPDATE meetings SET status = 'ended', ended_at = now(), ends_at = ${msToIso(end)}::timestamptz, updated_at = now() WHERE id = ${meeting.id}`);
    await history(db, meeting.id, actor, "ended it");
  }
  return c.json({ ok: true });
});

router.post("/meetings/:id{[0-9]+}/files", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const meeting = await getMeeting(db, Number(c.req.param("id")));
  if (!meeting) return c.json({ error: "That meeting is not there any more." }, 404);
  if (!mayReadMeetingContent(meeting, actor)) return c.json({ error: "Only people in this meeting can add files." }, 403);
  const form = await c.req.formData().catch(() => null);
  const files = (form?.getAll("files") ?? []).filter((f): f is File => f instanceof File);
  if (!files.length) return c.json({ error: "No file was sent." }, 400);
  if (files.length > 10) return c.json({ error: "At most 10 files at a time." }, 400);
  const tooBig = files.find((f) => f.size > MAX_FILE);
  if (tooBig) return c.json({ error: `${tooBig.name} is larger than 25 MB.` }, 413);
  const saved: { id: number; file_name: string }[] = [];
  for (const file of files) {
    const key = `meetings/${meeting.id}/${crypto.randomUUID()}`;
    await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type || "application/octet-stream" } });
    const [row] = await rows<{ id: number }>(db, sql`INSERT INTO meeting_files (meeting_id, r2_key, file_name, mime_type, size_bytes, uploaded_by)
      VALUES (${meeting.id}, ${key}, ${file.name.slice(0, 200)}, ${file.type || "application/octet-stream"}, ${file.size}, ${actor}) RETURNING id`);
    saved.push({ id: row.id, file_name: file.name });
  }
  await history(db, meeting.id, actor, `added ${saved.length === 1 ? saved[0].file_name : `${saved.length} files`}`);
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
  return new Response(storedFile.body, {
    headers: { "Content-Type": fileRow.mime_type, "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileRow.file_name)}`, "X-Content-Type-Options": "nosniff" },
  });
});

export const bookingRoutes = router;
