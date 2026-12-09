// Write actions: propose, then confirm_action makes ONE in-process call to the hub's own route AS the person, so its need("it") and timeline decide.
// The fence (ACTION_ALLOWLIST, arm / take) lives here so this file has no runtime imports; devAuth lets an hbmcp_ token make a non-GET ONLY once, when takeConfirmedAction() says yes.
import type { McpDb } from "./db";

import { asRecord, asText, type UnknownRecord } from "./coerce.ts";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";

export const ACTION_TTL_MS = 10 * 60 * 1000;
export const ACTIONS_PER_DAY = 30;
export const MAIN_SWITCH = "actions_enabled";
export const ACTIONS_OFF_MESSAGE = "AI actions are switched off by your admin.";

export const WRITE_ACTIONS = ["ticket", "ticket_comment", "ticket_update"] as const;
export type WriteAction = (typeof WRITE_ACTIONS)[number];
export const WRITE_ACTION_LABELS: Record<WriteAction, string> = {
  ticket: "Create IT tickets",
  ticket_comment: "Comment on tickets",
  ticket_update: "Assign tickets and change their status (including close)",
};
export const switchKey = (action: WriteAction): string => `action_${action}`;
export const actionOffMessage = (action: WriteAction): string => `"${WRITE_ACTION_LABELS[action]}" is switched off by your admin.`;

export const ACTION_TOOL: Record<WriteAction, string> = {
  ticket: "propose_ticket",
  ticket_comment: "propose_ticket_comment",
  ticket_update: "propose_ticket_update",
};
export const TOOL_ACTION: Record<string, WriteAction> = Object.fromEntries(WRITE_ACTIONS.map((action) => [ACTION_TOOL[action], action]));

// The hub permission each action's route checks (dev.ts: dev.use("/tickets/*", need("it"))).
export const ACTION_PERMISSION: Record<WriteAction, string> = { ticket: "it", ticket_comment: "it", ticket_update: "it" };

// Mirrors db/schema.ts (kept here so this file has no runtime imports; a test checks they match).
export const TICKET_STATUSES = ["open", "in_progress", "on_hold", "testing", "waiting_reporter", "resolved", "closed", "rejected"] as const;
export const TICKET_PRIORITIES = ["high", "medium", "low"] as const;
export const TICKET_TYPES = ["bug", "development"] as const;
const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  in_progress: "In progress",
  on_hold: "On hold",
  testing: "Testing",
  waiting_reporter: "Waiting on reporter",
  resolved: "Resolved",
  closed: "Closed",
  rejected: "Rejected",
};

export const MAX_TITLE = 200;
export const MAX_TEXT = 10_000;
export const MAX_REPORTER = 120;

export const MCP_ACTION_HEADER = "x-hub-mcp-action";
const CODE = "[A-Za-z0-9]{1,12}-[A-Za-z0-9-]{1,20}";
const CODE_RE = new RegExp(`^${CODE}$`);

// The ONLY non-GET requests an hbmcp_ token can ever make. `:code` = one ticket code.
export const ACTION_ALLOWLIST: readonly { kind: WriteAction; method: "POST" | "PATCH"; path: string }[] = [
  { kind: "ticket", method: "POST", path: "/api/v1/dev/tickets" },
  { kind: "ticket_comment", method: "POST", path: "/api/v1/dev/tickets/:code/comments" },
  { kind: "ticket_update", method: "PATCH", path: "/api/v1/dev/tickets/:code" },
];
const ALLOW_RE = ACTION_ALLOWLIST.map((entry) => ({ ...entry, re: new RegExp(`^${entry.path.replace(":code", CODE)}$`) }));

export function allowlistedAction(kind: string, code = ""): { method: "POST" | "PATCH"; path: string } | null {
  const entry = ACTION_ALLOWLIST.find((candidate) => candidate.kind === kind);
  if (!entry) return null;
  if (!entry.path.includes(":code")) return { method: entry.method, path: entry.path };
  if (!CODE_RE.test(code)) return null;
  return { method: entry.method, path: entry.path.replace(":code", code) };
}

export function isAllowlisted(method: string, path: string): boolean {
  return ALLOW_RE.some((entry) => entry.method === method.toUpperCase() && entry.re.test(path));
}

export const BODY_KEYS: Record<WriteAction, readonly string[]> = {
  ticket: ["system_code", "title", "description", "type", "priority", "reporter_name"],
  ticket_comment: ["body", "visibility"],
  ticket_update: ["assignee_id", "status"],
};

const isStr = (value: unknown, max: number, required = false): boolean => (value === undefined && !required) || (typeof value === "string" && value.length <= max && (!required || value.trim().length > 0));
const isOneOf = (value: unknown, allowed: readonly string[]): boolean => typeof value === "string" && allowed.includes(value);

export function actionBodyAllowed(kind: string, body: unknown): boolean {
  if (!(WRITE_ACTIONS as readonly string[]).includes(kind)) return false;
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const bodyRecord = body as UnknownRecord;
  const keys = BODY_KEYS[kind as WriteAction];
  if (Object.keys(bodyRecord).length === 0 || !Object.keys(bodyRecord).every((key) => keys.includes(key))) return false;
  if (kind === "ticket") {
    return (
      isStr(bodyRecord.system_code, 20, true) &&
      isStr(bodyRecord.title, MAX_TITLE, true) &&
      isStr(bodyRecord.description, MAX_TEXT) &&
      isStr(bodyRecord.reporter_name, MAX_REPORTER, true) &&
      (bodyRecord.type === undefined || isOneOf(bodyRecord.type, TICKET_TYPES)) &&
      (bodyRecord.priority === undefined || isOneOf(bodyRecord.priority, TICKET_PRIORITIES))
    );
  }
  if (kind === "ticket_comment") return isStr(bodyRecord.body, MAX_TEXT, true) && isOneOf(bodyRecord.visibility, ["public", "internal"]);
  if (bodyRecord.status !== undefined && !isOneOf(bodyRecord.status, TICKET_STATUSES)) return false;
  if (bodyRecord.assignee_id !== undefined && bodyRecord.assignee_id !== null && !(Number.isInteger(bodyRecord.assignee_id) && (bodyRecord.assignee_id as number) > 0)) return false;
  return true;
}

const ARM_TTL_MS = 30_000;
const armed = new Map<string, { tokenId: string; method: string; path: string; exp: number }>();

export function armConfirmedAction(actionId: string, tokenId: string, method: string, path: string, now = Date.now()): void {
  if (!actionId || !isAllowlisted(method, path)) return;
  for (const [armedId, entry] of armed) if (entry.exp <= now) armed.delete(armedId);
  armed.set(actionId, { tokenId, method: method.toUpperCase(), path, exp: now + ARM_TTL_MS });
}

export function takeConfirmedAction(actionId: string | undefined | null, tokenId: string, method: string, path: string, now = Date.now()): boolean {
  if (!actionId) return false;
  const armedEntry = armed.get(actionId);
  if (!armedEntry) return false;
  armed.delete(actionId);
  return armedEntry.exp > now && armedEntry.tokenId === tokenId && armedEntry.method === method.toUpperCase() && armedEntry.path === path && isAllowlisted(method, path);
}

export type PendingRow = { kind: WriteAction; payload: UnknownRecord; summary: string };

export interface ActionStore {
  switches(): Promise<{ main: boolean } & Record<WriteAction, boolean>>;
  confirmedSince(userId: number, sinceIso: string): Promise<number>;
  create(action: { id: string; tokenId: string; userId: number; kind: WriteAction; payload: UnknownRecord; summary: string; expiresAt: string }): Promise<void>;
  peekKind(id: string, tokenId: string, userId: number, nowIso: string): Promise<WriteAction | null>;
  claim(id: string, tokenId: string, userId: number, nowIso: string): Promise<PendingRow | null>;
  finish(id: string, status: number, note: string): Promise<void>;
  cancel(id: string, tokenId: string, userId: number, nowIso: string): Promise<boolean>;
}

const isAction = (value: unknown): value is WriteAction => typeof value === "string" && (WRITE_ACTIONS as readonly string[]).includes(value);

// A missing table reads as "switched off".
export function mcpActionStore(db: McpDb): ActionStore {
  return {
    async switches() {
      const off = { main: false, ticket: false, ticket_comment: false, ticket_update: false };
      try {
        const settingRows = await db.prepare("SELECT key, enabled FROM mcp_settings").all<UnknownRecord>();
        const on = new Set(settingRows.results.filter((setting) => Number(setting.enabled) === 1).map((setting) => String(setting.key)));
        return { main: on.has(MAIN_SWITCH), ticket: on.has(switchKey("ticket")), ticket_comment: on.has(switchKey("ticket_comment")), ticket_update: on.has(switchKey("ticket_update")) };
      } catch (error) {
        console.warn("[mcp] switches unreadable (treated as off):", error instanceof Error ? error.message : String(error));
        return off;
      }
    },
    async confirmedSince(userId, sinceIso) {
      const countRow = await db.prepare("SELECT COUNT(*) AS n FROM mcp_pending_actions WHERE user_id = ? AND used_at >= ?").bind(userId, sinceIso).first<UnknownRecord>();
      return Number(countRow?.n ?? 0);
    },
    async create(action) {
      await db
        .prepare(
          `INSERT INTO mcp_pending_actions (id, token_id, user_id, kind, payload_json, summary, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(action.id, action.tokenId, action.userId, action.kind, JSON.stringify(action.payload), action.summary.slice(0, 2000), new Date().toISOString(), action.expiresAt)
        .run();
    },
    async peekKind(id, tokenId, userId, nowIso) {
      const pendingRow = await db
        .prepare("SELECT kind FROM mcp_pending_actions WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > ?")
        .bind(id, tokenId, userId, nowIso)
        .first<UnknownRecord>();
      return pendingRow && isAction(pendingRow.kind) ? pendingRow.kind : null;
    },
    async claim(id, tokenId, userId, nowIso) {
      // Single use: the UPDATE … RETURNING claims the row or returns nothing.
      const claimedRow = await db
        .prepare(
          `UPDATE mcp_pending_actions SET used_at = ?
            WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > ?
            RETURNING kind, payload_json, summary`,
        )
        .bind(nowIso, id, tokenId, userId, nowIso)
        .first<UnknownRecord>();
      if (!claimedRow || !isAction(claimedRow.kind)) return null;
      let payload: UnknownRecord = {};
      try {
        payload = JSON.parse(String(claimedRow.payload_json ?? "{}")) as UnknownRecord;
      } catch {
        payload = {};
      }
      return { kind: claimedRow.kind, payload, summary: String(claimedRow.summary ?? "") };
    },
    async finish(id, status, note) {
      // Keep the outcome; drop the payload (comment / description text) once it ran.
      try {
        await db.prepare("UPDATE mcp_pending_actions SET result_status = ?, result_note = ?, payload_json = '{}' WHERE id = ?").bind(status, note.slice(0, 300), id).run();
      } catch (error) {
        console.warn("[mcp] finish action failed:", error instanceof Error ? error.message : String(error));
      }
    },
    async cancel(id, tokenId, userId, nowIso) {
      const updateResult = await db
        .prepare("UPDATE mcp_pending_actions SET cancelled_at = ?, payload_json = '{}' WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND cancelled_at IS NULL")
        .bind(nowIso, id, tokenId, userId)
        .run();
      return updateResult.count > 0;
    },
  };
}

export async function setActionSwitch(db: McpDb, key: string, enabled: boolean, by: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO mcp_settings (key, enabled, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at`,
    )
    .bind(key, enabled ? 1 : 0, by, new Date().toISOString())
    .run();
}

export const SWITCH_KEYS: readonly string[] = [MAIN_SWITCH, ...WRITE_ACTIONS.map(switchKey)];

const one = (value: unknown, max: number): string => asText(value).replace(/\s+/g, " ").trim().slice(0, max);
const clip = (text: string, maxLength: number) => (text.length > maxLength ? text.slice(0, maxLength - 1) + "…" : text);

export function myDayStartIso(nowMs: number): string {
  const malaysiaTime = new Date(nowMs + MALAYSIA_UTC_OFFSET_MS);
  return new Date(Date.UTC(malaysiaTime.getUTCFullYear(), malaysiaTime.getUTCMonth(), malaysiaTime.getUTCDate()) - MALAYSIA_UTC_OFFSET_MS).toISOString();
}

export function newActionId(): string {
  const randomBytes = new Uint8Array(12);
  crypto.getRandomValues(randomBytes);
  return "mcpa_" + Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export const ACTION_ID = /^mcpa_[a-f0-9]{24}$/;

export const ticketLink = (origin: string, code: string) => `${origin}/tickets/${encodeURIComponent(code)}`;

export type Reply = { status: number; body: unknown };
export type ActionDeps = {
  store: ActionStore;
  tokenId: string;
  userId: number;
  userName: string;
  origin: string;
  read: (path: string, query?: Record<string, unknown>) => Promise<Reply>;
  write: (actionId: string, req: { method: string; path: string; body: UnknownRecord }) => Promise<Reply>;
  now?: () => number;
};

export type Outcome = { ok: boolean; text: string; status: number; target: string; body?: UnknownRecord };

const errText = (body: unknown, status: number): string => {
  const message = asRecord(body).error;
  return typeof message === "string" && message ? message : `HTTP ${status}`;
};

function readRefusal(reply: Reply, what: string): string {
  if (reply.status === 401 || reply.status === 403) return `Not available to your role: you do not have permission for ${what} in the hub.`;
  if (reply.status === 404) return `No ${what} found. Check the code with search.`;
  return `The hub answered: ${errText(reply.body, reply.status)}`;
}

type Proposal = { ok: true; code: string; body: UnknownRecord; summary: string; target: string; warnings: string[]; seen?: UnknownRecord } | { ok: false; text: string; status: number; target: string };

async function buildTicket(deps: ActionDeps, args: UnknownRecord): Promise<Proposal> {
  const system = one(args.system ?? args.system_code, 20).toUpperCase();
  const title = one(args.title, MAX_TITLE + 1);
  const description = asText(args.description).trim();
  const priority = one(args.priority, 20).toLowerCase() || "medium";
  const type = one(args.type, 20).toLowerCase() || "bug";
  const reporter = one(args.reporterName ?? args.reporter_name, MAX_REPORTER + 1) || deps.userName;
  const target = `ticket:${system || "?"}`;
  const bad = (text: string): Proposal => ({ ok: false, text, status: 400, target });
  if (!/^[A-Z0-9]{1,20}$/.test(system)) return bad("Give the system code (e.g. HC, HK) the ticket is for.");
  if (!title) return bad("Give the ticket a title.");
  if (title.length > MAX_TITLE) return bad(`The title is longer than ${MAX_TITLE} characters.`);
  if (description.length > MAX_TEXT) return bad(`The description is longer than ${MAX_TEXT} characters.`);
  if (reporter.length > MAX_REPORTER) return bad(`The reporter name is longer than ${MAX_REPORTER} characters.`);
  if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) return bad("Priority is high, medium or low.");
  if (!(TICKET_TYPES as readonly string[]).includes(type)) return bad("Type is bug or development.");
  const systemsReply = await deps.read("/api/v1/dev/systems");
  if (systemsReply.status !== 200) return { ok: false, text: readRefusal(systemsReply, "systems"), status: systemsReply.status, target };
  const systemList = Array.isArray(asRecord(systemsReply.body).systems) ? (asRecord(systemsReply.body).systems as unknown[]).map(asRecord) : [];
  const hit = systemList.find((x) => asText(x.code).toUpperCase() === system);
  if (!hit || Number(hit.active) !== 1) {
    const active = systemList.filter((x) => Number(x.active) === 1).map((x) => `${asText(x.code)} (${asText(x.name)})`);
    return bad(`No active system ${system}. Active systems: ${active.join(", ") || "none"}.`);
  }
  const body: UnknownRecord = { system_code: asText(hit.code), title, description, type, priority, reporter_name: reporter };
  const summary = [
    `Create an IT ticket in ${asText(hit.name)} (${asText(hit.code)}), logged by ${deps.userName}:`,
    `Title: ${title}`,
    `Priority: ${priority}. Type: ${type}. Reporter: ${reporter}.`,
    description ? `Description: ${clip(description, 600)}` : "Description: (none)",
  ].join("\n");
  return { ok: true, code: "", body, summary, target, warnings: [] };
}

async function readTicket(deps: ActionDeps, code: string): Promise<{ ok: true; t: UnknownRecord } | { ok: false; text: string; status: number }> {
  const reply = await deps.read(`/api/v1/dev/tickets/${encodeURIComponent(code)}`);
  if (reply.status !== 200) return { ok: false, text: readRefusal(reply, `ticket ${code}`), status: reply.status };
  return { ok: true, t: asRecord(asRecord(reply.body).ticket) };
}

async function buildComment(deps: ActionDeps, args: UnknownRecord): Promise<Proposal> {
  const code = one(args.code ?? args.id, 40).toUpperCase();
  const target = `ticket_comment:${code}`;
  const text = asText(args.body ?? args.comment).trim();
  const visibility = one(args.visibility, 20).toLowerCase() || "internal";
  const bad = (message: string): Proposal => ({ ok: false, text: message, status: 400, target });
  if (!CODE_RE.test(code)) return bad("Give a ticket code, e.g. HC-0042.");
  if (!text) return bad("Give the comment text.");
  if (text.length > MAX_TEXT) return bad(`The comment is longer than ${MAX_TEXT} characters.`);
  if (visibility !== "public" && visibility !== "internal") return bad("Visibility is internal (IT only, the default) or public (the reporter sees it).");
  const ticketRead = await readTicket(deps, code);
  if (!ticketRead.ok) return { ok: false, text: ticketRead.text, status: ticketRead.status, target };
  const warnings: string[] = [];
  if (visibility === "public") warnings.push("Public: the reporter will see this comment in their system.");
  if (["closed", "rejected"].includes(asText(ticketRead.t.status))) warnings.push(`This ticket is ${STATUS_LABEL[asText(ticketRead.t.status)] ?? asText(ticketRead.t.status)}.`);
  const summary = [
    `Add a ${visibility === "public" ? "PUBLIC (the reporter sees it)" : "internal (IT only)"} comment to ${code} "${clip(asText(ticketRead.t.title), 120)}", as ${deps.userName}:`,
    clip(text, 1500),
  ].join("\n");
  return { ok: true, code, body: { body: text, visibility: visibility }, summary, target, warnings };
}

const STATUS_ALIASES: Record<string, string> = { close: "closed", done: "resolved", resolve: "resolved", reopen: "open", "in progress": "in_progress", "on hold": "on_hold", waiting: "waiting_reporter", reject: "rejected" };

export function resolveAssignee(raw: unknown, users: UnknownRecord[], meId: number): { id: number | null; name: string } | { error: string } {
  const assigneeText = one(raw, 120);
  const lowered = assigneeText.toLowerCase();
  if (lowered === "me") {
    const me = users.find((user) => Number(user.id) === meId);
    return { id: meId, name: me ? asText(me.name) : "me" };
  }
  if (lowered === "none" || lowered === "nobody" || lowered === "unassign" || lowered === "unassigned") return { id: null, name: "nobody" };
  if (/^\d{1,9}$/.test(assigneeText)) {
    const user = users.find((x) => Number(x.id) === Number(assigneeText));
    return user ? { id: Number(user.id), name: asText(user.name) } : { error: `No active hub user with id ${assigneeText}.` };
  }
  const exact = users.filter((user) => asText(user.name).toLowerCase() === lowered);
  const matches = exact.length ? exact : users.filter((user) => asText(user.name).toLowerCase().includes(lowered));
  if (matches.length === 1) return { id: Number(matches[0].id), name: asText(matches[0].name) };
  if (matches.length === 0) return { error: `No active hub user matches "${assigneeText}".` };
  return { error: `"${assigneeText}" matches ${matches.length} people: ${matches.slice(0, 8).map((user) => `${asText(user.name)} (id ${asText(user.id)})`).join(", ")}. Give the id.` };
}

async function buildUpdate(deps: ActionDeps, args: UnknownRecord): Promise<Proposal> {
  const code = one(args.code ?? args.id, 40).toUpperCase();
  const target = `ticket_update:${code}`;
  const bad = (message: string): Proposal => ({ ok: false, text: message, status: 400, target });
  if (!CODE_RE.test(code)) return bad("Give a ticket code, e.g. HC-0042.");
  const rawStatus = one(args.status, 30).toLowerCase();
  const status = rawStatus ? (STATUS_ALIASES[rawStatus] ?? rawStatus.replace(/\s+/g, "_")) : "";
  const hasAssignee = args.assignee !== undefined && args.assignee !== null && asText(args.assignee).trim() !== "";
  if (!status && !hasAssignee) return bad("Give a new status and / or an assignee (me, none, a name or a user id).");
  if (status && !(TICKET_STATUSES as readonly string[]).includes(status)) return bad(`Status is one of: ${TICKET_STATUSES.join(", ")}.`);
  const ticketRead = await readTicket(deps, code);
  if (!ticketRead.ok) return { ok: false, text: ticketRead.text, status: ticketRead.status, target };
  const current = { status: asText(ticketRead.t.status), assigneeId: ticketRead.t.assigneeId === null || ticketRead.t.assigneeId === undefined ? null : Number(ticketRead.t.assigneeId) };
  const body: UnknownRecord = {};
  const lines: string[] = [];
  let users: UnknownRecord[] = [];
  if (hasAssignee || current.assigneeId !== null) {
    const usersReply = await deps.read("/api/v1/dev/users");
    if (usersReply.status !== 200) return { ok: false, text: readRefusal(usersReply, "the user list"), status: usersReply.status, target };
    users = Array.isArray(asRecord(usersReply.body).users) ? (asRecord(usersReply.body).users as unknown[]).map(asRecord) : [];
  }
  const nameOf = (id: number | null) => (id === null ? "nobody" : asText(users.find((x) => Number(x.id) === id)?.name) || `user ${id}`);
  if (hasAssignee) {
    const resolved = resolveAssignee(args.assignee, users, deps.userId);
    if ("error" in resolved) return bad(resolved.error);
    if (resolved.id !== current.assigneeId) {
      body.assignee_id = resolved.id;
      lines.push(`Assignee: ${nameOf(current.assigneeId)} → ${resolved.name}`);
    }
  }
  if (status && status !== current.status) {
    body.status = status;
    lines.push(`Status: ${STATUS_LABEL[current.status] ?? current.status} → ${STATUS_LABEL[status]}`);
  }
  if (!lines.length) return bad(`Nothing to change: ${code} already has that status and assignee.`);
  const warnings: string[] = [];
  if (body.status) warnings.push("Status changes are public: the reporter sees them.");
  const summary = [`Update ${code} "${clip(asText(ticketRead.t.title), 120)}", as ${deps.userName}:`, ...lines].join("\n");
  return { ok: true, code, body, summary, target, warnings, seen: current };
}

export type ProposeOutcome =
  | { ok: true; confirmationId: string; summary: string; warnings: string[]; target: string; expiresInMinutes: number }
  | { ok: false; text: string; status: number; target: string };

export async function proposeAction(deps: ActionDeps, kind: WriteAction, args: UnknownRecord): Promise<ProposeOutcome> {
  const proposeTarget = `${kind}:propose`;
  const switches = await deps.store.switches();
  if (!switches.main) return { ok: false, text: ACTIONS_OFF_MESSAGE, status: 403, target: proposeTarget };
  if (!switches[kind]) return { ok: false, text: actionOffMessage(kind), status: 403, target: proposeTarget };
  const proposal = kind === "ticket" ? await buildTicket(deps, args) : kind === "ticket_comment" ? await buildComment(deps, args) : await buildUpdate(deps, args);
  if (!proposal.ok) return proposal;
  if (!allowlistedAction(kind, proposal.code) || !actionBodyAllowed(kind, proposal.body)) return { ok: false, text: "Not possible through the AI connector (blocked by its write fence).", status: 400, target: proposal.target };
  const id = newActionId();
  const now = deps.now?.() ?? Date.now();
  await deps.store.create({
    id,
    tokenId: deps.tokenId,
    userId: deps.userId,
    kind,
    payload: { code: proposal.code, body: proposal.body, ...(proposal.seen ? { seen: proposal.seen } : {}) },
    summary: proposal.summary,
    expiresAt: new Date(now + ACTION_TTL_MS).toISOString(),
  });
  return { ok: true, confirmationId: id, summary: proposal.summary, warnings: proposal.warnings, target: proposal.target, expiresInMinutes: ACTION_TTL_MS / 60_000 };
}

export function describeWriteOutcome(kind: WriteAction, code: string, reply: Reply, origin: string): { ok: boolean; text: string } {
  if (reply.status >= 200 && reply.status < 300) {
    if (kind === "ticket") {
      const createdCode = asText(asRecord(reply.body).code);
      return { ok: true, text: `Done: ticket ${createdCode} created. ${createdCode ? ticketLink(origin, createdCode) : ""}`.trim() };
    }
    return { ok: true, text: `Done: ${kind === "ticket_comment" ? "comment added to" : "updated"} ${code}. ${ticketLink(origin, code)}` };
  }
  if (reply.status === 401 || reply.status === 403) return { ok: false, text: `Not done - the hub refused: ${errText(reply.body, reply.status)}` };
  if (reply.status === 404) return { ok: false, text: `Not done - ticket ${code} was not found.` };
  return { ok: false, text: `Not done - the hub answered: ${errText(reply.body, reply.status)}` };
}

export async function confirmAction(deps: ActionDeps, raw: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  let target = `confirm:${confirmationId.slice(0, 40)}`;
  const fail = (text: string, status: number): Outcome => ({ ok: false, text, status, target });
  if (!ACTION_ID.test(confirmationId)) return fail("Give the confirmationId from the propose_… tool.", 400);
  const now = deps.now?.() ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const switches = await deps.store.switches();
  if (!switches.main) return fail(ACTIONS_OFF_MESSAGE, 403);
  if ((await deps.store.confirmedSince(deps.userId, myDayStartIso(now))) >= ACTIONS_PER_DAY) {
    return fail(`You have reached today's limit of ${ACTIONS_PER_DAY} AI actions. Do it in the hub instead, or try again tomorrow.`, 429);
  }
  const peekedKind = await deps.store.peekKind(confirmationId, deps.tokenId, deps.userId, nowIso);
  if (peekedKind && !switches[peekedKind]) return fail(actionOffMessage(peekedKind), 403);
  const pendingAction = await deps.store.claim(confirmationId, deps.tokenId, deps.userId, nowIso);
  if (!pendingAction) return fail("That confirmation is unknown, already used, cancelled, expired (10 minutes) or not yours. Propose it again.", 404);
  if (!switches[pendingAction.kind]) {
    await deps.store.finish(confirmationId, 403, "switched off");
    return fail(actionOffMessage(pendingAction.kind), 403);
  }
  const code = asText(pendingAction.payload.code);
  const body = asRecord(pendingAction.payload.body);
  target = `${pendingAction.kind}:${code || asText(body.system_code)}`;
  const route = allowlistedAction(pendingAction.kind, code);
  if (!route || !actionBodyAllowed(pendingAction.kind, body)) {
    await deps.store.finish(confirmationId, 400, "blocked by the write fence");
    return { ok: false, text: "Not done - the request was blocked by the AI connector's write fence.", status: 400, target };
  }
  if (pendingAction.kind === "ticket_update" && pendingAction.payload.seen) {
    const seen = asRecord(pendingAction.payload.seen);
    const ticketRead = await readTicket(deps, code);
    if (!ticketRead.ok) {
      await deps.store.finish(confirmationId, ticketRead.status, "re-read refused");
      return { ok: false, text: `Not done - ${ticketRead.text}`, status: ticketRead.status, target };
    }
    const nowAssignee = ticketRead.t.assigneeId === null || ticketRead.t.assigneeId === undefined ? null : Number(ticketRead.t.assigneeId);
    if (asText(ticketRead.t.status) !== asText(seen.status) || nowAssignee !== (seen.assigneeId === null ? null : Number(seen.assigneeId))) {
      await deps.store.finish(confirmationId, 409, "changed since proposal");
      return { ok: false, text: `Not done - ${code} was changed by someone since the summary was shown. Look at it again and propose the change again.`, status: 409, target };
    }
  }
  let writeReply: Reply;
  try {
    writeReply = await deps.write(confirmationId, { method: route.method, path: route.path, body });
  } catch (error) {
    writeReply = { status: 502, body: { error: error instanceof Error ? error.message : String(error) } };
  }
  const written = describeWriteOutcome(pendingAction.kind, code, writeReply, deps.origin);
  await deps.store.finish(confirmationId, writeReply.status, written.ok ? "done" : clip(written.text, 200));
  if (pendingAction.kind === "ticket" && written.ok) target = `ticket:${asText(asRecord(writeReply.body).code) || asText(body.system_code)}`;
  return { ok: written.ok, text: written.text, status: writeReply.status, target };
}

export async function cancelAction(deps: ActionDeps, raw: unknown): Promise<Outcome> {
  const confirmationId = asText(raw).trim();
  const target = `cancel:${confirmationId.slice(0, 40)}`;
  if (!ACTION_ID.test(confirmationId)) return { ok: false, text: "Give the confirmationId from the propose_… tool.", status: 400, target };
  const done = await deps.store.cancel(confirmationId, deps.tokenId, deps.userId, new Date(deps.now?.() ?? Date.now()).toISOString());
  return done
    ? { ok: true, text: "Cancelled. Nothing was changed.", status: 200, target }
    : { ok: false, text: "Nothing to cancel: that confirmation is unknown, already used or cancelled, or not yours.", status: 404, target };
}

const W = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const ASK =
  "Nothing is changed yet: it returns a summary and a confirmationId. Show this summary to the person word for word and ask them to confirm. Only call confirm_action after they explicitly say yes; otherwise call cancel_action.";

export const ACTION_TOOLS = [
  {
    name: "propose_ticket",
    title: "Prepare a new IT ticket",
    description: `Prepare a new IT ticket, logged by the signed-in person (like the hub's New ticket button). ${ASK}`,
    inputSchema: {
      type: "object",
      properties: {
        system: { type: "string", description: "System code the ticket is for, e.g. HC, HK" },
        title: { type: "string", description: `Short title, up to ${MAX_TITLE} characters` },
        description: { type: "string", description: "What happened / what is needed" },
        priority: { type: "string", enum: [...TICKET_PRIORITIES], description: "Default medium" },
        type: { type: "string", enum: [...TICKET_TYPES], description: "Default bug" },
        reporterName: { type: "string", description: "Who reported it. Default: the signed-in person" },
      },
      required: ["system", "title"],
      additionalProperties: false,
    },
    annotations: W,
  },
  {
    name: "propose_ticket_comment",
    title: "Prepare a ticket comment",
    description: `Prepare a comment on a ticket as the signed-in person. Internal (IT only) by default; public means the reporter sees it. ${ASK}`,
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Ticket code, e.g. HC-0042" },
        body: { type: "string", description: "The comment text" },
        visibility: { type: "string", enum: ["internal", "public"], description: "Default internal" },
      },
      required: ["code", "body"],
      additionalProperties: false,
    },
    annotations: W,
  },
  {
    name: "propose_ticket_update",
    title: "Prepare an assignment or status change",
    description: `Prepare assigning a ticket and / or changing its status (including closing it), as the ticket page's Assignee picker and Status button do. Refused at confirm if the ticket changed in between. ${ASK}`,
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Ticket code, e.g. HC-0042" },
        status: { type: "string", enum: [...TICKET_STATUSES], description: "New status (closed = close it)" },
        assignee: { type: "string", description: "me, none (unassign), a person's name or a hub user id" },
      },
      required: ["code"],
      additionalProperties: false,
    },
    annotations: W,
  },
  {
    name: "confirm_action",
    title: "Confirm a prepared action",
    description: "Carry out an action prepared by a propose_… tool, ONLY after the person saw its summary and explicitly said yes. Single use, valid 10 minutes.",
    inputSchema: { type: "object", properties: { confirmationId: { type: "string" } }, required: ["confirmationId"], additionalProperties: false },
    annotations: W,
  },
  {
    name: "cancel_action",
    title: "Cancel a prepared action",
    description: "Drop an action prepared by a propose_… tool (the person said no or wants changes). Nothing is changed.",
    inputSchema: { type: "object", properties: { confirmationId: { type: "string" } }, required: ["confirmationId"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
