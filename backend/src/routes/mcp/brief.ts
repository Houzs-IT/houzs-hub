// Each person gets a short-lived connector token of their own (revoked in `finally`); tools run through runToolAs.
// Nothing is emailed: the brief and alerts are hub notices, and the brief itself is built when the person opens it.
// Keys are claimed first: one brief notice per person per Malaysia day, one notice per alert per day.
import { Hono } from "hono";
import type { Context } from "hono";
import { getDb, type DB } from "../../db/client";
import type { DevApp } from "../../types";
import { hubOrigin } from "../../services/hub-origin";
import { mcpDbOf } from "../../services/mcp/db";
import { isMcpInner, MCP_INNER_HEADER } from "../../services/mcp/inner";
import { hasMcpAccess, issueTokens, revokeToken } from "../../services/mcp/store";
import { addHubNotice } from "../../services/hub-notices";
import {
  alertsToSend,
  buildBriefPage,
  computeAlerts,
  DEFAULT_SUBSCRIPTION,
  isMonday,
  mytNow,
  parseSubscriptionInput,
  pickTickWork,
  plusDays,
  thresholdsForDisplay,
  TICK_BUDGET_MS,
  type MytNow,
} from "../../services/mcp/proactive";
import {
  activeSubscribers,
  BRIEF_CLIENT_ID,
  claimKeys,
  ensureBriefClient,
  getSubscription,
  keysSentToday,
  logSend,
  markAlertChecked,
  pruneKeys,
  recentSends,
  releaseKey,
  saveSubscription,
  usersWithKey,
  type Subscriber,
} from "../../services/mcp/proactive-store";
import { isMcpAdmin, mcpIdentity, runToolAs, type McpCtx, type McpIdentity } from "./connector";

const app = new Hono<DevApp>();

export const SCHEDULE_WORDS =
  "Checked twice an hour (on the hour and the half hour). You are told the brief is ready on the first check at or after your time; alerts are checked 8:00 to 20:00 Malaysia time.";

const asMcp = (c: Context<DevApp>): McpCtx => c as unknown as McpCtx;

type Person = { userId: number; name: string };

// null = the person may no longer use the connector.
async function withPersonToken<T>(orm: DB, person: Person, fn: (identity: McpIdentity, token: string) => Promise<T>): Promise<T | null> {
  const store = mcpDbOf(orm);
  await ensureBriefClient(store);
  const issued = await issueTokens(store, person.userId, BRIEF_CLIENT_ID);
  try {
    const identity = await mcpIdentity(orm, issued.accessToken);
    if (!identity) return null;
    return await fn(identity, issued.accessToken);
  } finally {
    await revokeToken(store, issued.tokenId, null).catch(() => 0);
  }
}

type Built = { ok: true; subject: string; html: string; items: number } | { ok: false; message: string };

async function buildBrief(c: McpCtx, orm: DB, person: Person, identity: McpIdentity, token: string, now: MytNow, withGaps: boolean): Promise<Built> {
  const dailyBrief = await runToolAs(c, orm, identity, token, "daily_brief", {}, { log: true });
  if (!dailyBrief.ok) return { ok: false, message: `daily_brief: ${dailyBrief.message}` };
  let gaps: unknown = null;
  if (withGaps) {
    const gapsResult = await runToolAs(c, orm, identity, token, "data_gaps", {}, { log: true });
    gaps = gapsResult.ok ? gapsResult.value : null;
  }
  const origin = hubOrigin(c);
  const page = buildBriefPage({ brief: dailyBrief.value, gaps, name: person.name, date: now.day, origin, settingsUrl: `${origin}/ai-connector` });
  return { ok: true, ...page };
}

type PersonResult = { brief?: "ready" | "failed" | "already"; alerts?: number; alertError?: string; noAccess?: boolean };

const pathOf = (link: string, origin: string) => {
  const url = new URL(link, origin);
  return url.pathname + url.search;
};

async function runPerson(c: McpCtx, orm: DB, subscriber: Subscriber, now: MytNow, wantBrief: boolean, wantAlerts: boolean): Promise<PersonResult> {
  const out: PersonResult = {};
  const store = mcpDbOf(orm);
  const person: Person = { userId: subscriber.userId, name: subscriber.name };
  const origin = hubOrigin(c);
  const done = await withPersonToken(orm, person, async (identity, token) => {
    if (wantBrief) {
      const claimed = await claimKeys(store, subscriber.userId, ["brief"], now.day);
      if (!claimed.length) out.brief = "already";
      else {
        try {
          await addHubNotice(store, [subscriber.userId], `Your morning brief for ${now.day} is ready.`, "/ai-connector?brief=1");
          await logSend(store, { userId: subscriber.userId, kind: "brief", day: now.day, items: 0, status: "in the hub", note: "" });
          out.brief = "ready";
        } catch (error) {
          // Release the claim so a later tick today can retry.
          await releaseKey(store, subscriber.userId, "brief", now.day).catch(() => {});
          await logSend(store, { userId: subscriber.userId, kind: "brief", day: now.day, items: 0, status: "failed", note: error instanceof Error ? error.message : String(error) });
          out.brief = "failed";
        }
      }
    }
    if (wantAlerts) {
      try {
        // System health is not repeated here: those who may see it get its notices already.
        const overdue = await runToolAs(c, orm, identity, token, "tickets_overdue", {}, { log: false });
        const alerts = computeAlerts({ overdue: overdue.ok ? overdue.value : null, origin });
        const fresh = alertsToSend(alerts, await keysSentToday(store, subscriber.userId, now.day));
        const claimedKeys = new Set(await claimKeys(store, subscriber.userId, fresh.map((a) => a.key), now.day));
        const send = fresh.filter((a) => claimedKeys.has(a.key));
        for (const alert of send) {
          try {
            await addHubNotice(store, [subscriber.userId], `${alert.title}. ${alert.detail}`, pathOf(alert.link, origin));
          } catch (error) {
            await releaseKey(store, subscriber.userId, alert.key, now.day).catch(() => {});
            throw error;
          }
        }
        if (send.length) await logSend(store, { userId: subscriber.userId, kind: "alert", day: now.day, items: send.length, status: "in the hub", note: [...new Set(send.map((a) => a.kind))].join(",") });
        out.alerts = send.length;
      } catch (error) {
        out.alertError = (error instanceof Error ? error.message : String(error)).slice(0, 120);
      } finally {
        await markAlertChecked(store, subscriber.userId).catch(() => {});
      }
    }
    return true;
  });
  if (done === null) out.noAccess = true;
  return out;
}

app.post("/tick", async (c) => {
  if (!isMcpInner(c.req.header(MCP_INNER_HEADER))) return c.json({ error: "Not found" }, 404);
  const startedAtMs = Date.now();
  const now = mytNow(startedAtMs);
  const orm = getDb(c.env);
  const store = mcpDbOf(orm);
  const subs = await activeSubscribers(store);
  const work = pickTickWork(subs, now, await usersWithKey(store, "brief", now.day), startedAtMs);
  const byId = new Map<number, { subscriber: Subscriber; brief: boolean; alerts: boolean }>();
  for (const subscriber of work.briefs) byId.set(subscriber.userId, { subscriber, brief: true, alerts: false });
  for (const subscriber of work.alerts) byId.set(subscriber.userId, { subscriber, brief: byId.get(subscriber.userId)?.brief ?? false, alerts: true });
  const counts = { briefsReady: 0, briefsFailed: 0, alertPeople: 0, alertLines: 0, alertErrors: 0, noAccess: 0, peopleDone: 0, peopleDeferred: 0 };
  for (const { subscriber, brief, alerts } of byId.values()) {
    if (Date.now() - startedAtMs > TICK_BUDGET_MS) {
      counts.peopleDeferred += 1;
      continue;
    }
    try {
      const personResult = await runPerson(asMcp(c), orm, subscriber, now, brief, alerts);
      if (personResult.brief === "ready") counts.briefsReady += 1;
      if (personResult.brief === "failed") counts.briefsFailed += 1;
      if (personResult.alerts) {
        counts.alertPeople += 1;
        counts.alertLines += personResult.alerts;
      }
      if (personResult.alertError) counts.alertErrors += 1;
      if (personResult.noAccess) counts.noAccess += 1;
    } catch (error) {
      console.warn("[proactive] person failed:", error instanceof Error ? error.message : String(error));
      counts.alertErrors += 1;
    }
    counts.peopleDone += 1;
  }
  if (now.minutes < 30) await pruneKeys(store, plusDays(now.day, -7)).catch(() => {});
  return c.json({ ok: true, subscribers: subs.length, ...counts, ms: Date.now() - startedAtMs });
});

const me = new Hono<DevApp>();
me.use("*", async (c, next) => {
  if (c.get("viaMcp")) return c.json({ error: "Not available through the AI connector" }, 403);
  await next();
});

const personOf = (c: Context<DevApp>): Person => ({ userId: c.get("user").id, name: c.get("user").name });
const allowedFor = (c: Context<DevApp>) => hasMcpAccess(mcpDbOf(c.get("db")), c.get("user").id, isMcpAdmin(c.get("user")));
const NOT_ALLOWED = "AI Connector is not turned on for your account. Ask for access first.";

me.get("/", async (c) => {
  const person = personOf(c);
  const store = mcpDbOf(c.get("db"));
  const allowed = await allowedFor(c);
  const sub = await getSubscription(store, person.userId);
  return c.json({
    allowed,
    saved: !!sub,
    subscription: sub ?? { userId: person.userId, ...DEFAULT_SUBSCRIPTION },
    thresholds: thresholdsForDisplay(),
    schedule: SCHEDULE_WORDS,
    recent: allowed ? await recentSends(store, person.userId, 10) : [],
  });
});

me.put("/", async (c) => {
  const person = personOf(c);
  if (!(await allowedFor(c))) return c.json({ error: NOT_ALLOWED }, 403);
  const parsed = parseSubscriptionInput(await c.req.json().catch(() => null), person.userId);
  if (!parsed.ok) return c.json({ error: parsed.error }, 400);
  await saveSubscription(mcpDbOf(c.get("db")), parsed.value);
  return c.json({ subscription: parsed.value });
});

me.get("/preview", async (c) => {
  const person = personOf(c);
  if (!(await allowedFor(c))) return c.json({ error: NOT_ALLOWED }, 403);
  const now = mytNow();
  const orm = c.get("db");
  const built = await withPersonToken(orm, person, (identity, token) => buildBrief(asMcp(c), orm, person, identity, token, now, c.req.query("gaps") === "1" || isMonday(now)));
  if (!built || !built.ok) return c.json({ error: `The brief could not be built: ${built ? built.message : NOT_ALLOWED}` }, 502);
  return c.json({ subject: built.subject, html: built.html, items: built.items });
});

app.route("/me", me);

export default app;
