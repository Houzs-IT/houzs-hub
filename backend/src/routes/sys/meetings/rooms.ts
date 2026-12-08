import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { SysApp } from "../../../types";
import { getDb, type DB } from "../../../db/client";
import { localIso, rows, toPgIntArray, toPgTextArray } from "../../../services/meetings";
import { canManage, isIsoDate, loadActorKey, readRoom, type LinkRow, LINK_COLS } from "./meetings-shared";

const router = new Hono<SysApp>();

async function saveClosures(tx: Pick<DB, "execute">, roomId: number, closures: { from: string; to: string; reason: string }[]) {
  await tx.execute(sql`DELETE FROM meeting_room_closures WHERE room_id = ${roomId}`);
  for (const x of closures) await tx.execute(sql`INSERT INTO meeting_room_closures (room_id, from_date, to_date, reason) VALUES (${roomId}, ${x.from}::date, ${x.to}::date, ${x.reason})`);
}

router.post("/rooms", async (c) => {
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

router.patch("/rooms/:id{[0-9]+}", async (c) => {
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

router.get("/log", async (c) => {
  if (!canManage(c)) return c.json({ error: "You need Manage meeting rooms to see the change log." }, 403);
  const db = getDb(c.env);
  await loadActorKey(c, db);
  const logRows = await rows<{ at: Date; who: string; text: string }>(db, sql`SELECT at, who, text FROM meeting_admin_log ORDER BY at DESC LIMIT 300`);
  return c.json({ log: logRows.map((x) => ({ at: x.at.toISOString(), who: x.who, text: x.text })) });
});

const publicLink = (link: LinkRow) => ({ id: link.id, code: link.code, name: link.name, rooms: link.room_ids, length: link.length_min, days: link.days, from: link.from_hour, to: link.to_hour, until: link.until, hosts: link.host_keys, createdIn: link.created_in, active: link.active, createdBy: link.created_by, audience: link.audience });

const LINKS_PAGE_SIZE = 50;

router.get("/links", async (c) => {
  const db = getDb(c.env);
  await loadActorKey(c, db);
  const cursorValue = Number(c.req.query("cursor"));
  const cursor = Number.isSafeInteger(cursorValue) && cursorValue > 0 ? cursorValue : null;
  const pageRows = await rows<LinkRow & { booked: number }>(
    db,
    sql`SELECT ${LINK_COLS}, (SELECT count(*)::int FROM meetings WHERE meetings.link_id = meeting_links.id AND meetings.status <> 'cancelled') AS booked
        FROM meeting_links ${cursor === null ? sql`` : sql`WHERE id < ${cursor}`} ORDER BY id DESC LIMIT ${LINKS_PAGE_SIZE + 1}`,
  );
  const hasNextPage = pageRows.length > LINKS_PAGE_SIZE;
  const pageLinks = pageRows.slice(0, LINKS_PAGE_SIZE);
  return c.json({ links: pageLinks.map((link) => ({ ...publicLink(link), booked: link.booked })), nextCursor: hasNextPage ? pageLinks[pageLinks.length - 1].id : null });
});

router.post("/links", async (c) => {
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

router.patch("/links/:id{[0-9]+}", async (c) => {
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

export const roomRoutes = router;
