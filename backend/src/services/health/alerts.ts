import { asc, desc, gte, inArray, lte, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthReport } from "../../db/schema";
import type { Env } from "../../types";
import { addHubNotice } from "../hub-notices";
import { readMaintenanceCodes } from "../maintenance/health-codes";
import { mcpDbOf, type McpDb } from "../mcp/db";
import { mytNow } from "../mcp/proactive";
import { findUsersWith } from "../users-with-perm";
import { findStuck, type DatabaseCheck } from "./database-state";
import { STALE_REPORT_MS } from "./signals";
import { readStaffSignals, type StaffSignal } from "./staff-waits";
import { findHeldWarnings, findWarnings, followWarnings, isUrgentCheck, isWarning, listStaffFindings, markTold, type OpenAlert } from "./warnings";

const RECENT_CHECKS_MS = 30 * 60_000;
const MAIL_TIMEOUT_MS = 10_000;
const CLAIM_KEPT_MS = 48 * 60 * 60_000;
// A problem that goes on and off is emailed again after this long at the earliest; a warning after a day.
const REPEAT_MS = 6 * 60 * 60_000;
const WARNING_REPEAT_MS = 24 * 60 * 60_000;
const HELD_WARNING_MS = 2 * 60 * 60_000;
const HEALTH_PAGE = "https://support.houzscentury.com/health";

export type Problem = { key: string; system: string; what: string };
type Check = DatabaseCheck & { ok: number; error: string | null };
type Target = { id: number; name: string; systemCode: string | null; active: number; dbCheckUrl: string | null };
// previous: the report before it, null when there is none.
type Report = { systemCode: string; receivedAt: string; report: HealthReport; previous: HealthReport | null };
type Staff = Map<string, StaffSignal[]>;

// A system whose checks were all paused on the page is paused in its alarms too.
function isPaused(systemCode: string, targets: Target[]): boolean {
  const ownTargets = targets.filter((target) => target.systemCode === systemCode);
  return ownTargets.length > 0 && !ownTargets.some((target) => target.active);
}

// The system an alert is about, by its key: target:12:db, report:HC:stale, warn:staff:HC:speed.
function findAlertSystem(alertKey: string, targets: Target[]): string | null {
  const [kind, subject] = alertKey.replace(/^warn:/, "").split(":");
  return kind === "target" ? (targets.find((target) => String(target.id) === subject)?.systemCode ?? null) : (subject ?? null);
}

const REFUSED_KEY = /\bkey\b.{0,40}\b(refused|rejected|invalid|expired)\b|\b(refused|rejected|invalid|expired)\b.{0,40}\bkey\b/i;

function listReds(report: HealthReport): { part: string; what: string; isAtOnce: boolean }[] {
  return [
    ...(report.db && !report.db.ok ? [{ part: "db", what: `Database: ${report.db.error ?? "did not answer"}`, isAtOnce: false }] : []),
    ...(report.storage?.bound && !report.storage.ok ? [{ part: "storage", what: "File storage did not answer", isAtOnce: false }] : []),
    ...report.checks
      .filter((check) => check.status === "critical")
      .map((check) => ({ part: `check:${check.key}`, what: `${check.label}: ${check.summary}`, isAtOnce: isUrgentCheck(check) || REFUSED_KEY.test(check.summary) })),
  ];
}

// Down after two failed checks in a row (one slow answer sends no email); only red cards count, and only when the report before
// said the same, unless it is money, lost work or a refused key; a stopped report keeps its red cards.
// Systems on one database share its address: the first of them carries the alarm for all.
export function findProblems(targets: Target[], checks: Check[], reports: Report[], names: Map<string, string>, nowMs: number, staff: Staff = new Map()): Problem[] {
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
  for (const { systemCode, receivedAt, report, previous } of reports) {
    if (isPaused(systemCode, targets)) continue;
    const system = names.get(systemCode) ?? systemCode;
    if (nowMs - Date.parse(receivedAt) > STALE_REPORT_MS) problems.push({ key: `report:${systemCode}:stale`, system, what: "Stopped sending its health report" });
    const earlierParts = new Set(previous ? listReds(previous).map((red) => red.part) : []);
    for (const { part, what, isAtOnce } of listReds(report)) {
      if (isAtOnce || earlierParts.has(part)) problems.push({ key: `report:${systemCode}:${part}`, system, what });
    }
  }
  for (const { systemCode, signal, what } of listStaffFindings(staff, "critical")) {
    if (!isPaused(systemCode, targets)) problems.push({ key: `staff:${systemCode}:${signal}`, system: names.get(systemCode) ?? systemCode, what });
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

const sinceFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const sayWarning = (alert: OpenAlert) => `${alert.system}: ${alert.what} (since ${sinceFormat.format(new Date(alert.since))})`;

export function alertEmail(started: OpenAlert[], warnings: OpenAlert[] = []) {
  const first = started[0] ?? warnings[0]!;
  const more = started.length + warnings.length - 1;
  const subject = `${started.length ? "Problem" : "Warning"}: ${first.system}${more ? ` and ${more} more` : ""}`;
  const text = [
    ...(started.length ? [`New problems:\n${started.map((alert) => `- ${alert.system}: ${alert.what}`).join("\n")}`] : []),
    ...(warnings.length ? [`Warnings that need a look:\n${warnings.map((alert) => `- ${sayWarning(alert)}`).join("\n")}`] : []),
    "Each new problem is emailed once; the same one again after 6 hours at the earliest. A warning is emailed once, when it is a day old, or at once when it is about money or lost work. What gets fixed is in the hub's notifications.",
    `System health: ${HEALTH_PAGE}`,
  ].join("\n\n");
  return { subject, text };
}

async function readProblems(db: DB, nowMs: number, quietCodes: Set<string>) {
  const healthReports = schema.healthReports;
  const healthChecks = schema.healthChecks;
  const ranked = db
    .select({
      systemCode: healthReports.systemCode,
      receivedAt: healthReports.receivedAt,
      report: healthReports.report,
      place: sql<number>`row_number() over (partition by ${healthReports.systemCode} order by ${healthReports.receivedAt} desc)`.as("place"),
    })
    .from(healthReports)
    .as("ranked");
  const [targets, checks, newestReports, systems, staff] = await Promise.all([
    db.select().from(schema.healthTargets).orderBy(asc(schema.healthTargets.sort), asc(schema.healthTargets.id)),
    db
      .select({ targetId: healthChecks.targetId, checkedAt: healthChecks.checkedAt, ok: healthChecks.ok, error: healthChecks.error, dbAsked: healthChecks.dbAsked, dbFailed: healthChecks.dbFailed, dbMs: healthChecks.dbMs, dbError: healthChecks.dbError })
      .from(healthChecks)
      .where(gte(healthChecks.checkedAt, new Date(nowMs - RECENT_CHECKS_MS).toISOString()))
      .orderBy(desc(healthChecks.checkedAt)),
    db.select({ systemCode: ranked.systemCode, receivedAt: ranked.receivedAt, report: ranked.report }).from(ranked).where(lte(ranked.place, 2)).orderBy(asc(ranked.systemCode), asc(ranked.place)),
    db.select({ code: schema.systems.code, name: schema.systems.name }).from(schema.systems),
    readStaffSignals(db, nowMs).catch((error) => {
      console.error("[staff-waits]", error);
      return null;
    }),
  ]);
  const reports = newestReports.flatMap((report, i) => {
    if (newestReports[i - 1]?.systemCode === report.systemCode) return [];
    const earlier = newestReports[i + 1];
    return [{ ...report, previous: earlier?.systemCode === report.systemCode ? earlier.report : null }];
  });
  const names = new Map(systems.map((system) => [system.code, system.name]));
  const isWatched = ({ systemCode }: { systemCode: string }) => !isPaused(systemCode, targets);
  const watchedReports = reports.filter(isWatched);
  const watchedStaff = staff && new Map([...staff].filter(([systemCode]) => isWatched({ systemCode })));
  const isQuietAlert = ({ key }: { key: string }) => quietCodes.has(findAlertSystem(key, targets) ?? "");
  return {
    isQuietAlert,
    problems: findProblems(targets, checks, reports, names, nowMs, staff ?? new Map()).filter((problem) => !isQuietAlert(problem)),
    warnings: findWarnings(watchedReports, watchedStaff ?? new Map(), names, nowMs).filter((warning) => !isQuietAlert(warning)),
    findHeld: (alerts: OpenAlert[]) => [
      ...findHeldWarnings(alerts, watchedReports, watchedStaff, nowMs),
      ...alerts.filter((alert) => isWarning(alert) && isQuietAlert(alert)).map(({ key }) => ({ key, quietMs: HELD_WARNING_MS })),
    ],
    isStaffRead: staff !== null,
  };
}

const lasted = (alert: OpenAlert, nowMs: number) => {
  const minutes = Math.max(1, Math.round((nowMs - Date.parse(alert.since)) / 60_000));
  return minutes < 120 ? `${minutes} min` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} hours` : `${Math.round(minutes / 1440)} days`;
};

// Every start and every fix is a hub notice for those who can fix it; those who only watch hear when nobody can.
async function tellHealthHandlers(db: DB, started: OpenAlert[], fixed: OpenAlert[], warnings: OpenAlert[], nowMs: number) {
  if (!started.length && !fixed.length && !warnings.length) return;
  const fixers = await findUsersWith(db, "health_edit");
  const handlers = fixers.length ? fixers : await findUsersWith(db, "health_view");
  const lines = [
    ...started.map((alert) => `Problem: ${alert.system}: ${alert.what}`),
    ...warnings.map((alert) => `Warning: ${sayWarning(alert)}`),
    ...fixed.map((alert) => `Fixed: ${alert.system}: ${alert.what} (${lasted(alert, nowMs)})`),
  ];
  for (const line of lines) await addHubNotice(mcpDbOf(db), handlers, line, "/health");
}

// False while an earlier claim on the same key still runs.
async function claimUntil(db: McpDb, claimKey: string, untilMs: number, nowMs: number): Promise<boolean> {
  const claimed = await db
    .prepare("INSERT INTO mcp_counters (key, n, expires_at) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET expires_at = excluded.expires_at WHERE mcp_counters.expires_at <= ? RETURNING key")
    .bind(claimKey, new Date(untilMs).toISOString(), new Date(nowMs).toISOString())
    .first();
  return claimed !== null;
}

// The summary goes out once a day: whoever takes the day's claim sends it.
export async function claimDailyMail(db: McpDb, subject: string, nowMs: number): Promise<string | null> {
  const claimKey = `health-mail:${mytNow(nowMs).day}:${subject}`;
  const claimed = await db.prepare("INSERT INTO mcp_counters (key, n, expires_at) VALUES (?, 1, ?) ON CONFLICT DO NOTHING RETURNING key").bind(claimKey, new Date(nowMs + CLAIM_KEPT_MS).toISOString()).first();
  return claimed ? claimKey : null;
}

async function mailAlerts(env: Env, db: DB, problems: OpenAlert[], warnings: OpenAlert[], nowMs: number) {
  const { RESEND_API_KEY: key, HEALTH_ALERT_TO: to, HEALTH_ALERT_FROM: from } = env;
  if (!key || !to || !from) return;
  const store = mcpDbOf(db);
  const claimKeyOf = (alert: OpenAlert) => `health-mail:${alert.key}`;
  const claimed: OpenAlert[] = [];
  // One that is refused stays unsent, and goes out when the time is over if it is still open then.
  for (const alert of [...problems, ...warnings]) {
    if (await claimUntil(store, claimKeyOf(alert), nowMs + (isWarning(alert) ? WARNING_REPEAT_MS : REPEAT_MS), nowMs)) claimed.push(alert);
  }
  if (!claimed.length) return;
  try {
    const email = alertEmail(claimed.filter((alert) => !isWarning(alert)), claimed.filter(isWarning));
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from, to: [to], ...email }),
      signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Resend answered ${response.status}`);
  } catch (error) {
    await db.execute(sql`DELETE FROM mcp_counters WHERE key IN (${sql.join(claimed.map((alert) => sql`${claimKeyOf(alert)}`), sql`, `)})`);
    throw error;
  }
  await markTold(db, claimed.map((alert) => alert.key), new Date(nowMs).toISOString());
}

// The bell rings once for a warning, also when its email has to be tried again.
async function pickUnrung(db: DB, due: OpenAlert[], nowMs: number): Promise<OpenAlert[]> {
  const store = mcpDbOf(db);
  const unrung: OpenAlert[] = [];
  for (const alert of due) if (await claimUntil(store, `health-bell:${alert.key}`, nowMs + WARNING_REPEAT_MS, nowMs)) unrung.push(alert);
  return unrung;
}

export async function sendHealthAlerts(env: Env, db: DB, nowMs = Date.now()) {
  const healthAlerts = schema.healthAlerts;
  const at = new Date(nowMs).toISOString();
  const { quiet } = await readMaintenanceCodes(env, nowMs);
  const { problems, warnings, findHeld, isStaffRead, isQuietAlert } = await readProblems(db, nowMs, quiet);
  const stored = await db.select().from(healthAlerts);
  const open = stored.filter((alert) => !isWarning(alert));
  const { fresh, unsent, fixed: gone } = alertChanges(open, problems, at);
  // What the browsers said could not be read: that fixes nothing.
  // Neither is a system under maintenance fixed because nobody looks at it.
  const fixed = gone.filter((alert) => !isQuietAlert(alert) && (isStaffRead || !alert.key.startsWith("staff:")));
  // Without mail set up nothing waits to be sent, so setting it up later starts clean.
  const isMailSetUp = Boolean(env.RESEND_API_KEY && env.HEALTH_ALERT_TO && env.HEALTH_ALERT_FROM);
  const added = fresh.length ? await db.insert(healthAlerts).values(fresh.map((alert) => ({ ...alert, emailedAt: isMailSetUp ? null : at }))).onConflictDoNothing().returning() : [];
  const cleared = fixed.length ? await db.delete(healthAlerts).where(inArray(healthAlerts.key, fixed.map((alert) => alert.key))).returning() : [];
  const { due, over } = await followWarnings(db, warnings, findHeld(stored), nowMs);
  // A warning nobody was told about ends without a word.
  await tellHealthHandlers(db, added, [...cleared, ...over.filter((alert) => alert.emailedAt)], await pickUnrung(db, due, nowMs), nowMs);
  if (!isMailSetUp && due.length) await markTold(db, due.map((alert) => alert.key), at);
  await mailAlerts(env, db, unsent, due, nowMs);
}
