// Named wrappers for what staff do most: each turns friendly arguments into ONE propose_change call (write-actions.ts).
import { TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from "../../db/schema.ts";
import { asRecord, asRecordList, asText, type UnknownRecord } from "./coerce.ts";
import { clip, proposeChange, readRefusal, type ActionDeps, type ProposeOutcome } from "./write-actions.ts";
import { catalogEntry, type CatalogEntry } from "./write-catalog.ts";

export { TICKET_PRIORITIES, TICKET_STATUSES, TICKET_TYPES };
const MAX_TITLE = 200;
const MAX_TEXT = 10_000;
const MAX_REPORTER = 120;

const CODE_RE = /^[A-Za-z0-9]{1,12}-[A-Za-z0-9-]{1,20}$/;
const CODE_MESSAGE = "Give a ticket code, e.g. HC-0042.";
const CODE_PROPERTY = { type: "string", description: "Ticket code, e.g. HC-0042" };
const MEETING_ID_RE = /^\d{1,12}$/;
const MEETING_ID_MESSAGE = "Give the meeting id.";
// Never cut: a cut id or code names a different record. Each value is checked whole (pattern, list or length) below.
const collapseSpaces = (value: unknown): string => asText(value).replace(/\s+/g, " ").trim();
// A refused value too long to be a code stays out of the call log's target label.
const labelOf = (code: string): string => (code.length <= 40 ? code : "?");
const STATUS_ALIASES: Record<string, string> = { close: "closed", done: "resolved", resolve: "resolved", reopen: "open", "in progress": "in_progress", "on hold": "on_hold", waiting: "waiting_reporter", reject: "rejected" };

type Built = { ok: true; actionId: string; target?: unknown; changes: UnknownRecord; lines?: string[] } | { ok: false; text: string; status: number; target: string };
type Wrapper = { tool: string; actionId: string; title: string; description: string; properties: Record<string, unknown>; required?: string[]; build: (deps: ActionDeps, args: UnknownRecord) => Promise<Built> | Built };

const refuseBuild = (text: string, target: string): Built => ({ ok: false, text, status: 400, target });

export function resolveAssignee(raw: unknown, users: UnknownRecord[], meId: number): { id: number | null; name: string } | { error: string } {
  const assigneeText = collapseSpaces(raw);
  const lowered = assigneeText.toLowerCase();
  if (lowered === "me") {
    const signedInUser = users.find((user) => Number(user.id) === meId);
    return { id: meId, name: signedInUser ? asText(signedInUser.name) : "me" };
  }
  if (lowered === "none" || lowered === "nobody" || lowered === "unassign" || lowered === "unassigned") return { id: null, name: "nobody" };
  if (/^\d{1,9}$/.test(assigneeText)) {
    const user = users.find((candidate) => Number(candidate.id) === Number(assigneeText));
    return user ? { id: Number(user.id), name: asText(user.name) } : { error: `No active hub user with id ${assigneeText}.` };
  }
  const exact = users.filter((user) => asText(user.name).toLowerCase() === lowered);
  const matches = exact.length ? exact : users.filter((user) => asText(user.name).toLowerCase().includes(lowered));
  if (matches.length === 1) return { id: Number(matches[0].id), name: asText(matches[0].name) };
  if (matches.length === 0) return { error: `No active hub user matches "${assigneeText}".` };
  return { error: `"${assigneeText}" matches ${matches.length} people: ${matches.slice(0, 8).map((user) => `${asText(user.name)} (id ${asText(user.id)})`).join(", ")}. Give the id.` };
}

const ticketCode = (args: UnknownRecord): string => collapseSpaces(args.code ?? args.id).toUpperCase();
const meetingId = (args: UnknownRecord): string => collapseSpaces(args.id ?? args.meetingId);

const MOVE_PROPERTIES = {
  status: { type: "string", enum: [...TICKET_STATUSES], description: "New status (closed = close it)" },
  assignee: { type: "string", description: "me, none (unassign), a person's name or a hub user id" },
  priority: { type: "string", enum: [...TICKET_PRIORITIES] },
  type: { type: "string", enum: [...TICKET_TYPES] },
  module: { type: "string", description: "The part of the system the ticket is about, or none to clear it" },
};

type Moves = { ok: true; changes: UnknownRecord } | { ok: false; text: string; status: number };

// What a ticket change or a comment may set on the ticket itself.
async function readMoves(deps: ActionDeps, args: UnknownRecord): Promise<Moves> {
  const refuse = (text: string): Moves => ({ ok: false, text, status: 400 });
  const changes: UnknownRecord = {};
  const rawStatus = collapseSpaces(args.status).toLowerCase();
  const status = rawStatus ? (STATUS_ALIASES[rawStatus] ?? rawStatus.replace(/\s+/g, "_")) : "";
  if (status && !(TICKET_STATUSES as readonly string[]).includes(status)) return refuse(`Status is one of: ${TICKET_STATUSES.join(", ")}.`);
  const priority = collapseSpaces(args.priority).toLowerCase();
  if (priority && !(TICKET_PRIORITIES as readonly string[]).includes(priority)) return refuse("Priority is high, medium or low.");
  const type = collapseSpaces(args.type).toLowerCase();
  if (type && !(TICKET_TYPES as readonly string[]).includes(type)) return refuse("Type is bug or development.");
  if (collapseSpaces(args.assignee)) {
    const usersReply = await deps.read("/api/v1/dev/users");
    if (usersReply.status !== 200) return { ok: false, text: readRefusal(usersReply, "the user list"), status: usersReply.status };
    const resolved = resolveAssignee(args.assignee, asRecordList(asRecord(usersReply.body).users), deps.userId);
    if ("error" in resolved) return refuse(resolved.error);
    changes.assignee_id = resolved.id;
  }
  if (status) changes.status = status;
  if (priority) changes.priority = priority;
  if (type) changes.type = type;
  const module = collapseSpaces(args.module);
  if (module) changes.module = module.toLowerCase() === "none" ? null : module;
  return { ok: true, changes };
}

export const WRAPPERS: readonly Wrapper[] = [
  {
    tool: "propose_ticket",
    actionId: "tickets_create",
    title: "Prepare a new IT ticket",
    description: "Prepare a new IT ticket, logged by the signed-in person (like the hub's New ticket button).",
    properties: {
      system: { type: "string", description: "System code the ticket is for, e.g. HC, HK" },
      title: { type: "string", description: `Short title, up to ${MAX_TITLE} characters` },
      description: { type: "string", description: "What happened / what is needed" },
      priority: { type: "string", enum: [...TICKET_PRIORITIES], description: "Default medium" },
      type: { type: "string", enum: [...TICKET_TYPES], description: "Default bug" },
      reporterName: { type: "string", description: "Who reported it (a name only: they do not see the ticket in their own system). Default: the signed-in person" },
    },
    required: ["system", "title"],
    async build(deps, args) {
      const system = collapseSpaces(args.system ?? args.system_code).toUpperCase();
      const title = collapseSpaces(args.title);
      const description = asText(args.description).trim();
      const priority = collapseSpaces(args.priority).toLowerCase() || "medium";
      const type = collapseSpaces(args.type).toLowerCase() || "bug";
      const reporter = collapseSpaces(args.reporterName ?? args.reporter_name) || deps.userName;
      const target = `tickets_create:${labelOf(system) || "?"}`;
      if (!/^[A-Z0-9]{1,20}$/.test(system)) return refuseBuild("Give the system code (e.g. HC, HK) the ticket is for.", target);
      if (!title) return refuseBuild("Give the ticket a title.", target);
      if (title.length > MAX_TITLE) return refuseBuild(`The title is longer than ${MAX_TITLE} characters.`, target);
      if (description.length > MAX_TEXT) return refuseBuild(`The description is longer than ${MAX_TEXT} characters.`, target);
      if (reporter.length > MAX_REPORTER) return refuseBuild(`The reporter name is longer than ${MAX_REPORTER} characters.`, target);
      if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) return refuseBuild("Priority is high, medium or low.", target);
      if (!(TICKET_TYPES as readonly string[]).includes(type)) return refuseBuild("Type is bug or development.", target);
      const systemsReply = await deps.read("/api/v1/dev/systems");
      if (systemsReply.status !== 200) return { ok: false, text: readRefusal(systemsReply, "systems"), status: systemsReply.status, target };
      const systemList = asRecordList(asRecord(systemsReply.body).systems);
      const matchedSystem = systemList.find((candidate) => asText(candidate.code).toUpperCase() === system);
      if (!matchedSystem || Number(matchedSystem.active) !== 1) {
        const active = systemList.filter((candidate) => Number(candidate.active) === 1).map((candidate) => `${asText(candidate.code)} (${asText(candidate.name)})`);
        return refuseBuild(`No active system ${system}. Active systems: ${active.join(", ") || "none"}.`, target);
      }
      return {
        ok: true,
        actionId: "tickets_create",
        changes: { system_code: asText(matchedSystem.code), title, description, type, priority, reporter_name: reporter },
        lines: [`New ticket in ${asText(matchedSystem.name)} (${asText(matchedSystem.code)}), logged by ${deps.userName}.`],
      };
    },
  },
  {
    tool: "propose_ticket_comment",
    actionId: "tickets_comment_add",
    title: "Prepare a ticket comment",
    description: "Prepare a comment on a ticket as the signed-in person. Internal (IT only) by default; public is for the reporter (not seen on a ticket logged in the hub). The same card can also set the ticket's status, assignee, priority, type and module: use it when the person asks for a comment and changes together.",
    properties: {
      code: CODE_PROPERTY,
      body: { type: "string", description: "The comment text" },
      visibility: { type: "string", enum: ["internal", "public"], description: "Default internal" },
      ...MOVE_PROPERTIES,
    },
    required: ["code", "body"],
    async build(deps, args) {
      const code = ticketCode(args);
      const text = asText(args.body ?? args.comment).trim();
      const visibility = collapseSpaces(args.visibility).toLowerCase() || "internal";
      const target = `tickets_comment_add:${labelOf(code)}`;
      if (!CODE_RE.test(code)) return refuseBuild(CODE_MESSAGE, target);
      if (!text) return refuseBuild("Give the comment text.", target);
      if (text.length > MAX_TEXT) return refuseBuild(`The comment is longer than ${MAX_TEXT} characters.`, target);
      if (visibility !== "public" && visibility !== "internal") return refuseBuild("Visibility is internal (IT only, the default) or public (for the reporter).", target);
      const moves = await readMoves(deps, args);
      if (!moves.ok) return { ...moves, target };
      return {
        ok: true,
        actionId: "tickets_comment_add",
        target: code,
        changes: { body: text, visibility, ...moves.changes },
        lines: [`A ${visibility === "public" ? "PUBLIC (for the reporter)" : "internal (IT only)"} comment.`],
      };
    },
  },
  {
    tool: "propose_ticket_update",
    actionId: "tickets_update",
    title: "Prepare a ticket change",
    description: "Prepare changing a ticket's status (including closing it), assignee, priority, type and module: any of them in one card. With a comment or a reply as well, use propose_ticket_comment. Refused at confirm if the ticket changed in between.",
    properties: { code: CODE_PROPERTY, ...MOVE_PROPERTIES },
    required: ["code"],
    async build(deps, args) {
      const code = ticketCode(args);
      const target = `tickets_update:${labelOf(code)}`;
      if (!CODE_RE.test(code)) return refuseBuild(CODE_MESSAGE, target);
      const moves = await readMoves(deps, args);
      if (!moves.ok) return { ...moves, target };
      if (!Object.keys(moves.changes).length) return refuseBuild("Say what to change: status, assignee, priority, type or module.", target);
      return { ok: true, actionId: "tickets_update", target: code, changes: moves.changes };
    },
  },
  {
    tool: "propose_ticket_priority",
    actionId: "tickets_update",
    title: "Prepare a priority change",
    description: "Prepare changing a ticket's priority (high, medium, low).",
    properties: { code: CODE_PROPERTY, priority: { type: "string", enum: [...TICKET_PRIORITIES] } },
    required: ["code", "priority"],
    build(_deps, args) {
      const code = ticketCode(args);
      const priority = collapseSpaces(args.priority).toLowerCase();
      const target = `tickets_update:${labelOf(code)}`;
      if (!CODE_RE.test(code)) return refuseBuild(CODE_MESSAGE, target);
      if (!(TICKET_PRIORITIES as readonly string[]).includes(priority)) return refuseBuild("Priority is high, medium or low.", target);
      return { ok: true, actionId: "tickets_update", target: code, changes: { priority } };
    },
  },
  {
    tool: "propose_ticket_pickup",
    actionId: "tickets_pickup",
    title: "Prepare picking up a ticket",
    description: "Prepare picking up a ticket: assign it to me, and In progress if it was Open (the Pick up button). Refused if someone else has it.",
    properties: { code: CODE_PROPERTY },
    required: ["code"],
    build(_deps, args) {
      const code = ticketCode(args);
      if (!CODE_RE.test(code)) return refuseBuild(CODE_MESSAGE, `tickets_pickup:${code}`);
      return { ok: true, actionId: "tickets_pickup", target: code, changes: {} };
    },
  },
  {
    tool: "propose_notifications_read",
    actionId: "notifications_read",
    title: "Prepare marking notifications read",
    description: "Prepare marking one ticket notification (id) or all of mine as read.",
    properties: { id: { type: "number", description: "One notification id. Leave out for all." } },
    build(_deps, args) {
      if (args.id !== undefined && !(Number.isInteger(args.id) && (args.id as number) > 0)) return refuseBuild("id is a notification id (a whole number), or leave it out for all.", "notifications_read");
      return { ok: true, actionId: "notifications_read", changes: args.id === undefined ? {} : { id: args.id } };
    },
  },
  {
    tool: "propose_meeting_booking",
    actionId: "meetings_create",
    title: "Prepare a meeting booking",
    description: "Prepare booking a meeting (a room and / or a video link) with the signed-in person as organiser. Attendees get an email invite once it is confirmed. Times carry their zone, e.g. 2026-12-14T10:00:00+08:00.",
    properties: {
      title: { type: "string" },
      start: { type: "string", description: "Start, ISO time with zone" },
      end: { type: "string", description: "End, ISO time with zone" },
      roomId: { type: "number", description: "Meeting room id (meetings_today or erp_get /api/v1/meetings/calendar list them). Leave out for video only." },
      attendees: { type: "array", items: { type: "string" }, description: "People keys from the meetings directory" },
      videoType: { type: "string", enum: ["none", "meet", "zoom", "link"], description: "meet = create a Google Meet link; zoom or link = paste videoUrl" },
      videoUrl: { type: "string" },
      notes: { type: "string" },
    },
    required: ["title", "start", "end"],
    build(_deps, args) {
      const changes: UnknownRecord = {};
      for (const key of ["title", "start", "end", "roomId", "attendees", "videoType", "videoUrl", "notes"]) if (args[key] !== undefined) changes[key] = args[key];
      return { ok: true, actionId: "meetings_create", changes };
    },
  },
  {
    tool: "propose_meeting_change",
    actionId: "meetings_update",
    title: "Prepare a meeting change",
    description: "Prepare changing a meeting the person organises: title, time, room, attendees or notes. Attendees get an email once it is confirmed.",
    properties: {
      id: { type: "number", description: "Meeting id" },
      title: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      roomId: { type: ["number", "null"] },
      attendees: { type: "array", items: { type: "string" } },
      notes: { type: "string" },
      scope: { type: "string", enum: ["one", "following"], description: "For a repeating meeting: only this one (default) or this and the following ones" },
    },
    required: ["id"],
    build(_deps, args) {
      const id = meetingId(args);
      if (!MEETING_ID_RE.test(id)) return refuseBuild(MEETING_ID_MESSAGE, "meetings_update");
      const changes: UnknownRecord = {};
      for (const key of ["title", "start", "end", "roomId", "attendees", "notes", "scope"]) if (args[key] !== undefined) changes[key] = args[key];
      return { ok: true, actionId: "meetings_update", target: id, changes };
    },
  },
  {
    tool: "propose_meeting_cancel",
    actionId: "meetings_cancel",
    title: "Prepare cancelling a meeting",
    description: "Prepare cancelling a meeting the person organises (attendees get an email). High risk: after confirm_action it waits for the person's Approve in the hub; it is never done from the chat.",
    properties: { id: { type: "number", description: "Meeting id" }, scope: { type: "string", enum: ["one", "following"], description: "Default one" } },
    required: ["id"],
    build(_deps, args) {
      const id = meetingId(args);
      if (!MEETING_ID_RE.test(id)) return refuseBuild(MEETING_ID_MESSAGE, "meetings_cancel");
      return { ok: true, actionId: "meetings_cancel", target: id, changes: args.scope === undefined ? {} : { scope: args.scope } };
    },
  },
  {
    tool: "propose_meeting_start_end",
    actionId: "meetings_start_end",
    title: "Prepare starting or ending a meeting",
    description: "Prepare starting a meeting the person organises, or ending it now (which frees the room).",
    properties: { id: { type: "number", description: "Meeting id" }, act: { type: "string", enum: ["start", "end"] } },
    required: ["id", "act"],
    build(_deps, args) {
      const id = meetingId(args);
      const startOrEnd = collapseSpaces(args.act).toLowerCase();
      if (!MEETING_ID_RE.test(id)) return refuseBuild(MEETING_ID_MESSAGE, "meetings_start_end");
      if (startOrEnd !== "start" && startOrEnd !== "end") return refuseBuild("act is start or end.", `meetings_start_end:${id}`);
      return { ok: true, actionId: "meetings_start_end", target: { id, act: startOrEnd }, changes: {} };
    },
  },
  {
    tool: "propose_health_check_now",
    actionId: "health_check_now",
    title: "Prepare running the health checks now",
    description: "Prepare running the health checks of every system now (the System health page's Check now button).",
    properties: {},
    build() {
      return { ok: true, actionId: "health_check_now", changes: {} };
    },
  },
];

export const WRAPPER_ENTRY: Record<string, string> = Object.fromEntries(WRAPPERS.map((wrapper) => [wrapper.tool, wrapper.actionId]));
// list_write_actions names the first wrapper for an action.
export const WRAPPER_FOR_ACTION: Record<string, string> = Object.fromEntries([...WRAPPERS].reverse().map((wrapper) => [wrapper.actionId, wrapper.tool]));

export async function runWrapper(deps: ActionDeps, tool: string, args: UnknownRecord): Promise<ProposeOutcome> {
  const wrapper = WRAPPERS.find((candidate) => candidate.tool === tool);
  if (!wrapper) return { ok: false, text: `Unknown tool: ${clip(tool, 60)}`, status: 400, target: tool };
  const built = await wrapper.build(deps, args);
  if (!built.ok) return built;
  return proposeChange(deps, built.actionId, built.target, built.changes, { lines: built.lines });
}

const ASK =
  "Nothing is changed yet: it returns a summary (before → after) and a confirmationId. Show this summary to the person word for word and ask them to confirm. Only call confirm_action after they explicitly say yes; otherwise call cancel_action.";

const annotationsFor = (entry: CatalogEntry | undefined) => ({ readOnlyHint: false, destructiveHint: entry?.tier === "high", idempotentHint: false, openWorldHint: entry?.openWorld === true });

const WRAPPER_TOOLS = WRAPPERS.map((wrapper) => ({
  name: wrapper.tool,
  title: wrapper.title,
  description: `${wrapper.description} ${ASK}`,
  inputSchema: { type: "object", properties: wrapper.properties, ...(wrapper.required ? { required: wrapper.required } : {}), additionalProperties: false },
  annotations: annotationsFor(catalogEntry(wrapper.actionId)),
}));

export const GENERIC_ACTION_TOOLS = [
  {
    name: "list_write_actions",
    title: "What I can change through the AI",
    description: "The hub changes the signed-in person can make through the AI right now: each action_id with its risk tier, target and fields, filtered by their permissions and the admin's switches; switched-off modules say which switch to ask an admin for.",
    inputSchema: { type: "object", properties: { module: { type: "string", description: "Only this module, e.g. tickets, meetings, billing" } }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "propose_change",
    title: "Prepare any change in the hub",
    description: `Prepare one change from list_write_actions: action_id, target (the record's code or id; an object when it has two, e.g. {"code":"HC-0042","id":"5"}) and changes (field: new value). Validates the fields, checks the person's permission, reads the record as they see it and answers before → after with a confirmationId. Prefer a propose_… tool when one fits. ${ASK}`,
    inputSchema: {
      type: "object",
      properties: {
        action_id: { type: "string", description: "From list_write_actions, e.g. tickets_update" },
        target: { type: ["string", "number", "object"], description: "The record: ticket code, id or key; an object for two (code + id)" },
        changes: { type: "object", description: "Field: new value, only fields list_write_actions names" },
      },
      required: ["action_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  ...WRAPPER_TOOLS,
  {
    name: "confirm_action",
    title: "Confirm a prepared action",
    description:
      "Carry out an action prepared by propose_change or a propose_… tool, ONLY after the person saw its summary and explicitly said yes. Single use, valid 10 minutes. A high-risk action is not carried out here: it then waits for the person to click Approve in the hub (AI Connector > Waiting for your approval) within 24 hours; tell them so.",
    inputSchema: { type: "object", properties: { confirmationId: { type: "string" } }, required: ["confirmationId"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "cancel_action",
    title: "Cancel a prepared action",
    description: "Drop an action prepared by propose_change or a propose_… tool (the person said no or wants changes). Nothing is changed.",
    inputSchema: { type: "object", properties: { confirmationId: { type: "string" } }, required: ["confirmationId"], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];
