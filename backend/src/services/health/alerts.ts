import { asc, desc, gte, inArray } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import type { Env } from "../../types";
import { addHubNotice } from "../hub-notices";
import { mcpDbOf, type McpDb } from "../mcp/db";
import { mytNow } from "../mcp/proactive";
import { findUsersWith } from "../users-with-perm";
import { findStuck, type DatabaseCheck } from "./database-state";

const STALE_MS = 15 * 60_000; // the same as the System health page
const RECENT_CHECKS_MS = 30 * 60_000;
const MAIL_TIMEOUT_MS = 10_000;
const CLAIM_KEPT_MS = 48 * 60 * 60_000;
const HEALTH_PAGE = "https://support.houzscentury.com/health";

export type Problem = { key: string; system: string; what: string };
type Check = DatabaseCheck & { ok: number; error: string | null };
type Target = { id: number; name: string; systemCode: string | null; active: number; dbCheckUrl: string | null };
type Report = { systemCode: string; receivedAt: string; report: HealthReport };
type OpenAlert = typeof schema.healthAlerts.$inferSelect;

// Down after two failed checks in a row (one slow answer sends no email); only red cards count; a stopped report keeps its red cards.
// Systems on one database share its address: the first of them carries the alarm for all.
export function findProblems(targets: Target[], checks: Check[], reports: Report[], names: Map<string, string>, nowMs: number): Problem[] {
  const problems: Problem[] = [];
  const seenDatabases = new Set<string>();
  for (const target of targets) {
    if (!target.active) continue;
    const [latestCheck, previousCheck] = checks.filter((check) => check.targetId === target.id);
    const isDown = latestCheck && previousCheck && !latestCheck.ok && !previousCheck.ok;
    if (isDown) problems.push({ key: `target:${target.id}`, system: target.name, what: `Down: ${latestCheck.error ?? "failed its check"}` });
    const isShared = target.dbCheckUrl !== null && seenDatabases.has(target.dbCheckUrl);
    if (target.dbCheckUrl) seenDatabases.add(target.dbCheckUrl);
    const stuck = isDown || isShared ? null : findStuck(target.id, checks, nowMs);
    if (stuck) {
      const lead = latestCheck?.ok ? "The website answers, but the database connection is stuck" : "The database connection is stuck";
      problems.push({ key: `target:${target.id}:db`, system: target.name, what: `${lead}: ${stuck.failed} of ${stuck.asked} questions got no answer${stuck.isTimeout ? " in 5 seconds" : ""}` });
    }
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

// An alert whose email failed stays unsent and goes out on a later run.
// A stuck database whose system then goes down is not fixed: it stays open until the system is back.
export function alertChanges(open: OpenAlert[], problems: Problem[], at: string) {
  const openKeys = new Set(open.map((alert) => alert.key));
  const nowKeys = new Set(problems.map((problem) => problem.key));
  const fresh: OpenAlert[] = problems.filter((problem) => !openKeys.has(problem.key)).map((problem) => ({ ...problem, since: at, emailedAt: null }));
  return {
    fresh,
    unsent: [...open.filter((alert) => !alert.emailedAt && nowKeys.has(alert.key)), ...fresh],
    fixed: open.filter((alert) => !nowKeys.has(alert.key) && !nowKeys.has(alert.key.replace(/^(target:\d+):db$/, "$1"))),
  };
}

export function alertEmail(started: OpenAlert[]) {
  const first = started[0]!;
  const more = started.length - 1;
  const subject = `Problem: ${first.system}${more ? ` and ${more} more` : ""}`;
  const text = `New problems:\n${started.map((alert) => `- ${alert.system}: ${alert.what}`).join("\n")}\n\nOnly the first problem of the day is emailed for each system. Later ones, and what gets fixed, are in the hub's notifications.\n\nSystem health: ${HEALTH_PAGE}`;
  return { subject, text };
}

async function readProblems(db: DB, nowMs: number) {
  const healthReports = schema.healthReports;
  const healthChecks = schema.healthChecks;
  const [targets, checks, reports, systems] = await Promise.all([
    db.select().from(schema.healthTargets).orderBy(asc(schema.healthTargets.sort), asc(schema.healthTargets.id)),
    db
      .select({ targetId: healthChecks.targetId, checkedAt: healthChecks.checkedAt, ok: healthChecks.ok, error: healthChecks.error, dbAsked: healthChecks.dbAsked, dbFailed: healthChecks.dbFailed, dbMs: healthChecks.dbMs, dbError: healthChecks.dbError })
      .from(healthChecks)
      .where(gte(healthChecks.checkedAt, new Date(nowMs - RECENT_CHECKS_MS).toISOString()))
      .orderBy(desc(healthChecks.checkedAt)),
    db
      .selectDistinctOn([healthReports.systemCode], { systemCode: healthReports.systemCode, receivedAt: healthReports.receivedAt, report: healthReports.report })
      .from(healthReports)
      .orderBy(asc(healthReports.systemCode), desc(healthReports.receivedAt)),
    db.select({ code: schema.systems.code, name: schema.systems.name }).from(schema.systems),
  ]);
  const targetCodes = new Map(targets.flatMap((target) => (target.systemCode ? [[target.id, target.systemCode] as const] : [])));
  return { problems: findProblems(targets, checks, reports, new Map(systems.map((system) => [system.code, system.name])), nowMs), targetCodes };
}

// One system may have several checked addresses and a report of its own: its code counts them as one.
export function systemOfAlert(alert: { key: string; system: string }, targetCodes: Map<number, string>): string {
  const [kind, id = ""] = alert.key.split(":");
  return kind === "report" ? id : (targetCodes.get(Number(id)) ?? alert.system);
}

const lasted = (alert: OpenAlert, nowMs: number) => `${Math.max(1, Math.round((nowMs - Date.parse(alert.since)) / 60_000))} min`;

// Every start and every fix is a hub notice for those who can fix it; those who only watch hear when nobody can.
async function tellHealthHandlers(db: DB, started: OpenAlert[], fixed: OpenAlert[], nowMs: number) {
  if (!started.length && !fixed.length) return;
  const fixers = await findUsersWith(db, "health_edit");
  const handlers = fixers.length ? fixers : await findUsersWith(db, "health_view");
  const lines = [
    ...started.map((alert) => `Problem: ${alert.system}: ${alert.what}`),
    ...fixed.map((alert) => `Fixed: ${alert.system}: ${alert.what} (${lasted(alert, nowMs)})`),
  ];
  for (const line of lines) await addHubNotice(mcpDbOf(db), handlers, line, "/health");
}

// A system gets one email a day: whoever takes the day's claim for it sends it.
export async function claimDailyMail(db: McpDb, system: string, nowMs: number): Promise<string | null> {
  const claimKey = `health-mail:${mytNow(nowMs).day}:${system}`;
  const claimed = await db.prepare("INSERT INTO mcp_counters (key, n, expires_at) VALUES (?, 1, ?) ON CONFLICT DO NOTHING RETURNING key").bind(claimKey, new Date(nowMs + CLAIM_KEPT_MS).toISOString()).first();
  return claimed ? claimKey : null;
}

async function mailFirstProblems(env: Env, db: DB, unsent: OpenAlert[], targetCodes: Map<number, string>, nowMs: number) {
  const { RESEND_API_KEY: key, HEALTH_ALERT_TO: to, HEALTH_ALERT_FROM: from } = env;
  if (!key || !to || !from || !unsent.length) return;
  const store = mcpDbOf(db);
  const claims = new Map<string, string>();
  for (const system of new Set(unsent.map((alert) => systemOfAlert(alert, targetCodes)))) {
    const claimKey = await claimDailyMail(store, system, nowMs);
    if (claimKey) claims.set(system, claimKey);
  }
  const started = unsent.filter((alert) => claims.has(systemOfAlert(alert, targetCodes)));
  if (started.length) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ from, to: [to], ...alertEmail(started) }),
        signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Resend answered ${response.status}`);
    } catch (error) {
      for (const claimKey of claims.values()) await store.prepare("DELETE FROM mcp_counters WHERE key = ?").bind(claimKey).run();
      throw error;
    }
  }
  await db.update(schema.healthAlerts).set({ emailedAt: new Date(nowMs).toISOString() }).where(inArray(schema.healthAlerts.key, unsent.map((alert) => alert.key)));
}

export async function sendHealthAlerts(env: Env, db: DB, nowMs = Date.now()) {
  const healthAlerts = schema.healthAlerts;
  const at = new Date(nowMs).toISOString();
  const { problems, targetCodes } = await readProblems(db, nowMs);
  const { fresh, unsent, fixed } = alertChanges(await db.select().from(healthAlerts), problems, at);
  // Without mail set up nothing waits to be sent, so setting it up later starts clean.
  const isMailSetUp = Boolean(env.RESEND_API_KEY && env.HEALTH_ALERT_TO && env.HEALTH_ALERT_FROM);
  const added = fresh.length ? await db.insert(healthAlerts).values(fresh.map((alert) => ({ ...alert, emailedAt: isMailSetUp ? null : at }))).onConflictDoNothing().returning() : [];
  const cleared = fixed.length ? await db.delete(healthAlerts).where(inArray(healthAlerts.key, fixed.map((alert) => alert.key))).returning() : [];
  await tellHealthHandlers(db, added, cleared, nowMs);
  await mailFirstProblems(env, db, unsent, targetCodes, nowMs);
}
