import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { SysApp } from "../../../types";
import { getDb, type DB } from "../../../db/client";
import { atLocal, busyBetween, conflictsIn, fmtDay, fmtTime, hasConflict, history, inHours, loadRooms, localDay, localIso, lockRoom, notify, rows, type MeetingRow } from "../../../services/meetings";
import { enqueue, erpUrl, mailCancelled, peopleByKey, renderGuestConfirm, renderGuestNotice, withFrom } from "../../../services/meetings/meeting-mail";
import { DAY, HOUR, MIN, MEETING_COLS, isIsoDate, isValidTime, msToIso, type LinkRow, LINK_COLS } from "./meetings-shared";

const router = new Hono<SysApp>();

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
    const room = rooms.find((r) => inHours(r, slotStartMs, slotStartMs + slotLengthMs) && !hasConflict(conflictsIn(busy, rooms, { id: null, start: slotStartMs, end: slotStartMs + slotLengthMs, roomId: r.id, people: [] }, now)));
    const host = link.host_keys.find((h) => !busy.some((b) => b.people.includes(h) && b.start < slotStartMs + slotLengthMs && slotStartMs < b.end));
    if (room && host) openSlots.push({ start: msToIso(slotStartMs), end: msToIso(slotStartMs + slotLengthMs), roomId: room.id, host });
  }
  return openSlots;
}

router.get("/public/links/:code", async (c) => {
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

router.get("/public/bookings/:token{[0-9a-f]{64}}", async (c) => {
  const db = getDb(c.env);
  const [meeting] = await rows<MeetingRow & { room_name: string | null; floor: string | null; location: string | null }>(
    db,
    sql`SELECT m.id, m.title, m.starts_at, m.ends_at, m.status, m.guest, r.name AS room_name, r.floor, r.location FROM meetings m LEFT JOIN meeting_rooms r ON r.id = m.room_id WHERE m.guest_token = ${c.req.param("token")}`,
  );
  if (!meeting) return c.json({ error: "Booking not found" }, 404);
  return c.json({ booking: { code: `MTG-${String(meeting.id).padStart(4, "0")}`, title: meeting.title, people: (meeting.guest as { people?: number } | null)?.people ?? null, start: meeting.starts_at.toISOString(), end: meeting.ends_at.toISOString(), cancelled: meeting.status === "cancelled", room: meeting.room_name, floor: meeting.floor, location: meeting.location } });
});

router.post("/public/bookings/:token{[0-9a-f]{64}}/cancel", async (c) => {
  const db = getDb(c.env);
  const [meeting] = await rows<MeetingRow>(db, sql`SELECT ${MEETING_COLS} FROM meetings WHERE guest_token = ${c.req.param("token")} AND status <> 'cancelled'`);
  if (!meeting) return c.json({ error: "Booking not found or already cancelled" }, 404);
  const isCancelledNow = await db.transaction(async (tx) => {
    // Two cancel clicks can both pass the SELECT above; only the one whose UPDATE lands writes history and notices.
    const cancelled = await rows<{ id: number }>(tx, sql`UPDATE meetings SET status = 'cancelled', updated_at = now() WHERE id = ${meeting.id} AND status <> 'cancelled' RETURNING id`);
    if (!cancelled.length) return false;
    await history(tx, meeting.id, "guest", "the guest cancelled it");
    await notify(tx, [meeting.organizer], `Guest ${meeting.guest?.name ?? ""} cancelled ${fmtDay(meeting.starts_at.getTime())} ${fmtTime(meeting.starts_at.getTime())}.`, meeting.id);
    return true;
  });
  if (!isCancelledNow) return c.json({ error: "Booking not found or already cancelled" }, 404);
  await mailCancelled(c.env, db, meeting.id, [meeting.organizer], `Guest ${meeting.guest?.name ?? ""}`.trim(), null, []);
  return c.json({ ok: true });
});


export const publicRoutes = router;
