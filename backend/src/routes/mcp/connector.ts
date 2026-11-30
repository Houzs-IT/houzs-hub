// A tool call re-enters the app as a GET with the person's hbmcp_ token; devAuth honours it only on that in-process call.
import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../../types";
import { getDb, type DB } from "../../db/client";
import { loadUser } from "../../middleware/dev-auth";
import { mcpDbOf, type McpDb } from "../../services/mcp/db";
import type { DevUser } from "../../types";
import { borrowDb, lendDb, MCP_INNER_HEADER, mcpInnerSecret, rememberVerified } from "../../services/mcp/inner";
import {
  myToday,
  pickFields,
  promptText,
  PROMPTS,
  summariseHealth,
  summariseTickets,
  TICKET_CODE,
  ticketDocument,
  ticketSearchResults,
  ticketWindow,
} from "../../services/mcp/quick";
import {
  buildDailyBrief,
  cleanList,
  cleanSystems,
  DAILY_BRIEF_PROMPT,
  DAILY_BRIEF_TEXT,
  dayCount,
  EXPORT_ROW_CAP,
  exportFileName,
  inCreatedRange,
  OVERDUE_DAYS_DEFAULT,
  pickColumns,
  RATE_LIMITS,
  rateLimitMessage,
  summariseMeetingsDay,
  summariseMyTickets,
  summariseTicketList,
  summariseTicketsToday,
  TICKET_EXPORT_COLUMNS,
  TICKET_PRIORITY_FILTERS,
  TICKET_STATUS_FILTERS,
  TICKET_TYPE_FILTERS,
  myDayRange,
  type BriefPart,
} from "../../services/mcp/daily-tools";
import { periodWindow, PERIODS, ROUND4_TOOLS, runRound4Tool } from "../../services/mcp/period-tools";
import { buildXlsx, XLSX_TYPE } from "../../services/xlsx";
import { HOWTO_INSTRUCTIONS, HOWTO_PROMPTS, HOWTO_TOOLS, howtoPromptText, isHowtoTool, redactQuestion, runHowtoTool, NO_GUIDE_NOTE } from "../../services/mcp/howto";
import { ANNOTATED_CSP, annotatedHtml, mayUse, noPermissionText, resolveShot, SHOW_ME_TOOL, showMeContent, showMeText } from "../../services/mcp/show-me";
import {
  ACTION_PERMISSION,
  ACTION_TOOLS,
  ACTIONS_PER_DAY,
  armConfirmedAction,
  cancelAction,
  confirmAction,
  MCP_ACTION_HEADER,
  mcpActionStore,
  proposeAction,
  TOOL_ACTION,
  WRITE_ACTIONS,
  type ActionDeps,
} from "../../services/mcp/write-actions";
import {
  AnswerCache,
  CACHEABLE_TOOLS,
  needLabel,
  PROMPT_TOOLS,
  QUICK_OUTPUT_SCHEMA,
  ROLE_PROMPTS,
  rolePromptText,
  STRUCTURED_TOOLS,
  toolAllowed,
  withHubLinks,
  type Switches,
} from "../../services/mcp/visibility";
import { classifyPath, moduleCatalog, readablePaths, redactSecrets, type RouteInfo } from "../../services/mcp/access";
import {
  consumeCode,
  countRecentCalls,
  createAuthRequest,
  getClient,
  hasMcpAccess,
  issueTokens,
  logCall,
  MCP_ADMIN_PERMISSION,
  pkceS256,
  refreshTokens,
  randomToken,
  registerClient,
  resolveAccessToken,
  sha256Hex,
  validRedirectUri,
} from "../../services/mcp/store";

type HonoEnv = { Bindings: Env };
const app = new Hono<HonoEnv>();

// The whole app, for in-process tool calls; set by index.ts (importing it here would be circular).
type FetchApp = { fetch: (req: Request, env: Env, ctx?: unknown) => Response | Promise<Response>; routes: RouteInfo[] };
let appRef: FetchApp | null = null;
export function setMcpApp(fetchApp: FetchApp): void {
  appRef = fetchApp;
}
export function mcpAppRoutes(): RouteInfo[] {
  return appRef?.routes ?? [];
}

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MAX_RESULT_CHARS = 30_000;
const SERVER_INFO = { name: "houzs-it-hub", title: "Houzs IT Hub", version: "1.0.0" };

const originOf = (c: Context<HonoEnv>): string => new URL(c.req.url).origin;

export const isMcpAdmin = (user: DevUser): boolean => user.perms.includes(MCP_ADMIN_PERMISSION);

export function protectedResourceMetadata(origin: string) {
  return { resource: `${origin}/api/mcp`, authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["erp.read"], resource_name: "Houzs IT Hub" };
}

export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp/oauth/authorize`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["erp.read"],
  };
}

export const mcpWellKnown = new Hono<HonoEnv>();
mcpWellKnown.get("/oauth-protected-resource", (c) => c.json(protectedResourceMetadata(originOf(c))));
mcpWellKnown.get("/oauth-protected-resource/*", (c) => c.json(protectedResourceMetadata(originOf(c))));
mcpWellKnown.get("/oauth-authorization-server", (c) => c.json(authorizationServerMetadata(originOf(c))));
mcpWellKnown.get("/oauth-authorization-server/*", (c) => c.json(authorizationServerMetadata(originOf(c))));

app.post("/oauth/register", async (c) => {
  let body: { client_name?: unknown; redirect_uris?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_client_metadata", error_description: "JSON body required" }, 400);
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (uris.length === 0 || uris.length > 5 || uris.some((redirectUri) => redirectUri.length > 500 || !validRedirectUri(redirectUri))) {
    return c.json({ error: "invalid_redirect_uri", error_description: "1-5 https redirect URIs required" }, 400);
  }
  const oauthClient = await registerClient(mcpDbOf(getDb(c.env)), typeof body.client_name === "string" ? body.client_name : "AI app", uris);
  return c.json(
    {
      client_id: oauthClient.clientId,
      client_name: oauthClient.clientName,
      redirect_uris: oauthClient.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(Date.now() / 1000),
    },
    201,
  );
});

const plain = (message: string, status: 400 | 403 = 400) =>
  new Response(`${message}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

app.get("/oauth/authorize", async (c) => {
  const readQuery = (paramName: string) => c.req.query(paramName) ?? "";
  const clientId = readQuery("client_id");
  const redirectUri = readQuery("redirect_uri");
  if (!clientId || !redirectUri) return plain("Invalid request: missing client or redirect address.");
  const store = mcpDbOf(getDb(c.env));
  const oauthClient = await getClient(store, clientId);
  if (!oauthClient) return plain("This AI app is not registered. Remove the connector and add it again.");
  if (!oauthClient.redirectUris.includes(redirectUri)) return plain("Invalid request: the return address does not match this app.");
  if (readQuery("response_type") !== "code") return plain("Only response_type=code is supported.");
  if (!readQuery("code_challenge") || readQuery("code_challenge_method") !== "S256") return plain("This app must use PKCE (S256).");
  const id = await createAuthRequest(store, { clientId, redirectUri, state: readQuery("state"), codeChallenge: readQuery("code_challenge") });
  return c.redirect(`${originOf(c)}/ai-connect?request=${encodeURIComponent(id)}`, 302);
});

app.post("/oauth/token", async (c) => {
  const contentType = c.req.header("content-type") ?? "";
  let form: Record<string, string | undefined> = {};
  try {
    const parsedBody = contentType.includes("application/json") ? ((await c.req.json()) as Record<string, unknown>) : await c.req.parseBody();
    for (const [key, value] of Object.entries(parsedBody)) if (typeof value === "string") form[key] = value;
  } catch {
    form = {};
  }
  const oauthError = (error: string, description: string, status: 400 | 401 = 400) => c.json({ error, error_description: description }, status, { "Cache-Control": "no-store" });
  const clientId = form.client_id || "";
  const orm = getDb(c.env);
  const store = mcpDbOf(orm);
  if (!clientId || !(await getClient(store, clientId))) return oauthError("invalid_client", "Unknown client", 401);

  let userId: number;
  let issued: Awaited<ReturnType<typeof issueTokens>>;
  if (form.grant_type === "authorization_code") {
    if (!form.code || !form.code_verifier) return oauthError("invalid_request", "code and code_verifier are required");
    const authCode = await consumeCode(store, form.code);
    if (!authCode || authCode.clientId !== clientId) return oauthError("invalid_grant", "Code is invalid, used or expired");
    if (form.redirect_uri && form.redirect_uri !== authCode.redirectUri) return oauthError("invalid_grant", "redirect_uri mismatch");
    if ((await pkceS256(form.code_verifier)) !== authCode.codeChallenge) return oauthError("invalid_grant", "PKCE check failed");
    userId = authCode.userId;
    issued = await issueTokens(store, userId, clientId);
  } else if (form.grant_type === "refresh_token") {
    if (!form.refresh_token) return oauthError("invalid_request", "refresh_token is required");
    const refreshed = await refreshTokens(store, form.refresh_token, clientId);
    if (!refreshed) return oauthError("invalid_grant", "Refresh token is invalid, revoked or expired");
    userId = refreshed.userId;
    issued = refreshed;
  } else {
    return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
  }
  const user = await loadUser(orm, userId);
  if (!user || !user.active || !(await hasMcpAccess(store, userId, isMcpAdmin(user)))) {
    return oauthError("invalid_grant", "This account may not use the AI connector");
  }
  return c.json(
    { access_token: issued.accessToken, token_type: "Bearer", expires_in: issued.expiresIn, refresh_token: issued.refreshToken, scope: "erp.read" },
    200,
    { "Cache-Control": "no-store", Pragma: "no-cache" },
  );
});

type Identity = { tokenId: string; clientId: string; user: DevUser };
type RpcReq = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
// show_me adds an image item after the JSON text (never SVG); every other tool answers text only.
type ImageItem = { type: "image"; data: string; mimeType: string };
type ToolResult = { content: ({ type: "text"; text: string } | ImageItem)[]; isError?: boolean; structuredContent?: Record<string, unknown> };
const firstText = (result: ToolResult): string => result.content.find((x): x is { type: "text"; text: string } => x.type === "text")?.text ?? "";
const text = (textContent: string, isError = false): ToolResult => ({ content: [{ type: "text", text: textContent }], ...(isError ? { isError: true } : {}) });

const INSTRUCTIONS = `You are connected to the Houzs IT Hub (the group's IT desk: IT tickets from Hookka, Houzs Century, 2990s, Conts, Houzs Connect and Carres; reports; system health; account ownership and system billing; meeting rooms) as the signed-in IT staff member.
Everything is limited to what this person may see and do in the hub. Reading is free; changes are only the actions below, each confirmed by the person. Never guess figures a call did not return.
ANSWER FAST - use a quick answer first; each is ONE call and already summarised:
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

const NO_ARGS = { type: "object", properties: {}, additionalProperties: false };
const RO = { readOnlyHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: "ticket_summary",
    title: "Ticket summary (quick answer)",
    description:
      "The IT desk in ONE call: open tickets now by status (open, in progress, on hold, testing, waiting on reporter), by system and by assignee; tickets new and resolved in the date range with median time to resolve; the oldest open tickets; every high-priority open ticket. Same numbers as the Reports page.",
    inputSchema: {
      type: "object",
      properties: {
        period: { type: "string", enum: [...PERIODS], description: "today | week | month | last_month | quarter | year | custom (with from / to). Overrides from / to unless custom." },
        from: { type: "string", description: "YYYY-MM-DD. Default: the 1st of this month. Up to 12 months back." },
        to: { type: "string", description: "YYYY-MM-DD. Default: today." },
        system: { type: "string", description: "System code (e.g. HC, HK). Default: all systems." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "tickets_today",
    title: "Tickets today (quick answer)",
    description:
      "Today at the IT desk in ONE call: tickets opened today and resolved today by system (Hookka, Houzs, 2990s, Conts...) and category (type bug / development, module) with their titles; everything still open by system / type / module / status; every urgent (high-priority) open ticket; and the overdue ones (open longer than overdueDays; for the Reports page's SLA use tickets_overdue). Only what this person may see in the hub.",
    inputSchema: {
      type: "object",
      properties: {
        system: { type: "string", description: "System code (e.g. HC, HK). Default: all systems." },
        overdueDays: { type: "number", description: `Open longer than this many days counts as overdue. Default ${OVERDUE_DAYS_DEFAULT}.` },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "daily_brief",
    title: "My day (quick answer)",
    description:
      "What this person needs to look at today in ONE call: their open tickets (count, high priority, waiting on the reporter, open over 7 days, top 5), unassigned high-priority tickets, their meetings today and their unread notifications. A part they may not read says so; the rest still answers.",
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: "open_tickets",
    title: "Open tickets by filter (quick answer)",
    description:
      "Open tickets matching filters, counted by status, priority, system, age and assignee, with the 10 oldest. Default: every active ticket. Use olderThanDays for 'open longer than N days'; for past SLA use tickets_overdue.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", description: "Comma list: active (default), open, in_progress, on_hold, testing, waiting_reporter, resolved, closed, rejected, all" },
        priority: { type: "string", description: "Comma list: high, medium, low" },
        system: { type: "string", description: "Comma list of system codes, e.g. HC,HK" },
        type: { type: "string", description: "bug or development" },
        assignee: { type: "string", description: "me, none (unassigned) or user ids, comma list" },
        olderThanDays: { type: "number", description: "Only tickets raised at least this many days ago" },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "my_tickets",
    title: "My tickets (quick answer)",
    description: "The active tickets assigned to this person, most urgent first, with counts by status and priority.",
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: "meetings_today",
    title: "Meetings today (quick answer)",
    description: "This person's meetings on a day and every meeting-room booking that day (times in Malaysia time). Default: today.",
    inputSchema: { type: "object", properties: { date: { type: "string", description: "YYYY-MM-DD. Default: today." } }, additionalProperties: false },
    annotations: RO,
  },
  {
    name: "export_excel",
    title: "Export a list to Excel",
    description: `Build an .xlsx of a hub list as this person sees it and return a download link valid 15 minutes, the row count and whether it was cut at ${EXPORT_ROW_CAP} rows. Lists: "tickets" (filters: status, priority, system, type, assignee, q, from/to on the created date). "fields" picks columns (keys or headers).`,
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", enum: ["tickets"], description: "Which list" },
        status: { type: "string", description: "Comma list, default all statuses" },
        priority: { type: "string" },
        system: { type: "string" },
        type: { type: "string" },
        assignee: { type: "string", description: "me, none or user ids" },
        q: { type: "string", description: "Words from the code, title or reporter" },
        from: { type: "string", description: "Created on or after YYYY-MM-DD" },
        to: { type: "string", description: "Created on or before YYYY-MM-DD" },
        fields: { type: "array", items: { type: "string" }, description: "Columns to keep, e.g. [\"code\",\"title\",\"status\"]" },
      },
      required: ["list"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "health_summary",
    title: "System health (quick answer)",
    description: "Which systems are down or slow right now (and since when), 24-hour uptime, and problems the systems report about themselves. ONE call.",
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: "search",
    title: "Search tickets",
    description: "Find IT tickets by code (e.g. HC-0042) or by words in the title or the reporter's name, any status. Returns ids to open with fetch.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "A ticket code, or words from its title / reporter name" } }, required: ["query"], additionalProperties: false },
    annotations: RO,
  },
  {
    name: "fetch",
    title: "Open a ticket",
    description: "Ticket lookup: the full ticket for a ticket code (e.g. HC-0042, from search or from the person): what was reported, status, priority, assignee and the whole timeline of comments and changes.",
    inputSchema: { type: "object", properties: { id: { type: "string", description: "A ticket code from search, e.g. HC-0042" } }, required: ["id"], additionalProperties: false },
    annotations: RO,
  },
  ...ROUND4_TOOLS,
  ...ACTION_TOOLS,
  { name: "whoami", title: "Who am I connected as", description: "The hub account this connection uses and its roles.", inputSchema: NO_ARGS, annotations: RO },
  { name: "list_modules", title: "List hub modules", description: "The hub's modules (API path prefixes) with how many read endpoints each has. Only when no quick answer fits.", inputSchema: NO_ARGS, annotations: RO },
  {
    name: "list_endpoints",
    title: "List read endpoints",
    description: "Every readable GET endpoint under a module prefix (e.g. /api/v1/dev/billing), with :id style placeholders.",
    inputSchema: { type: "object", properties: { prefix: { type: "string", description: "Module prefix from list_modules" } }, required: ["prefix"], additionalProperties: false },
    annotations: RO,
  },
  {
    name: "erp_get",
    title: "Read from the hub",
    description: `Read one hub endpoint as the signed-in person (GET only) and return its JSON. Pass "fields" to keep only the keys you need; replies over ${MAX_RESULT_CHARS} characters are cut.`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Endpoint path without query string, with real ids in place of :id, e.g. /api/v1/dev/tickets" },
        query: { type: "object", description: "Query parameters, e.g. {\"status\":\"active\",\"system\":\"HC\",\"page_size\":20}", additionalProperties: { type: ["string", "number", "boolean"] } },
        fields: { type: "array", items: { type: "string" }, description: "Only keep these keys (at any depth), e.g. [\"code\",\"title\",\"status\",\"assignee_name\"]. Makes big replies small and fast." },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  ...HOWTO_TOOLS,
  SHOW_ME_TOOL,
];

async function innerGet(c: Context<HonoEnv>, token: string, pathWithQuery: string): Promise<Response> {
  if (!appRef) throw new Error("MCP app not initialised");
  let ctx: unknown;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, [MCP_INNER_HEADER]: mcpInnerSecret(), accept: "application/json" };
  const req = new Request(originOf(c) + pathWithQuery, { method: "GET", headers });
  // The inner read uses this request's postgres client (devAuth borrowDb), not a new connection.
  const db = borrowDb(c.req.raw);
  if (db) lendDb(req, db);
  return appRef.fetch(req, c.env, ctx);
}

// The one write a confirmed action makes: armed per token + method + path, taken once by dev-auth.ts.
async function innerAction(c: Context<HonoEnv>, id: Identity, token: string, actionId: string, route: { method: string; path: string; body: unknown }): Promise<{ status: number; body: unknown }> {
  if (!appRef) throw new Error("MCP app not initialised");
  let ctx: unknown;
  try {
    ctx = c.executionCtx;
  } catch {
    ctx = undefined;
  }
  armConfirmedAction(actionId, id.tokenId, route.method, route.path);
  const req = new Request(originOf(c) + route.path, {
    method: route.method,
    headers: {
      authorization: `Bearer ${token}`,
      [MCP_INNER_HEADER]: mcpInnerSecret(),
      [MCP_ACTION_HEADER]: actionId,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(route.body),
  });
  const db = borrowDb(c.req.raw);
  if (db) lendDb(req, db);
  const res = await appRef.fetch(req, c.env, ctx);
  return { status: res.status, body: await res.json().catch(() => null) };
}

type ReadValue =
  | { ok: true; status: number; value: unknown; removed: Set<string>; target: string }
  | { ok: false; status: number; message: string; note: string; target: string };

async function readValue(c: Context<HonoEnv>, token: string, rawPath: string, query: Record<string, unknown> | undefined): Promise<ReadValue> {
  const pathCheck = classifyPath(rawPath);
  if (!pathCheck.ok) return { ok: false, status: 400, message: pathCheck.reason, note: "blocked path", target: rawPath };
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || typeof value === "object") continue;
    searchParams.set(key, String(value));
  }
  const target = pathCheck.path + (searchParams.toString() ? `?${searchParams.toString()}` : "");
  const response = await innerGet(c, token, target);
  const contentType = response.headers.get("content-type") ?? "";
  if (response.status === 401 || response.status === 403) {
    return { ok: false, status: response.status, message: "Not available to your role: you do not have permission for this in the hub.", note: "no permission", target };
  }
  if (!contentType.includes("json")) {
    return { ok: false, status: response.status, message: `This endpoint returns a file (${contentType || "unknown type"}), not data. Open it in the hub instead.`, note: "non-json", target };
  }
  const body = (await response.json().catch(() => null)) as unknown;
  if (response.status >= 400) {
    const errorMessage = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : `HTTP ${response.status}`;
    return { ok: false, status: response.status, message: `The hub answered: ${errorMessage}`, note: errorMessage.slice(0, 120), target };
  }
  const { value, removed } = redactSecrets(body);
  return { ok: true, status: response.status, value, removed, target };
}

export async function readEndpoint(
  c: Context<HonoEnv>,
  token: string,
  rawPath: string,
  query: Record<string, unknown> | undefined,
  fields: string[] = [],
): Promise<{ result: ToolResult; status: number; note: string; target: string; body: unknown; removed: string[] }> {
  const readResult = await readValue(c, token, rawPath, query);
  if (!readResult.ok) return { result: text(readResult.message, true), status: readResult.status, note: readResult.note, target: readResult.target, body: null, removed: [] };
  let replyText = JSON.stringify(pickFields(readResult.value, fields));
  let wasCut = false;
  if (replyText.length > MAX_RESULT_CHARS) {
    replyText = replyText.slice(0, MAX_RESULT_CHARS);
    wasCut = true;
  }
  const notes: string[] = [];
  if (readResult.removed.size) notes.push(`Credential fields removed: ${[...readResult.removed].join(", ")}.`);
  if (wasCut) notes.push(`Reply cut at ${MAX_RESULT_CHARS} characters - pass "fields" and narrow it with query parameters (filters, page_size), or use a quick answer (ticket_summary, health_summary, search).`);
  return { result: text((notes.length ? notes.join(" ") + "\n" : "") + replyText), status: readResult.status, note: "", target: readResult.target, body: readResult.value, removed: [...readResult.removed] };
}

type Outcome = { result: ToolResult; status: number; note: string; target: string };
const failed = (read: Extract<ReadValue, { ok: false }>, target: string): Outcome => ({ result: text(read.message, true), status: read.status, note: read.note, target });

const part = (read: ReadValue, what: string): BriefPart =>
  read.ok ? { ok: true, value: read.value } : { ok: false, message: read.status === 401 || read.status === 403 ? `You do not have access to ${what} in the hub.` : read.message };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const cleanAssignee = (rawValue: unknown): string =>
  String(rawValue ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x === "me" || x === "none" || /^\d{1,9}$/.test(x))
    .join(",");
const cleanQ = (rawValue: unknown): string => String(rawValue ?? "").trim().slice(0, 100);
const qsOf = (params: Record<string, unknown>): string =>
  new URLSearchParams(Object.entries(params).filter(([, rawValue]) => rawValue !== "" && rawValue !== undefined && rawValue !== null).map(([k, rawValue]) => [k, String(rawValue)])).toString();
const dropEmpty = (params: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(params).filter(([, rawValue]) => rawValue !== "" && rawValue !== undefined));

// Stored under mcp-exports/<sha256 of the link token>.xlsx so a bucket listing never reveals a link.
export const EXPORT_TTL_MS = 15 * 60 * 1000;
const EXPORT_PREFIX = "mcp-exports/";
const EXPORT_TOKEN = /^[A-Za-z0-9_-]{32}$/;

async function storeExport(c: Context<HonoEnv>, bytes: Uint8Array, fileName: string, userId: number): Promise<{ url: string; expiresAt: string }> {
  const token = randomToken(24);
  const expiresAt = new Date(Date.now() + EXPORT_TTL_MS).toISOString();
  await c.env.FILES.put(`${EXPORT_PREFIX}${await sha256Hex(token)}.xlsx`, bytes, {
    httpMetadata: { contentType: XLSX_TYPE },
    customMetadata: { expiresAt, userId: String(userId), fileName },
  });
  const sweep = (async () => {
    const cutoffMs = Date.now() - 24 * 3600_000;
    const listed = await c.env.FILES.list({ prefix: EXPORT_PREFIX, limit: 200 });
    const stale = listed.objects.filter((o) => o.uploaded.getTime() < cutoffMs).map((o) => o.key);
    if (stale.length) await c.env.FILES.delete(stale);
  })().catch((error) => console.warn("[mcp] export sweep failed:", error instanceof Error ? error.message : String(error)));
  try {
    c.executionCtx.waitUntil(sweep);
  } catch {
    /* outside a Worker request */
  }
  return { url: `${originOf(c)}/api/mcp/export/${token}`, expiresAt };
}

const SHOT_PREFIX = "mcp-exports/shot-";

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

// A page or button this person may not use gets the no-permission note and no picture.
async function showMeTool(c: Context<HonoEnv>, id: Identity, args: Record<string, unknown>): Promise<Outcome> {
  const argText = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim().slice(0, 300) : undefined);
  const asked = [argText("guide_id"), argText("path"), argText("label")].filter(Boolean).join(" ");
  const hit = resolveShot({ guide_id: argText("guide_id"), path: argText("path"), label: argText("label"), step: typeof args.step === "number" ? args.step : undefined });
  if ("error" in hit) return { result: text(JSON.stringify({ matched: false, message: hit.error })), status: 200, note: NO_GUIDE_NOTE, target: redactQuestion(asked || "show_me") };
  const target = `show_me ${hit.page} ${hit.label}`.slice(0, 200);
  if (!mayUse(hit, id.user)) return { result: text(JSON.stringify(noPermissionText(hit))), status: 200, note: "no permission", target };
  const origin = originOf(c);
  const shotResponse = await c.env.ASSETS.fetch(new Request(`${origin}/help-shots/${hit.shot.file}`));
  if (!shotResponse.ok) return { result: text(JSON.stringify(showMeText(hit, origin, null))), status: 200, note: `shot ${shotResponse.status}`, target };
  const webp = toBase64(new Uint8Array(await shotResponse.arrayBuffer()));
  const token = randomToken(24);
  const expiresAt = new Date(Date.now() + EXPORT_TTL_MS).toISOString();
  let link: string | null = `${origin}/api/mcp/shot/${token}`;
  try {
    await c.env.FILES.put(`${SHOT_PREFIX}${await sha256Hex(token)}.html`, annotatedHtml(hit, webp, `Press "${hit.label}" (test data, real layout)`), {
      httpMetadata: { contentType: "text/html; charset=utf-8" },
      customMetadata: { expiresAt, userId: String(id.user.id) },
    });
  } catch {
    link = null;
  }
  return { result: { content: showMeContent(showMeText(hit, origin, link), webp) }, status: 200, note: "", target };
}

function actionDeps(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string): ActionDeps {
  return {
    store: mcpActionStore(store),
    tokenId: id.tokenId,
    userId: id.user.id,
    userName: id.user.name,
    origin: originOf(c),
    read: async (path, query) => {
      const readResult = await readValue(c, token, path, query);
      return readResult.ok ? { status: readResult.status, body: readResult.value } : { status: readResult.status, body: { error: readResult.message } };
    },
    write: (actionId, req) => innerAction(c, id, token, actionId, req),
  };
}

const NEXT_STEP = "Nothing has been changed yet. Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes; otherwise call cancel_action.";

async function runTool(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string, name: string, args: Record<string, unknown>): Promise<Outcome> {
  const ok = (body: unknown, target: string): Outcome => ({ result: text(JSON.stringify(body)), status: 200, note: "", target });
  const bad = (message: string, target = ""): Outcome => ({ result: text(message, true), status: 400, note: "", target });

  // Help tools are pure and read nothing; canDo follows the person's own permissions.
  if (isHowtoTool(name)) return runHowtoTool({ user: id.user, origin: originOf(c) }, name, args);
  if (name === "show_me") return showMeTool(c, id, args);

  switch (name) {
    case "ticket_summary": {
      let from = args.from;
      let to = args.to;
      if (args.period !== undefined && args.period !== "") {
        const period = periodWindow(args.period, args.from, args.to, myToday());
        if ("error" in period) return bad(period.error);
        from = period.current.from;
        to = period.current.to;
      }
      const dateWindow = ticketWindow(from, to, myToday());
      if ("error" in dateWindow) return bad(dateWindow.error);
      const system = typeof args.system === "string" && /^[A-Za-z0-9]{1,12}$/.test(args.system.trim()) ? args.system.trim().toUpperCase() : null;
      const target = `tickets:${dateWindow.from}..${dateWindow.to}${system ? `:${system}` : ""}`;
      // The stats read only adds "assigned to you"; the report alone answers the rest.
      const [report, stats] = await Promise.all([
        readValue(c, token, "/api/v1/dev/tickets/report", { range: dateWindow.range }),
        readValue(c, token, "/api/v1/dev/tickets/stats", undefined),
      ]);
      if (!report.ok) return failed(report, target);
      return ok(summariseTickets(report.value, stats.ok ? stats.value : null, dateWindow, system), target);
    }
    case "tickets_today": {
      const system = typeof args.system === "string" && /^[A-Za-z0-9]{1,12}$/.test(args.system.trim()) ? args.system.trim().toUpperCase() : null;
      const overdueDays = dayCount(args.overdueDays, OVERDUE_DAYS_DEFAULT);
      const today = myToday();
      const target = `tickets_today:${today}${system ? `:${system}` : ""}`;
      const report = await readValue(c, token, "/api/v1/dev/tickets/report", { range: "this" });
      if (!report.ok) return failed(report, target);
      return ok(summariseTicketsToday(report.value, { today, overdueDays, system, origin: originOf(c) }), target);
    }
    case "open_tickets": {
      const filters = {
        status: cleanList(args.status, TICKET_STATUS_FILTERS) || "active",
        priority: cleanList(args.priority, TICKET_PRIORITY_FILTERS),
        system: cleanSystems(args.system),
        type: cleanList(args.type, TICKET_TYPE_FILTERS),
        assignee: cleanAssignee(args.assignee),
      };
      const olderThanDays = dayCount(args.olderThanDays, 0);
      const target = `open_tickets:${qsOf(filters)}${olderThanDays ? `:>${olderThanDays}d` : ""}`;
      const readResult = await readValue(c, token, "/api/v1/dev/tickets", dropEmpty({ ...filters, sort: "created", dir: "asc", page_size: 200, page: 1 }));
      if (!readResult.ok) return failed(readResult, target);
      return ok(summariseTicketList(readResult.value, { olderThanDays, origin: originOf(c), filters: dropEmpty(filters) }), target);
    }
    case "my_tickets": {
      const readResult = await readValue(c, token, "/api/v1/dev/tickets", { assignee: "me", status: "active", sort: "priority", page_size: 100, page: 1 });
      if (!readResult.ok) return failed(readResult, "my_tickets");
      return ok(summariseMyTickets(readResult.value, originOf(c)), "my_tickets");
    }
    case "meetings_today": {
      const day = typeof args.date === "string" && YMD.test(args.date.trim()) ? args.date.trim() : myToday();
      const range = myDayRange(day);
      const target = `meetings:${day}`;
      const [mine, calendar] = await Promise.all([
        readValue(c, token, "/api/v1/meetings/mine", undefined),
        readValue(c, token, "/api/v1/meetings/calendar", { from: range.from, to: range.to }),
      ]);
      if (!mine.ok && !calendar.ok) return failed(mine, target);
      return ok(
        {
          ...summariseMeetingsDay(mine.ok ? mine.value : null, calendar.ok ? calendar.value : null, day),
          ...(mine.ok ? {} : { myMeetingsUnavailable: mine.message }),
          ...(calendar.ok ? {} : { roomBookingsUnavailable: calendar.message }),
        },
        target,
      );
    }
    case "daily_brief": {
      const day = myToday();
      const [mine, high, meetings, notes] = await Promise.all([
        readValue(c, token, "/api/v1/dev/tickets", { assignee: "me", status: "active", sort: "priority", page_size: 100, page: 1 }),
        readValue(c, token, "/api/v1/dev/tickets", { assignee: "none", status: "active", priority: "high", sort: "created", dir: "asc", page_size: 20, page: 1 }),
        readValue(c, token, "/api/v1/meetings/mine", undefined),
        readValue(c, token, "/api/v1/dev/notifications", { unread: "1", page_size: 20, page: 1 }),
      ]);
      return ok(
        buildDailyBrief(
          { mine: part(mine, "tickets"), unassignedHigh: part(high, "tickets"), meetings: part(meetings, "meetings"), notifications: part(notes, "notifications") },
          day,
          originOf(c),
        ),
        `daily_brief:${day}`,
      );
    }
    case "export_excel": {
      const listName = String(args.list ?? "");
      if (listName !== "tickets") return bad('Unknown list. Lists you can export: "tickets".', `export:${listName.slice(0, 40)}`);
      const from = typeof args.from === "string" && YMD.test(args.from) ? args.from : "";
      const to = typeof args.to === "string" && YMD.test(args.to) ? args.to : "";
      if ((args.from && !from) || (args.to && !to)) return bad("Give from and to as YYYY-MM-DD.", "export:tickets");
      const filters = {
        status: cleanList(args.status, TICKET_STATUS_FILTERS) || "all",
        priority: cleanList(args.priority, TICKET_PRIORITY_FILTERS),
        system: cleanSystems(args.system),
        type: cleanList(args.type, TICKET_TYPE_FILTERS),
        assignee: cleanAssignee(args.assignee),
        q: cleanQ(args.q),
      };
      const target = `export:tickets:${qsOf({ ...filters, from, to })}`.slice(0, 480);
      const PAGE = 200;
      const rows: Record<string, unknown>[] = [];
      let truncated = false;
      const removed = new Set<string>();
      for (let page = 1; ; page++) {
        // eslint-disable-next-line no-await-in-loop -- pages in order: newest first, stop at the "from" date or the cap
        const readResult = await readValue(c, token, "/api/v1/dev/tickets", dropEmpty({ ...filters, sort: "created", dir: "desc", page_size: PAGE, page }));
        if (!readResult.ok) {
          if (page === 1) return failed(readResult, target);
          truncated = true;
          break;
        }
        for (const field of readResult.removed) removed.add(field);
        const pageBody = (readResult.value ?? {}) as Record<string, unknown>;
        const pageTickets = Array.isArray(pageBody.tickets) ? (pageBody.tickets as Record<string, unknown>[]) : [];
        const total = Number(pageBody.total) || 0;
        let pastFrom = false;
        for (const ticket of pageTickets) {
          if (!inCreatedRange(ticket, from, "")) {
            pastFrom = true; // newest first: everything after this is older than "from"
            break;
          }
          if (!inCreatedRange(ticket, "", to)) continue;
          if (rows.length >= EXPORT_ROW_CAP) {
            truncated = true;
            break;
          }
          rows.push(ticket);
        }
        if (truncated || pastFrom || pageTickets.length < PAGE || page * PAGE >= total) break;
      }
      const columns = pickColumns(TICKET_EXPORT_COLUMNS, args.fields);
      const fileName = exportFileName("tickets", myToday());
      const bytes = await buildXlsx("Tickets", columns, rows);
      const link = await storeExport(c, bytes, fileName, id.user.id);
      return {
        result: text(
          JSON.stringify({
            download: link.url,
            fileName,
            rows: rows.length,
            truncated,
            ...(truncated ? { note: `Cut at ${EXPORT_ROW_CAP} rows - narrow the filters or the date range for the rest.` } : {}),
            linkExpiresAt: link.expiresAt,
            linkValidMinutes: EXPORT_TTL_MS / 60_000,
            columns: columns.map((col) => col.header),
            ...(removed.size ? { credentialFieldsRemoved: [...removed] } : {}),
          }),
        ),
        status: 200,
        note: `${rows.length} rows${truncated ? ", truncated" : ""}, ${bytes.length} bytes`,
        target,
      };
    }
    case "health_summary": {
      const healthRead = await readValue(c, token, "/api/v1/dev/health", undefined);
      if (!healthRead.ok) return failed(healthRead, "health");
      return ok(summariseHealth(healthRead.value), "health");
    }
    case "search": {
      const searchText = String(args.query ?? args.q ?? "").trim().slice(0, 100);
      const target = `search:${searchText}`;
      if (!searchText) return bad("Give a ticket code or a few words to search for.", target);
      const readResult = await readValue(c, token, "/api/v1/dev/tickets", { q: searchText, status: "all", sort: "updated", page_size: 10, page: 1 });
      if (!readResult.ok) return failed(readResult, target);
      return ok({ results: ticketSearchResults(readResult.value, originOf(c)) }, target);
    }
    case "fetch": {
      const code = String(args.id ?? "").trim();
      const target = `fetch:${code}`;
      if (!TICKET_CODE.test(code)) return bad("Give a ticket code from search, e.g. HC-0042.", target);
      const readResult = await readValue(c, token, `/api/v1/dev/tickets/${encodeURIComponent(code)}`, undefined);
      if (!readResult.ok) return failed(readResult, target);
      return ok(ticketDocument(readResult.value, originOf(c), MAX_RESULT_CHARS), target);
    }
    case "propose_ticket":
    case "propose_ticket_comment":
    case "propose_ticket_update": {
      const actionResult = await proposeAction(actionDeps(c, store, id, token), TOOL_ACTION[name], args);
      if (!actionResult.ok) return { result: text(actionResult.text, true), status: actionResult.status, note: "", target: actionResult.target };
      return ok({ confirmationId: actionResult.confirmationId, summary: actionResult.summary, warnings: actionResult.warnings, expiresInMinutes: actionResult.expiresInMinutes, next: NEXT_STEP }, actionResult.target);
    }
    case "confirm_action":
    case "cancel_action": {
      const deps = actionDeps(c, store, id, token);
      const actionResult = name === "confirm_action" ? await confirmAction(deps, args.confirmationId) : await cancelAction(deps, args.confirmationId);
      if (actionResult.ok && name === "confirm_action") answerCache.dropUser(id.user.id);
      return { result: text(actionResult.text, !actionResult.ok), status: actionResult.status, note: name === "confirm_action" ? (actionResult.ok ? "done" : `refused ${actionResult.status}`) : "", target: actionResult.target };
    }
    case "whoami": {
      const actionSwitches = await mcpActionStore(store).switches();
      const actions = WRITE_ACTIONS.filter((a) => actionSwitches.main && actionSwitches[a] && (id.user.perms as readonly string[]).includes(ACTION_PERMISSION[a]));
      return ok({ name: id.user.name, email: id.user.email, roles: id.user.roleName, readOnly: actions.length === 0, actions }, "");
    }
    case "list_modules":
      return ok(
        {
          readOnly: true,
          modules: moduleCatalog(mcpAppRoutes()),
          tip: "Prefer ticket_summary / health_summary / search first. Otherwise call list_endpoints with a prefix, then erp_get. A module you may not open answers 'not available to your role'.",
        },
        "",
      );
    case "list_endpoints": {
      const prefix = String(args.prefix ?? "");
      const pathCheck = classifyPath(prefix);
      if (!pathCheck.ok) return bad(pathCheck.reason, prefix);
      return ok({ prefix: pathCheck.path, endpoints: readablePaths(mcpAppRoutes(), pathCheck.path).slice(0, 300) }, prefix);
    }
    case "erp_get": {
      const fields = Array.isArray(args.fields) ? (args.fields as unknown[]).map(String).filter(Boolean).slice(0, 40) : [];
      const readResult = await readEndpoint(c, token, String(args.path ?? ""), (args.query as Record<string, unknown> | undefined) ?? undefined, fields);
      return { result: readResult.result, status: readResult.status, note: readResult.note, target: readResult.target };
    }
    default: {
      const round4Answer = await runRound4Tool(name, args, { read: (path, query) => readValue(c, token, path, query), origin: originOf(c), today: myToday(), nowMs: Date.now() });
      if (!round4Answer) return bad(`Unknown tool: ${name}`);
      return round4Answer.ok ? ok(round4Answer.body, round4Answer.target) : { result: text(round4Answer.message, true), status: round4Answer.status, note: round4Answer.note, target: round4Answer.target };
    }
  }
}

const NO_SWITCHES: Switches = { main: false };
const WRITE_META = { toolAction: TOOL_ACTION, permission: ACTION_PERMISSION, actions: WRITE_ACTIONS };
const allowedFor = (user: DevUser, switches: Switches) => (name: string) => toolAllowed(name, user.perms, switches, WRITE_META);

async function visibleTools(store: McpDb, user: DevUser): Promise<Record<string, unknown>[]> {
  const ok = allowedFor(user, await mcpActionStore(store).switches());
  return TOOLS.filter((t) => ok(t.name)).map((t) => (STRUCTURED_TOOLS.has(t.name) ? { ...t, outputSchema: QUICK_OUTPUT_SCHEMA } : t));
}

const ALL_PROMPTS = [DAILY_BRIEF_PROMPT, ...PROMPTS, ...ROLE_PROMPTS, ...HOWTO_PROMPTS];

function visiblePrompts(user: DevUser): typeof ALL_PROMPTS {
  const ok = allowedFor(user, NO_SWITCHES);
  return ALL_PROMPTS.filter((p) => ok((PROMPT_TOOLS[p.name] ?? [""])[0]));
}

function structured(name: string, r: ToolResult, origin: string): ToolResult {
  const raw = firstText(r);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...r, structuredContent: { text: raw, truncated: true } };
  }
  const value = withHubLinks(name, parsed, origin);
  return { ...r, content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

const answerCache = new AnswerCache<Outcome>();

async function callTool(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const startedAtMs = Date.now();
  let outcome: Outcome;
  try {
    // Per person, tool calls only; the admin leak check reads through readEndpoint so it is never limited.
    const refused = rateLimitMessage(await countRecentCalls(store, id.user.id));
    if (refused) {
      outcome = { result: text(refused, true), status: 429, note: "rate limited", target: "" };
    } else {
      // A tool hidden from tools/list answers "no access" by the same check; action tools keep their own refusals.
      const known = TOOLS.some((t) => t.name === name);
      const isAction = Object.hasOwn(TOOL_ACTION, name) || name === "confirm_action" || name === "cancel_action";
      if (known && !isAction && !allowedFor(id.user, NO_SWITCHES)(name)) {
        outcome = { result: text(`You do not have access to this in the hub (${name} needs the "${needLabel(name)}" permission).`, true), status: 403, note: "no permission", target: name };
      } else if (isAction && !WRITE_ACTIONS.some((a) => (id.user.perms as readonly string[]).includes(ACTION_PERMISSION[a]))) {
        outcome = { result: text('You do not have access to this in the hub (AI actions on tickets need the "IT tickets" permission).', true), status: 403, note: "no permission", target: name };
      } else {
        // Heavy summaries are reused for 60 s per person + permissions + arguments.
        const key = CACHEABLE_TOOLS.has(name) ? AnswerCache.key(id.user.id, id.user.perms, name, args) : "";
        const hit = key ? answerCache.get(key) : null;
        if (hit) {
          outcome = { ...hit, note: hit.note ? `cached,${hit.note}` : "cached" };
        } else {
          outcome = await runTool(c, store, id, token, name, args);
          if (STRUCTURED_TOOLS.has(name) && !outcome.result.isError) outcome = { ...outcome, result: structured(name, outcome.result, originOf(c)) };
          if (key && !outcome.result.isError && outcome.status === 200) answerCache.set(key, outcome);
        }
      }
    }
  } catch (error) {
    outcome = { result: text(`Failed: ${error instanceof Error ? error.message : String(error)}`, true), status: 500, note: "", target: "" };
  }
  const done = logCall(store, { tokenId: id.tokenId, userId: id.user.id, clientId: id.clientId, tool: name, target: outcome.target, status: outcome.status, ok: !outcome.result.isError, note: outcome.note, ms: Date.now() - startedAtMs });
  try {
    c.executionCtx.waitUntil(done);
  } catch {
    await done;
  }
  return outcome.result;
}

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
