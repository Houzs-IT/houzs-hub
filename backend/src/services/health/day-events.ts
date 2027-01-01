// What a day's counts do not show: pages that stopped opening between two checks, a database restart, a day with a known reason.
import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time";
import { plusDays } from "../mcp/proactive";
import { readBrowserStops, sayStop } from "./browser-stops";
import type { DayEvent, DayRow } from "./digest-words";
import { findKnownDay } from "./known-days";
import { programOf } from "./programs";
import { readDays } from "./rollup";

// A restart is known only from the words of a system's own report, which are kept 7 days. It stays in the report for a
// day after, so the moment in the words counts, not the day of the report.
async function readRestarts(db: DB, from: string, to: string): Promise<{ systemCode: string; moment: string }[]> {
  const receivedFrom = new Date(Date.parse(`${from}T00:00:00Z`) - MALAYSIA_UTC_OFFSET_MS).toISOString();
  const receivedTo = new Date(Date.parse(`${plusDays(to, 2)}T00:00:00Z`) - MALAYSIA_UTC_OFFSET_MS).toISOString();
  const found = await db.execute(sql`
    SELECT DISTINCT system_code AS "systemCode", substring(report_check->>'summary' FROM 'Database restarted[^(]*[(]([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2})') AS moment
    FROM health_reports
      CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(report->'checks') = 'array' THEN report->'checks' ELSE '[]'::jsonb END) AS report_check
    WHERE received_at >= ${receivedFrom} AND received_at < ${receivedTo} AND report_check->>'summary' LIKE '%Database restarted%'
  `);
  return (found as unknown as { systemCode: string; moment: string | null }[]).flatMap(({ systemCode, moment }) => (moment ? [{ systemCode, moment }] : []));
}

const readOrNone = <Found>(name: string, reading: Promise<Found[]>): Promise<Found[]> =>
  reading.catch((error) => {
    console.error(`[health-days] ${name}`, error);
    return [];
  });

export async function readDaysWithEvents(db: DB, from: string, to: string): Promise<DayRow[]> {
  const [rows, stops, restarts] = await Promise.all([readDays(db, from, to), readOrNone("stops", readBrowserStops(db, from, to)), readOrNone("restarts", readRestarts(db, from, to))]);
  return rows.map((row) => {
    const known = findKnownDay(row.systemCode, row.day);
    const events: DayEvent[] = [
      ...(known ? [{ kind: known.kind, words: known.words }] : []),
      ...stops.filter((stop) => row.systemCode && stop.day === row.day && stop.program === programOf(row.systemCode)).map((stop) => ({ kind: "stopped" as const, words: sayStop(stop) })),
      ...restarts.filter((restart) => restart.systemCode === row.systemCode && restart.moment.startsWith(row.day)).map((restart) => ({ kind: "restart" as const, words: `database restarted at ${restart.moment.slice(11)}` })),
    ];
    return events.length ? { ...row, events } : row;
  });
}
