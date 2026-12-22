// Each person gets a short-lived connector token of their own (revoked in `finally`); tools run through runToolAs.
// Keys are claimed before building or sending: one brief per person per Malaysia day; email bodies are never logged.
import { Hono } from "hono";
import type { Context } from "hono";
import { getDb, type DB } from "../../db/client";
import type { DevApp } from "../../types";
import { mcpDbOf } from "../../services/mcp/db";
import { isMcpInner, MCP_INNER_HEADER } from "../../services/mcp/inner";
import { hasMcpAccess, issueTokens, revokeToken } from "../../services/mcp/store";
import { mailConfigured, sendMail } from "../../services/mailer";
import {
  alertsToSend,
  buildAlertEmail,
  buildBriefEmail,
  computeAlerts,
  DEFAULT_SUBSCRIPTION,
  escapeHtml,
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
  unsubscribeToken,
  unsubscribeWithToken,
  usersWithKey,
  type Subscriber,
} from "../../services/mcp/proactive-store";
import { isMcpAdmin, mcpIdentity, runToolAs, type McpCtx, type McpIdentity } from "./connector";

const app = new Hono<DevApp>();

export const SCHEDULE_WORDS =
  "Checked twice an hour (on the hour and the half hour). Briefs go out on the first check at or after your time; alerts are checked 8:00 to 20:00 Malaysia time.";

const asMcp = (c: Context<DevApp>): McpCtx => c as unknown as McpCtx;

export function hubOrigin(c: Context<DevApp> | McpCtx): string {
  const configuredOrigin = (c.env.HUB_ORIGIN ?? "").replace(/\/+$/, "");
  return /^https:\/\//.test(configuredOrigin) ? configuredOrigin : new URL(c.req.url).origin;
}

type Person = { userId: number; name: string; email: string };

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

const settingsUrl = (origin: string) => `${origin}/ai-connector`;
const unsubUrl = (origin: string, unsubscribeTokenValue: string) => (unsubscribeTokenValue ? `${origin}/api/v1/ai-brief/unsubscribe?t=${encodeURIComponent(unsubscribeTokenValue)}` : "");

type Built = { ok: true; subject: string; html: string; text: string; items: number } | { ok: false; message: string };

async function buildBrief(c: McpCtx, orm: DB, person: Person, identity: McpIdentity, token: string, now: MytNow, opts: { withGaps: boolean; test?: boolean }): Promise<Built> {
  const dailyBrief = await runToolAs(c, orm, identity, token, "daily_brief", {}, { log: true });
  if (!dailyBrief.ok) return { ok: false, message: `daily_brief: ${dailyBrief.message}` };
  let gaps: unknown = null;
  if (opts.withGaps) {
    const gapsResult = await runToolAs(c, orm, identity, token, "data_gaps", {}, { log: true });
    gaps = gapsResult.ok ? gapsResult.value : null;
  }
  const origin = hubOrigin(c);
  const mail = buildBriefEmail({
    brief: dailyBrief.value,
    gaps,
    name: person.name,
    date: now.day,
    origin,
    settingsUrl: settingsUrl(origin),
    unsubscribeUrl: unsubUrl(origin, await unsubscribeToken(mcpDbOf(orm), person.userId)),
    test: opts.test,
  });
  return { ok: true, ...mail };
}

type PersonResult = { brief?: "sent" | "failed" | "already"; alerts?: number; alertError?: string; noAccess?: boolean };

async function runPerson(c: McpCtx, orm: DB, subscriber: Subscriber, now: MytNow, wantBrief: boolean, wantAlerts: boolean): Promise<PersonResult> {
  const out: PersonResult = {};
  const store = mcpDbOf(orm);
  const person: Person = { userId: subscriber.userId, name: subscriber.name, email: subscriber.email };
  const origin = hubOrigin(c);
  const done = await withPersonToken(orm, person, async (identity, token) => {
    if (wantBrief) {
      const claimed = await claimKeys(store, subscriber.userId, ["brief"], now.day);
      if (!claimed.length) out.brief = "already";
      else {
        try {
          const built = await buildBrief(c, orm, person, identity, token, now, { withGaps: isMonday(now) });
          if (!built.ok) throw new Error(built.message);
          const mailResult = await sendMail(c.env, { to: subscriber.email, subject: built.subject, html: built.html, text: built.text });
          if (!mailResult.sent) throw new Error(mailResult.reason);
          await logSend(store, { userId: subscriber.userId, kind: "brief", day: now.day, items: built.items, status: "sent", note: isMonday(now) ? "with data gaps" : "" });
          out.brief = "sent";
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
        const health = identity.user.perms.includes("health_view");
        const [overdue, healthSummary] = await Promise.all([
          runToolAs(c, orm, identity, token, "tickets_overdue", {}, { log: false }),
          health ? runToolAs(c, orm, identity, token, "health_summary", {}, { log: false }) : Promise.resolve(null),
        ]);
        const alerts = computeAlerts({ overdue: overdue.ok ? overdue.value : null, health: healthSummary && healthSummary.ok ? healthSummary.value : null, origin });
        const fresh = alertsToSend(alerts, await keysSentToday(store, subscriber.userId, now.day));
        const claimedKeys = new Set(await claimKeys(store, subscriber.userId, fresh.map((a) => a.key), now.day));
        const send = fresh.filter((a) => claimedKeys.has(a.key));
        if (send.length) {
          const mail = buildAlertEmail({ alerts: send, name: subscriber.name, date: now.day, settingsUrl: settingsUrl(origin), unsubscribeUrl: unsubUrl(origin, await unsubscribeToken(store, subscriber.userId)) });
          const mailResult = await sendMail(c.env, { to: subscriber.email, ...mail });
          if (!mailResult.sent) {
            for (const a of send) await releaseKey(store, subscriber.userId, a.key, now.day).catch(() => {});
            throw new Error(mailResult.reason);
          }
          await logSend(store, { userId: subscriber.userId, kind: "alert", day: now.day, items: send.length, status: "sent", note: [...new Set(send.map((a) => a.kind))].join(",") });
        }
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
  if (!mailConfigured(c.env)) return c.json({ ok: true, skipped: "Email is not set up (no RESEND_API_KEY)." });
  const startedAtMs = Date.now();
  const now = mytNow(startedAtMs);
  const orm = getDb(c.env);
  const store = mcpDbOf(orm);
  const subs = await activeSubscribers(store);
  const work = pickTickWork(subs, now, await usersWithKey(store, "brief", now.day), startedAtMs);
  const byId = new Map<number, { subscriber: Subscriber; brief: boolean; alerts: boolean }>();
  for (const subscriber of work.briefs) byId.set(subscriber.userId, { subscriber, brief: true, alerts: false });
  for (const subscriber of work.alerts) byId.set(subscriber.userId, { subscriber, brief: byId.get(subscriber.userId)?.brief ?? false, alerts: true });
  const counts = { briefsSent: 0, briefsFailed: 0, alertEmails: 0, alertLines: 0, alertErrors: 0, noAccess: 0, peopleDone: 0, peopleDeferred: 0 };
  for (const { subscriber, brief, alerts } of byId.values()) {
    if (Date.now() - startedAtMs > TICK_BUDGET_MS) {
      counts.peopleDeferred += 1;
      continue;
    }
    try {
      const personResult = await runPerson(asMcp(c), orm, subscriber, now, brief, alerts);
      if (personResult.brief === "sent") counts.briefsSent += 1;
      if (personResult.brief === "failed") counts.briefsFailed += 1;
      if (personResult.alerts) {
        counts.alertEmails += 1;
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

function plainPage(title: string, inner: string, status: 200 | 400 = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;background:#F4F5F7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1F2328">
<main style="max-width:480px;margin:48px auto;padding:24px;background:#fff;border:1px solid #D0D7DE;border-radius:12px">${inner}</main></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}

const BAD_LINK = `<h1 style="font-size:20px">This link is not valid</h1><p>Change your email settings on the AI Connector page in Houzs IT Hub.</p>`;

app.get("/unsubscribe", (c) => {
  const unsubscribeTokenValue = c.req.query("t") ?? "";
  if (!/^[A-Za-z0-9_-]{32}$/.test(unsubscribeTokenValue)) return plainPage("Link not valid", BAD_LINK, 400);
  return plainPage(
    "Unsubscribe",
    `<h1 style="font-size:20px;margin:0 0 8px">Stop IT Hub emails?</h1><p style="color:#57606A">This turns off your morning brief and urgent alerts. You can turn them on again on the AI Connector page.</p>
<form method="post" action="/api/v1/ai-brief/unsubscribe"><input type="hidden" name="t" value="${escapeHtml(unsubscribeTokenValue)}"><button type="submit" style="height:44px;padding:0 20px;border:0;border-radius:8px;background:#1F6FEB;color:#fff;font-size:15px;font-weight:600;cursor:pointer">Unsubscribe</button></form>`,
  );
});

app.post("/unsubscribe", async (c) => {
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
  const unsubscribeTokenValue = typeof form.t === "string" ? form.t : "";
  const store = mcpDbOf(getDb(c.env));
  const userId = await unsubscribeWithToken(store, unsubscribeTokenValue);
  if (!userId) return plainPage("Link not valid", BAD_LINK, 400);
  await logSend(store, { userId, kind: "brief", day: mytNow().day, items: 0, status: "skipped", note: "unsubscribed by email link" });
  return plainPage("Unsubscribed", `<h1 style="font-size:20px;margin:0 0 8px">You are unsubscribed</h1><p style="color:#57606A">No more morning briefs or alerts. Turn them on again any time on the AI Connector page.</p>`);
});

const me = new Hono<DevApp>();
me.use("*", async (c, next) => {
  if (c.get("viaMcp")) return c.json({ error: "Not available through the AI connector" }, 403);
  await next();
});

const personOf = (c: Context<DevApp>): Person => {
  const user = c.get("user");
  return { userId: user.id, name: user.name, email: (user.email ?? "").trim() };
};
const allowedFor = (c: Context<DevApp>) => hasMcpAccess(mcpDbOf(c.get("db")), c.get("user").id, isMcpAdmin(c.get("user")));
const NOT_ALLOWED = "AI Connector is not turned on for your account. Ask for access first.";

me.get("/", async (c) => {
  const person = personOf(c);
  const store = mcpDbOf(c.get("db"));
  const allowed = await allowedFor(c);
  const sub = await getSubscription(store, person.userId);
  return c.json({
    allowed,
    email: person.email,
    mailReady: mailConfigured(c.env),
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
  if ((parsed.value.briefEnabled || parsed.value.alertsEnabled) && !person.email.includes("@")) return c.json({ error: "Your hub account has no email address. Ask an admin to add one first." }, 400);
  await saveSubscription(mcpDbOf(c.get("db")), parsed.value);
  return c.json({ subscription: parsed.value });
});

me.get("/preview", async (c) => {
  const person = personOf(c);
  if (!(await allowedFor(c))) return c.json({ error: NOT_ALLOWED }, 403);
  const now = mytNow();
  const orm = c.get("db");
  const built = await withPersonToken(orm, person, (identity, token) => buildBrief(asMcp(c), orm, person, identity, token, now, { withGaps: c.req.query("gaps") === "1" || isMonday(now) }));
  if (!built || !built.ok) return c.json({ error: `The brief could not be built: ${built ? built.message : NOT_ALLOWED}` }, 502);
  return c.json({ subject: built.subject, html: built.html, items: built.items });
});

me.post("/test", async (c) => {
  const person = personOf(c);
  if (!(await allowedFor(c))) return c.json({ error: NOT_ALLOWED }, 403);
  if (!mailConfigured(c.env)) return c.json({ error: "Email is not set up on the hub yet (no RESEND_API_KEY), so nothing can be sent." }, 503);
  if (!person.email.includes("@")) return c.json({ error: "Your hub account has no email address." }, 400);
  const store = mcpDbOf(c.get("db"));
  const now = mytNow();
  const bucket = `brief_test:${now.hhmm.slice(0, 4)}`; // HH:M, so one per 10 minutes
  if (!(await claimKeys(store, person.userId, [bucket], now.day)).length) return c.json({ error: "A test brief was sent in the last few minutes. Check your inbox, or try again in 10 minutes." }, 429);
  // The email needs a saved subscription for its unsubscribe link.
  if (!(await getSubscription(store, person.userId))) await saveSubscription(store, { userId: person.userId, ...DEFAULT_SUBSCRIPTION });
  const orm = c.get("db");
  const built = await withPersonToken(orm, person, (identity, token) => buildBrief(asMcp(c), orm, person, identity, token, now, { withGaps: true, test: true }));
  const fail = async (message: string) => {
    await releaseKey(store, person.userId, bucket, now.day).catch(() => {});
    await logSend(store, { userId: person.userId, kind: "brief_test", day: now.day, items: 0, status: "failed", note: message });
    return c.json({ error: message }, 502);
  };
  if (!built || !built.ok) return fail(`The brief could not be built: ${built ? built.message : NOT_ALLOWED}`);
  // Own address only, never a typed one.
  const mailResult = await sendMail(c.env, { to: person.email, subject: built.subject, html: built.html, text: built.text });
  if (!mailResult.sent) return fail(mailResult.reason);
  await logSend(store, { userId: person.userId, kind: "brief_test", day: now.day, items: built.items, status: "sent", note: "with data gaps" });
  return c.json({ sentTo: person.email, items: built.items });
});

app.route("/me", me);

export default app;
