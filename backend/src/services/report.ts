import { sql } from "drizzle-orm";
import type { DB } from "../db/client";
import { MALAYSIA_UTC_OFFSET_MS as MY_OFFSET } from "./malaysia-time.ts";

// Durations skip tickets imported from the old Sheet (legacy_code set): most carry resolved_at = created_at, reading as "fixed instantly".

export type ReportRange = "this" | "last" | 6 | 12;

const MY = "Asia/Kuala_Lumpur";

const CREATED = sql`t.created_at::timestamptz`;
// Done = Done or Closed. Rejected counts as ended (it leaves the backlog) but not as done.
const DONE_AT = sql`(CASE WHEN t.status IN ('resolved', 'closed') THEN COALESCE(t.resolved_at, t.closed_at)::timestamptz END)`;
const ENDED_AT = sql`(CASE WHEN t.status IN ('resolved', 'closed', 'rejected') THEN COALESCE(t.resolved_at, t.closed_at, t.updated_at)::timestamptz END)`;
const ACTIVE = sql`t.status IN ('open', 'in_progress', 'on_hold', 'testing', 'waiting_reporter')`;
// Hours in Waiting Reporter (still waiting = until now); the SLA clock stops while IT waits on the reporter.
export const WAITING_H = sql`COALESCE((SELECT sum(EXTRACT(EPOCH FROM COALESCE(s.next_at, now()) - s.at)) / 3600 FROM (
    SELECT e.to_value, e.created_at::timestamptz AS at,
      LEAD(e.created_at::timestamptz) OVER (ORDER BY e.created_at, e.id) AS next_at
    FROM ticket_events e WHERE e.ticket_id = t.id AND e.kind = 'status') s
  WHERE s.to_value = 'waiting_reporter'), 0)`;
// From submitted to done; IT hours leave out time waiting on the reporter (what the SLA counts). Null for imported tickets.
const HOURS = sql`CASE WHEN t.legacy_code IS NULL THEN round((EXTRACT(EPOCH FROM ${DONE_AT} - ${CREATED}) / 3600)::numeric, 2)::float8 END`;
const IT_HOURS = sql`CASE WHEN t.legacy_code IS NULL THEN round((EXTRACT(EPOCH FROM ${DONE_AT} - ${CREATED}) / 3600 - ${WAITING_H})::numeric, 2)::float8 END`;
const HOLDER_AT = (at: ReturnType<typeof sql>) => sql`COALESCE((SELECT e.to_value FROM ticket_events e
    WHERE e.ticket_id = t.id AND e.kind = 'assign' AND e.created_at::timestamptz <= ${at}
    ORDER BY e.created_at DESC, e.id DESC LIMIT 1), u.name)`;
const FIRST_HOLDER = sql`COALESCE((SELECT e.to_value FROM ticket_events e
    WHERE e.ticket_id = t.id AND e.kind = 'assign' AND e.to_value IS NOT NULL
    ORDER BY e.created_at, e.id LIMIT 1), u.name)`;

// "this" / "last" = one Malaysia month by day; 6 / 12 = that many months by month,
// the current one included. The window runs to now, or to the month's end for "last".
export function reportWindow(range: ReportRange, nowMs = Date.now()) {
  const malaysiaNow = new Date(nowMs + MY_OFFSET);
  const year = malaysiaNow.getUTCFullYear();
  const month = range === "last" ? malaysiaNow.getUTCMonth() - 1 : malaysiaNow.getUTCMonth();
  const daily = range === "this" || range === "last";
  const keys = daily
    ? Array.from({ length: new Date(Date.UTC(year, month + 1, 0)).getUTCDate() }, (_, i) => new Date(Date.UTC(year, month, i + 1)).toISOString().slice(0, 10))
    : Array.from({ length: range }, (_, i) => new Date(Date.UTC(year, month - (range - 1 - i), 1)).toISOString().slice(0, 7));
  const startOf = (key: string) => Date.parse(`${daily ? key : `${key}-01`}T00:00:00+08:00`);
  const starts = keys.map(startOf);
  const monthEnd = Date.UTC(year, month + 1, 1) - MY_OFFSET;
  const start = starts[0];
  const end = Math.min(nowMs, monthEnd);
  const prevStart = start - (end - start);
  const keyEnds = starts.map((_, i) => (i + 1 < starts.length ? starts[i + 1] : monthEnd));
  return {
    daily,
    keys,
    today: malaysiaNow.toISOString().slice(0, daily ? 10 : 7),
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    prevStart: new Date(prevStart).toISOString(),
    // Backlog is read at the end of each key; the key holding now is read at now, later keys not at all.
    backlogAt: keyEnds.map((keyEnd, i) => (keyEnd <= nowMs ? new Date(keyEnd).toISOString() : starts[i] <= nowMs ? new Date(nowMs).toISOString() : null)),
  };
}

type Row = Record<string, unknown>;

// Tickets raised and done between two instants (end exclusive), by the same rules as the report but for any days.
export async function buildTicketFlow(db: DB, start: string, end: string) {
  const isBetween = (ts: ReturnType<typeof sql>) => sql`(${ts} >= ${start}::timestamptz AND ${ts} < ${end}::timestamptz)`;
  const [opened, done] = await Promise.all([
    rows<Row>(db, sql`SELECT t.system_code AS sys, count(*)::int AS n FROM tickets t WHERE ${isBetween(CREATED)} GROUP BY 1`),
    rows<Row>(db, sql`SELECT t.system_code AS sys, ${HOLDER_AT(DONE_AT)} AS assignee, ${HOURS} AS hours, ${IT_HOURS} AS it_hours
      FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id WHERE ${isBetween(DONE_AT)}`),
  ]);
  return { start, end, opened, done };
}

const rows = async <T>(db: DB, query: ReturnType<typeof sql>) => (await db.execute(query)) as unknown as T[];

export async function buildReport(db: DB, range: ReportRange) {
  const window = reportWindow(range);
  const dateFormat = window.daily ? "YYYY-MM-DD" : "YYYY-MM";
  const key = (ts: ReturnType<typeof sql>) => sql`to_char(${ts} AT TIME ZONE ${MY}, ${dateFormat})`;
  const inWindow = (ts: ReturnType<typeof sql>) => sql`(${ts} >= ${window.start}::timestamptz AND ${ts} < ${window.end}::timestamptz)`;
  const inBoth = (ts: ReturnType<typeof sql>) => sql`(${ts} >= ${window.prevStart}::timestamptz AND ${ts} < ${window.end}::timestamptz)`;
  const period = (ts: ReturnType<typeof sql>) => sql`CASE WHEN ${ts} >= ${window.start}::timestamptz THEN 'now' ELSE 'prev' END`;
  const backlogPoints = window.keys.map((k, i) => ({ k, at: window.backlogAt[i] })).filter((point): point is { k: string; at: string } => !!point.at);

  const [active, openTickets, done, response, opened, flowOpened, flowDone, backlog, reopened, reporters, followUps, modules] = await Promise.all([
    rows<Row>(
      db,
      sql`SELECT t.system_code AS sys, t.type, t.status, t.priority, (t.assignee_id IS NULL) AS unassigned,
        CASE WHEN now() - ${CREATED} < interval '7 days' THEN 'd0'
             WHEN now() - ${CREATED} < interval '14 days' THEN 'd7'
             WHEN now() - ${CREATED} < interval '30 days' THEN 'd14'
             ELSE 'd30' END AS age,
        count(*)::int AS n, min(t.created_at) AS oldest
      FROM tickets t WHERE ${ACTIVE} GROUP BY 1, 2, 3, 4, 5, 6`,
    ),
    // Every open ticket, for the oldest list and each person's queue. stage_since is the
    // last status change, or submission when it never moved.
    rows<Row>(
      db,
      sql`SELECT t.code, t.title, t.system_code AS sys, t.type, t.status, t.priority, t.created_at, t.module, (t.legacy_code IS NOT NULL) AS legacy,
        t.assignee_id, u.name AS assignee, round(${WAITING_H}::numeric, 2)::float8 AS waiting_hours,
        COALESCE((SELECT max(e.created_at) FROM ticket_events e WHERE e.ticket_id = t.id AND e.kind = 'status'), t.created_at) AS stage_since
      FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id WHERE ${ACTIVE}`,
    ),
    rows<Row>(
      db,
      sql`SELECT t.code, t.title, ${key(DONE_AT)} AS k, t.system_code AS sys, t.type, t.priority, t.module, ${period(DONE_AT)} AS period, ${HOLDER_AT(DONE_AT)} AS assignee,
        ${HOURS} AS hours, ${IT_HOURS} AS it_hours
      FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id WHERE ${inBoth(DONE_AT)}`,
    ),
    rows<Row>(
      db,
      sql`SELECT t.system_code AS sys, t.type, t.priority, ${period(CREATED)} AS period, ${FIRST_HOLDER} AS assignee,
        round((EXTRACT(EPOCH FROM t.picked_up_at::timestamptz - ${CREATED}) / 3600)::numeric, 2)::float8 AS hours
      FROM tickets t LEFT JOIN users u ON u.id = t.assignee_id WHERE ${inBoth(CREATED)} AND t.legacy_code IS NULL`,
    ),
    rows<Row>(
      db,
      sql`SELECT t.system_code AS sys, t.type, ${period(CREATED)} AS period, count(*)::int AS n
      FROM tickets t WHERE ${inBoth(CREATED)} GROUP BY 1, 2, 3`,
    ),
    rows<Row>(
      db,
      sql`SELECT ${key(CREATED)} AS k, t.system_code AS sys, t.type, count(*)::int AS n
      FROM tickets t WHERE ${inWindow(CREATED)} GROUP BY 1, 2, 3`,
    ),
    rows<Row>(
      db,
      sql`SELECT ${key(DONE_AT)} AS k, t.system_code AS sys, t.type, count(*)::int AS n
      FROM tickets t WHERE ${inWindow(DONE_AT)} GROUP BY 1, 2, 3`,
    ),
    backlogPoints.length
      ? rows<Row>(
          db,
          sql`SELECT p.k, t.system_code AS sys, t.type, count(t.id)::int AS n
          FROM unnest(ARRAY[${sql.join(
            backlogPoints.map((point) => sql`${point.k}::text`),
            sql`, `,
          )}], ARRAY[${sql.join(
            backlogPoints.map((point) => sql`${point.at}::timestamptz`),
            sql`, `,
          )}]) AS p(k, at)
          JOIN tickets t ON ${CREATED} < p.at AND (${ENDED_AT} IS NULL OR ${ENDED_AT} >= p.at)
          GROUP BY 1, 2, 3`,
        )
      : Promise.resolve([] as Row[]),
    rows<Row>(
      db,
      sql`SELECT t.system_code AS sys, t.type, ${period(sql`e.created_at::timestamptz`)} AS period, ${HOLDER_AT(sql`e.created_at::timestamptz`)} AS assignee, count(*)::int AS n
      FROM ticket_events e JOIN tickets t ON t.id = e.ticket_id LEFT JOIN users u ON u.id = t.assignee_id
      WHERE e.kind = 'status' AND e.from_value IN ('resolved', 'closed') AND e.to_value NOT IN ('resolved', 'closed', 'rejected')
        AND ${inBoth(sql`e.created_at::timestamptz`)}
      GROUP BY 1, 2, 3, 4`,
    ),
    rows<Row>(
      db,
      sql`SELECT t.reporter_name AS name, t.system_code AS sys, max(t.reporter_department) AS department,
        count(*) FILTER (WHERE ${inWindow(CREATED)})::int AS opened,
        count(*) FILTER (WHERE ${inWindow(CREATED)} AND t.type = 'bug')::int AS bugs,
        count(*) FILTER (WHERE ${ACTIVE})::int AS open_now
      FROM tickets t WHERE ${inWindow(CREATED)} OR ${ACTIVE}
      GROUP BY 1, 2`,
    ),
    rows<Row>(
      db,
      sql`SELECT t.reporter_name AS name, t.system_code AS sys, count(*)::int AS n
      FROM ticket_events e JOIN tickets t ON t.id = e.ticket_id
      WHERE e.kind = 'comment' AND e.author_kind = 'reporter' AND ${inWindow(sql`e.created_at::timestamptz`)}
      GROUP BY 1, 2`,
    ),
    rows<Row>(
      db,
      sql`SELECT t.system_code AS sys, t.module,
        count(*) FILTER (WHERE ${inWindow(CREATED)})::int AS opened,
        count(*) FILTER (WHERE ${inWindow(CREATED)} AND t.type = 'bug')::int AS bugs,
        count(*) FILTER (WHERE ${ACTIVE})::int AS open_now
      FROM tickets t WHERE ${inWindow(CREATED)} OR ${ACTIVE}
      GROUP BY 1, 2`,
    ),
  ]);

  return {
    range,
    daily: window.daily,
    keys: window.keys,
    today: window.today,
    start: window.start,
    prev_start: window.prevStart,
    end: window.end,
    active,
    open_tickets: openTickets,
    done,
    response,
    opened,
    flow_opened: flowOpened,
    flow_done: flowDone,
    backlog,
    reopened,
    reporters,
    follow_ups: followUps,
    modules,
  };
}
