// The hub's own background work ran into the log when it failed, where nobody looks. A job whose last run failed has a
// row here until its next good run, and the hub's report about itself reads the rows.
import { eq, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";

// words: for the health page. alarmAfter: how many failed runs in a row are no blip; a daily job has lost its day at once.
export const JOBS = {
  meetingMail: { words: "meeting reminders", alarmAfter: 3 },
  mailSync: { words: "starting the mail sync", alarmAfter: 3 },
  lateTickets: { words: "late ticket notices", alarmAfter: 2 },
  briefs: { words: "morning briefs and urgent alerts", alarmAfter: 2 },
  groupReport: { words: "group report", alarmAfter: 2 },
  autoClose: { words: "closing resolved tickets", alarmAfter: 1 },
  rollup: { words: "yesterday's health figures", alarmAfter: 1 },
  digest: { words: "daily health summary", alarmAfter: 1 },
  pageSpeed: { words: "clearing old page times", alarmAfter: 1 },
  aiCosts: { words: "reading the AI costs", alarmAfter: 1 },
} as const;
export type JobName = keyof typeof JOBS;

// Runs the work, notes how it ended, never throws.
export async function watched(db: DB, job: JobName, work: () => Promise<unknown>, nowMs = Date.now()): Promise<void> {
  const failures = schema.jobFailures;
  try {
    await work();
    await db.delete(failures).where(eq(failures.job, job)).catch((error) => console.error(`[${job}] not noted`, error));
  } catch (error) {
    console.error(`[${job}]`, error);
    const text = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    await db
      .insert(failures)
      .values({ job, since: new Date(nowMs).toISOString(), runs: 1, error: text })
      .onConflictDoUpdate({ target: failures.job, set: { runs: sql`${failures.runs} + 1`, error: text } })
      .catch((noteError) => console.error(`[${job}] not noted`, noteError));
  }
}

const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export async function readJobCheck(db: DB): Promise<HealthReport["checks"][number]> {
  const base = { key: "background", label: "Background work" };
  try {
    const rows = await db.select().from(schema.jobFailures);
    const stuck = rows.filter((row) => row.job in JOBS && row.runs >= JOBS[row.job as JobName].alarmAfter);
    if (!stuck.length) return { ...base, value: "Running", status: "ok", summary: "The hub's own background work finishes." };
    const failingJobs = stuck.map((row) => `${JOBS[row.job as JobName].words} (since ${timeFormat.format(new Date(row.since))})`).join(", ");
    return { ...base, value: `${stuck.length} failing`, status: "warning", summary: `Does not finish: ${failingJobs}. The error is in the log of the hub's Worker.` };
  } catch {
    return { ...base, value: "-", status: "warning", summary: "Could not be read." };
  }
}
