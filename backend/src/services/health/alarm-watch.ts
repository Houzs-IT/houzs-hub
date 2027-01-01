// For a watcher outside the hub: the hub's pages can answer while its 5-minute run is dead or its alarms do not go out,
// and then nothing inside the hub can tell anybody.
import { desc, eq } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import { JOBS } from "./job-failures";

const LAST_CHECK_MS = 15 * 60_000;

export async function answerAlarmHealth(db: DB, nowMs = Date.now()): Promise<Response> {
  const { healthChecks, jobFailures } = schema;
  try {
    const [[latest], [failure]] = await Promise.all([
      db.select({ checkedAt: healthChecks.checkedAt }).from(healthChecks).orderBy(desc(healthChecks.id)).limit(1),
      db.select({ runs: jobFailures.runs }).from(jobFailures).where(eq(jobFailures.job, "alarms")),
    ]);
    const areChecksRunning = latest !== undefined && nowMs - Date.parse(latest.checkedAt) <= LAST_CHECK_MS;
    const areAlarmsSent = (failure?.runs ?? 0) < JOBS.alarms.alarmAfter;
    const ok = areChecksRunning && areAlarmsSent;
    return Response.json({ ok, checks_running: areChecksRunning, alarms_sent: areAlarmsSent }, { status: ok ? 200 : 503 });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
