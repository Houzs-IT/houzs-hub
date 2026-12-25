import { Hono } from "hono";
import type { Context } from "hono";
import { mcpDbOf } from "../../services/mcp/db";
import { withAccountLocked } from "../../services/account-sessions";
import { audit } from "../../services/audit";
import { forgetVerified } from "../../services/mcp/inner";
import {
  appIdentity,
  appLabel,
  createCode,
  getAuthRequest,
  getClient,
  hasMcpAccess,
  randomToken,
  revokeToken,
  takeAuthRequest,
  LOCAL_APP_LABEL,
} from "../../services/mcp/store";
import { isMcpAdmin } from "./connector";
import dashboardRoute, { INTERNAL_CLIENT_SQL_LIST } from "./admin-dashboard";
import switchHistoryRoute from "./admin-switch-history";
import approvalsRoute from "./approvals";
import { connectorUrl, iso, readText, type HonoEnv } from "./admin-shared";
import { addHubNotice } from "../../services/hub-notices";
import { findUsersWith } from "../../services/users-with-perm";
import { MCP_ADMIN_PERMISSION } from "../../services/mcp/store";

const app = new Hono<HonoEnv>();
// The connector's own token never manages the connector.
app.use("*", async (c, next) => {
  if (c.get("viaMcp")) return c.json({ error: "Not available through the AI connector" }, 403);
  await next();
});

app.route("/approvals", approvalsRoute);

app.get("/me", async (c) => {
  const user = c.get("user");
  const db = mcpDbOf(c.get("db"));
  const admin = isMcpAdmin(user);
  const allowed = await hasMcpAccess(db, user.id, admin);
  const pending = await db.prepare("SELECT id, created_at FROM mcp_access_requests WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1").bind(user.id).first<Record<string, unknown>>();
  const apps = await db
    .prepare(
      `SELECT t.id, t.created_at, t.last_used_at, cl.client_name, cl.redirect_uris
         FROM mcp_tokens t LEFT JOIN mcp_oauth_clients cl ON cl.client_id = t.client_id
        WHERE t.user_id = ? AND t.revoked_at IS NULL AND t.refresh_expires_at > ? AND t.client_id NOT IN (${INTERNAL_CLIENT_SQL_LIST})
        ORDER BY t.created_at DESC`,
    )
    .bind(user.id, new Date().toISOString())
    .all<Record<string, unknown>>();
  return c.json({
    allowed,
    isAdmin: admin,
    pendingRequest: pending ? { id: readText(pending, "id"), createdAt: iso(pending.created_at) } : null,
    connectorUrl: connectorUrl(c),
    apps: apps.results.map((row) => ({ tokenId: readText(row, "id"), app: appLabel(readText(row, "client_name"), readText(row, "redirect_uris")), connectedAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at) })),
  });
});

app.post("/me/request", async (c) => {
  const user = c.get("user");
  const db = mcpDbOf(c.get("db"));
  if (await hasMcpAccess(db, user.id, isMcpAdmin(user))) return c.json({ ok: true, alreadyAllowed: true });
  const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
  const existing = await db.prepare("SELECT id FROM mcp_access_requests WHERE user_id = ? AND status = 'pending'").bind(user.id).first();
  if (existing) return c.json({ ok: true, alreadyRequested: true });
  const id = `mcpr_${randomToken(12)}`;
  await db
    .prepare("INSERT INTO mcp_access_requests (id, user_id, reason, status, created_at) VALUES (?, ?, ?, 'pending', ?)")
    .bind(id, user.id, typeof body.reason === "string" ? body.reason.slice(0, 300) : null, new Date().toISOString())
    .run();
  const approvers = (await findUsersWith(c.get("db"), MCP_ADMIN_PERMISSION)).filter((approverId) => approverId !== user.id);
  await addHubNotice(db, approvers, `${user.name} asked for AI Connector access. Approve or reject it on the AI Connector page.`, "/ai-connector");
  return c.json({ ok: true, id });
});

app.post("/me/revoke", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { tokenId?: unknown };
  if (typeof body.tokenId !== "string") return c.json({ error: "tokenId required" }, 400);
  const revokedCount = await revokeToken(mcpDbOf(c.get("db")), body.tokenId, c.get("user").id);
  // End this isolate's remembered door checks now, not after their 15 s cache.
  forgetVerified();
  if (revokedCount) await audit(c, { entity: "user", entityId: c.get("user").id, action: "ai_app_disconnected", after: { aiAppsDisconnected: revokedCount } });
  return c.json({ ok: true, revoked: revokedCount });
});

function ordinarySession(c: Context<HonoEnv>): boolean {
  return !c.get("viaMcp");
}

app.get("/consent/:id", async (c) => {
  if (!ordinarySession(c)) return c.json({ error: "Sign in with your own staff account to connect an AI app." }, 403);
  const req = await getAuthRequest(mcpDbOf(c.get("db")), c.req.param("id"));
  if (!req) return c.json({ error: "This connect request has expired. Start again from the AI app." }, 404);
  const oauthClient = await getClient(mcpDbOf(c.get("db")), req.clientId);
  const user = c.get("user");
  const identity = appIdentity(oauthClient?.redirectUris ?? [], oauthClient?.clientName ?? "");
  return c.json({
    app: identity.label,
    verified: identity.verified,
    local: identity.label === LOCAL_APP_LABEL,
    // Shown only beside the warning for an unverified app, as what it says about itself.
    clientName: identity.claimedName,
    redirectHost: (() => {
      try {
        return new URL(req.redirectUri).host;
      } catch {
        return "";
      }
    })(),
    user: { name: user.name, email: user.email },
    allowed: await hasMcpAccess(mcpDbOf(c.get("db")), user.id, isMcpAdmin(user)),
  });
});

app.post("/consent/:id", async (c) => {
  if (!ordinarySession(c)) return c.json({ error: "Sign in with your own staff account to connect an AI app." }, 403);
  const body = (await c.req.json().catch(() => ({}))) as { decision?: unknown };
  const user = c.get("user");
  const allow = body.decision === "allow";
  if (allow && !(await hasMcpAccess(mcpDbOf(c.get("db")), user.id, isMcpAdmin(user)))) return c.json({ error: "AI Connector is not turned on for your account yet." }, 403);
  const req = await takeAuthRequest(mcpDbOf(c.get("db")), c.req.param("id"));
  if (!req) return c.json({ error: "This connect request has expired. Start again from the AI app." }, 404);
  const back = new URL(req.redirectUri);
  if (req.state) back.searchParams.set("state", req.state);
  if (!allow) {
    back.searchParams.set("error", "access_denied");
    return c.json({ redirect: back.toString() });
  }
  const code = await withAccountLocked(c.get("db"), user.id, async (lockedStore, sessionVersion) =>
    sessionVersion === user.sessionVersion ? createCode(lockedStore, { clientId: req.clientId, userId: user.id, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge }) : null,
  );
  // The password changed or the account was switched off since this page's request came in.
  if (code === null) return c.json({ error: "Not signed in" }, 401);
  back.searchParams.set("code", code);
  const oauthClient = await getClient(mcpDbOf(c.get("db")), req.clientId);
  const identity = appIdentity(oauthClient?.redirectUris ?? [], oauthClient?.clientName ?? "");
  await audit(c, { entity: "user", entityId: user.id, action: "ai_app_allowed", after: { app: identity.label, returnsTo: back.host } });
  return c.json({ redirect: back.toString() });
});

app.route("/", dashboardRoute);
app.route("/", switchHistoryRoute);

export { analyseBody, type LeakRow } from "./admin-dashboard";

export default app;
