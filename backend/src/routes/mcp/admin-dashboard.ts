import { BRIEF_CLIENT_ID } from "../../services/mcp/proactive-store";
import { Hono } from "hono";
import type { Context } from "hono";
import { loadUser } from "../../middleware/dev-auth";
import { mcpDbOf } from "../../services/mcp/db";
import { forgetVerified } from "../../services/mcp/inner";
import { jsonKeys, leakCheckPaths, SECRET_KEY, SENSITIVE_KEY } from "../../services/mcp/access";
import {
  appLabel,
  hasMcpAccess,
  issueTokens,
  revokeToken,
  revokeUserTokens,
} from "../../services/mcp/store";
import { isMcpAdmin, mcpAppRoutes, readEndpoint } from "./connector";
import { NO_GUIDE_NOTE } from "../../services/mcp/howto";
import { EXPORT_ROW_CAP, RATE_LIMITS } from "../../services/mcp/daily-tools";
import { ACTION_TTL_MS, mcpActionStore, setActionSwitches, SWITCH_KEYS } from "../../services/mcp/write-actions";
import { actorOf, audit, clientIp, markAudited } from "../../services/audit";
import { HIGH_SWITCH, MODULE_CHANGES, MODULE_LABELS, moduleSwitchKey, WRITE_CATALOG, WRITE_MODULES } from "../../services/mcp/write-catalog";
import { connectorUrl, denyUnlessAdmin, denyUnlessSwitchAdmin, HIGH_SWITCH_NAME, iso, moduleName, moduleNeedsText, num, readText, sameOriginWrites, type HonoEnv } from "./admin-shared";
import { addHubNotice } from "../../services/hub-notices";
import { describeLookup, describeOutcome } from "../../services/mcp/staff-words";
import { TOOLS } from "./connector/tools";

const toolTitle = (name: string): string => TOOLS.find((tool) => tool.name === name)?.title ?? "Something the hub no longer offers";

const dashboard = new Hono<HonoEnv>();
dashboard.use("/admin/*", sameOriginWrites);

dashboard.get("/admin/overview", async (c) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  const db = mcpDbOf(c.get("db"));
  const nowIso = new Date().toISOString();
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const [requests, connected, allowed, calls, staff, stats, noGuide] = await Promise.all([
    db
      .prepare(
        `SELECT r.id, r.user_id, r.reason, r.created_at, u.name, u.email, (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.key = ur.role_key WHERE ur.user_id = u.id) AS position_name
           FROM mcp_access_requests r JOIN users u ON u.id = r.user_id 
          WHERE r.status = 'pending' ORDER BY r.created_at`,
      )
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT t.id, t.user_id, t.created_at, t.last_used_at, cl.client_name, cl.redirect_uris, u.name, (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.key = ur.role_key WHERE ur.user_id = u.id) AS position_name
           FROM mcp_tokens t JOIN users u ON u.id = t.user_id
           LEFT JOIN mcp_oauth_clients cl ON cl.client_id = t.client_id
           
          WHERE t.revoked_at IS NULL AND t.refresh_expires_at > ? AND t.client_id NOT IN (${INTERNAL_CLIENT_SQL_LIST})
          ORDER BY t.last_used_at DESC NULLS LAST, t.created_at DESC`,
      )
      .bind(nowIso)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT a.user_id, a.approved_at, u.name, (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.key = ur.role_key WHERE ur.user_id = u.id) AS position_name
           FROM mcp_access a JOIN users u ON u.id = a.user_id 
          ORDER BY u.name`,
      )
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT k.id, k.user_id, k.tool, k.target, k.status, k.ok, k.note, k.ms, k.created_at, k.client_id, u.name, cl.client_name, cl.redirect_uris
           FROM mcp_calls k JOIN users u ON u.id = k.user_id LEFT JOIN mcp_oauth_clients cl ON cl.client_id = k.client_id
          ORDER BY k.created_at DESC LIMIT 100`,
      )
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT u.id, u.name, (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM user_roles ur JOIN roles r ON r.key = ur.role_key WHERE ur.user_id = u.id) AS position_name FROM users u 
          WHERE u.active = 1 AND u.id NOT IN (SELECT user_id FROM mcp_access) ORDER BY u.name`,
      )
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM mcp_calls WHERE created_at > ?) AS calls_24h,
                (SELECT COUNT(*) FROM mcp_calls WHERE created_at > ? AND ok = 0) AS refused_24h,
                (SELECT COUNT(DISTINCT user_id) FROM mcp_tokens WHERE revoked_at IS NULL AND refresh_expires_at > ? AND client_id NOT IN (${INTERNAL_CLIENT_SQL_LIST})) AS people`,
      )
      .bind(dayAgo, dayAgo, nowIso)
      .first<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT tool, target, COUNT(*) AS n, MAX(created_at) AS last_at FROM mcp_calls
          WHERE note = ? GROUP BY tool, target ORDER BY n DESC, last_at DESC LIMIT 50`,
      )
      .bind(NO_GUIDE_NOTE)
      .all<Record<string, unknown>>(),
  ]);
  const positionNameOf = (row: Record<string, unknown>) => readText(row, "position_name") || "-";
  return c.json({
    connectorUrl: connectorUrl(c),
    stats: { connectedPeople: num(stats ?? {}, "people"), callsToday: num(stats ?? {}, "calls_24h"), refusedToday: num(stats ?? {}, "refused_24h"), waiting: requests.results.length },
    limits: { ...RATE_LIMITS, exportRows: EXPORT_ROW_CAP },
    requests: requests.results.map((row) => ({ id: readText(row, "id"), userId: num(row, "user_id"), name: readText(row, "name"), position: positionNameOf(row), reason: readText(row, "reason"), createdAt: iso(row.created_at) })),
    connected: connected.results.map((row) => ({ tokenId: readText(row, "id"), userId: num(row, "user_id"), name: readText(row, "name"), position: positionNameOf(row), app: appLabel(readText(row, "client_name"), readText(row, "redirect_uris")), connectedAt: iso(row.created_at), lastUsedAt: iso(row.last_used_at) })),
    allowed: allowed.results.map((row) => ({ userId: num(row, "user_id"), name: readText(row, "name"), position: positionNameOf(row), approvedAt: iso(row.approved_at) })),
    calls: calls.results.map((row) => ({ id: readText(row, "id"), userId: num(row, "user_id"), name: readText(row, "name"), app: INTERNAL_CLIENTS.has(readText(row, "client_id")) ? readText(row, "client_name") : appLabel(readText(row, "client_name"), readText(row, "redirect_uris")), tool: readText(row, "tool"), target: readText(row, "target"), status: num(row, "status"), ok: num(row, "ok") === 1, note: readText(row, "note"), ms: num(row, "ms"), at: iso(row.created_at), what: describeLookup(toolTitle(readText(row, "tool")), readText(row, "target")), outcome: describeOutcome(num(row, "ok") === 1, readText(row, "note"), num(row, "status")) })),
    noGuide: noGuide.results.map((row) => ({ tool: readText(row, "tool"), toolTitle: toolTitle(readText(row, "tool")), question: readText(row, "target"), times: num(row, "n"), lastAt: iso(row.last_at) })),
    staff: staff.results.map((row) => ({ userId: num(row, "id"), name: readText(row, "name"), position: positionNameOf(row) })),
    actions: await actionsState(db),
  });
});

const catalogCount = (module: string, tier: "normal" | "high") => WRITE_CATALOG.filter((entry) => entry.module === module && entry.tier === tier).length;

async function actionsState(db: ReturnType<typeof mcpDbOf>) {
  const actionSwitches = await mcpActionStore(db).switches();
  return {
    enabled: actionSwitches.main,
    confirmMinutes: ACTION_TTL_MS / 60_000,
    list: [
      ...WRITE_MODULES.map((module) => ({
        key: moduleSwitchKey(module),
        label: MODULE_LABELS[module] ?? module,
        name: moduleName(module),
        changes: MODULE_CHANGES[module] ?? "",
        needs: moduleNeedsText(module),
        isHighRisk: false,
        hint: `${catalogCount(module, "normal")} normal and ${catalogCount(module, "high")} high-risk actions. Each still needs the person's own permission, like the same button in the hub.`,
        enabled: actionSwitches.modules[module] === true,
      })),
      {
        key: HIGH_SWITCH,
        label: "High-risk actions (system billing, cancelling a meeting, and changing a user's display name)",
        name: HIGH_SWITCH_NAME,
        changes: "High risk: system billing, cancelling a meeting, and changing a user's display name. Never done from the chat: the person approves each one on their AI Connector page (24 hours, then it lapses).",
        needs: "the same as the action's module, whose switch must be on too",
        isHighRisk: true,
        hint: "Needs its module switch too. Never done from the chat: the person approves each one on their AI Connector page (24 hours, then it lapses).",
        enabled: actionSwitches.high,
      },
    ],
  };
}

async function applySwitches(c: Context<HonoEnv>, keys: readonly string[], enabled: boolean, expected: readonly string[] | null, note: string | null): Promise<Response> {
  const db = mcpDbOf(c.get("db"));
  const outcome = await setActionSwitches(db, { keys, enabled, expected, actor: actorOf(c), note, ip: clientIp(c) });
  markAudited(c);
  if (!outcome.matches) {
    return c.json({ error: "The switches changed since you opened this. Check the list again.", code: "switches_changed", wouldChange: outcome.wouldChange, actions: await actionsState(db) }, 409);
  }
  return c.json({ ok: true, changed: outcome.changes.map((change) => change.key), actions: await actionsState(db) });
}

const asKeyList = (value: unknown): string[] | null => (Array.isArray(value) && value.every((key) => typeof key === "string") ? (value as string[]) : null);

dashboard.post("/admin/actions", async (c) => {
  const denied = denyUnlessSwitchAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as { key?: unknown; enabled?: unknown };
  const key = typeof body.key === "string" ? body.key : "";
  if (!SWITCH_KEYS.includes(key) || typeof body.enabled !== "boolean") return c.json({ error: `key must be one of ${SWITCH_KEYS.join(", ")} and enabled true or false` }, 400);
  return applySwitches(c, [key], body.enabled, null, null);
});

// Every switch on the page (main, each module, high-risk) in one statement, and only if the switches it would change
// are exactly the ones the admin was shown (expected). The person's yes, their own permissions and Approve for
// high-risk actions are untouched.
dashboard.post("/admin/actions/all", async (c) => {
  const denied = denyUnlessSwitchAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as { enabled?: unknown; expected?: unknown };
  const expected = asKeyList(body.expected);
  if (typeof body.enabled !== "boolean" || !expected) return c.json({ error: "enabled must be true or false, and expected the list of switch keys you were shown" }, 400);
  return applySwitches(c, SWITCH_KEYS, body.enabled, expected, body.enabled ? "Turn all on" : "Turn all off");
});

async function grant(c: Context<HonoEnv>, userId: number): Promise<void> {
  const granted = await mcpDbOf(c.get("db"))
    .prepare("INSERT INTO mcp_access (user_id, approved_by, approved_at) VALUES (?, ?, ?) ON CONFLICT (user_id) DO NOTHING")
    .bind(userId, c.get("user").id, new Date().toISOString())
    .run();
  if (granted.count === 0) return markAudited(c);
  await audit(c, { entity: "user", entityId: userId, action: "ai_access_on", after: { aiAccess: true } });
}

const APPROVED_NOTICE = "Your AI Connector access was approved. You can connect your AI app now.";
const REFUSED_NOTICE = "Your AI Connector access was not approved. Ask IT if you still need it.";

dashboard.post("/admin/requests/:id/:decision", async (c) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  const decision = c.req.param("decision");
  if (decision !== "approve" && decision !== "reject") return c.json({ error: "decision must be approve or reject" }, 400);
  const db = mcpDbOf(c.get("db"));
  const decidedRequest = await db
    .prepare("UPDATE mcp_access_requests SET status = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending' RETURNING user_id")
    .bind(decision === "approve" ? "approved" : "rejected", c.get("user").id, new Date().toISOString(), c.req.param("id"))
    .first<Record<string, unknown>>();
  if (!decidedRequest) return c.json({ error: "Request not found or already decided." }, 404);
  const userId = num(decidedRequest, "user_id");
  if (decision === "approve") await grant(c, userId);
  await addHubNotice(db, [userId], decision === "approve" ? APPROVED_NOTICE : REFUSED_NOTICE, "/ai-connector");
  return c.json({ ok: true });
});

dashboard.post("/admin/access", async (c) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as { userId?: unknown };
  const userId = Number(body.userId);
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: "userId required" }, 400);
  const user = await loadUser(c.get("db"), userId);
  if (!user || !user.active) return c.json({ error: "User not found or inactive." }, 404);
  await grant(c, userId);
  const db = mcpDbOf(c.get("db"));
  const answered = await db.prepare("UPDATE mcp_access_requests SET status = 'approved', decided_by = ?, decided_at = ? WHERE user_id = ? AND status = 'pending'").bind(c.get("user").id, new Date().toISOString(), userId).run();
  if (answered.count > 0) await addHubNotice(db, [userId], APPROVED_NOTICE, "/ai-connector");
  return c.json({ ok: true });
});

dashboard.delete("/admin/access/:userId", async (c) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  const userId = Number(c.req.param("userId"));
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: "userId required" }, 400);
  const db = mcpDbOf(c.get("db"));
  await db.prepare("DELETE FROM mcp_access WHERE user_id = ?").bind(userId).run();
  const revoked = await revokeUserTokens(db, userId);
  forgetVerified();
  await audit(c, { entity: "user", entityId: userId, action: "ai_access_off", after: { aiAccess: false, aiAppsDisconnected: revoked } });
  return c.json({ ok: true, revoked });
});

dashboard.post("/admin/revoke", async (c) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  const body = (await c.req.json().catch(() => ({}))) as { tokenId?: unknown; userId?: unknown };
  const db = mcpDbOf(c.get("db"));
  let userId = Number(body.userId);
  let revokedCount = 0;
  if (typeof body.tokenId === "string") {
    const connectedApp = await db.prepare("SELECT user_id FROM mcp_tokens WHERE id = ?").bind(body.tokenId).first<Record<string, unknown>>();
    userId = connectedApp ? num(connectedApp, "user_id") : 0;
    revokedCount = await revokeToken(db, body.tokenId, null);
  } else if (Number.isInteger(userId) && userId > 0) revokedCount = await revokeUserTokens(db, userId);
  else return c.json({ error: "tokenId or userId required" }, 400);
  forgetVerified();
  if (revokedCount) await audit(c, { entity: "user", entityId: userId, action: "ai_app_disconnected", after: { aiAppsDisconnected: revokedCount } });
  return c.json({ ok: true, revoked: revokedCount });
});

// Leak check reports field names and outcomes only, never values.

export type LeakRow = { path: string; outcome: "opened" | "refused" | "error"; status: number; hidden: string[]; sensitive: string[] };
const LEAK_CLIENT_ID = "mcpc_leak_check";
// The hub's own callers have no redirect address; their stored name is the hub's own.
export const INTERNAL_CLIENT_IDS = [LEAK_CLIENT_ID, BRIEF_CLIENT_ID] as const;
const INTERNAL_CLIENTS = new Set<string>(INTERNAL_CLIENT_IDS);
export const INTERNAL_CLIENT_SQL_LIST = INTERNAL_CLIENT_IDS.map((clientId) => `'${clientId}'`).join(", ");
const LEAK_PAGE = 20;
const LEAK_PARALLEL = 4;

export function analyseBody(path: string, status: number, isError: boolean, body: unknown, removed: string[]): LeakRow {
  if (status === 401 || status === 403) return { path, outcome: "refused", status, hidden: [], sensitive: [] };
  if (isError) return { path, outcome: "error", status, hidden: [], sensitive: [] };
  const keys = [...jsonKeys(body)];
  return { path, outcome: "opened", status, hidden: removed, sensitive: keys.filter((key) => SENSITIVE_KEY.test(key) && !SECRET_KEY.test(key)).sort() };
}

dashboard.post("/admin/leak-check", async (c) => {
  const denied = denyUnlessAdmin(c);
  if (denied) return denied;
  const db = mcpDbOf(c.get("db"));
  const body = (await c.req.json().catch(() => ({}))) as { userId?: unknown; offset?: unknown };
  const userId = Number(body.userId);
  const offset = Math.max(0, Number(body.offset) || 0);
  const user = Number.isInteger(userId) && userId > 0 ? await loadUser(c.get("db"), userId) : null;
  if (!user) return c.json({ error: "User not found" }, 404);
  if (isMcpAdmin(user)) return c.json({ error: "Admins see everything - pick a staff account." }, 400);
  if (!user.active) return c.json({ error: "That account is inactive." }, 400);
  if (!(await hasMcpAccess(db, userId, false))) return c.json({ error: "Turn on AI Connector for this account first (it needs access to be checked)." }, 400);

  await db
    .prepare("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, 'Leak check', '[]', ?) ON CONFLICT (client_id) DO NOTHING")
    .bind(LEAK_CLIENT_ID, new Date().toISOString())
    .run();
  const paths = leakCheckPaths(mcpAppRoutes());
  const page = paths.slice(offset, offset + LEAK_PAGE);
  const issued = await issueTokens(db, userId, LEAK_CLIENT_ID);
  const rows: LeakRow[] = [];
  try {
    for (let i = 0; i < page.length; i += LEAK_PARALLEL) {
      const chunk = page.slice(i, i + LEAK_PARALLEL);
      // eslint-disable-next-line no-await-in-loop -- bounded fan-out: 4 in-process reads at a time, so one check never floods the DB pool
      const pageRows = await Promise.all(
        chunk.map(async (path) => {
          try {
            const readResult = await readEndpoint(c as unknown as Parameters<typeof readEndpoint>[0], issued.accessToken, path, { limit: 5, page: 1 });
            return analyseBody(path, readResult.status, !!readResult.result.isError, readResult.body, readResult.removed);
          } catch {
            return { path, outcome: "error" as const, status: 500, hidden: [], sensitive: [] };
          }
        }),
      );
      rows.push(...pageRows);
    }
  } finally {
    await revokeToken(db, issued.tokenId, null);
  }
  return c.json({ person: user.name, position: user.roleName, total: paths.length, offset, next: offset + page.length, done: offset + page.length >= paths.length, rows });
});

export default dashboard;
