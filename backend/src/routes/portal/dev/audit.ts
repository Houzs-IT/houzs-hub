import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { AUDIT_PAGE_SIZE, auditEntryOut, auditTarget, hideMeetingAddress, hideMeetingContent, mayReadAudit, type AuditLogRow } from "../../../services/audit/audit-read.ts";
import { inMeeting, maySeeMeeting, personKey, rows } from "../../../services/meetings";
import type { DB } from "../../../db/client";
import type { DevApp } from "../../../types";
import { IT_SYSTEM } from "../meetings";

const auditRoute = new Hono<DevApp>();

const PAGE_SIZE_MAX = 100;
const isoOrNull = (value: string | undefined) => {
  const ms = Date.parse(value ?? "");
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

type MeetingAccess = "inside" | "slot" | "none";

// The same rules as the meeting's own page: an online meeting is only there for the people in it.
async function readMeetingAccess(db: DB, id: string, userId: number): Promise<MeetingAccess> {
  if (!/^\d{1,9}$/.test(id)) return "none";
  const [meeting] = await rows<{ organizer: string; booked_by: string; room_id: number | null; people: string[] }>(
    db,
    sql`SELECT organizer, booked_by, room_id, ARRAY(SELECT person_key FROM meeting_attendees WHERE meeting_id = meetings.id) AS people FROM meetings WHERE id = ${Number(id)}`,
  );
  const actor = personKey(IT_SYSTEM, String(userId));
  if (!meeting || !maySeeMeeting(meeting, actor)) return "none";
  return inMeeting(meeting, actor) ? "inside" : "slot";
}

// Read-only: the trail has no write, edit or delete route.
auditRoute.get("/audit", async (c) => {
  const query = c.req.query();
  const target = auditTarget(query.entity, query.id ?? query.number);
  if (!target) return c.json({ error: "Give a record: a ticket code (HC-0042), or entity and id (user 12, card 3, meeting 40)" }, 400);
  if (!mayReadAudit(c.get("user").perms, target.entity)) return c.json({ error: "You do not have permission for this" }, 403);
  const noHistory = `No history recorded for ${target.entity} ${target.id}`;
  const meetingAccess = target.entity === "meeting" ? await readMeetingAccess(c.get("db"), target.id, c.get("user").id) : "inside";
  if (meetingAccess === "none") return c.json({ error: noHistory }, 404);
  const from = isoOrNull(query.from);
  const to = isoOrNull(query.to);
  const page = Math.max(1, Number(query.page) || 1);
  const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number(query.page_size) || AUDIT_PAGE_SIZE));
  const where = sql`entity = ${target.entity} AND entity_id = ${target.id}
    ${from ? sql`AND at >= ${from}::timestamptz` : sql``} ${to ? sql`AND at < ${to}::timestamptz` : sql``}`;
  const db = c.get("db");
  const [entryRows, totalRows] = await Promise.all([
    db.execute(sql`SELECT id, to_json(at) #>> '{}' AS at, action, actor_kind, actor_user_id, actor_name, actor_system, actor_on_behalf_of::text AS actor_on_behalf_of,
        via, before::text AS before, after::text AS after, note, ip
      FROM audit_log WHERE ${where} ORDER BY at DESC, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
    db.execute(sql`SELECT count(*)::int AS total FROM audit_log WHERE ${where}`),
  ]);
  const total = Number((totalRows as unknown as { total: number }[])[0]?.total ?? 0);
  if (total === 0 && !from && !to) return c.json({ error: noHistory }, 404);
  return c.json({
    entity: target.entity,
    id: target.id,
    total,
    page,
    page_size: pageSize,
    entries: (entryRows as unknown as AuditLogRow[]).map(auditEntryOut).map((entry) => (target.entity === "meeting" ? hideMeetingAddress(entry) : entry)).map((entry) => (meetingAccess === "slot" ? hideMeetingContent(entry) : entry)),
  });
});

export default auditRoute;
