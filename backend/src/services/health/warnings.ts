// Warnings are rows of health_alerts too, under a key of their own. One about money or lost work is told at once, any
// other when it is a day old, and each is told once.
import { and, inArray, like, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import { GOLDEN_SIGNALS, rateCheck, SIGNAL_NAMES, STALE_REPORT_MS, type GoldenSignal, type SignalStatus } from "./signals";
import type { StaffSignal } from "./staff-waits";

export type OpenAlert = typeof schema.healthAlerts.$inferSelect;
export type Warning = { key: string; system: string; what: string; isUrgent: boolean; quietMs: number };

const KEY_START = "warn:";
const TELL_AFTER_MS = 24 * 60 * 60_000;
// A warning that goes away for a moment keeps its age. Browsers measure only while staff work, so theirs lasts the night.
const QUIET_MS = 2 * 60 * 60_000;
const STAFF_QUIET_MS = 16 * 60 * 60_000;

// Money that did not arrive, or work that may be gone, by the words in the check's key: erp_payments. One the system
// could not read says nothing about money yet; told at once, it would use up the word about a real one.
const URGENT_WORDS = /payment|payout|money|lost|unsaved/;
const UNREAD = /^could not be (checked|read|measured)/i;
export const isUrgentCheck = (check: { key: string; summary: string }) => URGENT_WORDS.test(check.key.toLowerCase()) && !UNREAD.test(check.summary);

export const isWarning = (alert: { key: string }) => alert.key.startsWith(KEY_START);

// A warning that has become a problem is named once, as the problem.
export function splitOpenAlerts(alerts: OpenAlert[]) {
  const openProblems = alerts.filter((alert) => !isWarning(alert));
  const problemKeys = new Set(openProblems.map((alert) => alert.key));
  return { openProblems, openWarnings: alerts.filter((alert) => isWarning(alert) && !problemKeys.has(alert.key.slice(KEY_START.length))) };
}

// One line per light, whatever the number of measurements behind it.
export function listStaffFindings(staff: Map<string, StaffSignal[]>, status: SignalStatus): { systemCode: string; signal: GoldenSignal; what: string }[] {
  return [...staff].flatMap(([systemCode, signals]) =>
    GOLDEN_SIGNALS.flatMap((signal) => {
      const notes = signals.filter((entry) => entry.signal === signal && entry.status === status).map((entry) => entry.note);
      return notes.length ? [{ systemCode, signal, what: `${SIGNAL_NAMES[signal]}, as staff see it: ${notes.join(". ")}` }] : [];
    }),
  );
}

type Report = { systemCode: string; receivedAt: string; report: HealthReport };

export function findWarnings(reports: Report[], staff: Map<string, StaffSignal[]>, names: Map<string, string>, nowMs: number): Warning[] {
  const nameOf = (systemCode: string) => names.get(systemCode) ?? systemCode;
  const reported = reports
    .filter((report) => nowMs - Date.parse(report.receivedAt) <= STALE_REPORT_MS)
    .flatMap(({ systemCode, report }) =>
      report.checks
        .filter((check) => rateCheck(check) === "warning")
        .map((check) => ({ key: `${KEY_START}report:${systemCode}:check:${check.key}`, system: nameOf(systemCode), what: `${check.label}: ${check.summary}`, isUrgent: isUrgentCheck(check), quietMs: QUIET_MS })),
    );
  const measured = listStaffFindings(staff, "warning").map(({ systemCode, signal, what }) => ({ key: `${KEY_START}staff:${systemCode}:${signal}`, system: nameOf(systemCode), what, isUrgent: false, quietMs: STAFF_QUIET_MS }));
  // One statement cannot write a row twice, and a report may repeat a key.
  return [...new Map([...reported, ...measured].map((warning) => [warning.key, warning])).values()];
}

// Told as over, these would be a lie: the warning has turned red, or nobody measures it now.
export function findHeldWarnings(alerts: OpenAlert[], reports: Report[], staff: Map<string, StaffSignal[]> | null, nowMs: number): { key: string; quietMs: number }[] {
  const reportKeys = new Set(
    reports.flatMap(({ systemCode, receivedAt, report }) => {
      const isStale = nowMs - Date.parse(receivedAt) > STALE_REPORT_MS;
      return report.checks.filter((check) => check.status === "critical" || (isStale && rateCheck(check) === "warning")).map((check) => `${KEY_START}report:${systemCode}:check:${check.key}`);
    }),
  );
  const staffKeys = new Set(listStaffFindings(staff ?? new Map(), "critical").map(({ systemCode, signal }) => `${KEY_START}staff:${systemCode}:${signal}`));
  return alerts.flatMap(({ key }) => {
    if (reportKeys.has(key)) return [{ key, quietMs: QUIET_MS }];
    const isStaffHeld = key.startsWith(`${KEY_START}staff:`) && (!staff || staffKeys.has(key));
    return isStaffHeld ? [{ key, quietMs: STAFF_QUIET_MS }] : [];
  });
}

const seenKeyOf = (key: string) => `health-seen:${key}`;

// Notes what is a warning now, forgets what has been quiet long enough, and hands back what is due to be told.
export async function followWarnings(db: DB, warnings: Warning[], held: { key: string; quietMs: number }[], nowMs: number): Promise<{ due: OpenAlert[]; over: OpenAlert[] }> {
  const healthAlerts = schema.healthAlerts;
  const at = new Date(nowMs).toISOString();
  let current: OpenAlert[] = [];
  const quietTimes = new Map([...held, ...warnings].map(({ key, quietMs }) => [key, quietMs]));
  if (quietTimes.size) {
    const seenRows = [...quietTimes].map(([key, quietMs]) => sql`(${seenKeyOf(key)}, 1, ${new Date(nowMs + quietMs).toISOString()}::timestamptz)`);
    await db.execute(sql`INSERT INTO mcp_counters (key, n, expires_at) VALUES ${sql.join(seenRows, sql`, `)} ON CONFLICT (key) DO UPDATE SET expires_at = excluded.expires_at`);
  }
  if (warnings.length) {
    current = await db
      .insert(healthAlerts)
      .values(warnings.map(({ key, system, what }) => ({ key, system, what, since: at, emailedAt: null })))
      .onConflictDoUpdate({ target: healthAlerts.key, set: { what: sql`excluded.what` } })
      .returning();
  }
  const over = await db
    .delete(healthAlerts)
    .where(and(like(healthAlerts.key, `${KEY_START}%`), sql`NOT EXISTS (SELECT 1 FROM mcp_counters WHERE mcp_counters.key = ${seenKeyOf("")} || ${healthAlerts.key} AND mcp_counters.expires_at > ${at}::timestamptz)`))
    .returning();
  const urgentKeys = new Set(warnings.filter((warning) => warning.isUrgent).map((warning) => warning.key));
  const due = current.filter((alert) => !alert.emailedAt && (urgentKeys.has(alert.key) || nowMs - Date.parse(alert.since) >= TELL_AFTER_MS));
  return { due, over };
}

export const markTold = (db: DB, keys: string[], at: string) => db.update(schema.healthAlerts).set({ emailedAt: at }).where(inArray(schema.healthAlerts.key, keys));
