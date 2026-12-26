// A tool call re-enters the app as a GET with the person's hbmcp_ token; devAuth honours it only on that in-process call.
import { Hono } from "hono";
import type { Context } from "hono";
import { getDb, type DB } from "../../../db/client";
import { loadUser } from "../../../middleware/dev-auth";
import { mcpDbOf, type McpDb } from "../../../services/mcp/db";
import { lendDb, rememberVerified } from "../../../services/mcp/inner";
import { promptText } from "../../../services/mcp/quick";
import { DAILY_BRIEF_PROMPT, DAILY_BRIEF_TEXT, RATE_LIMITS } from "../../../services/mcp/daily-tools";
import { HOWTO_INSTRUCTIONS, howtoPromptText } from "../../../services/mcp/howto";
import { rolePromptText } from "../../../services/mcp/visibility";
import { hasMcpAccess, resolveAccessToken } from "../../../services/mcp/store";
import { scrubLinksInText } from "../../../services/mcp/link-scrub";
import { oauthRoutes } from "./oauth";
import { callTool, runTool, allowedFor, NO_SWITCHES, visibleTools, visiblePrompts, ALL_PROMPTS, readEndpoint, setMcpApp, mcpAppRoutes, MAX_RESULT_CHARS } from "./tools";
import { originOf, isMcpAdmin, firstText, unquoted, type HonoEnv, type Identity, type ToolResult } from "./shared";

export { mcpWellKnown, protectedResourceMetadata, authorizationServerMetadata } from "./oauth";
export { setMcpApp, mcpAppRoutes, readEndpoint, MAX_RESULT_CHARS, isMcpAdmin };

const app = new Hono<HonoEnv>();
app.route("/", oauthRoutes);

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "houzs-it-hub", title: "Houzs IT Hub", version: "1.0.0" };

type RpcReq = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const INSTRUCTIONS = `You are connected to the Houzs IT Hub (the group's IT desk: IT tickets from Hookka, Houzs Century, 2990s, Conts, Houzs Connect and Carres; reports; system health; account ownership and system billing; meeting rooms) as the signed-in IT staff member.
Everything is limited to what this person may see and do in the hub. Reading is free; changes are only the actions below, each confirmed by the person. Never guess figures a call did not return.
ANSWER FAST - use a quick answer first; each is ONE call and already summarised:
- A ticket by its code ("send me HC-0042"): get_document {number} (data + attachment list); get_file {id} for an attachment the person wants. A vendor invoice PDF: get_invoice_pdf {invoice_id}; a meeting file: get_meeting_file {meeting_id, file_id}.
- FILES: get_file, get_invoice_pdf, get_meeting_file, export_excel and show_me return the file itself in the reply (an image as an image, anything else as an attached file), never a download link. A file over 10 MB comes in parts: call again with part=2..N as the reply's "next" says (a PDF splits by pages into PDFs that each open; anything else into byte parts to join in order). Over 100 MB is refused.
- Tickets (how many open / in progress / waiting on the reporter, by system or person; new vs resolved; oldest; high priority): ticket_summary {period?, from?, to?, system?} (default: this month to today, all systems; any days, exact, beside the same days before).
- Today at the desk (opened / resolved today by system and category, still open, urgent, how many overdue, open longer than N days): tickets_today {system?, olderThanDays?}.
- What do I need to look at today (my tickets, unassigned high priority, my meetings, unread notifications): daily_brief.
- Open tickets filtered by status / priority / system / type / assignee / age: open_tickets. Tickets assigned to me: my_tickets.
- Today's meetings and room bookings: meetings_today {date?}. Which meeting room is free, and when: free_rooms {date?, from?, to?, seats?}.
- A list as an Excel file: export_excel {list: "tickets", filters...}, or list "invoices" {from?, to?}, "charges" or "accounts" (System billing), returns the .xlsx file itself.
- Systems down or slow right now, since when, problems the systems report: health_summary.
- Overdue (past SLA, the Reports page's rule) and urgent tickets nobody is assigned to, by system and assignee: tickets_overdue {system?}.
- What the recent tickets are about, short, grouped by system (subject, summary, latest comment): ticket_digest {period?, system?}.
- What the systems cost in a month (paid on the cards, billed, fixed plans), by system and service, against the month before: billing_summary {month?, system?}.
- What became of a high-risk action sent for approval ("has it been approved?"): my_ai_approvals.
- Records missing something (tickets with no assignee / module, billing charges or accounts with blanks): data_gaps.
- What a number means, how it is counted and who looks after it: metric_definition {id? | question?}. If a number is not in its list, say it is not defined; do not work one out.
- The person sees another number than yours: check the dates and the meaning with them first; if it still disagrees, offer to report it, and on their yes call report_wrong_answer (files one IT ticket in their name).
- One ticket by code (e.g. HC-0042): fetch {id} directly (status, assignee, the whole history). By words from its title / reporter: search {query} first.
Only when no quick answer fits (billing register, accounts, meeting rooms, ticket lists with filters): list_modules → list_endpoints → erp_get. With erp_get pass "fields" (only the keys you need) and query filters (e.g. /api/v1/dev/tickets with status, system, priority, assignee, q, page_size) to keep replies small.
Periods: tools with "period" take a month as YYYY-MM, or today | week (Monday to today) | month | last_month | quarter | year | custom (with from / to), Malaysia days, and compare with the previous period where cheap.
Dates are Malaysia time (UTC+8). Tickets have no due date. The Reports page's SLA (high 24 h, medium 3 d, low 7 d, not counting time waiting on the reporter) is what "overdue" means in every tool; "open longer than N days" (tickets_today, open_tickets) is age only.
Each person may make ${RATE_LIMITS.perMinute} tool calls a minute, with no daily limit; over that a call says so - wait instead of retrying at once.
If a call says "You do not have permission" or "not available to your role", tell the person they do not have permission for that data.
ACTIONS (only what the admin switched on and the person's own permissions allow appear): list_write_actions says what this person can change (each action_id, its risk tier, target and fields). Quick ones: propose_ticket, propose_ticket_comment (internal by default), propose_ticket_update (assign / status, including close), propose_ticket_priority, propose_ticket_pickup, propose_notifications_read, propose_meeting_booking, propose_meeting_change, propose_meeting_cancel, propose_meeting_start_end, propose_health_check_now; anything else in the list: propose_change {action_id, target, changes}. They change NOTHING yet - they return a summary (before → after) and a confirmationId. Show the person that summary word for word and ask them to confirm. Only call confirm_action after they explicitly say yes; if they say no or want changes, call cancel_action (and propose again). Never confirm on your own. High-risk actions (system billing, cancelling a meeting, and changing a user's display name) are never carried out from the chat: after confirm_action they wait for the person to click Approve in the hub (AI Connector > Waiting for your approval) within 24 hours. Tell the person that; there is nothing more for you to send. If a proposal says a switch is off, tell the person which switch an admin must turn on. There is no daily limit on confirmed actions, and each one still needs its own yes.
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
      const visible = visiblePrompts(id.user).some((prompt) => prompt.name === promptName);
      const promptBody = !visible ? null : promptName === DAILY_BRIEF_PROMPT.name ? DAILY_BRIEF_TEXT : (promptText(promptName, promptArgs) ?? rolePromptText(promptName, promptArgs) ?? howtoPromptText(promptName, promptArgs));
      if (promptBody === null) return { jsonrpc: "2.0", id: rpcRequest.id ?? null, error: { code: -32602, message: `Unknown prompt: ${promptName}` } };
      return reply({ description: ALL_PROMPTS.find((prompt) => prompt.name === promptName)?.description ?? "", messages: [{ role: "user", content: { type: "text", text: scrubLinksInText(promptBody) } }] });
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

// log = through callTool (rate limit + mcp_calls); otherwise quiet, so the alert check never uses up the person's calls.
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
  const answerText = unquoted(firstText(result));
  if (result.isError) return { ok: false, status: status === 200 ? 400 : status, message: answerText.slice(0, 300) };
  if (result.structuredContent && result.structuredContent.truncated !== true) return { ok: true, value: result.structuredContent };
  try {
    return { ok: true, value: JSON.parse(answerText) };
  } catch {
    return { ok: false, status: 500, message: "The answer could not be read." };
  }
}

export const MAX_BATCH_CALLS = 10;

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
  // A batch is a handful of calls, each one counted against the limits in callTool; a bigger one is refused whole.
  if (Array.isArray(body) && (messages.length === 0 || messages.length > MAX_BATCH_CALLS)) {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `A batch holds 1 to ${MAX_BATCH_CALLS} calls.` } }, 400);
  }
  const responses: unknown[] = [];
  for (const rpcRequest of messages) {
    const rpcResponse = await handleRpc(c, store, id, token, rpcRequest);
    if (rpcResponse) responses.push(rpcResponse);
  }
  if (responses.length === 0) return c.body(null, 202);
  return c.json(Array.isArray(body) ? responses : responses[0]);
});

// Stateless server: no server-initiated stream.
app.get("/", (c) => c.json({ error: "Use POST (MCP Streamable HTTP)." }, 405, { Allow: "POST" }));
app.delete("/", (c) => c.body(null, 405, { Allow: "POST" }));

export default app;
