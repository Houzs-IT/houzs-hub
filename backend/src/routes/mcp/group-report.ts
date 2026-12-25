// Figures come via the admin's own OAuth grant; tokens are AES-GCM sealed (GROUP_REPORT_KEY), never logged.
import { Hono } from "hono";
import type { Context } from "hono";
import { getDb } from "../../db/client";
import { devAuth } from "../../middleware/dev-auth";
import { sameOriginWrites } from "../../middleware/same-origin";
import type { DevApp, Env } from "../../types";
import { mcpDbOf, type McpDb } from "../../services/mcp/db";
import { isMcpInner, MCP_INNER_HEADER } from "../../services/mcp/inner";
import { hubOrigin } from "../../services/hub-origin";
import { sha256Hex } from "../../services/mcp/store";
import { audit } from "../../services/audit";
import { mailConfigured, sendMail } from "../../services/mailer";
import { keyConfigured, seal, unseal } from "../../services/mcp/group-crypto";
import { authorizeUrl, callTool, discover, exchangeCode, McpClientError, pkcePair, randomString, refreshAccess, registerClient } from "../../services/mcp/client";
import {
  answerOf,
  buildGroupReport,
  GROUP_SYSTEMS,
  monthLabel,
  monthlyDue,
  movedRefusal,
  renderReportHtml,
  renderReportText,
  OFF_NOTE,
  systemByKey,
  systemsInReport,
  validReportMonth,
  type GroupReport,
  type GroupSystem,
  type Outcome,
} from "../../services/mcp/group-report";

export const GROUP_REPORT_PERMISSION = "roles";
const PENDING_TTL_MS = 10 * 60_000;
const R2_PREFIX = "group-reports/";

type Row = Record<string, unknown>;
const readText = (row: Row | null | undefined, key: string) => (row && row[key] !== null && row[key] !== undefined ? (row[key] instanceof Date ? (row[key] as Date).toISOString() : String(row[key])) : "");

const app = new Hono<DevApp>();

type Conn = { system: string; userId: number; mcpUrl: string; clientId: string; tokenEndpoint: string; accessEnc: string; accessExpiresAt: string; refreshEnc: string };

async function connections(db: McpDb): Promise<Conn[]> {
  const connectionRows = await db.prepare("SELECT * FROM group_report_connections").all<Row>();
  const usedKeys = new Set(systemsInReport().map((sys) => sys.key));
  return connectionRows.results.filter((x) => usedKeys.has(readText(x, "system"))).map((x) => ({
    system: readText(x, "system"),
    userId: Number(x.user_id),
    mcpUrl: readText(x, "mcp_url"),
    clientId: readText(x, "client_id"),
    tokenEndpoint: readText(x, "token_endpoint"),
    accessEnc: readText(x, "access_enc"),
    accessExpiresAt: readText(x, "access_expires_at"),
    refreshEnc: readText(x, "refresh_enc"),
  }));
}

async function noteError(db: McpDb, system: string, message: string | null) {
  await db.prepare("UPDATE group_report_connections SET last_error = ?, last_used_at = ? WHERE system = ?").bind(message ? message.slice(0, 300) : null, new Date().toISOString(), system).run();
}

async function accessToken(env: Env, db: McpDb, connection: Conn, force = false): Promise<string> {
  const key = env.GROUP_REPORT_KEY!;
  if (!force && connection.accessEnc && Date.parse(connection.accessExpiresAt) > Date.now() + 60_000) return unseal(key, connection.accessEnc, `${connection.system}:access`);
  if (!connection.refreshEnc) throw new McpClientError("The sign-in has expired: connect this system again.", "invalid_grant");
  const tokens = await refreshAccess({ tokenEndpoint: connection.tokenEndpoint, refreshToken: await unseal(key, connection.refreshEnc, `${connection.system}:refresh`), clientId: connection.clientId, resource: connection.mcpUrl }, fetch);
  const accessEnc = await seal(key, tokens.accessToken, `${connection.system}:access`);
  const refreshEnc = tokens.refreshToken ? await seal(key, tokens.refreshToken, `${connection.system}:refresh`) : connection.refreshEnc;
  await db.prepare("UPDATE group_report_connections SET access_enc = ?, access_expires_at = ?, refresh_enc = ? WHERE system = ?").bind(accessEnc, tokens.expiresAt, refreshEnc, connection.system).run();
  Object.assign(connection, { accessEnc, accessExpiresAt: tokens.expiresAt, refreshEnc });
  return tokens.accessToken;
}

async function askSystem(env: Env, db: McpDb, sys: GroupSystem, conn: Conn, month: string): Promise<Record<string, Outcome>> {
  const out: Record<string, Outcome> = {};
  try {
    const moved = movedRefusal(sys, conn.mcpUrl);
    if (moved) throw new McpClientError(moved, "invalid_grant");
    let token = await accessToken(env, db, conn);
    for (const call of sys.calls) {
      try {
        let toolResult;
        try {
          toolResult = await callTool(sys.mcpUrl, token, "company_report", call.args(month), fetch);
        } catch (error) {
          if (!(error instanceof McpClientError) || error.code !== "unauthorized") throw error;
          token = await accessToken(env, db, conn, true);
          toolResult = await callTool(sys.mcpUrl, token, "company_report", call.args(month), fetch);
        }
        out[call.company] = answerOf(toolResult);
      } catch (error) {
        if (error instanceof McpClientError && (error.code === "invalid_grant" || error.code === "unauthorized")) throw error;
        out[call.company] = { status: "error", message: error instanceof Error ? error.message : String(error) };
      }
    }
    await noteError(db, sys.key, null);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await noteError(db, sys.key, errorMessage).catch(() => {});
    for (const call of sys.calls) out[call.company] ??= { status: "error", message: errorMessage };
  }
  return out;
}

async function buildReport(env: Env, db: McpDb, month: string): Promise<GroupReport> {
  const conns = await connections(db);
  const outcomes: Record<string, Record<string, Outcome>> = {};
  await Promise.all(
    systemsInReport().map(async (sys) => {
      const conn = conns.find((x) => x.system === sys.key);
      if (conn) outcomes[sys.key] = await askSystem(env, db, sys, conn, month);
    }),
  );
  return buildGroupReport(month, outcomes, new Date().toISOString());
}

async function storeReport(env: Env, db: McpDb, id: number, report: GroupReport, origin: string): Promise<string> {
  const html = renderReportHtml(report, { hubUrl: origin });
  await env.FILES.put(`${R2_PREFIX}${id}.html`, html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
  await db.prepare("UPDATE group_reports SET status_json = ?, note = NULL WHERE id = ?").bind(JSON.stringify(report.systems), id).run();
  return html;
}

app.post("/tick", async (c) => {
  if (!isMcpInner(c.req.header(MCP_INNER_HEADER))) return c.json({ error: "Not found" }, 404);
  const month = monthlyDue();
  if (!month) return c.json({ ok: true, skipped: "not the 1st after 09:00 Malaysia time" });
  if (!keyConfigured(c.env.GROUP_REPORT_KEY)) return c.json({ ok: true, skipped: "GROUP_REPORT_KEY is not configured" });
  const db = mcpDbOf(getDb(c.env));
  const conns = await connections(db);
  if (!conns.length) return c.json({ ok: true, skipped: "no system connected" });
  // Unique index on scheduled month: concurrent ticks never build it twice.
  const claim = await db.prepare("INSERT INTO group_reports (month, kind, note) VALUES (?, 'scheduled', 'building') ON CONFLICT DO NOTHING RETURNING id").bind(month).first<Row>();
  if (!claim) return c.json({ ok: true, skipped: "already built" });
  const id = Number(claim.id);
  try {
    const report = await buildReport(c.env, db, month);
    const origin = hubOrigin(c);
    const html = await storeReport(c.env, db, id, report, origin);
    if (!mailConfigured(c.env)) {
      await db.prepare("UPDATE group_reports SET note = ? WHERE id = ?").bind("Not emailed: email is not set up (no RESEND_API_KEY).", id).run();
      return c.json({ ok: true, id, emailed: 0 });
    }
    const owners = await db
      .prepare("SELECT DISTINCT u.email FROM group_report_connections g JOIN users u ON u.id = g.user_id WHERE u.active = 1 AND u.email IS NOT NULL AND u.email <> ''")
      .all<Row>();
    const sent: string[] = [];
    for (const owner of owners.results) {
      const to = readText(owner, "email").trim();
      const mailResult = await sendMail(c.env, { to, subject: `Group report: ${monthLabel(month)}`, html, text: renderReportText(report, { hubUrl: origin }) });
      if (mailResult.sent) sent.push(to);
      else console.warn("[group-report] email not sent:", mailResult.reason);
    }
    await db.prepare("UPDATE group_reports SET emailed_to = ?, emailed_at = ? WHERE id = ?").bind(sent.join(", ") || null, sent.length ? new Date().toISOString() : null, id).run();
    return c.json({ ok: true, id, emailed: sent.length });
  } catch (error) {
    // Release the month so a later tick today retries.
    await db.prepare("DELETE FROM group_reports WHERE id = ?").bind(id).run().catch(() => {});
    console.error("[group-report]", error instanceof Error ? error.message : String(error));
    return c.json({ ok: false, error: "build failed" }, 500);
  }
});

const admin = new Hono<DevApp>();
admin.use("*", devAuth);
admin.use("*", sameOriginWrites);
admin.use("*", async (c, next) => {
  if (c.get("viaMcp")) return c.json({ error: "Not available through the AI connector" }, 403);
  if (!c.get("user").perms.includes(GROUP_REPORT_PERMISSION)) return c.json({ error: "Only an admin with Manage roles can use the group report." }, 403);
  await next();
});

const storeOf = (c: Context<DevApp>) => mcpDbOf(c.get("db"));
const redirectUri = (c: Context<DevApp>) => `${hubOrigin(c)}/api/v1/group-report/callback`;
const NOT_CONFIGURED = "The group report is not configured: the GROUP_REPORT_KEY secret is not set on the hub.";

admin.get("/", async (c) => {
  const db = storeOf(c);
  const [conns, reports] = await Promise.all([
    db.prepare("SELECT g.system, g.mcp_url, g.connected_at, g.last_used_at, g.last_error, u.name FROM group_report_connections g LEFT JOIN users u ON u.id = g.user_id").all<Row>(),
    db.prepare("SELECT r.id, r.month, r.kind, r.built_at, r.status_json, r.emailed_to, r.emailed_at, r.note, u.name FROM group_reports r LEFT JOIN users u ON u.id = r.built_by ORDER BY r.built_at DESC LIMIT 36").all<Row>(),
  ]);
  return c.json({
    configured: keyConfigured(c.env.GROUP_REPORT_KEY),
    mailReady: mailConfigured(c.env),
    schedule: "On the 1st of each month at 09:00 Malaysia time: last month's report, emailed to the admin who connected the systems.",
    systems: GROUP_SYSTEMS.map((sys) => {
      const connectionRow = sys.isOff ? undefined : conns.results.find((x) => readText(x, "system") === sys.key);
      return { offNote: sys.isOff ? OFF_NOTE : null, key: sys.key, name: sys.name, mcpUrl: sys.mcpUrl, companies: sys.calls.map((x) => x.company), connected: !!connectionRow, connectedBy: readText(connectionRow, "name") || null, connectedAt: readText(connectionRow, "connected_at") || null, lastUsedAt: readText(connectionRow, "last_used_at") || null, lastError: (connectionRow && movedRefusal(sys, readText(connectionRow, "mcp_url"))) || readText(connectionRow, "last_error") || null };
    }),
    reports: reports.results.map((reportRow) => {
      let systems: unknown = [];
      try {
        systems = JSON.parse(readText(reportRow, "status_json") || "[]");
      } catch {
        systems = [];
      }
      return { id: Number(reportRow.id), month: readText(reportRow, "month"), kind: readText(reportRow, "kind"), builtAt: readText(reportRow, "built_at"), builtBy: readText(reportRow, "name") || null, systems, emailedTo: readText(reportRow, "emailed_to") || null, emailedAt: readText(reportRow, "emailed_at") || null, note: readText(reportRow, "note") || null };
    }),
  });
});

admin.post("/connect/:system", async (c) => {
  const sys = systemByKey(c.req.param("system"));
  if (!sys) return c.json({ error: "Unknown system." }, 404);
  if (sys.isOff) return c.json({ error: `${sys.name} cannot be connected to the group report for now.` }, 409);
  const key = c.env.GROUP_REPORT_KEY;
  if (!keyConfigured(key)) return c.json({ error: NOT_CONFIGURED }, 503);
  try {
    const meta = await discover(sys.mcpUrl, fetch);
    const redirectUrl = redirectUri(c);
    const clientId = await registerClient(meta, redirectUrl, fetch);
    const { verifier, challenge } = await pkcePair();
    const state = randomString(24);
    const db = storeOf(c);
    await db.prepare("DELETE FROM group_report_pending WHERE expires_at < ?").bind(new Date().toISOString()).run();
    await db
      .prepare("INSERT INTO group_report_pending (state_hash, system, user_id, verifier_enc, client_id, token_endpoint, redirect_uri, mcp_url, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(await sha256Hex(state), sys.key, c.get("user").id, await seal(key, verifier, `pending:${sys.key}`), clientId, meta.tokenEndpoint, redirectUrl, meta.resource, new Date(Date.now() + PENDING_TTL_MS).toISOString())
      .run();
    return c.json({ url: authorizeUrl({ meta, clientId, redirectUri: redirectUrl, state, challenge }) });
  } catch (error) {
    return c.json({ error: `Could not start the connection to ${sys.name}: ${error instanceof Error ? error.message : String(error)}` }, 502);
  }
});

admin.get("/callback", async (c) => {
  const back = (q: string) => c.redirect(`/group-report?${q}`, 302);
  const state = c.req.query("state") ?? "";
  const key = c.env.GROUP_REPORT_KEY;
  if (!keyConfigured(key)) return back("error=not_configured");
  if (!state) return back("error=missing_state");
  const db = storeOf(c);
  const pendingRow = await db
    .prepare("DELETE FROM group_report_pending WHERE state_hash = ? AND user_id = ? AND expires_at > ? RETURNING *")
    .bind(await sha256Hex(state), c.get("user").id, new Date().toISOString())
    .first<Row>();
  if (!pendingRow) return back("error=expired");
  const system = readText(pendingRow, "system");
  if (c.req.query("error")) return back(`error=denied&system=${encodeURIComponent(system)}`);
  const code = c.req.query("code") ?? "";
  if (!code) return back(`error=no_code&system=${encodeURIComponent(system)}`);
  try {
    const tokens = await exchangeCode({ tokenEndpoint: readText(pendingRow, "token_endpoint"), code, verifier: await unseal(key, readText(pendingRow, "verifier_enc"), `pending:${system}`), clientId: readText(pendingRow, "client_id"), redirectUri: readText(pendingRow, "redirect_uri"), resource: readText(pendingRow, "mcp_url") }, fetch);
    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO group_report_connections (system, user_id, mcp_url, client_id, token_endpoint, access_enc, access_expires_at, refresh_enc, connected_at, last_used_at, last_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT (system) DO UPDATE SET user_id = EXCLUDED.user_id, mcp_url = EXCLUDED.mcp_url, client_id = EXCLUDED.client_id, token_endpoint = EXCLUDED.token_endpoint,
           access_enc = EXCLUDED.access_enc, access_expires_at = EXCLUDED.access_expires_at, refresh_enc = EXCLUDED.refresh_enc, connected_at = EXCLUDED.connected_at, last_used_at = NULL, last_error = NULL`,
      )
      .bind(system, c.get("user").id, readText(pendingRow, "mcp_url"), readText(pendingRow, "client_id"), readText(pendingRow, "token_endpoint"), await seal(key, tokens.accessToken, `${system}:access`), tokens.expiresAt, tokens.refreshToken ? await seal(key, tokens.refreshToken, `${system}:refresh`) : null, now)
      .run();
    await audit(c, { entity: "request", entityId: `/api/v1/group-report/connect/${system}`, action: "connected" });
    return back(`connected=${encodeURIComponent(system)}`);
  } catch (error) {
    console.warn("[group-report] connect failed:", system, error instanceof McpClientError ? error.code : "error");
    return back(`error=token&system=${encodeURIComponent(system)}`);
  }
});

admin.post("/disconnect/:system", async (c) => {
  const sys = systemByKey(c.req.param("system"));
  if (!sys) return c.json({ error: "Unknown system." }, 404);
  await storeOf(c).prepare("DELETE FROM group_report_connections WHERE system = ?").bind(sys.key).run();
  return c.json({ ok: true, note: `Disconnected here. To end the sign-in on ${sys.name} too, disconnect "Houzs IT Hub group report" on its AI Connector page.` });
});

admin.post("/build", async (c) => {
  if (!keyConfigured(c.env.GROUP_REPORT_KEY)) return c.json({ error: NOT_CONFIGURED }, 503);
  const body = (await c.req.json().catch(() => ({}))) as { month?: unknown };
  if (!validReportMonth(body.month)) return c.json({ error: "Pick a month (YYYY-MM), up to this month." }, 400);
  const db = storeOf(c);
  if (!(await connections(db)).length) return c.json({ error: "Connect at least one system first." }, 400);
  const report = await buildReport(c.env, db, body.month);
  const row = await db.prepare("INSERT INTO group_reports (month, kind, built_by) VALUES (?, 'manual', ?) RETURNING id").bind(body.month, c.get("user").id).first<Row>();
  const id = Number(row?.id);
  await storeReport(c.env, db, id, report, hubOrigin(c));
  return c.json({ id, systems: report.systems });
});

admin.get("/reports/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Not found" }, 404);
  const reportFile = await c.env.FILES.get(`${R2_PREFIX}${id}.html`);
  if (!reportFile) return c.json({ error: "This report's copy is not available." }, 404);
  return new Response(reportFile.body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      // Rendered from other systems' answers: no scripts, no outside loads.
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    },
  });
});

app.route("/", admin);

export default app;

