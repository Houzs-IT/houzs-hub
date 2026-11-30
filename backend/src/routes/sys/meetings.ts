import { sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { getDb, type DB } from "../../db/client";
import {
  MeetingInputError,
  atLocal,
  busyBetween,
  conflictsIn,
  effStatus,
  fmtDay,
  fmtTime,
  freeRooms,
  hasConflict,
  history,
  inHours,
  loadRooms,
  localDay,
  localIso,
  lockRoom,
  lockPeople,
  forViewer,
  inMeetingSql,
  mayChangeMeeting,
  mayReadMeetingContent,
  maySeeMeeting,
  meetingVisibleSql,
  nextFreeTime,
  notify,
  personKey,
  rows,
  seriesStarts,
  toPgIntArray,
  toPgTextArray,
  type Draft,
  type MeetingRow,
} from "../../services/meetings";
import type { SysApp } from "../../types";
import { createMeetLink, GoogleMeetError, meetConfigured } from "../../services/meetings/google-meet";
import { claimMail, enqueue, erpUrl, mailCancelled, mailChanged, mailInvites, peopleByKey, renderGuestConfirm, renderGuestNotice, reportMail, withFrom } from "../../services/meetings/meeting-mail";

// The ERP vouches for the person via X-Reporter-Id and X-Person-* headers; guests come as X-Reporter-Id: guest, /public/* only.
// X-Can-Manage-Rooms: 1 means the ERP granted the user "Manage meeting rooms".

// No sign-in of their own: sysMeetings puts the ERP key check in front, portalMeetings.ts the IT Support session.
const app = new Hono<SysApp>();

type RouteContext = Context<SysApp>;
const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 86400_000;
const MAX_FILE = 25 * 1024 * 1024;
const VIDEO = new Set(["none", "meet", "zoom", "link"]);
const REPEAT = new Set(["none", "daily", "weekdays", "weekly", "monthly"]);
const CHANNELS = new Set(["erp", "email", "wa"]);

app.onError((err, c) => {
  if (err instanceof MeetingInputError) return c.json({ error: err.message }, 400);
  throw err;
});

const readHeader = (c: RouteContext, name: string, max = 200) => (c.req.header(name) ?? "").trim().slice(0, max);
const canManage = (c: RouteContext) => readHeader(c, "X-Can-Manage-Rooms") === "1";
const isIsoDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isValidTime = (value: unknown) => (typeof value === "string" || typeof value === "number") && Number.isFinite(new Date(value).getTime());
const msToIso = (epochMs: number) => new Date(epochMs).toISOString();

// Also refreshes the person's directory row from the ERP's headers.
async function loadActorKey(c: RouteContext, db: DB): Promise<string> {
  const system = c.get("systemCode");
  const externalId = c.get("reporterId");
  if (externalId === "guest" || externalId === "system") throw new MeetingInputError("This call needs a signed-in person.");
  const name = readHeader(c, "X-Person-Name") || `User ${externalId}`;
  const email = readHeader(c, "X-Person-Email") || null;
  const key = personKey(system, externalId, email);
  await db.execute(sql`INSERT INTO meeting_people (system_code, external_id, person_key, name, email, company, department, active, synced_at)
    VALUES (${system}, ${externalId}, ${key}, ${name}, ${email}, ${readHeader(c, "X-Person-Company")}, ${readHeader(c, "X-Person-Department")}, true, now())
    ON CONFLICT (system_code, external_id) DO UPDATE SET person_key = EXCLUDED.person_key, name = EXCLUDED.name, email = EXCLUDED.email,
      company = CASE WHEN EXCLUDED.company <> '' THEN EXCLUDED.company ELSE meeting_people.company END,
      department = CASE WHEN EXCLUDED.department <> '' THEN EXCLUDED.department ELSE meeting_people.department END,
      active = true, synced_at = now()`);
  return key;
}

type Person = { key: string; name: string; email: string | null; company: string; department: string };
async function directory(db: DB): Promise<Person[]> {
  // One person can come from several systems; the newest row wins for their details.
  return rows<Person>(
    db,
    sql`SELECT DISTINCT ON (person_key) person_key AS key, name, email, company, department
        FROM meeting_people WHERE active ORDER BY person_key, synced_at DESC`,
  );
}

function publicMeeting(meeting: MeetingRow & { people?: string[] }, now: number) {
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

async function withPeople(db: DB, meetingRows: MeetingRow[]) {
  if (!meetingRows.length) return [] as (MeetingRow & { people: string[] })[];
  const attendeeRows = await rows<{ meeting_id: number; person_key: string }>(db, sql`SELECT meeting_id, person_key FROM meeting_attendees WHERE meeting_id IN ${meetingRows.map((meeting) => meeting.id)}`);
  return meetingRows.map((meeting) => ({ ...meeting, people: attendeeRows.filter((a) => a.meeting_id === meeting.id).map((a) => a.person_key) }));
}

const MEETING_COLS = sql`id, title, starts_at, ends_at, room_id, organizer, booked_by, notes, video_type, video_url, reminders, status, started_at, ended_at, series_id, created_in, link_id, guest, guest_emails`;

async function getMeeting(db: DB, id: number) {
  const [meeting] = await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE id = ${id} AND status <> 'cancelled'`);
  if (!meeting) return null;
  return (await withPeople(db, [meeting]))[0];
}

function readDraft(body: Record<string, unknown>) {
  const title = String(body.title ?? "").trim().slice(0, 200) || "(No title)";
  if (!isValidTime(body.start) || !isValidTime(body.end)) throw new MeetingInputError("Pick a start and end time.");
  const start = new Date(body.start as string).getTime();
  const end = new Date(body.end as string).getTime();
  if (end <= start) throw new MeetingInputError("The meeting must end after it starts.");
  if (end - start > 24 * HOUR) throw new MeetingInputError("A meeting can be at most one day long.");
  const roomId = body.roomId == null || body.roomId === "" ? null : Number(body.roomId);
  if (roomId !== null && !Number.isInteger(roomId)) throw new MeetingInputError("Unknown room.");
  const attendees = Array.isArray(body.attendees) ? [...new Set(body.attendees.map(String).map((s) => s.trim()).filter(Boolean))].slice(0, 200) : [];
  const videoType = VIDEO.has(String(body.videoType)) ? String(body.videoType) : "none";
  const videoUrl = String(body.videoUrl ?? "").trim().slice(0, 500);
  if (videoUrl && !/^https:\/\//i.test(videoUrl)) throw new MeetingInputError("A video link must start with https://");
  const reminders = (Array.isArray(body.reminders) ? body.reminders : [])
    .slice(0, 5)
    .map((reminder) => ({
      min: Math.max(5, Math.min(10080, Math.trunc(Number((reminder as { min?: unknown }).min) || 15))),
      ch: (Array.isArray((reminder as { ch?: unknown }).ch) ? ((reminder as { ch: unknown[] }).ch.map(String) as string[]) : ["erp"]).filter((x) => CHANNELS.has(x)),
    }));
  const guestEmails = Array.isArray(body.guestEmails) ? [...new Set(body.guestEmails.map((x) => String(x).trim().toLowerCase()).filter(Boolean))] : [];
  const badEmail = guestEmails.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (badEmail) throw new MeetingInputError(`${badEmail} is not an email address.`);
  if (guestEmails.length > 50) throw new MeetingInputError("At most 50 outside guests.");
  return { title, start, end, roomId, attendees, videoType, videoUrl, guestEmails, notes: String(body.notes ?? "").slice(0, 5000), reminders };
}

async function conflictReply(c: RouteContext, db: DB, meetingDraft: Draft, now: number) {
  const rooms = await loadRooms(db);
  const busy = await busyBetween(db, meetingDraft.start - DAY, meetingDraft.end + DAY, now);
  const conflict = conflictsIn(busy, rooms, meetingDraft, now);
  if (!hasConflict(conflict)) return null;
  const suggestedMs = nextFreeTime(busy, rooms, meetingDraft, now);
  return c.json(
    {
      error: "conflict",
      conflict,
      suggestTime: suggestedMs === null ? null : msToIso(suggestedMs),
      suggestRooms: freeRooms(busy, rooms, meetingDraft, now, meetingDraft.people.length).slice(0, 3).map((r) => ({ id: r.id, name: r.name, seats: r.seats, floor: r.floor, equipment: r.equipment })),
    },
    409,
  );
}

app.get("/bootstrap", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const [rooms, people, unread] = await Promise.all([
    loadRooms(db),
    directory(db),
    rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meeting_notifications WHERE person_key = ${key} AND read_at IS NULL`),
  ]);
  return c.json({ me: key, canManage: canManage(c), rooms, people, unread: unread[0]?.n ?? 0, meetConnected: meetConfigured(c.env) });
});

app.post("/meet-link", async (c) => {
  const db = getDb(c.env);
  await loadActorKey(c, db);
  if (!meetConfigured(c.env)) return c.json({ error: "Google Meet is not connected yet. Paste a link instead." }, 409);
  try {
    return c.json({ url: await createMeetLink(c.env) });
  } catch (error) {
    return c.json({ error: error instanceof GoogleMeetError ? error.message : "Google Meet did not answer. Try again, or paste a link." }, 502);
  }
});

// The ERP's whole staff list so people can invite colleagues before they open Meetings; people left out are switched off.
app.put("/directory", async (c) => {
  const system = c.get("systemCode");
  const body = (await c.req.json().catch(() => ({}))) as { people?: unknown };
  if (!Array.isArray(body.people) || body.people.length > 5000) return c.json({ error: "Send people: [...] (at most 5000)." }, 400);
  const db = getDb(c.env);
  const seen: string[] = [];
  for (const personInput of body.people as Record<string, unknown>[]) {
    const ext = String(personInput.id ?? "").trim();
    const name = String(personInput.name ?? "").trim().slice(0, 120);
    if (!ext || !name) continue;
    const email = String(personInput.email ?? "").trim().slice(0, 200) || null;
    const active = personInput.active !== false;
    seen.push(ext);
    await db.execute(sql`INSERT INTO meeting_people (system_code, external_id, person_key, name, email, company, department, active, synced_at)
      VALUES (${system}, ${ext}, ${personKey(system, ext, email)}, ${name}, ${email}, ${String(personInput.company ?? "").slice(0, 120)}, ${String(personInput.department ?? "").slice(0, 120)}, ${active}, now())
      ON CONFLICT (system_code, external_id) DO UPDATE SET person_key = EXCLUDED.person_key, name = EXCLUDED.name, email = EXCLUDED.email,
        company = EXCLUDED.company, department = EXCLUDED.department, active = EXCLUDED.active, synced_at = now()`);
  }
  const switchedOffRows = seen.length
    ? await rows<{ n: number }>(db, sql`WITH u AS (UPDATE meeting_people SET active = false WHERE system_code = ${system} AND active AND external_id NOT IN ${seen} RETURNING 1) SELECT count(*)::int AS n FROM u`)
    : [{ n: 0 }];
  return c.json({ ok: true, received: seen.length, switchedOff: switchedOffRows[0]?.n ?? 0 });
});

app.get("/calendar", async (c) => {
  const from = c.req.query("from");
  const to = c.req.query("to");
  if (!isValidTime(from) || !isValidTime(to)) return c.json({ error: "from and to are required" }, 400);
  const fromMs = new Date(from!).getTime();
  const toMs = new Date(to!).getTime();
  if (toMs <= fromMs || toMs - fromMs > 62 * DAY) return c.json({ error: "Ask for at most 62 days at a time." }, 400);
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const meetingRows = await rows<MeetingRow>(
    db,
    sql`SELECT ${MEETING_COLS} FROM meetings m WHERE status <> 'cancelled' AND starts_at < ${msToIso(toMs)}::timestamptz AND ends_at > ${msToIso(fromMs)}::timestamptz AND ${visibleTo(key)} ORDER BY starts_at LIMIT 3000`,
  );
  const now = Date.now();
  // Someone outside fromMs room booking sees the slot on the calendar, not its notes.
  return c.json({ meetings: (await withPeople(db, meetingRows)).map((meeting) => forViewer(publicMeeting(meeting, now), mayReadMeetingContent(meeting, key))) });
});

app.get("/meetings/:id{[0-9]+}", async (c) => {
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

app.post("/meetings", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const meetingDraft = readDraft(body);
  const organizer = typeof body.organizer === "string" && body.organizer.trim() ? body.organizer.trim() : actor;
  const repeat = REPEAT.has(String(body.repeat)) ? String(body.repeat) : "none";
  const starts = seriesStarts(meetingDraft.start, repeat, isIsoDate(body.repeatUntil) ? body.repeatUntil : null);
  const durationMs = meetingDraft.end - meetingDraft.start;
  const now = Date.now();
  const people = [organizer, ...meetingDraft.attendees.filter((a) => a !== organizer)];
  const seriesId = starts.length > 1 ? crypto.randomUUID() : null;

  // The first meeting must be clear; later ones in a series that clash are skipped and counted.
  const blocked = await conflictReply(c, db, { id: null, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now);
  if (blocked) return blocked;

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
  return c.json({ ok: true, ids: result.ids, created: result.ids.length, skipped: result.skipped }, 201);
});

app.post("/mail/claim", async (c) => c.json({ mail: await claimMail(getDb(c.env), c.get("systemCode")) }));

app.post("/mail/results", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { results?: unknown } | null;
  const resultList = Array.isArray(body?.results) ? body.results : [];
  const results = resultList
    .filter((r): r is { id: number; error?: unknown } => typeof r === "object" && r !== null && Number.isInteger((r as { id?: unknown }).id))
    .slice(0, 100)
    .map((r) => ({ id: r.id, error: typeof r.error === "string" && r.error.trim() ? r.error.trim() : null }));
  return c.json({ ok: true, updated: await reportMail(getDb(c.env), c.get("systemCode"), results) });
});

async function nameOf(db: Pick<DB, "execute">, key: string): Promise<string> {
  const [person] = await rows<{ name: string }>(db, sql`SELECT name FROM meeting_people WHERE person_key = ${key} ORDER BY synced_at DESC LIMIT 1`);
  return person?.name ?? key;
}

// The rules live in services/meetings/index.ts (pinned by test/meeting-access.test.mjs).
const mayChange = mayChangeMeeting;
const maySee = maySeeMeeting;
const visibleTo = meetingVisibleSql;

app.patch("/meetings/:id{[0-9]+}", async (c) => {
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
  const scope = body.scope === "following" && meeting.series_id ? "following" : "one";
  const people = [meeting.organizer, ...meetingDraft.attendees.filter((a) => a !== meeting.organizer)];

  const blocked = await conflictReply(c, db, { id: meeting.id, start: meetingDraft.start, end: meetingDraft.end, roomId: meetingDraft.roomId, people }, now);
  if (blocked) return blocked;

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
  return c.json({ ok: true, changed: updateResult.changed, skipped: updateResult.skipped });
});

app.post("/meetings/:id{[0-9]+}/cancel", async (c) => {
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

app.post("/meetings/:id{[0-9]+}/:act{start|end}", async (c) => {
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

app.post("/meetings/:id{[0-9]+}/files", async (c) => {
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
app.get("/meetings/:id{[0-9]+}/files/:fid{[0-9]+}", async (c) => {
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

app.get("/mine", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const meetingRows = await rows<MeetingRow>(
    db,
    sql`SELECT ${MEETING_COLS} FROM meetings m WHERE status <> 'cancelled' AND ends_at > now() - interval '1 day'
        AND (organizer = ${key} OR booked_by = ${key} OR EXISTS (SELECT 1 FROM meeting_attendees a WHERE a.meeting_id = m.id AND a.person_key = ${key}))
        ORDER BY starts_at LIMIT 200`,
  );
  const notes = await rows<{ id: number; meeting_id: number | null; text: string; created_at: Date; read_at: Date | null }>(
    db,
    sql`SELECT id, meeting_id, text, created_at, read_at FROM meeting_notifications WHERE person_key = ${key} ORDER BY created_at DESC LIMIT 50`,
  );
  const now = Date.now();
  return c.json({
    meetings: (await withPeople(db, meetingRows)).map((meeting) => publicMeeting(meeting, now)),
    notifications: notes.map((n) => ({ id: n.id, meetingId: n.meeting_id, text: n.text, at: n.created_at.toISOString(), read: Boolean(n.read_at) })),
  });
});

app.get("/unread", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const [unreadRow] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meeting_notifications WHERE person_key = ${key} AND read_at IS NULL`);
  return c.json({ unread: unreadRow?.n ?? 0 });
});

app.post("/notifications/read", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  await db.execute(sql`UPDATE meeting_notifications SET read_at = now() WHERE person_key = ${key} AND read_at IS NULL`);
  return c.json({ ok: true });
});

function readRoom(roomInput: Record<string, unknown>) {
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

async function saveClosures(tx: Pick<DB, "execute">, roomId: number, closures: { from: string; to: string; reason: string }[]) {
  await tx.execute(sql`DELETE FROM meeting_room_closures WHERE room_id = ${roomId}`);
  for (const x of closures) await tx.execute(sql`INSERT INTO meeting_room_closures (room_id, from_date, to_date, reason) VALUES (${roomId}, ${x.from}::date, ${x.to}::date, ${x.reason})`);
}

app.post("/rooms", async (c) => {
  if (!canManage(c)) return c.json({ error: "You need Manage meeting rooms to add a room." }, 403);
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const parsedRoom = readRoom((await c.req.json().catch(() => ({}))) as Record<string, unknown>);
  const id = await db.transaction(async (tx) => {
    const [row] = await rows<{ id: number }>(
      tx,
      sql`INSERT INTO meeting_rooms (name, location, address, floor, seats, equipment, open_days, open_from, open_to, color, buffer_min, max_hours, advance_days, active, updated_by)
          VALUES (${parsedRoom.name}, ${parsedRoom.location}, ${parsedRoom.address}, ${parsedRoom.floor}, ${parsedRoom.seats}, ${toPgTextArray(parsedRoom.equipment)}, ${toPgIntArray(parsedRoom.days)}, ${parsedRoom.from}, ${parsedRoom.to}, ${parsedRoom.color}, ${parsedRoom.buffer}, ${parsedRoom.maxHours}, ${parsedRoom.advance}, ${parsedRoom.active}, ${actor}) RETURNING id`,
    );
    await saveClosures(tx, row.id, parsedRoom.closures);
    await tx.execute(sql`INSERT INTO meeting_admin_log (who, text) VALUES (${actor}, ${`Added room ${parsedRoom.name} (${parsedRoom.seats} seats${parsedRoom.location ? `, ${parsedRoom.location}` : ""}${parsedRoom.floor ? `, ${parsedRoom.floor}` : ""})`})`);
    return row.id;
  });
  return c.json({ ok: true, id }, 201);
});

app.patch("/rooms/:id{[0-9]+}", async (c) => {
  if (!canManage(c)) return c.json({ error: "You need Manage meeting rooms to change a room." }, 403);
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const id = Number(c.req.param("id"));
  const parsedRoom = readRoom((await c.req.json().catch(() => ({}))) as Record<string, unknown>);
  const found = await db.transaction(async (tx) => {
    const updatedRows = await rows<{ id: number }>(
      tx,
      sql`UPDATE meeting_rooms SET name = ${parsedRoom.name}, location = ${parsedRoom.location}, address = ${parsedRoom.address}, floor = ${parsedRoom.floor}, seats = ${parsedRoom.seats}, equipment = ${toPgTextArray(parsedRoom.equipment)},
          open_days = ${toPgIntArray(parsedRoom.days)}, open_from = ${parsedRoom.from}, open_to = ${parsedRoom.to}, color = ${parsedRoom.color}, buffer_min = ${parsedRoom.buffer}, max_hours = ${parsedRoom.maxHours},
          advance_days = ${parsedRoom.advance}, active = ${parsedRoom.active}, updated_at = now(), updated_by = ${actor} WHERE id = ${id} RETURNING id`,
    );
    if (!updatedRows.length) return false;
    await saveClosures(tx, id, parsedRoom.closures);
    await tx.execute(sql`INSERT INTO meeting_admin_log (who, text) VALUES (${actor}, ${`Changed room ${parsedRoom.name} (${parsedRoom.seats} seats, ${parsedRoom.active ? "open" : "closed"} for booking)`})`);
    return true;
  });
  if (!found) return c.json({ error: "Room not found" }, 404);
  const [futureRow] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meetings WHERE room_id = ${id} AND status <> 'cancelled' AND starts_at > now()`);
  return c.json({ ok: true, futureBookings: futureRow?.n ?? 0 });
});

app.get("/log", async (c) => {
  if (!canManage(c)) return c.json({ error: "You need Manage meeting rooms to see the change log." }, 403);
  const db = getDb(c.env);
  await loadActorKey(c, db);
  const logRows = await rows<{ at: Date; who: string; text: string }>(db, sql`SELECT at, who, text FROM meeting_admin_log ORDER BY at DESC LIMIT 300`);
  return c.json({ log: logRows.map((x) => ({ at: x.at.toISOString(), who: x.who, text: x.text })) });
});

type LinkRow = { id: number; code: string; name: string; room_ids: number[]; length_min: number; days: number[]; from_hour: number; to_hour: number; until: string | null; host_keys: string[]; created_in: string; active: boolean; created_by: string; audience: string };
const LINK_COLS = sql`id, code, name, room_ids, length_min, days, from_hour, to_hour, until::text AS until, host_keys, created_in, active, created_by, audience`;
const publicLink = (link: LinkRow) => ({ id: link.id, code: link.code, name: link.name, rooms: link.room_ids, length: link.length_min, days: link.days, from: link.from_hour, to: link.to_hour, until: link.until, hosts: link.host_keys, createdIn: link.created_in, active: link.active, createdBy: link.created_by, audience: link.audience });

app.get("/links", async (c) => {
  const db = getDb(c.env);
  await loadActorKey(c, db);
  const linkRows = await rows<LinkRow>(db, sql`SELECT ${LINK_COLS} FROM meeting_links ORDER BY created_at DESC`);
  const counts = await rows<{ link_id: number; n: number }>(db, sql`SELECT link_id, count(*)::int AS n FROM meetings WHERE link_id IS NOT NULL AND status <> 'cancelled' GROUP BY link_id`);
  return c.json({ links: linkRows.map((link) => ({ ...publicLink(link), booked: counts.find((x) => x.link_id === link.id)?.n ?? 0 })) });
});

app.post("/links", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = String(body.name ?? "").trim().slice(0, 80) || `Booking link ${localIso(Date.now())}`;
  // No rooms, days or hours given: every room, every day, each room's own opening hours .
  const roomIds = (Array.isArray(body.rooms) ? body.rooms : []).map(Number).filter(Number.isInteger);
  const hosts = (Array.isArray(body.hosts) ? body.hosts : []).map(String).filter(Boolean).slice(0, 20);
  const givenDays = (Array.isArray(body.days) ? body.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  const days = givenDays.length ? givenDays : [0, 1, 2, 3, 4, 5, 6];
  const lengthMinutes = body.length === undefined ? 480 : Math.trunc(Number(body.length));
  const from = body.from === undefined ? 0 : Math.trunc(Number(body.from));
  const to = body.to === undefined ? 24 : Math.trunc(Number(body.to));
  // Hosts are the people told about each booking; a link may have none.

  const audience = body.audience === "staff" ? "staff" : "anyone";
  if (!(lengthMinutes >= 15 && lengthMinutes <= 480) || !(from >= 0 && from < to && to <= 24)) return c.json({ error: "Check the length and the hours." }, 400);
  const until = isIsoDate(body.until) ? (body.until as string) : null;
  const code = `${c.get("systemCode").toLowerCase().slice(0, 4)}-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
  const [row] = await rows<{ id: number }>(
    db,
    sql`INSERT INTO meeting_links (code, name, room_ids, length_min, days, from_hour, to_hour, until, host_keys, created_in, created_by, audience)
        VALUES (${code}, ${name}, ${toPgIntArray(roomIds)}, ${lengthMinutes}, ${toPgIntArray([...new Set(days)])}, ${from}, ${to}, ${until}::date, ${toPgTextArray(hosts)}, ${c.get("systemCode")}, ${actor}, ${audience}) RETURNING id`,
  );
  await db.execute(sql`INSERT INTO meeting_admin_log (who, text) VALUES (${actor}, ${`Created guest link ${name}${until ? ` until ${until}` : " with no end date"}`})`);
  return c.json({ ok: true, id: row.id, code }, 201);
});

app.patch("/links/:id{[0-9]+}", async (c) => {
  const db = getDb(c.env);
  const actor = await loadActorKey(c, db);
  const body = (await c.req.json().catch(() => ({}))) as { active?: unknown };
  const [link] = await rows<LinkRow>(db, sql`SELECT ${LINK_COLS} FROM meeting_links WHERE id = ${Number(c.req.param("id"))}`);
  if (!link) return c.json({ error: "Link not found" }, 404);
  if (link.created_by !== actor && !link.host_keys.includes(actor) && !canManage(c)) return c.json({ error: "Only the person who made the link, its hosts or a room manager can change it." }, 403);
  await db.execute(sql`UPDATE meeting_links SET active = ${body.active !== false} WHERE id = ${link.id}`);
  await db.execute(sql`INSERT INTO meeting_admin_log (who, text) VALUES (${actor}, ${`${body.active !== false ? "Turned on" : "Turned off"} guest link ${link.name}`})`);
  return c.json({ ok: true });
});

// Every room when the link lists none (rooms added later included).
const linkHas = (link: LinkRow, roomId: number) => link.room_ids.length === 0 || link.room_ids.includes(roomId);

async function openLink(db: DB, code: string): Promise<LinkRow | null> {
  const [link] = await rows<LinkRow>(db, sql`SELECT ${LINK_COLS} FROM meeting_links WHERE code = ${code}`);
  if (!link || !link.active || (link.until && link.until < localIso(Date.now()))) return null;
  return link;
}

// A slot needs a free host, a free allowed room, and a start at least 4 hours from now.
async function guestSlots(db: DB, link: LinkRow, dayIso: string, now: number) {
  const rooms = (await loadRooms(db)).filter((r) => linkHas(link, r.id));
  const dayStart = atLocal(dayIso, 0);
  const busy = await busyBetween(db, dayStart - DAY, dayStart + 2 * DAY, now);
  const slotLengthMs = link.length_min * MIN;
  const openSlots: { start: string; end: string; roomId: number; host: string }[] = [];
  if (!link.days.includes(localDay(dayStart + 12 * HOUR)) || (link.until && dayIso > link.until)) return openSlots;
  const step = Math.max(30, link.length_min) * MIN;
  for (let slotStartMs = atLocal(dayIso, link.from_hour); slotStartMs + slotLengthMs <= atLocal(dayIso, link.to_hour); slotStartMs += step) {
    if (slotStartMs < now + 4 * HOUR) continue;
    const room = rooms.find((r) => !hasConflict(conflictsIn(busy, rooms, { id: null, start: slotStartMs, end: slotStartMs + slotLengthMs, roomId: r.id, people: [] }, now)));
    const host = link.host_keys.find((h) => !busy.some((b) => b.people.includes(h) && b.start < slotStartMs + slotLengthMs && slotStartMs < b.end));
    if (room && host) openSlots.push({ start: msToIso(slotStartMs), end: msToIso(slotStartMs + slotLengthMs), roomId: room.id, host });
  }
  return openSlots;
}

app.get("/public/links/:code", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  const rooms = (await loadRooms(db)).filter((r) => linkHas(link, r.id));
  // A guest sees the link, its rooms and our company / department names, never who else has booked.
  const orgs = await rows<{ company: string; department: string }>(
    db,
    sql`SELECT DISTINCT company, department FROM meeting_people WHERE active AND company <> '' ORDER BY company, department`,
  );
  const companies: { name: string; departments: string[] }[] = [];
  for (const orgRow of orgs) {
    let company = companies.find((x) => x.name === orgRow.company);
    if (!company) companies.push((company = { name: orgRow.company, departments: [] }));
    if (orgRow.department && !company.departments.includes(orgRow.department)) company.departments.push(orgRow.department);
  }
  return c.json({
    link: {
      code: link.code, name: link.name, length: link.length_min, maxMinutes: link.length_min, days: link.days, from: link.from_hour, to: link.to_hour, until: link.until,
      createdIn: link.created_in, location: rooms[0]?.location ?? "", audience: link.audience,
      rooms: rooms.filter((r) => r.active).map((r) => ({
        id: r.id, name: r.name, seats: r.seats, location: r.location, floor: r.floor, equipment: r.equipment,
        openDays: r.open_days, openFrom: r.open_from, openTo: r.open_to, maxHours: r.max_hours,
      })),
    },
    companies,
  });
});

// Busy times carry no titles or people.
app.get("/public/links/:code/day", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  const day = c.req.query("day");
  if (!isIsoDate(day)) return c.json({ error: "day=YYYY-MM-DD is required" }, 400);
  const now = Date.now();
  const dayStart = atLocal(day, 0);
  const open = link.days.includes(localDay(dayStart + 12 * HOUR)) && !(link.until && day > link.until);
  const rooms = (await loadRooms(db)).filter((r) => linkHas(link, r.id) && r.active);
  const busy = await busyBetween(db, dayStart, dayStart + DAY, now);
  const from = atLocal(day, link.from_hour);
  const to = atLocal(day, link.to_hour);
  return c.json({
    day,
    open,
    rooms: rooms.map((r) => {
      const closure = r.closures.find((x) => x.from <= day && day <= x.to);
      const weekday = localDay(dayStart + 12 * HOUR);
      const winFrom = Math.max(link.from_hour, r.open_from) * 60;
      const winTo = Math.min(link.to_hour, r.open_to) * 60;
      const closed = closure ? closure.reason || "Closed" : !r.open_days.includes(weekday) ? "Not open this day" : winFrom >= winTo ? "Not open these hours" : null;
      return {
        id: r.id,
        closed,
        from: winFrom,
        to: winTo,
        busy: busy
          .filter((b) => b.room_id === r.id && b.start < to && from < b.end)
          .map((b) => ({ start: msToIso(Math.max(b.start, from)), end: msToIso(Math.min(b.end, to)) }))
          .sort((a, b) => a.start.localeCompare(b.start)),
      };
    }),
  });
});

app.get("/public/links/:code/slots", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  const day = c.req.query("day");
  if (!isIsoDate(day)) return c.json({ error: "day=YYYY-MM-DD is required" }, 400);
  const slots = await guestSlots(db, link, day, Date.now());
  return c.json({ slots: slots.map((s) => ({ start: s.start, end: s.end })) });
});

app.post("/public/links/:code/book", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const guest = {
    name: String(body.name ?? "").trim().slice(0, 100),
    phone: String(body.phone ?? "").trim().slice(0, 40),
    email: String(body.email ?? "").trim().slice(0, 200),
    company: String(body.company ?? "").trim().slice(0, 120),
    department: String(body.department ?? "").trim().slice(0, 120),
    people: Math.max(1, Math.min(200, Math.trunc(Number(body.people) || 1))),
  };
  if (!guest.name || !guest.phone || !/^[^@\s]+@[^@\s]+$/.test(guest.email)) return c.json({ error: "Fill in your name, phone and a valid email." }, 400);
  if (!isValidTime(body.start)) return c.json({ error: "Pick a time." }, 400);
  const start = new Date(body.start as string).getTime();
  const now = Date.now();
  const picked = body.roomId !== undefined || body.end !== undefined;
  const title = String(body.title ?? "").trim().slice(0, 200);
  let end = 0;
  let roomId = 0;
  if (picked) {
    if (!isValidTime(body.end)) return c.json({ error: "Pick an end time." }, 400);
    end = new Date(body.end as string).getTime();
    roomId = Math.trunc(Number(body.roomId));
    const day = localIso(start);
    const problems = [
      !linkHas(link, roomId) && "That room is not open through this link.",
      !title && "Give the meeting a title.",
      !guest.company && "Fill in your company.",
      start <= now && "That time has passed. Pick a later one.",
      !(end > start) && "The end must be after the start.",
      end - start > link.length_min * MIN && `A booking through this link is at most ${link.length_min >= 60 ? `${link.length_min / 60} hours` : `${link.length_min} minutes`}.`,
      (start % (15 * MIN) !== 0 || end % (15 * MIN) !== 0) && "Pick times on the quarter hour.",
      (!link.days.includes(localDay(start)) || (link.until && day > link.until)) && "This link is not open on that day.",
      (start < atLocal(day, link.from_hour) || end > atLocal(day, link.to_hour)) && `This link is open ${link.from_hour}:00 to ${link.to_hour}:00.`,
    ].filter(Boolean) as string[];
    if (problems.length) return c.json({ error: problems[0] }, 400);
    if (link.audience === "staff") {
      const [known] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meeting_people WHERE active AND company = ${guest.company}`);
      if (!known?.n) return c.json({ error: "This link is for our staff. Choose your company from the list." }, 400);
    }
  }
  // Spam guard: one person at most 2 bookings a day through links.
  const [recent] = await rows<{ n: number }>(
    db,
    sql`SELECT count(*)::int AS n FROM meetings WHERE link_id IS NOT NULL AND status <> 'cancelled' AND created_at > now() - interval '1 day'
        AND (lower(guest->>'email') = ${guest.email.toLowerCase()} OR regexp_replace(guest->>'phone', '[^0-9]', '', 'g') = ${guest.phone.replace(/[^0-9]/g, "")})`,
  );
  if ((recent?.n ?? 0) >= 2) return c.json({ error: "You already booked twice today. Please contact us to book more." }, 429);
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  if (picked) {
    // Nobody to tell: the person who made the link owns the booking (can change or cancel it) and is told.
    const hosts = link.host_keys.length ? link.host_keys : [link.created_by];
    const bookingTxResult = await db.transaction(async (tx) => {
      await lockRoom(tx, roomId);
      const rooms = await loadRooms(tx);
      const room = rooms.find((r) => r.id === roomId);
      if (!room || !room.active) return { error: "That room is not open for booking.", status: 409 as const };
      if (room.seats && guest.people > room.seats) return { error: `${room.name} seats ${room.seats}. Pick a bigger room or fewer people.`, status: 400 as const };
      if (!inHours(room, start, end)) return { error: `${room.name} is open ${room.open_from}:00 to ${room.open_to}:00 on its open days. Pick a time inside those hours.`, status: 400 as const };
      const busy = await busyBetween(tx as unknown as DB, start - DAY, end + DAY, now);
      const conflict = conflictsIn(busy, rooms, { id: null, start, end, roomId, people: [] }, now);
      if (conflict.room) return { error: `${room.name} is taken ${fmtTime(conflict.room.start)} - ${fmtTime(conflict.room.end)} (with the gap the room keeps between meetings). Pick another time or room.`, status: 409 as const };
      if (conflict.rules.length) return { error: conflict.rules[0], status: 409 as const };
      const organizer = hosts[0];
      const [row] = await rows<{ id: number }>(
        tx,
        sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, created_in, link_id, guest, guest_token, reminders)
            VALUES (${title}, ${msToIso(start)}::timestamptz, ${msToIso(end)}::timestamptz, ${roomId}, ${organizer}, ${"guest"}, ${link.created_in}, ${link.id},
                    ${JSON.stringify(guest)}::jsonb, ${token}, ${'[{"min":60,"ch":["erp"]}]'}::jsonb) RETURNING id`,
      );
      for (const hostKey of hosts.slice(1)) await tx.execute(sql`INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (${row.id}, ${hostKey}) ON CONFLICT DO NOTHING`);
      await history(tx, row.id, "guest", `${guest.name} (${guest.company}) booked it through the link ${link.name}`);
      {
        await notify(tx, hosts, `${guest.name} (${guest.company}${guest.department ? `, ${guest.department}` : ""}) booked ${room.name} through the link ${link.name}: ${title}, ${fmtDay(start)} ${fmtTime(start)} - ${fmtTime(end)}, ${guest.people} people.`, row.id);
      }
      return { id: row.id, title, people: guest.people, start: msToIso(start), end: msToIso(end), room: { name: room.name, floor: room.floor, location: room.location, address: room.address } };
    });
    if ("error" in bookingTxResult) return c.json({ error: bookingTxResult.error }, bookingTxResult.status);
    const code = `MTG-${String(bookingTxResult.id).padStart(4, "0")}`;
    const base = erpUrl(c.env, link.created_in)?.replace(/\/meetings$/, "") ?? null;
    if (guest.email) {
      await enqueue(db, bookingTxResult.id, "guest_confirm", [guest.email],
        withFrom(c.env, link.created_in, (sender) => renderGuestConfirm({ code, guestName: guest.name, title: bookingTxResult.title, people: bookingTxResult.people, start, end, room: bookingTxResult.room }, base ? `${base}/book/${encodeURIComponent(link.code)}?b=${token}` : null, { ...sender, name: sender.name.replace(/ Meetings$/, "") })));
    }
    const hostPeople = await peopleByKey(db, hosts);
    for (const hostPerson of hostPeople.values()) {
      if (hostPerson.email) await enqueue(db, bookingTxResult.id, "guest_notice", [hostPerson.email],
        withFrom(c.env, link.created_in, (sender) => renderGuestNotice({ guestName: guest.name, company: guest.company, phone: guest.phone, email: guest.email, title: bookingTxResult.title, people: bookingTxResult.people, start, end, roomName: bookingTxResult.room.name, linkName: link.name }, erpUrl(c.env, hostPerson.system), sender)));
    }
    return c.json({ ok: true, token, booking: { ...bookingTxResult, code } }, 201);
  }
  const bookingResult = await db.transaction(async (tx) => {
    for (const lockedRoomId of link.room_ids.length ? link.room_ids : (await loadRooms(tx)).map((r) => r.id)) await lockRoom(tx, lockedRoomId);
    const slot = (await guestSlots(tx as unknown as DB, link, localIso(start), now)).find((s) => Date.parse(s.start) === start);
    if (!slot) return null;
    const [row] = await rows<{ id: number }>(
      tx,
      sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, created_in, link_id, guest, guest_token, reminders)
          VALUES (${`${link.name}: ${guest.name}`}, ${slot.start}::timestamptz, ${slot.end}::timestamptz, ${slot.roomId}, ${slot.host}, ${"guest"}, ${link.created_in}, ${link.id},
                  ${JSON.stringify(guest)}::jsonb, ${token}, ${'[{"min":60,"ch":["erp"]}]'}::jsonb) RETURNING id`,
    );
    await history(tx, row.id, "guest", `${guest.name} booked it through the link ${link.name}`);
    const room = (await loadRooms(tx)).find((r) => r.id === slot.roomId);
    await notify(tx, [slot.host], `A guest booked ${room?.name ?? "a room"} through the link ${link.name}: ${guest.name}${guest.company ? ` (${guest.company})` : ""}, ${fmtDay(start)} ${fmtTime(start)}. You host.`, row.id);
    return { id: row.id, start: slot.start, end: slot.end, room: room ? { name: room.name, floor: room.floor, location: room.location } : null };
  });
  if (!bookingResult) return c.json({ error: "Someone just took that time. Pick another one." }, 409);
  return c.json({ ok: true, token, booking: { ...bookingResult, code: `MTG-${String(bookingResult.id).padStart(4, "0")}` } }, 201);
});

app.get("/public/bookings/:token{[0-9a-f]{64}}", async (c) => {
  const db = getDb(c.env);
  const [meeting] = await rows<MeetingRow & { room_name: string | null; floor: string | null; location: string | null }>(
    db,
    sql`SELECT m.id, m.title, m.starts_at, m.ends_at, m.status, m.guest, r.name AS room_name, r.floor, r.location FROM meetings m LEFT JOIN meeting_rooms r ON r.id = m.room_id WHERE m.guest_token = ${c.req.param("token")}`,
  );
  if (!meeting) return c.json({ error: "Booking not found" }, 404);
  return c.json({ booking: { code: `MTG-${String(meeting.id).padStart(4, "0")}`, title: meeting.title, people: (meeting.guest as { people?: number } | null)?.people ?? null, start: meeting.starts_at.toISOString(), end: meeting.ends_at.toISOString(), cancelled: meeting.status === "cancelled", room: meeting.room_name, floor: meeting.floor, location: meeting.location } });
});

app.post("/public/bookings/:token{[0-9a-f]{64}}/cancel", async (c) => {
  const db = getDb(c.env);
  const [meeting] = await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE guest_token = ${c.req.param("token")} AND status <> 'cancelled'`);
  if (!meeting) return c.json({ error: "Booking not found or already cancelled" }, 404);
  await db.execute(sql`UPDATE meetings SET status = 'cancelled', updated_at = now() WHERE id = ${meeting.id}`);
  await history(db, meeting.id, "guest", "the guest cancelled it");
  await notify(db, [meeting.organizer], `Guest ${meeting.guest?.name ?? ""} cancelled ${fmtDay(meeting.starts_at.getTime())} ${fmtTime(meeting.starts_at.getTime())}.`, meeting.id);
  await mailCancelled(c.env, db, meeting.id, [meeting.organizer], `Guest ${meeting.guest?.name ?? ""}`.trim(), null, []);
  return c.json({ ok: true });
});

// Guests may only reach /public (and /mail, so a guest booking can send its emails); everything else needs a signed-in person.
export const meetingsCore = app;
export const sysMeetings = new Hono<SysApp>();
sysMeetings.use("*", async (c, next) => {
  if (c.req.header("X-Reporter-Id")?.trim() === "guest" && !c.req.path.includes("/meetings/public/") && !c.req.path.includes("/meetings/mail/")) return c.json({ error: "Not allowed for guests" }, 403);
  await next();
});
sysMeetings.route("/", app);

