import { asc, gte } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { Env } from "../../types";
import { addHubNotice } from "../hub-notices";
import { sendMail } from "../mailer";
import { mcpDbOf } from "../mcp/db";
import { escapeHtml } from "../mcp/html";
import { mytNow, plusDays } from "../mcp/proactive";
import { findUsersWith } from "../users-with-perm";
import { claimDailyMail } from "./alerts";
import { readDaysWithEvents } from "./day-events";
import { buildDigest } from "./digest-words";
import { readLatestReports } from "./latest-reports";
import { readNeedsOptimizing } from "./optimize";
import { listSystemSignals } from "./signals";
import { readStaffSignalsOrNone } from "./staff-waits";
import { splitOpenAlerts } from "./warnings";

const HEALTH_PAGE = "https://support.houzscentury.com/health";

// Yesterday's rollup and what is open right now: a hub notice to everyone who sees System health, and one email.
export async function sendDailyDigest(env: Env, db: DB, nowMs = Date.now()) {
  const day = plusDays(mytNow(nowMs).day, -1);
  const [rows, allTargets, openAlerts] = await Promise.all([
    readDaysWithEvents(db, day, day),
    db.select().from(schema.healthTargets).orderBy(asc(schema.healthTargets.sort)),
    db.select().from(schema.healthAlerts).orderBy(asc(schema.healthAlerts.since)),
  ]);
  const targets = allTargets.filter((target) => target.active);
  const checkedIds = new Set(rows.map((row) => row.targetId));
  const unchecked = targets.filter((target) => !checkedIds.has(target.id)).map((target) => target.name);
  // Mondays only, and never in the way of the summary itself.
  const optimizing =
    mytNow(nowMs).weekday === 1
      ? await readNeedsOptimizing(db, nowMs).catch((error) => {
          console.error("[health-optimize]", error);
          return [];
        })
      : [];
  // What is not watched is extra: the summary goes out even when this cannot be read.
  const probesSince = new Date(nowMs - 86_400_000).toISOString();
  const coverage = await Promise.all([
    readLatestReports(db),
    db.select({ code: schema.systems.code, name: schema.systems.name }).from(schema.systems),
    db
      .select({ targetId: schema.healthChecks.targetId, checkedAt: schema.healthChecks.checkedAt, ok: schema.healthChecks.ok, ms: schema.healthChecks.ms, dbAsked: schema.healthChecks.dbAsked, dbFailed: schema.healthChecks.dbFailed, dbMs: schema.healthChecks.dbMs, dbError: schema.healthChecks.dbError })
      .from(schema.healthChecks)
      .where(gte(schema.healthChecks.checkedAt, probesSince)),
    readStaffSignalsOrNone(db, nowMs),
  ])
    .then(([reports, systems, probes, staff]) => listSystemSignals(allTargets, reports, systems, probes, staff, nowMs))
    .catch((error) => {
      console.error("[health-signals]", error);
      return [];
    });
  const digest = buildDigest({ day, rows, ...splitOpenAlerts(openAlerts), unchecked, optimizing, coverage });

  const store = mcpDbOf(db);
  if (await claimDailyMail(store, "daily-notice", nowMs)) {
    await addHubNotice(store, await findUsersWith(db, "health_view", "health_edit"), digest.notice, "/health");
  }

  const to = env.HEALTH_ALERT_TO;
  if (!env.RESEND_API_KEY || !to) return;
  const claimKey = await claimDailyMail(store, "daily-summary", nowMs);
  if (!claimKey) return;
  const text = `${digest.text}\n\nSystem health: ${HEALTH_PAGE}`;
  try {
    const mailResult = await sendMail(env, { to, subject: digest.subject, text, html: `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>` });
    if (!mailResult.sent) throw new Error(mailResult.reason);
  } catch (error) {
    await store.prepare("DELETE FROM mcp_counters WHERE key = ?").bind(claimKey).run();
    throw error;
  }
}
