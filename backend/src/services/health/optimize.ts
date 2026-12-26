import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time";
import { mytNow, plusDays } from "../mcp/proactive";
import { SLOW_MS, type DayRow } from "./digest-words";
import { readDays } from "./rollup";

// What is not an emergency but keeps coming back: IT's standing work list, beside the alerts.
const WINDOW_DAYS = 7;
const SLOW_DAYS = 3;
const DOWN_DAYS = 2;
const RECURRING_DAYS = 4;

export type OptimizeEntry = { kind: "down" | "recurring" | "slow"; system: string; line: string; evidence: string };
// One check of one system on one Malaysia day it was at warning or critical, as last reported that day.
export type ReportDay = { systemCode: string; systemName: string | null; checkName: string; day: string; label: string; summary: string };

const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const sayDay = (day: string) => dayFormat.format(new Date(`${day}T00:00:00Z`));

export function computeNeedsOptimizing(rows: DayRow[], reportDays: ReportDay[]): OptimizeEntry[] {
  // A system with several checked addresses counts its worst one each day, as the morning summary does.
  const systems = new Map<string, { name: string; slow: Map<string, number>; down: Map<string, number> }>();
  for (const row of rows) {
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
  const ofLast = (days: number) => `${days} of the last ${WINDOW_DAYS} days`;
  const byDay = (values: Map<string, number>, unit: string) => [...values].sort(([first], [second]) => first.localeCompare(second)).map(([day, value]) => `${sayDay(day)} ${value} ${unit}`).join(", ");
  for (const { name, slow, down } of systems.values()) {
    if (down.size >= DOWN_DAYS) {
      const total = [...down.values()].reduce((sum, minutes) => sum + minutes, 0);
      found.push({ kind: "down", system: name, days: down.size, line: `Keeps going down: on ${ofLast(down.size)}.`, evidence: `About ${total} min down in all: ${byDay(down, "min")}` });
    }
    if (slow.size >= SLOW_DAYS) found.push({ kind: "slow", system: name, days: slow.size, line: `Slow to answer: over ${SLOW_MS / 1000} seconds on average on ${ofLast(slow.size)}.`, evidence: `Average answer time: ${byDay(slow, "ms")}` });
  }
  for (const seen of problems.values()) {
    const days = new Set(seen.map((reportDay) => reportDay.day)).size;
    if (days < RECURRING_DAYS) continue;
    const latest = seen.reduce((newest, reportDay) => (reportDay.day > newest.day ? reportDay : newest));
    found.push({ kind: "recurring", system: latest.systemName ?? latest.systemCode, days, line: `The same problem keeps coming back: ${latest.label}.`, evidence: `Seen on ${ofLast(days)}.${latest.summary ? ` Latest: ${latest.summary}` : ""}` });
  }
  const order = { down: 0, recurring: 1, slow: 2 };
  return found
    .sort((first, second) => order[first.kind] - order[second.kind] || second.days - first.days || first.system.localeCompare(second.system))
    .map(({ days: _days, ...entry }) => entry);
}

export async function readNeedsOptimizing(db: DB, nowMs: number = Date.now()): Promise<OptimizeEntry[]> {
  const today = mytNow(nowMs).day;
  // health_days holds finished days only. Raw reports include today, and all 7 days are still within what is kept.
  const reportsFrom = new Date(Date.parse(`${plusDays(today, 1 - WINDOW_DAYS)}T00:00:00Z`) - MALAYSIA_UTC_OFFSET_MS).toISOString();
  // Grouped in the database: the raw reports are thousands of rows a week.
  const [rows, reportDays] = await Promise.all([
    readDays(db, plusDays(today, -WINDOW_DAYS), plusDays(today, -1)),
    db.execute(sql`
      SELECT DISTINCT ON (system_code, "checkName", day)
        system_code AS "systemCode", systems.name AS "systemName",
        coalesce(nullif(report_check->>'key', ''), report_check->>'label') AS "checkName",
        to_char((received_at::timestamptz + ${`${MALAYSIA_UTC_OFFSET_MS} milliseconds`}::interval) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        coalesce(nullif(report_check->>'label', ''), 'Unnamed check') AS label,
        left(coalesce(report_check->>'summary', ''), 160) AS summary
      FROM health_reports
        LEFT JOIN systems ON systems.code = health_reports.system_code
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(report->'checks') = 'array' THEN report->'checks' ELSE '[]'::jsonb END) AS report_check
      WHERE received_at >= ${reportsFrom} AND report_check->>'status' IN ('critical', 'warning')
      ORDER BY system_code, "checkName", day, received_at DESC
    `),
  ]);
  return computeNeedsOptimizing(rows, reportDays as unknown as ReportDay[]);
}
