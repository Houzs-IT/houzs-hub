import { asc, desc, gte, inArray } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import type { Env } from "../../types";

const STALE_MS = 15 * 60_000; // the same as the System health page
const RECENT_CHECKS_MS = 30 * 60_000;
const MAIL_TIMEOUT_MS = 10_000;
const HEALTH_PAGE = "https://support.houzscentury.com/health";

export type Problem = { key: string; system: string; what: string };
type Check = { targetId: number; ok: number; error: string | null };
type Target = { id: number; name: string; systemCode: string | null; active: number };
type Report = { systemCode: string; receivedAt: string; report: HealthReport };
type OpenAlert = typeof schema.healthAlerts.$inferSelect;

// Down after two failed checks in a row (one slow answer sends no email); only red cards count; a stopped report keeps its red cards.
export function findProblems(targets: Target[], checks: Check[], reports: Report[], names: Map<string, string>, nowMs: number): Problem[] {
  const problems: Problem[] = [];
  for (const target of targets) {
    if (!target.active) continue;
    const [latestCheck, previousCheck] = checks.filter((check) => check.targetId === target.id);
    if (latestCheck && previousCheck && !latestCheck.ok && !previousCheck.ok) problems.push({ key: `target:${target.id}`, system: target.name, what: `Down: ${latestCheck.error ?? "failed its check"}` });
  }
  for (const { systemCode, receivedAt, report } of reports) {
    // A system whose checks were all paused on the page is paused here too.
    const ownTargets = targets.filter((target) => target.systemCode === systemCode);
    if (ownTargets.length && !ownTargets.some((target) => target.active)) continue;
    const system = names.get(systemCode) ?? systemCode;
    const addProblem = (part: string, what: string) => problems.push({ key: `report:${systemCode}:${part}`, system, what });
    if (nowMs - Date.parse(receivedAt) > STALE_MS) addProblem("stale", "Stopped sending its health report");
    if (report.db && !report.db.ok) addProblem("db", `Database: ${report.db.error ?? "did not answer"}`);
    if (report.storage?.bound && !report.storage.ok) addProblem("storage", "File storage did not answer");
    for (const check of report.checks) {
      if (check.status === "critical") addProblem(`check:${check.key}`, `${check.label}: ${check.summary}`);
    }
  }
  return problems;
}

// An alert whose email failed stays unsent and goes out next run; one fixed before any email goes quietly.
export function alertChanges(open: OpenAlert[], problems: Problem[], at: string) {
  const openKeys = new Set(open.map((alert) => alert.key));
  const nowKeys = new Set(problems.map((problem) => problem.key));
  const fresh: OpenAlert[] = problems.filter((problem) => !openKeys.has(problem.key)).map((problem) => ({ ...problem, since: at, emailedAt: null }));
  const gone = open.filter((alert) => !nowKeys.has(alert.key));
  return {
    fresh,
    started: [...open.filter((alert) => !alert.emailedAt && nowKeys.has(alert.key)), ...fresh],
    fixed: gone.filter((alert) => alert.emailedAt),
    dropped: gone.filter((alert) => !alert.emailedAt),
  };
}

export function alertEmail(started: OpenAlert[], fixed: OpenAlert[], nowMs: number) {
  const line = (alert: OpenAlert) => `- ${alert.system}: ${alert.what}`;
  const fixedLine = (alert: OpenAlert) => `${line(alert)} (${Math.max(1, Math.round((nowMs - Date.parse(alert.since)) / 60_000))} min)`;
  const first = started[0] ?? fixed[0]!;
  const more = started.length ? started.length - 1 : fixed.length - 1;
  const subject = `${started.length ? "Problem" : "Fixed"}: ${first.system}${more ? ` and ${more} more` : ""}`;
  const parts = [
    started.length ? `New problems:\n${started.map(line).join("\n")}` : "",
    fixed.length ? `Fixed:\n${fixed.map(fixedLine).join("\n")}` : "",
    `System health: ${HEALTH_PAGE}`,
  ];
  return { subject, text: parts.filter(Boolean).join("\n\n") };
}

async function readProblems(db: DB, nowMs: number) {
  const healthReports = schema.healthReports;
  const healthChecks = schema.healthChecks;
  const [targets, checks, reports, systems] = await Promise.all([
    db.select().from(schema.healthTargets),
    db
      .select({ targetId: healthChecks.targetId, ok: healthChecks.ok, error: healthChecks.error })
      .from(healthChecks)
      .where(gte(healthChecks.checkedAt, new Date(nowMs - RECENT_CHECKS_MS).toISOString()))
      .orderBy(desc(healthChecks.checkedAt)),
    db
      .selectDistinctOn([healthReports.systemCode], { systemCode: healthReports.systemCode, receivedAt: healthReports.receivedAt, report: healthReports.report })
      .from(healthReports)
      .orderBy(asc(healthReports.systemCode), desc(healthReports.receivedAt)),
    db.select({ code: schema.systems.code, name: schema.systems.name }).from(schema.systems),
  ]);
  return findProblems(targets, checks, reports, new Map(systems.map((system) => [system.code, system.name])), nowMs);
}

// One email per run at most. Without the mail key nothing is recorded, so setting it up later starts clean.
export async function sendHealthAlerts(env: Env, db: DB, nowMs = Date.now()) {
  const { RESEND_API_KEY: key, HEALTH_ALERT_TO: to, HEALTH_ALERT_FROM: from } = env;
  if (!key || !to || !from) return;

  const healthAlerts = schema.healthAlerts;
  const at = new Date(nowMs).toISOString();
  const { fresh, started, fixed, dropped } = alertChanges(await db.select().from(healthAlerts), await readProblems(db, nowMs), at);
  if (fresh.length) await db.insert(healthAlerts).values(fresh).onConflictDoNothing();
  if (dropped.length) await db.delete(healthAlerts).where(inArray(healthAlerts.key, dropped.map((alert) => alert.key)));
  if (!started.length && !fixed.length) return;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from, to: [to], ...alertEmail(started, fixed, nowMs) }),
    signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}`);

  if (started.length) await db.update(healthAlerts).set({ emailedAt: at }).where(inArray(healthAlerts.key, started.map((alert) => alert.key)));
  if (fixed.length) await db.delete(healthAlerts).where(inArray(healthAlerts.key, fixed.map((alert) => alert.key)));
}
