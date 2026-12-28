import { and, count, desc, eq, gt, inArray, isNull, lte, max, ne, not, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { schema, type DB } from "../../db/client";
import { need } from "../../middleware/dev-auth";
import { findUsersWith } from "../../services/users-with-perm";
import type { DevApp, DevVars } from "../../types";

const notifications = new Hono<DevApp>();
notifications.use("*", need("it"));

const events = schema.ticketEvents;
const tickets = schema.tickets;
const reads = schema.notificationReads;
const PAGE_SIZE = 20;

const FILTERS: Record<string, SQL> = {
  tickets: eq(events.kind, "created"),
  comments: eq(events.kind, "comment"),
  closed: and(eq(events.kind, "status"), inArray(events.toValue, ["resolved", "closed"]))!,
};

// A reporter's reply moves a waiting ticket on by itself: the reply is the notice, not the move.
const isMoveByReply = sql`(${events.kind} = 'status' AND ${events.authorKind} = 'system' AND ${events.fromValue} = 'waiting_reporter')`;
const EVERY_KIND = or(eq(events.kind, "created"), eq(events.kind, "comment"), and(eq(events.kind, "status"), not(isMoveByReply)))!;

function isHeldBy(userIds: number[]) {
  return userIds.length ? sql`EXISTS (SELECT 1 FROM ${tickets} WHERE ${tickets.id} = ${events.ticketId} AND ${inArray(tickets.assigneeId, userIds)})` : sql`false`;
}

// What happens on a ticket is its assignee's. A new ticket, or one nobody has, is the desk's: everyone with Get notifications.
// An assignee who can no longer open tickets counts as nobody, so the desk does not lose theirs.
async function isForUser(db: DB, user: DevVars["user"]) {
  const isOwn = and(ne(events.kind, "created"), isHeldBy([user.id]));
  if (!user.perms.includes("notifications")) return isOwn;
  return or(isOwn, not(isHeldBy(await findUsersWith(db, "it"))));
}

function readOneByOne(userId: number) {
  return sql<boolean>`EXISTS (SELECT 1 FROM ${reads} WHERE ${reads.userId} = ${userId} AND ${reads.eventId} = ${events.id})`;
}

async function notificationWhere(db: DB, user: DevVars["user"], filter?: string, unreadAfter?: number) {
  return and(
    FILTERS[filter ?? ""] ?? EVERY_KIND,
    await isForUser(db, user),
    or(isNull(events.userId), ne(events.userId, user.id)),
    unreadAfter !== undefined ? and(gt(events.id, unreadAfter), not(readOneByOne(user.id))) : undefined,
  );
}

async function newestEventId(db: DB) {
  const [newest] = await db.select({ id: max(events.id) }).from(events);
  return newest?.id ?? 0;
}

// A first visit starts from the newest event, so nobody inherits the whole history as unread.
async function getSeenId(db: DB, user: DevVars["user"]) {
  if (user.notificationsSeenId !== null) return user.notificationsSeenId;
  const seenId = await newestEventId(db);
  await db.update(schema.users).set({ notificationsSeenId: seenId }).where(eq(schema.users.id, user.id));
  return seenId;
}

// Counts stop at `cap`: events grow fastest of any table, and the UI only shows "99+" / "1000+".
async function cappedCount(db: DB, where: SQL | undefined, cap: number) {
  const capped = db.select({ one: sql`1` }).from(events).where(where).limit(cap).as("capped");
  const [row] = await db.select({ rowCount: count() }).from(capped);
  return row?.rowCount ?? 0;
}

export const UNREAD_CAP = 100;
const TOTAL_CAP = 1001;

export async function countUnread(db: DB, user: DevVars["user"]) {
  const seenId = await getSeenId(db, user);
  return cappedCount(db, await notificationWhere(db, user, undefined, seenId), UNREAD_CAP);
}

// The newest `limit` ticket notifications of this person after `offset`, with how many there are in all (counted up to TOTAL_CAP).
export async function listTicketNotifications(db: DB, me: DevVars["user"], filter: string | undefined, isUnreadOnly: boolean, limit: number, offset = 0) {
  const seenId = await getSeenId(db, me);
  const where = await notificationWhere(db, me, filter, isUnreadOnly ? seenId : undefined);

  const [rows, total] = await Promise.all([
    db
      .select({
        id: events.id,
        kind: events.kind,
        visibility: events.visibility,
        author_name: events.authorName,
        body: sql<string | null>`left(${events.body}, 160)`,
        to_value: events.toValue,
        created_at: events.createdAt,
        ticket_code: tickets.code,
        ticket_title: tickets.title,
        is_read: sql<boolean>`${events.id} <= ${seenId} OR ${readOneByOne(me.id)}`,
      })
      .from(events)
      .innerJoin(tickets, eq(tickets.id, events.ticketId))
      .where(where)
      .orderBy(desc(events.id))
      .limit(limit)
      .offset(offset),
    cappedCount(db, where, TOTAL_CAP),
  ]);
  return { rows, total, isCapped: total >= TOTAL_CAP };
}

const MAX_PAGE = 500;

// Whole numbers within limits, so nobody can ask the database for a page it cannot serve.
export function readPaging(query: Record<string, string>) {
  return { page: Math.min(MAX_PAGE, Math.max(1, Math.trunc(Number(query.page)) || 1)), pageSize: Math.min(50, Math.max(1, Math.trunc(Number(query.page_size)) || PAGE_SIZE)) };
}

notifications.get("/", async (c) => {
  const query = c.req.query();
  const { page, pageSize } = readPaging(query);
  const { rows, total, isCapped } = await listTicketNotifications(c.get("db"), c.get("user"), query.filter, query.unread === "1", pageSize, (page - 1) * pageSize);

  // ponytail: OFFSET paging and a capped total; switch to "older than id" paging if people dig past ~50 pages.
  return c.json({ notifications: rows, total, total_capped: isCapped, page, page_size: pageSize });
});

notifications.post("/read", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };

  if (body.id !== undefined) {
    const eventId = Number(body.id);
    if (!Number.isInteger(eventId) || eventId <= 0) return c.json({ error: "Invalid notification id" }, 400);
    await db.execute(
      sql`INSERT INTO ${reads} (user_id, event_id) SELECT ${me.id}, ${events.id} FROM ${events} WHERE ${events.id} = ${eventId} ON CONFLICT DO NOTHING`,
    );
    return c.json({ ok: true });
  }

  const seenId = await newestEventId(db);
  await db
    .update(schema.users)
    .set({ notificationsSeenId: sql`GREATEST(COALESCE(${schema.users.notificationsSeenId}, 0), ${seenId})` })
    .where(eq(schema.users.id, me.id));
  await db.delete(reads).where(and(eq(reads.userId, me.id), lte(reads.eventId, seenId)));
  return c.json({ ok: true });
});

export default notifications;
