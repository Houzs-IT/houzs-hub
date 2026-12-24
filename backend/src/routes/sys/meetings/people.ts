import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { SysApp } from "../../../types";
import { getDb } from "../../../db/client";
import { DAY, MEETING_LIMITS, NOT_CANCELLED, atLocal, busyBetween, busyTimes, loadRooms, localIso, forViewer, inMeetingSql, mayReadMeetingContent, personKey, rows, type MeetingRow } from "../../../services/meetings";
import { checkRoom, describeRoomDay } from "../../../services/meetings/room-day";
import { createMeetLink, GoogleMeetError, meetConfigured } from "../../../services/meetings/google-meet";
import { claimMail, reportMail } from "../../../services/meetings/meeting-mail";
import { MEETING_COLS, canManage, directory, isIsoDate, isValidTime, loadActorKey, msToIso, publicMeeting, visibleTo, withPeople } from "./meetings-shared";

const router = new Hono<SysApp>();
const DIRECTORY_CHUNK = 500;

router.get("/bootstrap", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const [rooms, people, unread] = await Promise.all([
    loadRooms(db),
    directory(db, key),
    rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meeting_notifications WHERE person_key = ${key} AND read_at IS NULL`),
  ]);
  return c.json({ me: key, canManage: canManage(c), rooms, people, unread: unread[0]?.n ?? 0, meetConnected: meetConfigured(c.env) });
});

router.post("/meet-link", async (c) => {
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
router.put("/directory", async (c) => {
  const system = c.get("systemCode");
  const body = (await c.req.json().catch(() => ({}))) as { people?: unknown };
  if (!Array.isArray(body.people) || body.people.length > MEETING_LIMITS.maxDirectoryPeople) return c.json({ error: `Send people: [...] (at most ${MEETING_LIMITS.maxDirectoryPeople}).` }, 400);
  const db = getDb(c.env);
  const peopleByExternalId = new Map<string, ReturnType<typeof sql>>();
  for (const personInput of body.people as Record<string, unknown>[]) {
    const ext = String(personInput.id ?? "").trim();
    const name = String(personInput.name ?? "").trim().slice(0, 120);
    if (!ext || !name) continue;
    const email = String(personInput.email ?? "").trim().slice(0, 200) || null;
    const active = personInput.active !== false;
    peopleByExternalId.set(ext, sql`(${system}, ${ext}, ${personKey(system, ext)}, ${name}, ${email}, ${String(personInput.company ?? "").slice(0, 120)}, ${String(personInput.department ?? "").slice(0, 120)}, ${active}, now())`);
  }
  const seen = [...peopleByExternalId.keys()];
  const personRows = [...peopleByExternalId.values()];
  for (let offset = 0; offset < personRows.length; offset += DIRECTORY_CHUNK) {
    await db.execute(sql`INSERT INTO meeting_people (system_code, external_id, person_key, name, email, company, department, active, synced_at)
      VALUES ${sql.join(personRows.slice(offset, offset + DIRECTORY_CHUNK), sql`, `)}
      ON CONFLICT (system_code, external_id) DO UPDATE SET person_key = EXCLUDED.person_key, name = EXCLUDED.name, email = EXCLUDED.email,
        company = EXCLUDED.company, department = EXCLUDED.department, active = EXCLUDED.active, synced_at = now()`);
  }
  const switchedOffRows = seen.length
    ? await rows<{ n: number }>(db, sql`WITH u AS (UPDATE meeting_people SET active = false WHERE system_code = ${system} AND active AND external_id NOT IN ${seen} RETURNING 1) SELECT count(*)::int AS n FROM u`)
    : [{ n: 0 }];
  return c.json({ ok: true, received: seen.length, switchedOff: switchedOffRows[0]?.n ?? 0 });
});

function readSpan(from: string | undefined, to: string | undefined): { fromMs: number; toMs: number } | { error: string } {
  if (!isValidTime(from) || !isValidTime(to)) return { error: "from and to are required" };
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  if (toMs <= fromMs || toMs - fromMs > MEETING_LIMITS.maxCalendarSpanMs) return { error: `Ask for at most ${MEETING_LIMITS.maxCalendarSpanMs / DAY} days at a time.` };
  return { fromMs, toMs };
}

// For "Find a time": when the people picked are busy, never with what.
router.get("/busy", async (c) => {
  const span = readSpan(c.req.query("from"), c.req.query("to"));
  if ("error" in span) return c.json(span, 400);
  const people = [...new Set((c.req.query("people") ?? "").split(",").map((key) => key.trim()).filter(Boolean))];
  if (!people.length || people.length > MEETING_LIMITS.maxAttendees + 1) return c.json({ error: `Name 1 to ${MEETING_LIMITS.maxAttendees + 1} people.` }, 400);
  const db = getDb(c.env);
  await loadActorKey(c, db);
  return c.json({ busy: busyTimes(await busyBetween(db, span.fromMs, span.toMs, Date.now()), people) });
});

router.get("/calendar", async (c) => {
  const span = readSpan(c.req.query("from"), c.req.query("to"));
  if ("error" in span) return c.json(span, 400);
  const { fromMs, toMs } = span;
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const meetingRows = await rows<MeetingRow>(
    db,
    sql`SELECT ${MEETING_COLS} FROM meetings m WHERE ${NOT_CANCELLED} AND starts_at < ${msToIso(toMs)}::timestamptz AND ends_at > ${msToIso(fromMs)}::timestamptz AND ${visibleTo(key)} ORDER BY starts_at LIMIT 3000`,
  );
  const now = Date.now();
  // Someone outside fromMs room booking sees the slot on the calendar, not its notes.
  return c.json({ meetings: (await withPeople(db, meetingRows)).map((meeting) => forViewer(publicMeeting(meeting, now), mayReadMeetingContent(meeting, key))) });
});

// Which rooms can be booked on a day, or at one exact time. It names no meeting and no person.
router.get("/rooms/free", async (c) => {
  const { date = "", start, end, seats } = c.req.query();
  const hasTime = start !== undefined || end !== undefined;
  if (!isIsoDate(date) || localIso(Date.parse(`${date}T00:00:00+08:00`) || 0) !== date) return c.json({ error: "Give a real date as YYYY-MM-DD." }, 400);
  if (hasTime && (!isValidTime(start) || !isValidTime(end) || Date.parse(end) <= Date.parse(start) || localIso(Date.parse(start)) !== date)) {
    return c.json({ error: "start and end must be times on that date, each with a time zone, end after start." }, 400);
  }
  const seatsNeeded = seats === undefined ? 0 : Number(seats);
  if (!Number.isInteger(seatsNeeded) || seatsNeeded < 0) return c.json({ error: "seats is a whole number." }, 400);
  const db = getDb(c.env);
  const now = Date.now();
  const dayStart = atLocal(date, 0);
  const [rooms, busy] = await Promise.all([loadRooms(db), busyBetween(db, dayStart - DAY, dayStart + 2 * DAY, now)]);
  return c.json({
    date,
    names: rooms.map((room) => ({ id: room.id, name: room.name })),
    rooms: rooms
      .filter((room) => room.active && room.seats >= seatsNeeded)
      .map((room) => ({ ...describeRoomDay(room, busy, date, now), ...(hasTime ? { asked: checkRoom(room, busy, Date.parse(String(start)), Date.parse(String(end)), now) } : {}) })),
  });
});

router.post("/mail/claim", async (c) => c.json({ mail: await claimMail(getDb(c.env), c.get("systemCode")) }));

router.post("/mail/results", async (c) => {
  const body = (await c.req.json().catch(() => null)) as { results?: unknown } | null;
  const resultList = Array.isArray(body?.results) ? body.results : [];
  const results = resultList
    .filter((r): r is { id: number; error?: unknown } => typeof r === "object" && r !== null && Number.isInteger((r as { id?: unknown }).id))
    .slice(0, 100)
    .map((r) => ({ id: r.id, error: typeof r.error === "string" && r.error.trim() ? r.error.trim() : null }));
  return c.json({ ok: true, updated: await reportMail(getDb(c.env), c.get("systemCode"), results) });
});

router.get("/mine", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const meetingRows = await rows<MeetingRow>(
    db,
    sql`SELECT ${MEETING_COLS} FROM meetings m WHERE ${NOT_CANCELLED} AND ends_at > now() - interval '1 day'
        AND ${inMeetingSql(key)}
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

router.get("/unread", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  const [unreadRow] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meeting_notifications WHERE person_key = ${key} AND read_at IS NULL`);
  return c.json({ unread: unreadRow?.n ?? 0 });
});

router.post("/notifications/read", async (c) => {
  const db = getDb(c.env);
  const key = await loadActorKey(c, db);
  await db.execute(sql`UPDATE meeting_notifications SET read_at = now() WHERE person_key = ${key} AND read_at IS NULL`);
  return c.json({ ok: true });
});

export const peopleRoutes = router;
