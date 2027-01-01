import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time";
import { mytNow, plusDays } from "../mcp/proactive";
import { SLOW_MS, type DayRow } from "./digest-words";
import { findKnownDay } from "./known-days";
import { readDays } from "./rollup";

// What is not an emergency but keeps coming back: IT's standing work list, beside the alerts. One that was not seen for a
// day is kept apart as quiet for up to 7 days, since what comes back every few days is not fixed.
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 7;
const SLOW_DAYS = 3;
const DOWN_DAYS = 2;
const RECURRING_DAYS = 4;

export type OptimizeEntry = { kind: "down" | "recurring" | "slow"; system: string; line: string; evidence: string; quietSince: string | null };
// One check of one system on one Malaysia day it was at warning or critical, as last reported that day.
export type ReportDay = { systemCode: string; systemName: string | null; checkName: string; day: string; label: string; summary: string; lastAt: string };

const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const sayDay = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

// The days it was seen in the 7 that end with the last one (or today), or null when that is too few or too long ago.
function findRun(days: Iterable<string>, neededDays: number, today: string, isActive: (lastDay: string) => boolean) {
  const sorted = [...new Set(days)].sort();
  const lastDay = sorted.at(-1);
  if (!lastDay || lastDay < plusDays(today, -WINDOW_DAYS)) return null;
  const quietSince = isActive(lastDay) ? null : lastDay;
  const seen = sorted.filter((day) => day > plusDays(lastDay, -WINDOW_DAYS));
  if (seen.length < neededDays) return null;
  return { seen, quietSince, when: quietSince ? `${seen.length} of the 7 days up to ${sayDay(quietSince)}` : `${seen.length} of the last ${WINDOW_DAYS} days` };
}

export function computeNeedsOptimizing(rows: DayRow[], reportDays: ReportDay[], nowMs: number): OptimizeEntry[] {
  const today = mytNow(nowMs).day;
  const yesterday = plusDays(today, -1);
  // A system with several checked addresses counts its worst one each day, as the morning summary does.
  const systems = new Map<string, { name: string; slow: Map<string, number>; down: Map<string, number> }>();
  for (const row of rows) {
    if (findKnownDay(row.systemCode, row.day)) continue;
    const key = row.systemCode ?? `target:${row.targetId}`;
    const system = systems.get(key) ?? { name: row.systemName ?? row.name, slow: new Map<string, number>(), down: new Map<string, number>() };
    if (row.avgMs !== null && row.avgMs > SLOW_MS) system.slow.set(row.day, Math.max(system.slow.get(row.day) ?? 0, row.avgMs));
    if (row.downMinutes > 0) system.down.set(row.day, Math.max(system.down.get(row.day) ?? 0, row.downMinutes));
    systems.set(key, system);
  }
  const problems = new Map<string, ReportDay[]>();
  for (const reportDay of reportDays) {
    const key = JSON.stringify([reportDay.systemCode, reportDay.checkName]);
    problems.set(key, [...(problems.get(key) ?? []), reportDay]);
  }

  const found: (OptimizeEntry & { days: number })[] = [];
  const byDay = (values: Map<string, number>, seen: string[], unit: string) => seen.map((day) => `${sayDay(day)} ${values.get(day)} ${unit}`).join(", ");
  // Only finished days are summed up, so yesterday is the newest they can name.
  const isYesterday = (lastDay: string) => lastDay >= yesterday;
  for (const { name, slow, down } of systems.values()) {
    const downRun = findRun(down.keys(), DOWN_DAYS, today, isYesterday);
    if (downRun) {
      const total = downRun.seen.reduce((sum, day) => sum + (down.get(day) ?? 0), 0);
      found.push({ kind: "down", system: name, days: downRun.seen.length, quietSince: downRun.quietSince, line: `Keeps going down: on ${downRun.when}.`, evidence: `About ${total} min down in all: ${byDay(down, downRun.seen, "min")}` });
    }
    const slowRun = findRun(slow.keys(), SLOW_DAYS, today, isYesterday);
    if (slowRun) found.push({ kind: "slow", system: name, days: slowRun.seen.length, quietSince: slowRun.quietSince, line: `Slow to answer: over ${SLOW_MS / 1000} seconds on average on ${slowRun.when}.`, evidence: `Average answer time: ${byDay(slow, slowRun.seen, "ms")}` });
  }
  for (const seen of problems.values()) {
    const latest = seen.reduce((newest, reportDay) => (reportDay.lastAt > newest.lastAt ? reportDay : newest));
    const run = findRun(seen.map((reportDay) => reportDay.day), RECURRING_DAYS, today, () => nowMs - Date.parse(latest.lastAt) <= DAY_MS);
    if (!run) continue;
    found.push({ kind: "recurring", system: latest.systemName ?? latest.systemCode, days: run.seen.length, quietSince: run.quietSince, line: `The same problem keeps coming back: ${latest.label}.`, evidence: `Seen on ${run.when}.${latest.summary ? ` Latest: ${latest.summary}` : ""}` });
  }
  const order = { down: 0, recurring: 1, slow: 2 };
  return found
    .sort((first, second) => Number(!!first.quietSince) - Number(!!second.quietSince) || order[first.kind] - order[second.kind] || second.days - first.days || first.system.localeCompare(second.system))
    .map(({ days: _days, ...entry }) => entry);
}

export async function readNeedsOptimizing(db: DB, nowMs: number = Date.now()): Promise<OptimizeEntry[]> {
  const today = mytNow(nowMs).day;
  // health_days holds finished days only. Raw reports include today, and all 7 days are still within what is kept.
  const reportsFrom = new Date(Date.parse(`${plusDays(today, 1 - WINDOW_DAYS)}T00:00:00Z`) - MALAYSIA_UTC_OFFSET_MS).toISOString();
  // Grouped in the database: the raw reports are thousands of rows a week.
  const [rows, reportDays] = await Promise.all([
    readDays(db, plusDays(today, -2 * WINDOW_DAYS), plusDays(today, -1)),
    db.execute(sql`
      SELECT DISTINCT ON (system_code, "checkName", day)
        system_code AS "systemCode", systems.name AS "systemName",
        coalesce(nullif(report_check->>'key', ''), report_check->>'label') AS "checkName",
        to_char((received_at::timestamptz + ${`${MALAYSIA_UTC_OFFSET_MS} milliseconds`}::interval) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        coalesce(nullif(report_check->>'label', ''), 'Unnamed check') AS label,
        left(coalesce(report_check->>'summary', ''), 160) AS summary, received_at AS "lastAt"
      FROM health_reports
        LEFT JOIN systems ON systems.code = health_reports.system_code
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(report->'checks') = 'array' THEN report->'checks' ELSE '[]'::jsonb END) AS report_check
      WHERE received_at >= ${reportsFrom} AND report_check->>'status' IN ('critical', 'warning')
      ORDER BY system_code, "checkName", day, received_at DESC
    `),
  ]);
  return computeNeedsOptimizing(rows, reportDays as unknown as ReportDay[], nowMs);
}
