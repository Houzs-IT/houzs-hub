import type { Context } from "hono";
import type { Env } from "../../../types";
import { type McpDb } from "../../../services/mcp/db";
import type { DevUser } from "../../../types";
import { borrowDb, forgetVerified, lendDb, markApprovedAction, markFileRead, MCP_INNER_HEADER, mcpInnerSecret } from "../../../services/mcp/inner";
import { myToday, pickFields, PROMPTS, summariseHealth, summariseTickets, TICKET_CODE, ticketDocument, ticketSearchReply, ticketSearchResults } from "../../../services/mcp/quick";
import type { DayRow } from "../../../services/health/digest-words";
import { buildDailyBrief, DAILY_BRIEF_PROMPT, EXPORT_ROW_CAP, exportFileName, inCreatedRange, OLD_TICKET_DAYS, pickColumns, callSlots, LIMITER_DOWN, slotRefusal, unknownFields, readRoomNames, summariseFreeRooms, summariseMeetingsDay, summariseMyTickets, summariseTicketList, summariseTicketsToday, TICKET_EXPORT_COLUMNS, myDayRange, type BriefPart, type ExportColumn } from "../../../services/mcp/daily-tools";
import { BILLING_LISTS, readListRows, refuseListFilters } from "../../../services/mcp/billing-lists";
import { BILLING_SUMMARY_TOOL, runBillingSummary } from "../../../services/mcp/billing-summary";
import { ROUND4_TOOLS, runRound4Tool, ticketPeriod, type Span } from "../../../services/mcp/period-tools";
import { isBlank, readDirectQuery, readSystemFilter, readTicketFilters, readWholeNumber } from "../../../services/mcp/ticket-filters";
import { buildXlsx, XLSX_TYPE } from "../../../services/xlsx";
import { scrubExportRows, scrubReplyText, scrubToolResult } from "../../../services/mcp/link-scrub";
import { noteRefusal } from "../../../services/mcp/refusal-note";
import { HOWTO_PROMPTS, HOWTO_TOOLS, isHowtoTool, redactQuestion, runHowtoTool, NO_GUIDE_NOTE } from "../../../services/mcp/howto";
import { annotatedHtml, mayUse, noPermissionText, resolveShot, SHOW_ME_TOOL, showMeContent, showMeText } from "../../../services/mcp/show-me";
import { aiConnectorActor, armConfirmedAction, canActAtAll, cancelAction, confirmAction, describeActionState, listWriteActions, MCP_ACTION_HEADER, mcpActionStore, proposeChange, type ActionDeps, type ProposeOutcome } from "../../../services/mcp/write-actions";
import { GENERIC_ACTION_TOOLS, runWrapper, WRAPPER_ENTRY, WRAPPER_FOR_ACTION } from "../../../services/mcp/write-wrappers";
import { NO_WRITE_SWITCHES } from "../../../services/mcp/write-catalog";
import { getDb, type DB } from "../../../db/client";
import { auditAs } from "../../../services/audit";
import { AnswerCache, CACHEABLE_TOOLS, needLabel, PROMPT_TOOLS, QUICK_OUTPUT_SCHEMA, ROLE_PROMPTS, STRUCTURED_TOOLS, toolAllowed, withHubLinks, type Switches } from "../../../services/mcp/visibility";
import { ALL_PAGES_MAX_ROWS, endedEarly, joinedReply, readAllPages } from "../../../services/mcp/all-pages";
import { classifyPath, isBlockedPath, moduleCatalog, readablePaths, redactSecrets, type RouteInfo } from "../../../services/mcp/access";
import { logCall, takeSlots } from "../../../services/mcp/store";
import { filesNote, fillFromStorage, sizeFromHeaders, ticketFileReply, ticketFiles, type StoredCheck } from "../../../services/mcp/get-document";
import { filePart, partArg, toBase64 } from "../../../services/mcp/file-parts";
import { cleanTicketCode, describeNoTicket, isTicketCode } from "../../../services/mcp/ticket-code";
import { declareSecondNames, refuseUnknownArguments } from "../../../services/mcp/tool-arguments";
import { describeApprovals, OWN_APPROVALS_TOOL, readApprovals } from "../../../services/mcp/own-approvals";
import { AUDIT_TRAIL_TOOL, auditTrailQuery } from "../../../services/mcp/audit-trail";
import { RECORD_FILE_TOOLS, runRecordFileTool } from "../../../services/mcp/record-files";
import { isRealDate } from "../../../services/mcp/coerce";
import { describeMetric, METRIC_DEFINITION_TOOL } from "../../../services/mcp/metrics";
import { fileWrongAnswer, WRONG_ANSWER_TOOL } from "../../../services/mcp/wrong-answer";
import { GENERIC_FAILURE, UNKNOWN_CONFIRM, executionCtxOf, markQuoted, originOf, publicFailure, text, firstText, type HonoEnv, type Identity, type ToolResult, type Outcome } from "./shared";

// The whole app, for in-process tool calls; set by index.ts (importing it here would be circular).
type FetchApp = { fetch: (req: Request, env: Env, ctx?: unknown) => Response | Promise<Response>; routes: RouteInfo[] };
let appRef: FetchApp | null = null;
export function setMcpApp(fetchApp: FetchApp): void {
  appRef = fetchApp;
}
export function mcpAppRoutes(): RouteInfo[] {
  return appRef?.routes ?? [];
}

export const MAX_RESULT_CHARS = 100_000;

const SEARCH_ROWS = 10;
const NO_ARGS = { type: "object", properties: {}, additionalProperties: false };
const RO = { readOnlyHint: true, openWorldHint: false };

export const TOOLS = [
  {
    name: "ticket_summary",
    title: "Ticket summary (quick answer)",
    description:
      "The IT desk in ONE call: open tickets now by status (open, in progress, on hold, testing, waiting on reporter), by system and by assignee; tickets new and resolved in the date range, by system and by person, with median time to resolve, beside the same days of the period before; the oldest open tickets; every high-priority open ticket. Same numbers as the Reports page.",
    inputSchema: {
      type: "object",
      properties: {
        period: { type: "string", description: "A month as YYYY-MM, or today | week (Monday to today) | last_week | month | last_month | quarter | year | custom (with from / to). Give either period or from and to, not both." },
        from: { type: "string", description: "YYYY-MM-DD. Default: the 1st of this month. Up to 12 months back." },
        to: { type: "string", description: "YYYY-MM-DD. Default: today." },
        system: { type: "string", description: "One system, by code or name (e.g. HK or Hookka). Default: all systems." },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "tickets_today",
    title: "Tickets today (quick answer)",
    description:
      "Today at the IT desk in ONE call: tickets opened today and resolved today by system (Hookka, Houzs, 2990s, Conts...) and category (type bug / development, module) with their titles; everything still open by system / type / module / status; every urgent (high-priority) open ticket; the ones open longer than olderThanDays; and how many are overdue (past the Reports page's SLA; tickets_overdue lists them). Only what this person may see in the hub.",
    inputSchema: {
      type: "object",
      properties: {
        system: { type: "string", description: "One system, by code or name (e.g. HK or Hookka). Default: all systems." },
        olderThanDays: { type: "number", description: `List tickets open longer than this many days. Default ${OLD_TICKET_DAYS}.` },
        overdueDays: { type: "number", description: "The old name of olderThanDays." },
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
        system: { type: "string", description: "System code or name, or a comma list, e.g. HC,Hookka" },
        type: { type: "string", description: "bug or development" },
        assignee: { type: "string", description: "me, none (unassigned), a person's name or user id, or a comma list" },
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
    name: "free_rooms",
    title: "Free meeting rooms (quick answer)",
    description: "Which meeting rooms are free on a day, and when; or at one exact time. Follows opening hours, closed days and the gap a room keeps between bookings. Default: the rest of today.",
    inputSchema: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD. Default: today." },
        from: { type: "string", description: "Start time as HH:MM, 24-hour, Malaysia time. Give it with to." },
        to: { type: "string", description: "End time as HH:MM, 24-hour, Malaysia time; 24:00 is the end of the day." },
        seats: { type: "number", description: "How many people must fit" },
      },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "export_excel",
    title: "Export a list to Excel",
    description: `Build an .xlsx of a hub list as this person sees it and return the file itself in the reply (no link), the row count and whether it was cut at ${EXPORT_ROW_CAP} rows. Lists: "tickets" (filters: status, priority, system, type, assignee, q, from/to on the created date), "invoices" (vendor bills; from/to on the invoice date), "charges" (what each system pays for) and "accounts" (who owns each account). "fields" picks columns (keys or headers). A file over 10 MB comes in parts: call again with part=2..N.`,
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", enum: ["tickets", ...Object.keys(BILLING_LISTS)], description: "Which list" },
        status: { type: "string", description: "Comma list, default all statuses" },
        priority: { type: "string", description: "Comma list: high, medium, low" },
        system: { type: "string", description: "System code or name, or a comma list" },
        type: { type: "string", description: "bug or development" },
        assignee: { type: "string", description: "me, none (unassigned), a person's name or user id, or a comma list" },
        q: { type: "string", description: "Words from the code, title, reporter, description or comments" },
        from: { type: "string", description: "Created, or for invoices dated, on or after YYYY-MM-DD" },
        to: { type: "string", description: "Created, or for invoices dated, on or before YYYY-MM-DD" },
        fields: { type: "array", items: { type: "string" }, description: "Columns to keep, e.g. [\"code\",\"title\",\"status\"]" },
        part: { type: "number", description: "Which part of a file over 10 MB, 1..N. Default 1." },
      },
      required: ["list"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: "health_summary",
    title: "System health (quick answer)",
    description: "Which systems are down or slow right now (and since when), whose database connection is stuck, 24-hour uptime, problems the systems report about themselves, the four golden signals (speed, load, errors, capacity) of each system, and one line per system about yesterday. ONE call.",
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: "search",
    title: "Search tickets",
    description: `Find IT tickets by code (e.g. HC-0042) or by words in the title, the reporter's name, the description or a comment, any status. Returns the ${SEARCH_ROWS} best matches, how many there are in all, and ids to open with fetch.`,
    inputSchema: { type: "object", properties: { query: { type: "string", description: "A ticket code, or words from its title, reporter, description or comments" } }, required: ["query"], additionalProperties: false },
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
  BILLING_SUMMARY_TOOL,
  OWN_APPROVALS_TOOL,
  ...GENERIC_ACTION_TOOLS,
  {
    name: "get_document",
    title: "Get a ticket by its code (data + attachment list)",
    description: "A ticket by its code (e.g. HC-0042): its details and conversation, and a list of the files on the ticket and on its comments (name, type, size, where it came from, fileId). A file the hub no longer has is marked \"attachment missing\". Get one with get_file. Only tickets this person may open.",
    inputSchema: { type: "object", properties: { number: { type: "string", description: "The ticket code, e.g. HC-0042" }, attachments: { type: "boolean", description: "List the attachments too. Default true." } }, required: ["number"], additionalProperties: false },
    annotations: RO,
  },
  {
    name: "get_file",
    title: "One attachment of a ticket",
    description: "One attachment from get_document's files list, by its fileId, as the file itself in the reply (no link): an image comes back as an image, anything else (PDF, Excel, Word, video) as an attached file. Over 10 MB it comes in parts, part=1..N (a PDF by pages, each part a PDF that opens; anything else by bytes, joined in order). Over 100 MB is refused.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "A fileId from get_document, e.g. HC-0042:17" }, part: { type: "number", description: "Which part of a file over 10 MB, 1..N. Default 1." } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  ...RECORD_FILE_TOOLS,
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
    description: `Read one hub endpoint as the signed-in person (GET only) and return its JSON. Pass "fields" to keep only the keys you need; replies over ${MAX_RESULT_CHARS} characters are cut. For a paged list set all_pages to read every page in one call (up to ${ALL_PAGES_MAX_ROWS} rows, one lookup).`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Endpoint path without query string, with real ids in place of :id, e.g. /api/v1/dev/tickets" },
        query: { type: "object", description: "Query parameters, e.g. {\"status\":\"active\",\"system\":\"HC\",\"page_size\":20}", additionalProperties: { type: ["string", "number", "boolean"] } },
        fields: { type: "array", items: { type: "string" }, description: "Only keep these keys (at any depth), e.g. [\"code\",\"title\",\"status\",\"assignee_name\"]. Makes big replies small and fast." },
        all_pages: { type: "boolean", description: `Read page 1, 2, 3... of a paged list (query "page") and join the rows, up to ${ALL_PAGES_MAX_ROWS} rows. Keep page_size at its largest. The reply starts with allPages: rowsRead, total, nextPage (continue from there with query.page) and why reading stopped.` },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: RO,
  },
  ...HOWTO_TOOLS,
  SHOW_ME_TOOL,
  METRIC_DEFINITION_TOOL,
  WRONG_ANSWER_TOOL,
  AUDIT_TRAIL_TOOL,
].map(declareSecondNames);

// A write path the router will see exactly as written: passes the read check and is not reshaped by it.
const isExactPath = (path: string): boolean => {
  const decided = classifyPath(path);
  return decided.ok && decided.path === path;
};

// Where a request built from this path lands once new Request has normalised it ("/./" dropped, ".." folded).
const landedPathOf = (req: Request): string => new URL(req.url).pathname;

async function innerGet(c: Context<HonoEnv>, token: string, pathWithQuery: string, extraHeaders: Record<string, string> = {}, fileRead = false): Promise<Response> {
  if (!appRef) throw new Error("MCP app not initialised");
  if (pathWithQuery.split("?")[0].includes("%")) return Response.json({ error: "Invalid path" }, { status: 400 });
  const ctx = executionCtxOf(c);
  const headers: Record<string, string> = { accept: "application/json", ...extraHeaders, authorization: `Bearer ${token}`, [MCP_INNER_HEADER]: mcpInnerSecret() };
  const req = new Request(originOf(c) + pathWithQuery, { method: "GET", headers });
  const landed = landedPathOf(req);
  if (fileRead) {
    if (!/^\/api\/v1\/dev\/attachments\/\d+$/.test(landed)) return Response.json({ error: "Invalid path" }, { status: 400 });
    markFileRead(req);
  } else if (landed !== pathWithQuery.split("?")[0] || isBlockedPath(landed)) {
    return Response.json({ error: "Invalid path" }, { status: 400 });
  }
  // The inner read uses this request's postgres client (devAuth borrowDb), not a new connection.
  const db = borrowDb(c.req.raw);
  if (db) lendDb(req, db);
  return appRef.fetch(req, c.env, ctx);
}

// One byte of a stored file, read as the person through the same route get_file uses: its total size, or 404 when gone.
async function storedSize(c: Context<HonoEnv>, token: string, attachmentId: number): Promise<StoredCheck> {
  const probe = await innerGet(c, token, `/api/v1/dev/attachments/${attachmentId}`, { Range: "bytes=0-0" }, true);
  await probe.body?.cancel();
  return { status: probe.status, size: probe.ok ? sizeFromHeaders(probe.headers) : null };
}

// An approved high-risk action runs as the signed-in person's own hub session (their cookie), never the connector token:
// the route sees an ordinary staff request and applies every check it applies in the browser.
export async function innerAsPerson(raw: Request, env: Env, ctx: unknown, db: unknown, route: { method: string; path: string; body?: unknown }): Promise<{ status: number; body: unknown }> {
  if (!appRef) throw new Error("MCP app not initialised");
  if (route.path.split("?")[0].includes("%")) return { status: 400, body: { error: "Invalid path" } };
  const asPersonPath = route.path.split("?")[0];
  if (!isExactPath(asPersonPath)) return { status: 400, body: { error: "Invalid path" } };
  const headers: Record<string, string> = { cookie: raw.headers.get("cookie") ?? "", accept: "application/json" };
  if (route.body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(new URL(raw.url).origin + route.path, { method: route.method, headers, ...(route.body !== undefined ? { body: JSON.stringify(route.body) } : {}) });
  if (db) lendDb(req, db);
  markApprovedAction(req);
  const personResponse = await appRef.fetch(req, env, ctx);
  return { status: personResponse.status, body: await personResponse.json().catch(() => null) };
}

// The one write a confirmed action makes: armed per token + method + path, taken once by dev-auth.ts.
async function innerAction(c: Context<HonoEnv>, id: Identity, token: string, actionId: string, route: { method: string; path: string; body: unknown }): Promise<{ status: number; body: unknown }> {
  if (!appRef) throw new Error("MCP app not initialised");
  if (route.path.includes("%")) return { status: 400, body: { error: "Invalid path" } };
  const ctx = executionCtxOf(c);
  if (!isExactPath(route.path)) return { status: 400, body: { error: "Invalid path" } };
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
  const actionResponse = await appRef.fetch(req, c.env, ctx);
  // The action may have changed the person's own record, so the read after it must not answer from the remembered one.
  forgetVerified(token);
  return { status: actionResponse.status, body: await actionResponse.json().catch(() => null) };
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
    if (response.status >= 500) {
      console.error(`[mcp] ${target} answered ${response.status}:`, errorMessage.slice(0, 500));
      return { ok: false, status: response.status, message: GENERIC_FAILURE, note: `hub ${response.status}`, target };
    }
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

async function readPagesWithRemoved(c: Context<HonoEnv>, token: string, path: string, query: Record<string, unknown> | undefined, startPage: number, stopAfter?: (pageRows: unknown[]) => boolean) {
  const removed = new Set<string>();
  let target = path;
  const pages = await readAllPages(
    async (page) => {
      const pageRead = await readValue(c, token, path, { ...(query ?? {}), page });
      if (page === startPage) target = pageRead.target;
      if (!pageRead.ok) return pageRead;
      for (const key of pageRead.removed) removed.add(key);
      return { ok: true, value: pageRead.value };
    },
    startPage,
    stopAfter,
  );
  return { pages, removed, target };
}

async function readAllPagesEndpoint(c: Context<HonoEnv>, token: string, rawPath: string, query: Record<string, unknown> | undefined, fields: string[]): Promise<Outcome> {
  const startPage = Math.max(1, Math.floor(Number(query?.page ?? 1)) || 1);
  const { pages, removed, target } = await readPagesWithRemoved(c, token, rawPath, query, startPage);
  if (!pages.ok) return { result: text(pages.message, true), status: pages.status, note: pages.note, target };
  const picked = pages.rows.map((row) => pickFields(row, fields));
  const renderRows = (rowCount: number): string => {
    const joined = joinedReply({ ...pages, rows: picked.slice(0, rowCount) }) as { allPages: Record<string, unknown> };
    if (rowCount < picked.length) joined.allPages = { ...joined.allPages, rowsReturned: rowCount, cutBecause: `reply over ${MAX_RESULT_CHARS} characters: pass fields, or continue with query.page` };
    return JSON.stringify(fields.length ? { allPages: joined.allPages, ...(pickFields(joined, fields) as Record<string, unknown>) } : joined);
  };
  let fittingRows = 0;
  let totalRows = picked.length;
  if (renderRows(totalRows).length <= MAX_RESULT_CHARS) fittingRows = totalRows;
  while (fittingRows < totalRows) {
    const midpoint = Math.ceil((fittingRows + totalRows) / 2);
    if (renderRows(midpoint).length <= MAX_RESULT_CHARS) fittingRows = midpoint;
    else totalRows = midpoint - 1;
  }
  const removedNote = removed.size ? `Credential fields removed: ${[...removed].join(", ")}.\n` : "";
  return { result: text(removedNote + renderRows(fittingRows)), status: 200, note: `all_pages: ${pages.pagesRead} pages, ${pages.rows.length} rows`, target: `${target} [all_pages]` };
}

// Every list a tool reads in full goes through readAllPages: the one all_pages helper and its one cap.
async function readWholeList(c: Context<HonoEnv>, token: string, path: string, query: Record<string, unknown>, stopAfter?: (pageRows: unknown[]) => boolean): Promise<ReadValue & { truncated?: boolean }> {
  const { pages, removed, target } = await readPagesWithRemoved(c, token, path, query, 1, stopAfter);
  if (!pages.ok) return { ok: false, status: pages.status, message: pages.message, note: pages.note, target };
  return { ok: true, status: 200, value: joinedReply(pages), removed, target, truncated: endedEarly(pages.stoppedBecause) };
}

const failed = (read: Extract<ReadValue, { ok: false }>, target: string): Outcome => ({ result: text(read.message, true), status: read.status, note: read.note, target });

const failedTicket = (read: Extract<ReadValue, { ok: false }>, code: string, target: string): Outcome => failed(read.status === 404 ? { ...read, message: describeNoTicket(code) } : read, target);

const part = (read: ReadValue, what: string): BriefPart =>
  read.ok ? { ok: true, value: read.value } : { ok: false, message: read.status === 401 || read.status === 403 ? `You do not have access to ${what} in the hub.` : read.message };

const DAYS_MAX = 365;
const ONE_SYSTEM = "This answer takes one system, or leave it out for all of them.";
const cleanQ = (rawValue: unknown): string => String(rawValue ?? "").trim().slice(0, 100);
const qsOf = (params: Record<string, unknown>): string =>
  new URLSearchParams(Object.entries(params).filter(([, rawValue]) => rawValue !== "" && rawValue !== undefined && rawValue !== null).map(([paramName, rawValue]) => [paramName, String(rawValue)])).toString();
const dropEmpty = (params: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(params).filter(([, rawValue]) => rawValue !== "" && rawValue !== undefined));

// A page or button this person may not use gets the no-permission note and no picture.
async function showMeTool(c: Context<HonoEnv>, id: Identity, args: Record<string, unknown>): Promise<Outcome> {
  const argText = (argName: string) => (typeof args[argName] === "string" ? (args[argName] as string).trim().slice(0, 300) : undefined);
  const asked = [argText("guide_id"), argText("path"), argText("label")].filter(Boolean).join(" ");
  const hit = resolveShot({ guide_id: argText("guide_id"), path: argText("path"), label: argText("label"), step: typeof args.step === "number" ? args.step : undefined });
  if ("error" in hit) return { result: text(JSON.stringify({ matched: false, message: hit.error })), status: 200, note: NO_GUIDE_NOTE, target: redactQuestion(asked || "show_me") };
  const target = `show_me ${hit.page} ${hit.label}`.slice(0, 200);
  if (!mayUse(hit, id.user)) return { result: text(JSON.stringify(noPermissionText(hit))), status: 200, note: "no permission", target };
  const origin = originOf(c);
  const shotResponse = await c.env.ASSETS.fetch(new Request(`${origin}/help-shots/${hit.shot.file}`));
  if (!shotResponse.ok) return { result: text(JSON.stringify(showMeText(hit, origin, false))), status: 200, note: `shot ${shotResponse.status}`, target };
  const webp = toBase64(new Uint8Array(await shotResponse.arrayBuffer()));
  const annotated = annotatedHtml(hit, webp, `Press "${hit.label}" (test data, real layout)`);
  return { result: { content: showMeContent(hit, showMeText(hit, origin, true), webp, annotated) }, status: 200, note: "", target };
}

function actionDeps(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string): ActionDeps {
  return {
    store: mcpActionStore(store),
    tokenId: id.tokenId,
    userId: id.user.id,
    userName: id.user.name,
    perms: id.user.perms,
    origin: originOf(c),
    read: async (path, query) => {
      const readResult = await readValue(c, token, path, query);
      return readResult.ok ? { status: readResult.status, body: readResult.value } : { status: readResult.status, body: { error: readResult.message } };
    },
    write: (actionId, req) => innerAction(c, id, token, actionId, req),
    audit: (entry) => auditAs(borrowDb<DB>(c.req.raw) ?? getDb(c.env), aiConnectorActor(id.user.id, id.user.name), entry),
  };
}

const NEXT_STEP = "Nothing has been changed yet. Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes; otherwise call cancel_action.";

function proposed(proposal: ProposeOutcome): Outcome {
  if (!proposal.ok) return { result: text(proposal.text, true), status: proposal.status, note: "", target: proposal.target };
  const { ok: _ok, target, ...shown } = proposal;
  return { result: text(JSON.stringify({ ...shown, next: NEXT_STEP })), status: 200, note: `proposed ${proposal.tier}`, target };
}

type ExportRows = { rows: Record<string, unknown>[]; columns: ExportColumn[]; title: string; filters: Record<string, unknown>; filtersUsed: Record<string, unknown>; truncated: boolean; removed: Set<string>; target: string } | { problem: Outcome };
type Days = { from: string; to: string };

async function readTicketRows(c: Context<HonoEnv>, token: string, userId: number, args: Record<string, unknown>, { from, to }: Days): Promise<ExportRows> {
  const asked = await readTicketFilters({ ...args, status: isBlank(args.status) ? "all" : args.status }, (path: string) => readValue(c, token, path, undefined), userId);
  if ("error" in asked) return { problem: { result: text(asked.error, true), status: asked.status ?? 400, note: "", target: "export:tickets" } };
  const filters = { ...asked.query, q: cleanQ(args.q) };
  const target = `export:tickets:${qsOf({ ...filters, from, to })}`.slice(0, 480);
  // Newest first: once a page ends before "from", the rest is older still.
  const listRead = await readWholeList(c, token, "/api/v1/dev/tickets", dropEmpty({ ...filters, sort: "created", dir: "desc", page_size: 200 }), (pageRows) => {
    const oldest = pageRows[pageRows.length - 1];
    return oldest !== undefined && !inCreatedRange(oldest as Record<string, unknown>, from, "");
  });
  if (!listRead.ok) return { problem: failed(listRead, target) };
  const listed = (listRead.value ?? {}) as Record<string, unknown>;
  const rows = (Array.isArray(listed.tickets) ? (listed.tickets as Record<string, unknown>[]) : []).filter((ticket) => inCreatedRange(ticket, from, to));
  return { rows, columns: TICKET_EXPORT_COLUMNS, title: "Tickets", filters, filtersUsed: { ...asked.filtersUsed, q: filters.q }, truncated: listRead.truncated === true, removed: listRead.removed, target };
}

async function readBillingRows(c: Context<HonoEnv>, token: string, listName: string, { from, to }: Days): Promise<ExportRows> {
  const { path, title, columns } = BILLING_LISTS[listName];
  const target = `export:${listName}${from || to ? `:${from}..${to}` : ""}`;
  const listRead = await readValue(c, token, path, undefined);
  if (!listRead.ok) return { problem: failed(listRead, target) };
  const rows = readListRows(listName, listRead.value, from, to);
  return { rows: rows.slice(0, EXPORT_ROW_CAP), columns, title, filters: {}, filtersUsed: {}, truncated: rows.length > EXPORT_ROW_CAP, removed: new Set(), target };
}

export async function runTool(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string, name: string, args: Record<string, unknown>): Promise<Outcome> {
  const ok = (body: unknown, target: string): Outcome => ({ result: text(JSON.stringify(body)), status: 200, note: "", target });
  const refuseBuild = (message: string, target = "", status = 400): Outcome => ({ result: text(message, true), status, note: "", target });
  const readList = (path: string) => readValue(c, token, path, undefined);

  // Help tools are pure and read nothing; canDo follows the person's own permissions.
  if (isHowtoTool(name)) return runHowtoTool({ user: id.user, origin: originOf(c) }, name, args);
  if (name === "show_me") return showMeTool(c, id, args);

  switch (name) {
    case "ticket_summary": {
      const period = ticketPeriod(args, myToday());
      if ("error" in period) return refuseBuild(period.error);
      const systemFilter = await readSystemFilter(args.system, readList);
      if ("error" in systemFilter) return refuseBuild(systemFilter.error, name, systemFilter.status);
      if (systemFilter.codes.length > 1) return refuseBuild(ONE_SYSTEM, name);
      const system = systemFilter.codes[0] ?? null;
      const filtersUsed = system ? { filtersUsed: { system: systemFilter.labels[0] } } : {};
      const target = `tickets:${period.current.from}..${period.current.to}${system ? `:${system}` : ""}`;
      // The stats read only adds "assigned to you"; the report alone answers the rest.
      const readFlow = (days: Span) => readValue(c, token, "/api/v1/dev/tickets/flow", { from: days.start, to: days.end });
      const [report, stats, current, previous] = await Promise.all([
        readValue(c, token, "/api/v1/dev/tickets/report", { range: "this" }),
        readValue(c, token, "/api/v1/dev/tickets/stats", undefined),
        readFlow(period.current),
        readFlow(period.previous),
      ]);
      if (!report.ok) return failed(report, target);
      if (!current.ok) return failed(current, target);
      const flows = { period, current: current.value, previous: previous.ok ? previous.value : null };
      return ok({ ...filtersUsed, ...summariseTickets(report.value, stats.ok ? stats.value : null, flows, system) }, target);
    }
    case "tickets_today": {
      const systemFilter = await readSystemFilter(args.system, readList);
      if ("error" in systemFilter) return refuseBuild(systemFilter.error, name, systemFilter.status);
      if (systemFilter.codes.length > 1) return refuseBuild(ONE_SYSTEM, name);
      const system = systemFilter.codes[0] ?? null;
      const filtersUsed = system ? { filtersUsed: { system: systemFilter.labels[0] } } : {};
      const daysName = args.olderThanDays === undefined && args.overdueDays !== undefined ? "overdueDays" : "olderThanDays";
      const olderThanDays = readWholeNumber(daysName, args[daysName], OLD_TICKET_DAYS, DAYS_MAX);
      if (typeof olderThanDays !== "number") return refuseBuild(olderThanDays.error, name);
      const today = myToday();
      const target = `tickets_today:${today}${system ? `:${system}` : ""}`;
      const report = await readValue(c, token, "/api/v1/dev/tickets/report", { range: "this" });
      if (!report.ok) return failed(report, target);
      return ok({ ...filtersUsed, ...summariseTicketsToday(report.value, { today, olderThanDays, system, origin: originOf(c) }) }, target);
    }
    case "open_tickets": {
      const asked = await readTicketFilters({ ...args, status: isBlank(args.status) ? "active" : args.status }, readList, id.user.id);
      if ("error" in asked) return refuseBuild(asked.error, name, asked.status);
      const filters = asked.query;
      const olderThanDays = readWholeNumber("olderThanDays", args.olderThanDays, 0, DAYS_MAX);
      if (typeof olderThanDays !== "number") return refuseBuild(olderThanDays.error, name);
      const target = `open_tickets:${qsOf(filters)}${olderThanDays ? `:>${olderThanDays}d` : ""}`;
      const readResult = await readWholeList(c, token, "/api/v1/dev/tickets", dropEmpty({ ...filters, sort: "created", dir: "asc", page_size: 200 }));
      if (!readResult.ok) return failed(readResult, target);
      return ok(summariseTicketList(readResult.value, { olderThanDays, origin: originOf(c), filters: asked.filtersUsed }), target);
    }
    case "my_tickets": {
      const readResult = await readWholeList(c, token, "/api/v1/dev/tickets", { assignee: "me", status: "active", sort: "priority", page_size: 200 });
      if (!readResult.ok) return failed(readResult, "my_tickets");
      return ok(summariseMyTickets(readResult.value, originOf(c)), "my_tickets");
    }
    case "meetings_today": {
      const askedDate = String(args.date ?? "").trim();
      if (askedDate && !isRealDate(askedDate)) return refuseBuild("Give the date as YYYY-MM-DD, or leave it out for today.", name);
      const day = askedDate || myToday();
      const range = myDayRange(day);
      const target = `meetings:${day}`;
      const [mine, calendar, rooms] = await Promise.all([
        readValue(c, token, "/api/v1/meetings/mine", undefined),
        readValue(c, token, "/api/v1/meetings/calendar", { from: range.from, to: range.to }),
        readValue(c, token, "/api/v1/meetings/rooms/free", { date: day }),
      ]);
      if (!mine.ok && !calendar.ok) return failed(mine, target);
      return ok(
        {
          ...summariseMeetingsDay(mine.ok ? mine.value : null, calendar.ok ? calendar.value : null, day, readRoomNames(rooms.ok ? rooms.value : null)),
          ...(mine.ok ? {} : { myMeetingsUnavailable: mine.message }),
          ...(calendar.ok ? {} : { roomBookingsUnavailable: calendar.message }),
        },
        target,
      );
    }
    case "free_rooms": {
      const date = String(args.date ?? "").trim() || myToday();
      if (!isRealDate(date)) return refuseBuild("Give the date as YYYY-MM-DD, or leave it out for today.", name);
      const [from, until] = [args.from, args.to].map((clock) => String(clock ?? "").trim().replace(/^(\d):/, "0$1:"));
      // The day's last slot ends at midnight, which the answer shows as 24:00.
      const to = until === "00:00" ? "24:00" : until;
      const isClock = (clock: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(clock);
      if ((from || to) && (!isClock(from) || !(isClock(to) || to === "24:00") || to <= from)) return refuseBuild("Give from and to together as HH:MM, 24-hour, Malaysia time, with to after from (e.g. 14:00 and 15:00).", name);
      const seats = readWholeNumber("seats", args.seats, 0, 500);
      if (typeof seats !== "number") return refuseBuild(seats.error, name);
      const target = `free_rooms:${date}${from ? `:${from}-${to}` : ""}`;
      const reply = await readValue(c, token, "/api/v1/meetings/rooms/free", dropEmpty({ date, start: from && `${date}T${from}:00+08:00`, end: to && new Date(Date.parse(`${date}T00:00:00+08:00`) + (Number(to.slice(0, 2)) * 60 + Number(to.slice(3))) * 60_000).toISOString(), seats: seats || "" }));
      return reply.ok ? ok(summariseFreeRooms(reply.value, { date, from, to, seats }), target) : failed(reply, target);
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
      const target = `export:${listName.slice(0, 40)}`;
      const isTickets = listName === "tickets";
      if (!isTickets && !Object.hasOwn(BILLING_LISTS, listName)) return refuseBuild(`Unknown list. Lists you can export: tickets, ${Object.keys(BILLING_LISTS).join(", ")}.`, target);
      const filterProblem = isTickets ? null : refuseListFilters(listName, args);
      if (filterProblem) return refuseBuild(filterProblem, target);
      const from = String(args.from ?? "").trim();
      const to = String(args.to ?? "").trim();
      if ((from && !isRealDate(from)) || (to && !isRealDate(to))) return refuseBuild("Give from and to as YYYY-MM-DD.", target);
      if (from && to && from > to) return refuseBuild("from must be on or before to.", target);
      const partNumber = partArg(args.part);
      if (partNumber === null) return refuseBuild("part is a whole number from 1.", target);
      const exported = isTickets ? await readTicketRows(c, token, id.user.id, args, { from, to }) : await readBillingRows(c, token, listName, { from, to });
      if ("problem" in exported) return exported.problem;
      const { rows, truncated, removed } = exported;
      const columns = pickColumns(exported.columns, args.fields);
      const notFound = unknownFields(exported.columns, args.fields);
      const bytes = await buildXlsx(scrubReplyText(exported.title), columns, scrubExportRows(rows));
      const exportArgs = JSON.stringify(dropEmpty({ list: listName, ...exported.filters, from, to, fields: Array.isArray(args.fields) ? args.fields : undefined }));
      const sent = await filePart({ bytes, fileName: exportFileName(listName, myToday()), mimeType: XLSX_TYPE, uriKind: "export", uriId: listName, part: partNumber, callFor: (next) => `export_excel ${exportArgs.slice(0, -1)},"part":${next}}` });
      if (!sent.ok) return { result: text(sent.message, true), status: sent.status, note: `${bytes.length} bytes`, target: exported.target };
      const summary = {
        ...sent.meta,
        filtersUsed: dropEmpty({ ...exported.filtersUsed, from, to }),
        rows: rows.length,
        truncated,
        ...(truncated ? { note: `Cut at ${EXPORT_ROW_CAP} rows - narrow the filters or the date range for the rest.` } : {}),
        columns: columns.map((column) => column.header),
        ...(notFound.length
          ? {
              fieldsNotFound: notFound,
              fieldsNote: `Not in the export (no such field): ${notFound.join(", ")}. ${columns.length === exported.columns.length && notFound.length === (args.fields as unknown[]).length ? "None of the requested fields matched, so every column is included. " : ""}Fields that exist: ${exported.columns.map((col) => col.key).join(", ")}.`,
            }
          : {}),
        ...(removed.size ? { credentialFieldsRemoved: [...removed] } : {}),
      };
      return { result: { content: [{ type: "text", text: JSON.stringify(summary) }, sent.item] }, status: 200, note: `${rows.length} rows${truncated ? ", truncated" : ""}, ${sent.note}`, target: exported.target };
    }
    case "health_summary": {
      const healthRead = await readValue(c, token, "/api/v1/dev/health", undefined);
      if (!healthRead.ok) return failed(healthRead, "health");
      // The past days are extra: the answer about right now stands without them.
      const daysRead = await readValue(c, token, "/api/v1/dev/health/days", undefined);
      const dayRows = daysRead.ok ? (daysRead.value as { rows: DayRow[] }).rows : [];
      const optimizeRead = await readValue(c, token, "/api/v1/dev/health/optimize", undefined);
      const optimizing = optimizeRead.ok ? (optimizeRead.value as { entries: { system: string; line: string }[] }).entries : null;
      return ok(summariseHealth(healthRead.value, Date.now(), dayRows, optimizing), "health");
    }
    case "search": {
      const searchText = String(args.query ?? args.q ?? "").trim().slice(0, 100);
      const target = `search:${searchText}`;
      if (!searchText) return refuseBuild("Give a ticket code or a few words to search for.", target);
      const find = (words: string, pageSize = SEARCH_ROWS) => readValue(c, token, "/api/v1/dev/tickets", { q: words, status: "all", sort: "relevance", page_size: pageSize, page: 1 });
      // hc-42 is HC-0042, but covid-19 is only words: the code is tried first, then what was typed.
      let words = isTicketCode(searchText) ? cleanTicketCode(searchText) : searchText;
      let readResult = await find(words);
      if (!readResult.ok) return failed(readResult, target);
      const found = ticketSearchReply(readResult.value, originOf(c), words);
      if (words === searchText.toUpperCase() || words === searchText) return ok(found, target);
      words = searchText;
      // Tickets whose own code starts the same come first and are left out below, so read past them.
      readResult = await find(words, found.shown ? 100 : SEARCH_ROWS);
      if (!readResult.ok) return failed(readResult, target);
      const asTyped = ticketSearchReply(readResult.value, originOf(c), words);
      if (!found.shown) return ok(asTyped, target);
      // The ticket itself first; tickets that carry the code as it was typed are listed apart.
      const others = asTyped.results.filter((result) => !result.id.toUpperCase().includes(searchText.toUpperCase()) && !found.results.some((ticket) => ticket.id === result.id));
      return ok({ ...found, ...(others.length ? { alsoMentioning: { words, results: others.slice(0, SEARCH_ROWS), ...(others.length > SEARCH_ROWS ? { more: `${asTyped.total > asTyped.shown ? "At least " : ""}${others.length - SEARCH_ROWS} more: export_excel with q "${words}" has them all.` } : {}) } } : {}) }, target);
    }
    case "get_document": {
      const code = cleanTicketCode(args.number ?? args.code);
      const target = `document:${code}`;
      if (!TICKET_CODE.test(code)) return refuseBuild("Give a ticket code, e.g. HC-0042.", target);
      const readResult = await readValue(c, token, `/api/v1/dev/tickets/${encodeURIComponent(code)}`, undefined);
      if (!readResult.ok) return failedTicket(readResult, code, target);
      const files = args.attachments === false ? [] : ticketFiles(readResult.value);
      const ticketBody = ticketDocument(readResult.value, originOf(c), MAX_RESULT_CHARS);
      // One byte of each stored file, read as the person through the same route get_file uses.
      const listed = await fillFromStorage(code, files, (attachmentId) => storedSize(c, token, attachmentId));
      const body = { ...ticketBody, files: listed, filesNote: args.attachments === false ? undefined : filesNote(listed, readResult.value) };
      let textBody = JSON.stringify(body);
      if (textBody.length > MAX_RESULT_CHARS) textBody = textBody.slice(0, MAX_RESULT_CHARS);
      return { result: text(textBody), status: 200, note: `${files.length} files listed`, target };
    }
    case "get_file": {
      const target = `file:${String(args.id ?? "")}`.slice(0, 120);
      const reply = await ticketFileReply(
        {
          readTicket: (code) => readValue(c, token, `/api/v1/dev/tickets/${encodeURIComponent(code)}`, undefined),
          readAttachment: async (attachmentId) => {
            const fileResponse = await innerGet(c, token, `/api/v1/dev/attachments/${attachmentId}`, {}, true);
            return { status: fileResponse.status, bytes: fileResponse.status === 200 ? new Uint8Array(await fileResponse.arrayBuffer()) : null };
          },
          statAttachment: (attachmentId) => storedSize(c, token, attachmentId),
        },
        args.id,
        args.part,
      );
      if (!reply.ok) return { result: text(reply.message, true), status: reply.status, note: reply.note, target };
      return { result: { content: [{ type: "text", text: JSON.stringify(reply.meta) }, reply.item] }, status: 200, note: reply.note, target };
    }
    case "get_invoice_pdf":
    case "get_meeting_file": {
      const target = `${name}:${String(args.invoice_id ?? args.meeting_id ?? "")}`.slice(0, 120);
      const reply = await runRecordFileTool(name, args, (path) => innerGet(c, token, path));
      if (!reply.ok) return { result: text(reply.message, true), status: reply.status, note: reply.note, target };
      return { result: { content: [{ type: "text", text: JSON.stringify(reply.meta) }, reply.item] }, status: 200, note: reply.note, target };
    }
    case "audit_trail": {
      const trail = auditTrailQuery(args);
      if (!trail.ok) return refuseBuild(trail.message, trail.target);
      const readResult = await readValue(c, token, "/api/v1/dev/audit", trail.query);
      return readResult.ok ? ok(readResult.value, trail.target) : failed(readResult, trail.target);
    }
    case "fetch": {
      const code = cleanTicketCode(args.id);
      const target = `fetch:${code}`;
      if (!TICKET_CODE.test(code)) return refuseBuild("Give a ticket code from search, e.g. HC-0042.", target);
      const readResult = await readValue(c, token, `/api/v1/dev/tickets/${encodeURIComponent(code)}`, undefined);
      if (!readResult.ok) return failedTicket(readResult, code, target);
      return ok(ticketDocument(readResult.value, originOf(c), MAX_RESULT_CHARS), target);
    }
    case "list_write_actions":
      return ok(listWriteActions(id.user.perms, await mcpActionStore(store).switches(), args.module, WRAPPER_FOR_ACTION), `list_write_actions:${String(args.module ?? "")}`.slice(0, 80));
    case "propose_change":
      return proposed(await proposeChange(actionDeps(c, store, id, token), args.action_id, args.target, args.changes));
    case "confirm_action":
    case "cancel_action": {
      const deps = actionDeps(c, store, id, token);
      const actionResult = name === "confirm_action" ? await confirmAction(deps, args.confirmationId) : await cancelAction(deps, args.confirmationId);
      if (actionResult.ok && actionResult.status !== 202 && name === "confirm_action") answerCache.dropUser(id.user.id);
      const replyText = actionResult.details ? JSON.stringify({ result: actionResult.text, ...actionResult.details }) : actionResult.text;
      const note = name === "confirm_action" ? (actionResult.status === 202 ? "waiting for approval in the hub" : actionResult.details?.alreadyDone ? "already done" : actionResult.ok ? "done" : `refused ${actionResult.status}`) : "";
      return { result: text(replyText, !actionResult.ok), status: actionResult.status, note, target: actionResult.target };
    }
    case "whoami": {
      const actionSwitches = await mcpActionStore(store).switches();
      const actions = Object.keys(WRAPPER_ENTRY).filter((tool) => toolAllowed(tool, id.user.perms, actionSwitches, WRAPPER_ENTRY));
      return ok(
        {
          system: "Houzs IT Hub",
          address: originOf(c),
          name: id.user.name,
          email: id.user.email,
          roles: id.user.roleName,
          readOnly: !canActAtAll(id.user.perms, actionSwitches),
          actions,
          aiActions: describeActionState(id.user.perms, actionSwitches),
        },
        "",
      );
    }
    case METRIC_DEFINITION_TOOL.name: {
      const { body, note, target } = describeMetric(args);
      return { ...ok(body, target), note };
    }
    case WRONG_ANSWER_TOOL.name: {
      const db = borrowDb<DB>(c.req.raw) ?? getDb(c.env);
      const report = await fileWrongAnswer(c.env, db, { id: id.user.id, name: id.user.name }, args, Date.now(), (work) => c.executionCtx.waitUntil(work));
      if (report.ticket) {
        const { code, systemCode, type, priority, status, title } = report.ticket;
        await auditAs(db, aiConnectorActor(id.user.id, id.user.name), { entity: "ticket", entityId: code, action: "create", after: { code, systemCode, type, priority, status, title }, note: "Wrong AI answer reported" });
      }
      return { result: text(typeof report.body === "string" ? report.body : JSON.stringify(report.body), !report.ok), status: report.status, note: report.note, target: report.target };
    }
    case OWN_APPROVALS_TOOL.name: {
      const nowMs = Date.now();
      return ok(describeApprovals(await readApprovals(mcpActionStore(store), id.user.id, nowMs), originOf(c), nowMs), "");
    }
    case "list_modules":
      return ok(
        {
          readOnly: !canActAtAll(id.user.perms, await mcpActionStore(store).switches()),
          modules: moduleCatalog(mcpAppRoutes()),
          tip: "Prefer ticket_summary / health_summary / search first. Otherwise call list_endpoints with a prefix, then erp_get. A module you may not open answers 'not available to your role'.",
        },
        "",
      );
    case "list_endpoints": {
      const prefix = String(args.prefix ?? "");
      const pathCheck = classifyPath(prefix);
      if (!pathCheck.ok) return refuseBuild(pathCheck.reason, prefix);
      return ok({ prefix: pathCheck.path, endpoints: readablePaths(mcpAppRoutes(), pathCheck.path).slice(0, 300) }, prefix);
    }
    case "erp_get": {
      const fields = Array.isArray(args.fields) ? (args.fields as unknown[]).map(String).filter(Boolean).slice(0, 40) : [];
      let query = (args.query as Record<string, unknown> | undefined) ?? undefined;
      const checkedPath = classifyPath(String(args.path ?? ""));
      if (String(args.path ?? "").includes("?")) return refuseBuild("Put the filters in query, not in the path, so nothing was looked up.", "erp_get");
      if (query && checkedPath.ok) {
        const asked = await readDirectQuery(checkedPath.path, query, readList, id.user.id);
        if ("error" in asked) return refuseBuild(asked.error, "erp_get", asked.status);
        query = dropEmpty(asked.query);
      }
      if (args.all_pages === true) return readAllPagesEndpoint(c, token, String(args.path ?? ""), query, fields);
      const readResult = await readEndpoint(c, token, String(args.path ?? ""), query, fields);
      return { result: readResult.result, status: readResult.status, note: readResult.note, target: readResult.target };
    }
    default: {
      if (Object.hasOwn(WRAPPER_ENTRY, name)) return proposed(await runWrapper(actionDeps(c, store, id, token), name, args));
      const deps = { read: (path: string, query?: Record<string, unknown>) => readValue(c, token, path, query), origin: originOf(c), today: myToday(), nowMs: Date.now() };
      const round4Answer = name === BILLING_SUMMARY_TOOL.name ? await runBillingSummary(args, deps) : await runRound4Tool(name, args, deps);
      if (!round4Answer) return refuseBuild(`Unknown tool: ${name}`);
      return round4Answer.ok ? ok(round4Answer.body, round4Answer.target) : { result: text(round4Answer.message, true), status: round4Answer.status, note: round4Answer.note, target: round4Answer.target };
    }
  }
}

export const NO_SWITCHES: Switches = NO_WRITE_SWITCHES;
export const allowedFor = (user: DevUser, switches: Switches) => (name: string) => toolAllowed(name, user.perms, switches, WRAPPER_ENTRY);

export async function visibleTools(store: McpDb, user: DevUser): Promise<Record<string, unknown>[]> {
  const isToolAllowed = allowedFor(user, await mcpActionStore(store).switches());
  return TOOLS.filter((tool) => isToolAllowed(tool.name)).map((tool) => (STRUCTURED_TOOLS.has(tool.name) ? { ...tool, outputSchema: QUICK_OUTPUT_SCHEMA } : tool));
}

export const ALL_PROMPTS = [DAILY_BRIEF_PROMPT, ...PROMPTS, ...ROLE_PROMPTS, ...HOWTO_PROMPTS];

export function visiblePrompts(user: DevUser): typeof ALL_PROMPTS {
  const isToolAllowed = allowedFor(user, NO_SWITCHES);
  return ALL_PROMPTS.filter((prompt) => isToolAllowed((PROMPT_TOOLS[prompt.name] ?? [""])[0]));
}

function structured(name: string, toolResult: ToolResult, origin: string): ToolResult {
  const raw = firstText(toolResult);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...toolResult, structuredContent: { text: raw, truncated: true } };
  }
  const value = withHubLinks(name, parsed, origin);
  return { ...toolResult, content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

const answerCache = new AnswerCache<Outcome>();

export async function callTool(c: Context<HonoEnv>, store: McpDb, id: Identity, token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const startedAtMs = Date.now();
  let outcome: Outcome;
  try {
    // Per person, every tool call (each one in a batch too), taken atomically; the admin leak check reads through readEndpoint so it is never limited.
    let refused: string | null;
    try {
      refused = slotRefusal(await takeSlots(store, callSlots(id.user.id)));
    } catch (error) {
      console.error("[mcp] limiter failed:", error);
      refused = LIMITER_DOWN;
    }
    if (refused) {
      outcome = { result: text(refused, true), status: refused === LIMITER_DOWN ? 503 : 429, note: refused === LIMITER_DOWN ? "limiter down" : "rate limited", target: "" };
    } else {
      // A tool hidden from tools/list answers "no access" by the same check; action tools give their own plain refusals (which switch, which permission).
      const known = TOOLS.find((tool) => tool.name === name);
      const unknownArgument = known ? refuseUnknownArguments(known, args) : null;
      const isAction = Object.hasOwn(WRAPPER_ENTRY, name) || name === "propose_change" || name === "confirm_action" || name === "cancel_action";
      if (known && !isAction && !allowedFor(id.user, NO_SWITCHES)(name)) {
        outcome = { result: text(`You do not have access to this in the hub (${name} needs the "${needLabel(name)}" permission).`, true), status: 403, note: "no permission", target: name };
      } else if (unknownArgument) {
        outcome = { result: text(unknownArgument, true), status: 400, note: "unknown argument", target: name };
      } else {
        // Heavy summaries are reused for 60 s per person + permissions + arguments.
        const key = CACHEABLE_TOOLS.has(name) ? AnswerCache.key(id.user.id, id.user.perms, name, args) : "";
        const cachedOutcome = key ? answerCache.get(key) : null;
        if (cachedOutcome) {
          outcome = { ...cachedOutcome, note: cachedOutcome.note ? `cached,${cachedOutcome.note}` : "cached" };
        } else {
          outcome = await runTool(c, store, id, token, name, args);
          if (STRUCTURED_TOOLS.has(name) && !outcome.result.isError) outcome = { ...outcome, result: structured(name, outcome.result, originOf(c)) };
          if (key && !outcome.result.isError && outcome.status === 200) answerCache.set(key, outcome);
        }
      }
    }
  } catch (error) {
    // The detail stays in the server log; the AI app gets a plain sentence.
    console.error(`[mcp] ${name} failed:`, error);
    outcome = { result: text(name === "confirm_action" ? UNKNOWN_CONFIRM : GENERIC_FAILURE, true), status: 500, note: "error", target: "" };
  }
  // confirm_action words its own 5xx answers and never repeats what the route said in one.
  outcome = { ...outcome, result: markQuoted(name, publicFailure(outcome.result, outcome.status, [LIMITER_DOWN, ...(name === "confirm_action" ? [firstText(outcome.result)] : [])])) };
  outcome = { ...outcome, result: scrubToolResult(outcome.result) };
  const done = logCall(store, { tokenId: id.tokenId, userId: id.user.id, clientId: id.clientId, tool: name, target: outcome.target, status: outcome.status, ok: !outcome.result.isError, note: noteRefusal(outcome.note, !outcome.result.isError, firstText(outcome.result)), ms: Date.now() - startedAtMs });
  try {
    c.executionCtx.waitUntil(done);
  } catch {
    await done;
  }
  return outcome.result;
}
