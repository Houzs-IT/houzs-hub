import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { SysApp } from "../../../types";
import { getDb, type DB } from "../../../db/client";
import { DAY, HOUR, NOT_CANCELLED, atLocal, busyBetween, loadRooms, localDay, localIso, rows, type MeetingRow } from "../../../services/meetings";
import { cancelMeeting } from "../../../services/meetings/cancel-meeting";
import { bookGuest, guestSlots, linkHas } from "../../../services/meetings/guest-booking";
import { GUEST_IP_HEADER, takeGuestBookingSlot } from "../../../services/rate-limit";
import { MEETING_COLS, bookingCode, isIsoDate, msToIso, type LinkRow, LINK_COLS } from "./meetings-shared";

const router = new Hono<SysApp>();

async function openLink(db: DB, code: string): Promise<LinkRow | null> {
  const [link] = await rows<LinkRow>(db, sql`SELECT ${LINK_COLS} FROM meeting_links WHERE code = ${code}`);
  if (!link || !link.active || (link.until && link.until < localIso(Date.now()))) return null;
  return link;
}

router.get("/public/links/:code", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  const rooms = (await loadRooms(db)).filter((r) => linkHas(link, r.id));
  // A guest sees the link, its rooms and our company / department names, never who else has booked.
  const orgs = await rows<{ company: string; department: string }>(
    db,
    sql`SELECT DISTINCT company, department FROM meeting_people WHERE active AND system_code = ${link.created_in} AND company <> '' ORDER BY company, department`,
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
router.get("/public/links/:code/day", async (c) => {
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

router.get("/public/links/:code/slots", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  const day = c.req.query("day");
  if (!isIsoDate(day)) return c.json({ error: "day=YYYY-MM-DD is required" }, 400);
  const slots = await guestSlots(db, link, day, Date.now());
  return c.json({ slots: slots.map((s) => ({ start: s.start, end: s.end })) });
});

router.post("/public/links/:code/book", async (c) => {
  const db = getDb(c.env);
  const link = await openLink(db, c.req.param("code"));
  if (!link) return c.json({ error: "This booking link is not active." }, 404);
  if (!(await takeGuestBookingSlot(db, c.req.header(GUEST_IP_HEADER)?.trim() || null, c.req.param("code")))) {
    return c.json({ error: "Too many bookings from here right now. Try again later." }, 429, { "Retry-After": "3600" });
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const booked = await bookGuest(c.env, db, link, body);
  if (booked.status === "rejected") return c.json({ error: booked.error }, booked.httpStatus);
  return c.json({ ok: true, token: booked.token, booking: booked.booking }, 201);
});

router.get("/public/bookings/:token{[0-9a-f]{64}}", async (c) => {
  const db = getDb(c.env);
  const [meeting] = await rows<MeetingRow & { room_name: string | null; floor: string | null; location: string | null }>(
    db,
    sql`SELECT m.id, m.title, m.starts_at, m.ends_at, m.status, m.guest, r.name AS room_name, r.floor, r.location FROM meetings m LEFT JOIN meeting_rooms r ON r.id = m.room_id WHERE m.guest_token = ${c.req.param("token")}`,
  );
  if (!meeting) return c.json({ error: "Booking not found" }, 404);
  return c.json({ booking: { code: bookingCode(meeting.id), title: meeting.title, people: (meeting.guest as { people?: number } | null)?.people ?? null, start: meeting.starts_at.toISOString(), end: meeting.ends_at.toISOString(), cancelled: meeting.status === "cancelled", room: meeting.room_name, floor: meeting.floor, location: meeting.location } });
});

router.post("/public/bookings/:token{[0-9a-f]{64}}/cancel", async (c) => {
  const db = getDb(c.env);
  const [meeting] = await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE guest_token = ${c.req.param("token")} AND ${NOT_CANCELLED}`);
  if (!meeting) return c.json({ error: "Booking not found or already cancelled" }, 404);
  const isCancelledNow = await cancelMeeting(c.env, db, { meeting, ids: [meeting.id], by: { kind: "guest" } });
  if (!isCancelledNow) return c.json({ error: "Booking not found or already cancelled" }, 404);
  return c.json({ ok: true });
});


export const publicRoutes = router;
