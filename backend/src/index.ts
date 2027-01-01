import { and, eq, lt } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "./db/client";
import maintenanceState from "./routes/maintenance";
import mcp, { setMcpApp } from "./routes/mcp";
import portal from "./routes/portal";
import sys from "./routes/sys";
import { MCP_INNER_HEADER, mcpInnerSecret } from "./services/mcp/inner";
import { sendDueReminders } from "./services/meetings/meeting-mail";
import { notifyTicketsChanged } from "./live";
import { answerHubHealth, runHealthChecks } from "./services/health";
import { answerAlarmHealth } from "./services/health/alarm-watch";
import { checkBackupAge } from "./services/health/backup-age";
import { sendHealthAlerts } from "./services/health/alerts";
import { syncEgress } from "./services/health/cost-watch";
import { checkDatabases } from "./services/health/database-check";
import { sendDailyDigest } from "./services/health/digest";
import { checkDomainExpiry, sendHubReport } from "./services/health/domain-expiry";
import { watched } from "./services/health/job-failures";
import { rollUpYesterday } from "./services/health/rollup";
import { tellLateTickets } from "./services/ticket-late";
import { nowIso } from "./services/tickets";
import type { Env } from "./types";
import { securityHeaders } from "./middleware/security-headers";
import { syncAnthropicCosts, UsageSetupError } from "./services/anthropic-usage";
import { auditManyAs, auditRequests, CRON_ACTOR } from "./services/audit";
import { deleteOldPageSpeed } from "./services/page-speed";
import { kickMailSyncs, MAIL_SYNC_TARGETS } from "./services/mail-sync-kick";
import { readMaintenanceCodes } from "./services/maintenance/health-codes";
import { runMaintenanceRound } from "./services/maintenance/reminders";

export { LiveRoom } from "./live";
export { MaintenanceSwitch } from "./maintenance";

const app = new Hono<{ Bindings: Env }>();

app.use("/api/*", securityHeaders);
app.use("/.well-known/*", securityHeaders);
app.get("/api/health", (c) => answerHubHealth(getDb(c.env)));
app.get("/api/health/alarms", (c) => answerAlarmHealth(getDb(c.env)));
app.route("/api/system-upgrade", maintenanceState);
app.use("/api/*", auditRequests);
app.route("/api/v1/sys", sys);
app.route("/api/v1", portal);
app.route("/", mcp);
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

// The AI Connector re-enters the assembled app in-process for its reads.
setMcpApp(app as unknown as Parameters<typeof setMcpApp>[0]);

const AUTO_CLOSE_DAYS = 7;

async function autoCloseResolved(env: Env) {
  const db = getDb(env);
  const tickets = schema.tickets;
  const cutoff = new Date(Date.now() - AUTO_CLOSE_DAYS * 86400_000).toISOString();
  const closedAt = nowIso();
  const closedTickets = await db
    .update(tickets)
    .set({ status: "closed", closedAt, lastPublicActivityAt: closedAt, lastPublicActor: "system", updatedAt: closedAt })
    .where(and(eq(tickets.status, "resolved"), lt(tickets.resolvedAt, cutoff)))
    .returning({ id: tickets.id, code: tickets.code });
  if (!closedTickets.length) return;

  const events = closedTickets.map(({ id }) => ({
    ticketId: id,
    kind: "status" as const,
    visibility: "public" as const,
    authorKind: "system" as const,
    authorName: "System",
    body: `Closed automatically after ${AUTO_CLOSE_DAYS} days in Resolved.`,
    fromValue: "resolved",
    toValue: "closed",
    createdAt: closedAt,
  }));
  // Chunked: one statement can carry ~65k parameters, and a run after a long outage could close thousands.
  for (let i = 0; i < events.length; i += 1000) await db.insert(schema.ticketEvents).values(events.slice(i, i + 1000));
  await auditManyAs(db, CRON_ACTOR, closedTickets.map(({ code }) => ({ entity: "ticket", entityId: code, action: "status", before: { status: "resolved" }, after: { status: "closed" }, note: `Closed automatically after ${AUTO_CLOSE_DAYS} days in Resolved` })));
  await notifyTicketsChanged(env.LIVE);
}

// The run's other work calls out too. The database questions wait for it, but not for long, so no question stands in line inside the hub.
const OTHER_WORK_MS = 20_000;

async function waitForOtherWork(otherWork: Promise<unknown>[]) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled(otherWork), new Promise((resolve) => (timer = setTimeout(resolve, OTHER_WORK_MS)))]);
  clearTimeout(timer ?? null);
}

// The database part comes last and catches its own errors: the page checks, the report and their alarms are done by then.
async function checkSystems(env: Env, db: ReturnType<typeof getDb>, scheduledTime: number, otherWork: Promise<unknown>[]) {
  const checkedRows = await runHealthChecks(db, env.HUB_ORIGIN);
  // Before the alerts, so they read it; a failure here must not stop them.
  await sendHubReport(db, scheduledTime).catch((error) => console.error("[hub-report]", error));
  await sendHealthAlerts(env, db).catch((error) => console.error("[health]", error));
  await waitForOtherWork(otherWork);
  await checkDatabases(env, db, checkedRows).catch((error) => console.error("[health-database]", error));
  await watched(db, "alarms", () => sendHealthAlerts(env, db));
}

export default {
  fetch: app.fetch,
  // One 5-minute cron avoids extra triggers on the account quota; auto-close, cost read and health summary run daily at 02:00 UTC.
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext) {
    const db = getDb(env);
    const otherWork: Promise<unknown>[] = [];
    const startOtherWork = (work: Promise<unknown>) => {
      otherWork.push(work);
      ctx.waitUntil(work);
    };
    const systemsChecked = checkSystems(env, db, event.scheduledTime, otherWork).catch((error) => console.error("[health]", error));
    ctx.waitUntil(systemsChecked);
    startOtherWork(watched(db, "maintenance", () => runMaintenanceRound(env)));
    startOtherWork(watched(db, "meetingMail", () => sendDueReminders(env, getDb(env))));
    // Start each ERP's Mail Sync workflow; GitHub's own schedule for it runs hours late (services/mail-sync-kick.ts).
    startOtherWork(
      watched(db, "mailSync", async () => {
        const { closed } = await readMaintenanceCodes(env, Date.now());
        const openTargets = MAIL_SYNC_TARGETS.filter((target) => !closed.has(target.system));
        const kickResults = await kickMailSyncs({ GH_DISPATCH_TOKEN_HOUZS_CENTURY: env.GH_DISPATCH_TOKEN_HOUZS_CENTURY, GH_DISPATCH_TOKEN_HOUZS_IT: env.GH_DISPATCH_TOKEN_HOUZS_IT }, openTargets, fetch);
        const refused = kickResults.filter((kick) => kick.status !== 204 && kick.status !== "no-token");
        if (refused.length) throw new Error(refused.map((kick) => `${kick.system}: ${kick.status} ${kick.detail ?? ""}`).join("; "));
      }),
    );
    const scheduledAt = new Date(event.scheduledTime);
    // Twice an hour: late tickets, morning briefs and urgent alerts, then the group report (acts only on the 1st from 09:00 Malaysia).
    // In-process calls with this isolate's inner secret, so nobody outside can fire them.
    if (scheduledAt.getUTCMinutes() % 30 < 5) {
      const origin = (env.HUB_ORIGIN || "https://support.houzscentury.com").replace(/\/+$/, "");
      const tick = async (path: string) => {
        const response = await app.fetch(new Request(`${origin}${path}`, { method: "POST", headers: { [MCP_INNER_HEADER]: mcpInnerSecret() } }), env, ctx);
        if (!response.ok) throw new Error(`${path} ${response.status} ${(await response.text()).slice(0, 200)}`);
      };
      const briefsSent = watched(db, "briefs", () => tick("/api/v1/ai-brief/tick"));
      startOtherWork(briefsSent);
      // Once a month the report calls every system at the same time, for minutes: it starts after the database questions, or they would stand in line behind it.
      ctx.waitUntil(briefsSent.then(() => systemsChecked).then(() => watched(db, "groupReport", () => tick("/api/v1/group-report/tick"))));
      startOtherWork(watched(db, "lateTickets", () => tellLateTickets(getDb(env))));
    }
    if (scheduledAt.getUTCMinutes() < 5) {
      startOtherWork(watched(db, "backupAge", () => checkBackupAge(db, { GH_DISPATCH_TOKEN_HOUZS_CENTURY: env.GH_DISPATCH_TOKEN_HOUZS_CENTURY, GH_DISPATCH_TOKEN_HOUZS_IT: env.GH_DISPATCH_TOKEN_HOUZS_IT }, fetch, event.scheduledTime)));
    }
    // The daily look-up is below; a name that could not be read then is asked for again every hour.
    if (scheduledAt.getUTCHours() !== 2 && scheduledAt.getUTCMinutes() < 5) {
      startOtherWork(checkDomainExpiry(db, event.scheduledTime, true).catch((error) => console.error("[domain-expiry]", error)));
    }
    if (scheduledAt.getUTCHours() === 2 && scheduledAt.getUTCMinutes() < 5) {
      startOtherWork(watched(db, "autoClose", () => autoCloseResolved(env)));
      // The summary still goes out when the rollup fails: it then says it cannot tell how yesterday went.
      startOtherWork(
        watched(db, "rollup", () => rollUpYesterday(db, event.scheduledTime))
          .then(() => watched(db, "digest", () => sendDailyDigest(env, db, event.scheduledTime)))
          .then(() => checkDomainExpiry(db, event.scheduledTime))
          .catch((error) => console.error("[domain-expiry]", error)),
      );
      startOtherWork(watched(db, "pageSpeed", () => deleteOldPageSpeed(db)));
      // No admin key yet is normal until it is set up; anything else is a failure.
      startOtherWork(
        watched(db, "aiCosts", () =>
          syncAnthropicCosts(env, getDb(env)).catch((error) => {
            if (!(error instanceof UsageSetupError)) throw error;
          }),
        ),
      );
      startOtherWork(watched(db, "egress", () => syncEgress(env, getDb(env), event.scheduledTime)));
    }
  },
} satisfies ExportedHandler<Env>;
