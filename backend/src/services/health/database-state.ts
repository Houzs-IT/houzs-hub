// When a database connection counts as stuck, and the words for it. No database here, so the page, the alarms and the AI Connector share one rule.

// One lost question never counts; two of the last two runs do.
export const STUCK_FAILURES = 2;
export const NO_ANSWER_IN_TIME = "No answer in 5 seconds";
const RECENT_MS = 30 * 60_000;

export type DatabaseCheck = { targetId: number; checkedAt: string; dbAsked: number | null; dbFailed: number | null; dbMs: number | null; dbError: string | null };
export type DatabaseState = { targetId: number; state: "ok" | "stuck" | "unknown"; text: string };

// The newest two runs that asked. A run that never got to asking says nothing and is passed over.
function pickLastRuns(targetId: number, checks: DatabaseCheck[], nowMs: number): DatabaseCheck[] {
  return checks.filter((check) => check.targetId === targetId && check.dbAsked !== null && nowMs - Date.parse(check.checkedAt) <= RECENT_MS).slice(0, 2);
}

// Checks come newest first. Counts only the runs that lost questions: one bad run reads "4 of 10", not "4 of 20".
export function findStuck(targetId: number, checks: DatabaseCheck[], nowMs: number): { failed: number; asked: number; isTimeout: boolean } | null {
  const badRuns = pickLastRuns(targetId, checks, nowMs).filter((run) => run.dbFailed);
  const failed = badRuns.reduce((sum, run) => sum + (run.dbFailed ?? 0), 0);
  if (failed < STUCK_FAILURES) return null;
  return { failed, asked: badRuns.reduce((sum, run) => sum + (run.dbAsked ?? 0), 0), isTimeout: badRuns.every((run) => run.dbError === NO_ANSWER_IN_TIME) };
}

export function rateDatabase(targetId: number, checks: DatabaseCheck[], nowMs: number): DatabaseState {
  const stuck = findStuck(targetId, checks, nowMs);
  if (stuck) return { targetId, state: "stuck", text: `Database connection is stuck: ${stuck.failed} of ${stuck.asked} questions got no answer` };
  const [latest] = pickLastRuns(targetId, checks, nowMs);
  if (!latest?.dbAsked || latest.dbMs === null) return { targetId, state: "unknown", text: "Database not checked yet" };
  return { targetId, state: "ok", text: `Database answers in ${latest.dbMs} ms${latest.dbFailed ? ` (${latest.dbFailed} of ${latest.dbAsked} questions got no answer)` : ""}` };
}
