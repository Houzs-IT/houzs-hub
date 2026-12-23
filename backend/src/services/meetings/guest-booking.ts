import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import type { Env } from "../../types";
import { DAY, HOUR, MEETING_LIMITS, MIN, NOT_CANCELLED, atLocal, busyBetween, conflictsIn, fmtDay, fmtTime, hasConflict, history, inHours, isValidTime, loadRooms, localDay, localIso, lockPeople, lockRoom, notify, rows, type Exec } from "./";
import { enqueue, erpUrl, peopleByKey, renderGuestConfirm, renderGuestNotice, withFrom } from "./meeting-mail";

export type LinkRow = { id: number; code: string; name: string; room_ids: number[]; length_min: number; days: number[]; from_hour: number; to_hour: number; until: string | null; host_keys: string[]; created_in: string; active: boolean; created_by: string; audience: string };

export type GuestDetails = { name: string; phone: string; email: string; company: string; department: string; people: number };

type RejectedStatus = 400 | 409 | 429;
type RoomBooking = { id: number; title: string; people: number; start: string; end: string; room: { name: string; floor: string; location: string; address: string }; code: string };
type SlotBooking = { id: number; start: string; end: string; room: { name: string; floor: string; location: string } | null; code: string };
type Rejected = { status: "rejected"; error: string; httpStatus: RejectedStatus };
type RoomBookingResult = { status: "ok"; token: string; booking: RoomBooking } | Rejected;
export type GuestBookingResult = RoomBookingResult | { status: "ok"; token: string; booking: SlotBooking };

const GUEST_DEFAULT_REMINDERS = '[{"min":60,"ch":["erp"]}]';
const GUEST_LIMIT_ERROR = "You already booked twice today. Please contact us to book more.";
const SLOT_TAKEN_ERROR = "Someone just took that time. Pick another one.";

export const bookingCode = (id: number): string => `MTG-${String(id).padStart(4, "0")}`;
const toIso = (epochMs: number): string => new Date(epochMs).toISOString();
const reject = (error: string, httpStatus: RejectedStatus): Rejected => ({ status: "rejected", error, httpStatus });

// Every room when the link lists none (rooms added later included).
export const linkHas = (link: LinkRow, roomId: number): boolean => link.room_ids.length === 0 || link.room_ids.includes(roomId);

export function readGuest(body: Record<string, unknown>): GuestDetails {
  return {
    name: String(body.name ?? "").trim().slice(0, 100),
    phone: String(body.phone ?? "").trim().slice(0, 40),
    email: String(body.email ?? "").trim().slice(0, 200),
    company: String(body.company ?? "").trim().slice(0, 120),
    department: String(body.department ?? "").trim().slice(0, 120),
    people: Math.max(1, Math.min(200, Math.trunc(Number(body.people) || 1))),
  };
}

// A slot needs a free host, a free allowed room, and a start at least 4 hours from now.
export async function guestSlots(db: Exec, link: LinkRow, dayIso: string, now: number) {
  const rooms = (await loadRooms(db)).filter((r) => linkHas(link, r.id));
  const dayStart = atLocal(dayIso, 0);
  const busy = await busyBetween(db, dayStart - DAY, dayStart + 2 * DAY, now);
  const slotLengthMs = link.length_min * MIN;
  const openSlots: { start: string; end: string; roomId: number; host: string }[] = [];
  if (!link.days.includes(localDay(dayStart + 12 * HOUR)) || (link.until && dayIso > link.until)) return openSlots;
  const step = Math.max(MEETING_LIMITS.guestSlotMinStepMs, link.length_min * MIN);
  for (let slotStartMs = atLocal(dayIso, link.from_hour); slotStartMs + slotLengthMs <= atLocal(dayIso, link.to_hour); slotStartMs += step) {
    if (slotStartMs < now + MEETING_LIMITS.guestLeadTimeMs) continue;
    const room = rooms.find((r) => inHours(r, slotStartMs, slotStartMs + slotLengthMs) && !hasConflict(conflictsIn(busy, rooms, { id: null, start: slotStartMs, end: slotStartMs + slotLengthMs, roomId: r.id, people: [] }, now)));
    const host = link.host_keys.find((h) => !busy.some((b) => b.people.includes(h) && b.start < slotStartMs + slotLengthMs && slotStartMs < b.end));
    if (room && host) openSlots.push({ start: toIso(slotStartMs), end: toIso(slotStartMs + slotLengthMs), roomId: room.id, host });
  }
  return openSlots;
}

// Serialises one guest's bookings, so two requests at once cannot both pass the daily limit.
async function hasReachedDailyLimit(tx: Exec, guest: GuestDetails): Promise<boolean> {
  const phoneDigits = guest.phone.replace(/[^0-9]/g, "");
  // The count matches on email or phone, so both are locked; email always first so two bookings cannot deadlock.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`hub-meeting-guest:${guest.email.toLowerCase()}`}))`);
  if (phoneDigits) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`hub-meeting-guest-phone:${phoneDigits}`}))`);
  const [recent] = await rows<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM meetings WHERE link_id IS NOT NULL AND ${NOT_CANCELLED} AND created_at > now() - interval '1 day'
        AND (lower(guest->>'email') = ${guest.email.toLowerCase()} OR regexp_replace(guest->>'phone', '[^0-9]', '', 'g') = ${phoneDigits})`,
  );
  return (recent?.n ?? 0) >= MEETING_LIMITS.guestBookingsPerDay;
}

const newGuestToken = (): string => crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");

export async function bookGuest(env: Env, db: DB, link: LinkRow, body: Record<string, unknown>): Promise<GuestBookingResult> {
  const guest = readGuest(body);
  if (!guest.name || !guest.phone || !/^[^@\s]+@[^@\s]+$/.test(guest.email)) return reject("Fill in your name, phone and a valid email.", 400);
  if (!isValidTime(body.start)) return reject("Pick a time.", 400);
  const start = new Date(body.start as string).getTime();
  const now = Date.now();
  if (body.roomId !== undefined || body.end !== undefined) return bookGuestRoom(env, db, { link, guest, body, start, now });
  return bookGuestSlot(db, { link, guest, start, now });
}

type RoomRequest = { end: number; roomId: number };

function checkRoomRequest(link: LinkRow, guest: GuestDetails, body: Record<string, unknown>, start: number, now: number): { error: string } | RoomRequest {
  if (!isValidTime(body.end)) return { error: "Pick an end time." };
  const end = new Date(body.end as string).getTime();
  const roomId = Math.trunc(Number(body.roomId));
  const day = localIso(start);
  const title = String(body.title ?? "").trim().slice(0, 200);
  const problems = [
    !linkHas(link, roomId) && "That room is not open through this link.",
    !title && "Give the meeting a title.",
    !guest.company && "Fill in your company.",
    start <= now && "That time has passed. Pick a later one.",
    !(end > start) && "The end must be after the start.",
    end - start > link.length_min * MIN && `A booking through this link is at most ${link.length_min >= 60 ? `${link.length_min / 60} hours` : `${link.length_min} minutes`}.`,
    (start % MEETING_LIMITS.slotGridMs !== 0 || end % MEETING_LIMITS.slotGridMs !== 0) && "Pick times on the quarter hour.",
    (!link.days.includes(localDay(start)) || (link.until && day > link.until)) && "This link is not open on that day.",
    (start < atLocal(day, link.from_hour) || end > atLocal(day, link.to_hour)) && `This link is open ${link.from_hour}:00 to ${link.to_hour}:00.`,
  ].filter(Boolean) as string[];
  return problems.length ? { error: problems[0] } : { end, roomId };
}

async function isKnownStaffCompany(db: DB, systemCode: string, company: string): Promise<boolean> {
  const [known] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM meeting_people WHERE active AND system_code = ${systemCode} AND company = ${company}`);
  return Boolean(known?.n);
}

type RoomBookingInput = { link: LinkRow; guest: GuestDetails; body: Record<string, unknown>; start: number; now: number };

async function bookGuestRoom(env: Env, db: DB, input: RoomBookingInput): Promise<RoomBookingResult> {
  const { link, guest, body, start, now } = input;
  const request = checkRoomRequest(link, guest, body, start, now);
  if ("error" in request) return reject(request.error, 400);
  if (link.audience === "staff" && !(await isKnownStaffCompany(db, link.created_in, guest.company))) return reject("This link is for our staff. Choose your company from the list.", 400);
  const title = String(body.title ?? "").trim().slice(0, 200);
  const token = newGuestToken();
  // Told: Nobody. The person who made the link owns the booking (can change or cancel it) but is not pinged.
  const isAnyoneTold = link.host_keys.length > 0;
  const hosts = isAnyoneTold ? link.host_keys : [link.created_by];
  const booked = await db.transaction(async (tx): Promise<RoomBookingResult> => {
    if (await hasReachedDailyLimit(tx, guest)) return reject(GUEST_LIMIT_ERROR, 429);
    return insertRoomBooking(tx, { link, guest, hosts, isAnyoneTold, title, token, start, end: request.end, roomId: request.roomId, now });
  });
  if (booked.status === "rejected") return booked;
  await queueGuestMails(env, db, { link, guest, hosts: isAnyoneTold ? hosts : [], token, start, end: request.end, booking: booked.booking });
  return booked;
}

type InsertRoomInput = { link: LinkRow; guest: GuestDetails; hosts: string[]; isAnyoneTold: boolean; title: string; token: string; start: number; end: number; roomId: number; now: number };

async function insertRoomBooking(tx: Exec, input: InsertRoomInput): Promise<RoomBookingResult> {
  const { link, guest, hosts, isAnyoneTold, title, token, start, end, roomId, now } = input;
  await lockRoom(tx, roomId);
  await lockPeople(tx, hosts);
  const rooms = await loadRooms(tx);
  const room = rooms.find((r) => r.id === roomId);
  if (!room || !room.active) return reject("That room is not open for booking.", 409);
  if (room.seats && guest.people > room.seats) return reject(`${room.name} seats ${room.seats}. Pick a bigger room or fewer people.`, 400);
  if (!inHours(room, start, end)) return reject(`${room.name} is open ${room.open_from}:00 to ${room.open_to}:00 on its open days. Pick a time inside those hours.`, 400);
  const busy = await busyBetween(tx, start - DAY, end + DAY, now);
  const conflict = conflictsIn(busy, rooms, { id: null, start, end, roomId, people: hosts }, now);
  if (conflict.room) return reject(`${room.name} is taken ${fmtTime(conflict.room.start)} - ${fmtTime(conflict.room.end)} (with the gap the room keeps between meetings). Pick another time or room.`, 409);
  if (conflict.rules.length) return reject(conflict.rules[0], 409);
  if (conflict.people.length) return reject("Our host is busy at that time. Pick another time.", 409);
  const [row] = await rows<{ id: number }>(
    tx,
    sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, created_in, link_id, guest, guest_token, reminders)
        VALUES (${title}, ${toIso(start)}::timestamptz, ${toIso(end)}::timestamptz, ${roomId}, ${hosts[0]}, ${"guest"}, ${link.created_in}, ${link.id},
                ${JSON.stringify(guest)}::jsonb, ${token}, ${GUEST_DEFAULT_REMINDERS}::jsonb) RETURNING id`,
  );
  for (const hostKey of hosts.slice(1)) await tx.execute(sql`INSERT INTO meeting_attendees (meeting_id, person_key) VALUES (${row.id}, ${hostKey}) ON CONFLICT DO NOTHING`);
  await history(tx, row.id, "guest", `${guest.name} (${guest.company}) booked it through the link ${link.name}`);
  if (isAnyoneTold) await notify(tx, hosts, `${guest.name} (${guest.company}${guest.department ? `, ${guest.department}` : ""}) booked ${room.name} through the link ${link.name}: ${title}, ${fmtDay(start)} ${fmtTime(start)} - ${fmtTime(end)}, ${guest.people} people.`, row.id);
  return { status: "ok", token, booking: { id: row.id, title, people: guest.people, start: toIso(start), end: toIso(end), room: { name: room.name, floor: room.floor, location: room.location, address: room.address }, code: bookingCode(row.id) } };
}

type MailInput = { link: LinkRow; guest: GuestDetails; hosts: string[]; token: string; start: number; end: number; booking: RoomBooking };

async function queueGuestMails(env: Env, db: DB, input: MailInput): Promise<void> {
  const { link, guest, hosts, token, start, end, booking } = input;
  const { id, code, title, people, room } = booking;
  const base = erpUrl(env, link.created_in)?.replace(/\/meetings$/, "") ?? null;
  if (guest.email) {
    await enqueue(db, id, "guest_confirm", [guest.email],
      withFrom(env, link.created_in, (sender) => renderGuestConfirm({ code, guestName: guest.name, title, people, start, end, room }, base ? `${base}/book/${encodeURIComponent(link.code)}?b=${token}` : null, { ...sender, name: sender.name.replace(/ Meetings$/, "") })));
  }
  const hostPeople = await peopleByKey(db, hosts);
  for (const hostPerson of hostPeople.values()) {
    if (hostPerson.email) await enqueue(db, id, "guest_notice", [hostPerson.email],
      withFrom(env, link.created_in, (sender) => renderGuestNotice({ guestName: guest.name, company: guest.company, phone: guest.phone, email: guest.email, title, people, start, end, roomName: room.name, linkName: link.name }, erpUrl(env, hostPerson.system), sender)));
  }
}

async function bookGuestSlot(db: DB, input: { link: LinkRow; guest: GuestDetails; start: number; now: number }): Promise<GuestBookingResult> {
  const { link, guest, start, now } = input;
  const token = newGuestToken();
  return db.transaction(async (tx): Promise<GuestBookingResult> => {
    if (await hasReachedDailyLimit(tx, guest)) return reject(GUEST_LIMIT_ERROR, 429);
    for (const lockedRoomId of link.room_ids.length ? link.room_ids : (await loadRooms(tx)).map((r) => r.id)) await lockRoom(tx, lockedRoomId);
    await lockPeople(tx, link.host_keys);
    const slot = (await guestSlots(tx, link, localIso(start), now)).find((s) => Date.parse(s.start) === start);
    if (!slot) return reject(SLOT_TAKEN_ERROR, 409);
    const [row] = await rows<{ id: number }>(
      tx,
      sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, created_in, link_id, guest, guest_token, reminders)
          VALUES (${`${link.name}: ${guest.name}`}, ${slot.start}::timestamptz, ${slot.end}::timestamptz, ${slot.roomId}, ${slot.host}, ${"guest"}, ${link.created_in}, ${link.id},
                  ${JSON.stringify(guest)}::jsonb, ${token}, ${GUEST_DEFAULT_REMINDERS}::jsonb) RETURNING id`,
    );
    await history(tx, row.id, "guest", `${guest.name} booked it through the link ${link.name}`);
    const room = (await loadRooms(tx)).find((r) => r.id === slot.roomId);
    await notify(tx, [slot.host], `A guest booked ${room?.name ?? "a room"} through the link ${link.name}: ${guest.name}${guest.company ? ` (${guest.company})` : ""}, ${fmtDay(start)} ${fmtTime(start)}. You host.`, row.id);
    return { status: "ok", token, booking: { id: row.id, start: slot.start, end: slot.end, room: room ? { name: room.name, floor: room.floor, location: room.location } : null, code: bookingCode(row.id) } };
  });
}
