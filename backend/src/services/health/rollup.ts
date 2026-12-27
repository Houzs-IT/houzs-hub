import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time";
import { mytNow, plusDays } from "../mcp/proactive";
import { STUCK_FAILURES } from "./database-state";
import type { DayRow } from "./digest-words";

const KEPT_DAYS = 400;
// One failed check stands for the 5 minutes until the next one.
const MINUTES_PER_CHECK = 5;

// health_checks and health_reports keep 7 days only, and only yesterday is summed here:
// a day on which this did not run stays missing.
export async function rollUpDay(db: DB, day: string) {
  const startMs = Date.parse(`${day}T00:00:00Z`) - MALAYSIA_UTC_OFFSET_MS;
  const start = new Date(startMs).toISOString();
  const end = new Date(startMs + 86_400_000).toISOString();
  // Speed counts answered checks only, as on the System health page. A check in a system's report counts once a day,
  // however many reports repeat it, and as critical if it was critical at any time.
  await db.execute(sql`
    WITH checked AS (
      SELECT target_id, count(*)::int AS checks, (count(*) FILTER (WHERE ok = 1))::int AS ok_count,
        round(avg(ms) FILTER (WHERE ok = 1))::int AS avg_ms, max(ms) FILTER (WHERE ok = 1) AS max_ms,
        (count(*) FILTER (WHERE db_failed >= ${sql.raw(String(STUCK_FAILURES))}))::int AS db_stuck
      FROM health_checks WHERE checked_at >= ${start} AND checked_at < ${end}
      GROUP BY target_id
    ), reported AS (
      SELECT system_code, coalesce(nullif(report_check->>'key', ''), report_check->>'label') AS check_name,
        bool_or(report_check->>'status' = 'critical') AS was_critical
      FROM health_reports
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(report->'checks') = 'array' THEN report->'checks' ELSE '[]'::jsonb END) AS report_check
      WHERE received_at >= ${start} AND received_at < ${end} AND report_check->>'status' IN ('critical', 'warning')
      GROUP BY system_code, check_name
    ), counted AS (
      SELECT system_code, (count(*) FILTER (WHERE was_critical))::int AS criticals, (count(*) FILTER (WHERE NOT was_critical))::int AS warnings
      FROM reported GROUP BY system_code
    )
    INSERT INTO health_days (day, target_id, checks, ok_count, avg_ms, max_ms, down_minutes, criticals, warnings, db_stuck_minutes)
    SELECT ${day}, checked.target_id, checked.checks, checked.ok_count, checked.avg_ms, checked.max_ms,
      (checked.checks - checked.ok_count) * ${sql.raw(String(MINUTES_PER_CHECK))}, coalesce(counted.criticals, 0), coalesce(counted.warnings, 0),
      checked.db_stuck * ${sql.raw(String(MINUTES_PER_CHECK))}
    FROM checked
      JOIN health_targets ON health_targets.id = checked.target_id
      LEFT JOIN counted ON counted.system_code = health_targets.system_code
    ON CONFLICT (day, target_id) DO UPDATE SET checks = EXCLUDED.checks, ok_count = EXCLUDED.ok_count, avg_ms = EXCLUDED.avg_ms,
      max_ms = EXCLUDED.max_ms, down_minutes = EXCLUDED.down_minutes, criticals = EXCLUDED.criticals, warnings = EXCLUDED.warnings,
      db_stuck_minutes = EXCLUDED.db_stuck_minutes
  `);
  await db.execute(sql`DELETE FROM health_days WHERE day < ${plusDays(day, 1 - KEPT_DAYS)}`);
}

export const rollUpYesterday = (db: DB, nowMs: number) => rollUpDay(db, plusDays(mytNow(nowMs).day, -1));

export async function readDays(db: DB, from: string, to: string): Promise<DayRow[]> {
  const { healthDays, healthTargets, systems } = schema;
  return db
    .select({
      day: healthDays.day,
      targetId: healthDays.targetId,
      name: healthTargets.name,
      systemCode: healthTargets.systemCode,
      systemName: systems.name,
      checks: healthDays.checks,
      okCount: healthDays.okCount,
      avgMs: healthDays.avgMs,
      maxMs: healthDays.maxMs,
      downMinutes: healthDays.downMinutes,
      criticals: healthDays.criticals,
      warnings: healthDays.warnings,
      dbStuckMinutes: healthDays.dbStuckMinutes,
    })
    .from(healthDays)
    .innerJoin(healthTargets, eq(healthTargets.id, healthDays.targetId))
    .leftJoin(systems, eq(systems.code, healthTargets.systemCode))
    .where(and(gte(healthDays.day, from), lte(healthDays.day, to)))
    .orderBy(asc(healthDays.day), asc(healthTargets.sort), asc(healthTargets.id));
}
