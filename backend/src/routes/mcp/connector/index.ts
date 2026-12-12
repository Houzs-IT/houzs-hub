// A tool call re-enters the app as a GET with the person's hbmcp_ token; devAuth honours it only on that in-process call.
import { Hono } from "hono";
import type { Context } from "hono";
import { getDb, type DB } from "../../../db/client";
import { loadUser } from "../../../middleware/dev-auth";
import { mcpDbOf, type McpDb } from "../../../services/mcp/db";
import { lendDb, rememberVerified } from "../../../services/mcp/inner";
import { promptText } from "../../../services/mcp/quick";
import { DAILY_BRIEF_PROMPT, DAILY_BRIEF_TEXT, RATE_LIMITS } from "../../../services/mcp/daily-tools";
import { XLSX_TYPE } from "../../../services/xlsx";
import { HOWTO_INSTRUCTIONS, howtoPromptText } from "../../../services/mcp/howto";
import { ANNOTATED_CSP } from "../../../services/mcp/show-me";
import { ACTIONS_PER_DAY } from "../../../services/mcp/write-actions";
import { rolePromptText } from "../../../services/mcp/visibility";
import { hasMcpAccess, resolveAccessToken, sha256Hex } from "../../../services/mcp/store";
import { oauthRoutes } from "./oauth";
import { callTool, runTool, allowedFor, NO_SWITCHES, visibleTools, visiblePrompts, ALL_PROMPTS, readEndpoint, setMcpApp, mcpAppRoutes, MAX_RESULT_CHARS } from "./tools";
import { originOf, isMcpAdmin, plain, firstText, EXPORT_PREFIX, EXPORT_TOKEN, SHOT_PREFIX, EXPORT_TTL_MS, type HonoEnv, type Identity, type ToolResult } from "./shared";

export { mcpWellKnown, protectedResourceMetadata, authorizationServerMetadata } from "./oauth";
export { setMcpApp, mcpAppRoutes, readEndpoint, MAX_RESULT_CHARS, isMcpAdmin, EXPORT_TTL_MS };

const app = new Hono<HonoEnv>();
app.route("/", oauthRoutes);

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "houzs-it-hub", title: "Houzs IT Hub", version: "1.0.0" };

type RpcReq = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const INSTRUCTIONS = `You are connected to the Houzs IT Hub (the group's IT desk: IT tickets from Hookka, Houzs Century, 2990s, Conts, Houzs Connect and Carres; reports; system health; account ownership and system billing; meeting rooms) as the signed-in IT staff member.
Everything is limited to what this person may see and do in the hub. Reading is free; changes are only the actions below, each confirmed by the person. Never guess figures a call did not return.
ANSWER FAST - use a quick answer first; each is ONE call and already summarised:
- A ticket by its code ("send me HC-0042"): get_document {number} (data + attachment list); get_file {id} for an attachment the person wants.
- Tickets (how many open / in progress / waiting on the reporter, by system or person; new vs resolved; oldest; high priority): ticket_summary {from?, to?, system?} (default: this month to today, all systems).
- Today at the desk (opened / resolved today by system and category, still open, urgent, overdue): tickets_today {system?, overdueDays?}.
- What do I need to look at today (my tickets, unassigned high priority, my meetings, unread notifications): daily_brief.
- Open tickets filtered by status / priority / system / type / assignee / age: open_tickets. Tickets assigned to me: my_tickets.
- Today's meetings and room bookings: meetings_today {date?}.
- A ticket list as an Excel file: export_excel {list: "tickets", filters...} returns a download link valid 15 minutes.
- Systems down or slow right now, since when, problems the systems report: health_summary.
- Overdue (past SLA, the Reports page's rule) and urgent tickets nobody is assigned to, by system and assignee: tickets_overdue {system?}.
- What the recent tickets are about, short, grouped by system (subject, summary, latest comment): ticket_digest {period?, system?}.
- Records missing something (tickets with no assignee / module, billing charges or accounts with blanks): data_gaps.
- One ticket by code (e.g. HC-0042): fetch {id} directly (status, assignee, the whole history). By words from its title / reporter: search {query} first.
Only when no quick answer fits (billing register, accounts, meeting rooms, ticket lists with filters): list_modules → list_endpoints → erp_get. With erp_get pass "fields" (only the keys you need) and query filters (e.g. /api/v1/dev/tickets with status, system, priority, assignee, q, page_size) to keep replies small.
Periods: tools with "period" take today | week (Monday to today) | month | last_month | quarter | year | custom (with from / to), Malaysia days, and compare with the previous period where cheap.
Dates are Malaysia time (UTC+8). Tickets have no due date. The Reports page's SLA (high 24 h, medium 3 d, low 7 d, not counting time waiting on the reporter) is what tickets_overdue uses; tickets_today / open_tickets "overdue" means open longer than a number of days.
Each person may make ${RATE_LIMITS.perMinute} tool calls a minute and ${RATE_LIMITS.perDay} a day; over that a call says so - wait instead of retrying at once.
If a call says "You do not have permission" or "not available to your role", tell the person they do not have permission for that data.
ACTIONS (only those the admin switched on appear in your tool list): propose_ticket (log a new IT ticket), propose_ticket_comment (comment on a ticket, internal by default), propose_ticket_update (assign and / or change status, including close). They change NOTHING yet - they return a summary and a confirmationId. Show the person that summary word for word and ask them to confirm. Only call confirm_action after they explicitly say yes; if they say no or want changes, call cancel_action (and propose again). Never confirm on your own. Nothing can be deleted, and billing, accounts, users and roles cannot be changed. At most ${ACTIONS_PER_DAY} confirmed actions per person a day.
${HOWTO_INSTRUCTIONS}`;

async function handleRpc(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string, rpcRequest: RpcReq): Promise<unknown> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: rpcRequest.id ?? null, result });
  switch (rpcRequest.method) {
    case "initialize": {
      const asked = String(rpcRequest.params?.protocolVersion ?? "");
      const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return reply({ protocolVersion, capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: await visibleTools(store, id.user) });
    case "tools/call":
      return reply(await callTool(c, store, id, token, String(rpcRequest.params?.name ?? ""), (rpcRequest.params?.arguments as Record<string, unknown> | undefined) ?? {}));
    case "resources/list":
      return reply({ resources: [] });
    case "prompts/list":
      return reply({ prompts: visiblePrompts(id.user) });
    case "prompts/get": {
      const promptName = String(rpcRequest.params?.name ?? "");
      const promptArgs = (rpcRequest.params?.arguments as Record<string, unknown> | undefined) ?? {};
      const visible = visiblePrompts(id.user).some((x) => x.name === promptName);
      const promptBody = !visible ? null : promptName === DAILY_BRIEF_PROMPT.name ? DAILY_BRIEF_TEXT : (promptText(promptName, promptArgs) ?? rolePromptText(promptName, promptArgs) ?? howtoPromptText(promptName, promptArgs));
      if (promptBody === null) return { jsonrpc: "2.0", id: rpcRequest.id ?? null, error: { code: -32602, message: `Unknown prompt: ${promptName}` } };
      return reply({ description: ALL_PROMPTS.find((x) => x.name === promptName)?.description ?? "", messages: [{ role: "user", content: { type: "text", text: promptBody } }] });
    }
    default:
      if (rpcRequest.id === undefined || rpcRequest.id === null || (rpcRequest.method ?? "").startsWith("notifications/")) return null;
      return { jsonrpc: "2.0", id: rpcRequest.id, error: { code: -32601, message: `Method not found: ${rpcRequest.method ?? ""}` } };
  }
}

export async function mcpIdentity(orm: DB, token: string): Promise<Identity | null> {
  const store = mcpDbOf(orm);
  const row = await resolveAccessToken(store, token);
  if (!row) return null;
  const user = await loadUser(orm, row.userId);
  if (!user || !user.active || user.mustChangePassword) return null;
  if (!(await hasMcpAccess(store, user.id, isMcpAdmin(user)))) return null;
  return { tokenId: row.tokenId, clientId: row.clientId, user };
}

export type McpIdentity = Identity;
export type McpCtx = Context<HonoEnv>;
export type ToolAnswer = { ok: true; value: unknown } | { ok: false; status: number; message: string };

// log = through callTool (rate limit + mcp_calls); otherwise quiet, so the alert check never eats the daily limit.
export async function runToolAs(c: McpCtx, orm: DB, id: Identity, token: string, name: string, args: Record<string, unknown>, opts: { log: boolean }): Promise<ToolAnswer> {
  rememberVerified(token, id);
  lendDb(c.req.raw, orm);
  const store = mcpDbOf(orm);
  let result: ToolResult;
  let status = 200;
  if (opts.log) {
    result = await callTool(c, store, id, token, name, args);
  } else {
    if (!allowedFor(id.user, NO_SWITCHES)(name)) return { ok: false, status: 403, message: `You do not have access to ${name} in the hub.` };
    const outcome = await runTool(c, store, id, token, name, args);
    result = outcome.result;
    status = outcome.status;
  }
  const answerText = firstText(result);
  if (result.isError) return { ok: false, status: status === 200 ? 400 : status, message: answerText.slice(0, 300) };
  if (result.structuredContent && result.structuredContent.truncated !== true) return { ok: true, value: result.structuredContent };
  try {
    return { ok: true, value: JSON.parse(answerText) };
  } catch {
    return { ok: false, status: 500, message: "The answer could not be read." };
  }
}

app.post("/", async (c) => {
  const token = (c.req.header("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  const orm = getDb(c.env);
  const id = token ? await mcpIdentity(orm, token) : null;
  if (!id) {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } }, 401, {
      "WWW-Authenticate": `Bearer realm="houzs-it-hub", resource_metadata="${originOf(c)}/.well-known/oauth-protected-resource/api/mcp"${token ? ', error="invalid_token"' : ""}`,
    });
  }
  // Inner reads reuse this check (dev-auth.ts recallVerified): one token check per lookup.
  rememberVerified(token, id);
  lendDb(c.req.raw, orm);
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const store = mcpDbOf(orm);
  const messages = Array.isArray(body) ? (body as RpcReq[]) : [body as RpcReq];
  const responses: unknown[] = [];
  for (const rpcRequest of messages) {
    const rpcResponse = await handleRpc(c, store, id, token, rpcRequest);
    if (rpcResponse) responses.push(rpcResponse);
  }
  if (responses.length === 0) return c.body(null, 202);
  return c.json(Array.isArray(body) ? responses : responses[0]);
});

// The random token in the path is the only key (its SHA-256 names the R2 object).
app.get("/export/:token", async (c) => {
  const linkToken = c.req.param("token");
  const gone = () => plain("This download link has expired. Ask the AI for the export again.", 400);
  if (!EXPORT_TOKEN.test(linkToken)) return gone();
  const storedFile = await c.env.FILES.get(`${EXPORT_PREFIX}${await sha256Hex(linkToken)}.xlsx`);
  if (!storedFile) return gone();
  const expiresAtMs = Date.parse(storedFile.customMetadata?.expiresAt ?? "");
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) return gone();
  const name = (storedFile.customMetadata?.fileName ?? "export.xlsx").replace(/[^A-Za-z0-9._-]/g, "");
  return new Response(storedFile.body, {
    headers: { "Content-Type": XLSX_TYPE, "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
});

// Inline with a CSP allowing only inline styles and data: images; the page is the screenshot plus an escaped caption.
app.get("/shot/:token", async (c) => {
  const linkToken = c.req.param("token");
  const gone = () => plain("This picture link has expired. Ask the AI to show it again.", 400);
  if (!EXPORT_TOKEN.test(linkToken)) return gone();
  const storedFile = await c.env.FILES.get(`${SHOT_PREFIX}${await sha256Hex(linkToken)}.html`);
  if (!storedFile) return gone();
  const expiresAtMs = Date.parse(storedFile.customMetadata?.expiresAt ?? "");
  if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) return gone();
  return new Response(storedFile.body, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": ANNOTATED_CSP, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" },
  });
});

// Stateless server: no server-initiated stream.
app.get("/", (c) => c.json({ error: "Use POST (MCP Streamable HTTP)." }, 405, { Allow: "POST" }));
app.delete("/", (c) => c.body(null, 405, { Allow: "POST" }));

export default app;
