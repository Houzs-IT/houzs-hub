// Every non-GET route of the hub, one entry each: the single source of truth for what the AI connector may write.
// A test loads the assembled app and fails when a registered write route has no entry here (test/mcp-write-catalog.test.mjs).
// Imports card-text.ts and staff-words.ts alone, which import nothing else, so the fence in dev-auth.ts and the tests can load it as is.
import { own, say, type Sentence } from "./card-text.ts";
import { findCodeWord, formatDay, formatHour, formatYesNo, labelField, listChoices, listFieldLabels, nameAction, nameRecordType, WEEKDAY_NAMES } from "./staff-words.ts";

export type Tier = "normal" | "high" | "excluded";
export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";
// create: before is none; delete: after is deleted; update / action: before and after are read from the record.
export type ChangeKind = "create" | "update" | "delete" | "action";
export type FieldType = "text" | "int" | "number" | "bool" | "date" | "datetime" | "list" | "json";
// field: the record's own key for this body key when they differ (assignee_id in the body, assigneeId in the ticket).
// A dotted field walks into the record: "video.type" reads { video: { type } }.
// The hub's own limits, so a value it would refuse, or quietly drop, is refused before the person is asked:
// least / most for numbers, filled = not blank, pattern + example for text, each for a list's values, row for a list of records.
export type FieldSpec = {
  type: FieldType;
  max?: number;
  options?: readonly string[];
  nullable?: boolean;
  required?: boolean;
  field?: string;
  least?: number;
  most?: number;
  filled?: boolean;
  // A date the hub fills in itself when it is sent blank.
  blank?: boolean;
  pattern?: RegExp;
  example?: string;
  each?: FieldSpec;
  row?: Readonly<Record<string, FieldSpec>>;
};
// The GET route that reads the record "before", as the person. key holds the record, or a list matched by listBy.
// recordKeys: the keys that route really answers with, so a body key can never silently read as (none).
// notOnRecord: body keys that are no field of the record (a new comment's text, a scope flag), and so have no "before".
export type ReadSpec = { path: string; key: string; listBy?: { field: string; param: string }; watch?: readonly string[]; recordKeys?: readonly string[]; notOnRecord?: readonly string[] };
// needs: ANY ONE group, a group = ALL of its permissions, exactly as the route's need(...) chain checks; null = any signed-in person.
export type CatalogEntry = {
  id: string;
  method: WriteMethod;
  path: string;
  module: string;
  tier: Tier;
  summary: string;
  needs: readonly (readonly string[])[] | null;
  entity: string;
  kind: ChangeKind;
  verb?: string;
  body?: Readonly<Record<string, FieldSpec>>;
  read?: ReadSpec;
  params?: Readonly<Record<string, string>>;
  openWorld?: boolean;
  // The route replaces the whole record: a field left out of the body goes back to its default, so none may be left out.
  replacesWholeRecord?: boolean;
  reason?: string;
};

const IT = [["it"]] as const;
const BILLING_EDIT = [["billing_edit"]] as const;
const ACCOUNTS_EDIT = [["accounts_edit"]] as const;
const HEALTH_EDIT = [["health_edit"]] as const;
const ROOMS = [["meeting_rooms"]] as const;

const TICKET_STATUSES = ["open", "in_progress", "on_hold", "testing", "waiting_reporter", "resolved", "closed", "rejected"] as const;
const TICKET_PRIORITIES = ["high", "medium", "low"] as const;
const TICKET_TYPES = ["bug", "development"] as const;
// Copies of the hub's own lists (this file imports nothing at runtime); test/mcp-write-values.test.mjs keeps them the same.
export const HUB_LISTS = {
  accountStatus: ["yes", "partly", "not_yet", "cant_move"],
  chargeStatus: ["confirmed", "to_confirm", "to_fill_in", "not_active", "cancelled"],
  chargeBilled: ["", "monthly", "yearly", "credit", "usage"],
  billingSystem: ["CONTS", "HC", "HK", "CONNECT", "2990", "HUB", "CARRES"],
  invoiceLineKind: ["charge", "tax", "discount", "rounding"],
  meetingVideo: ["none", "meet", "zoom", "link"],
  meetingRepeat: ["none", "daily", "weekdays", "weekly", "monthly"],
  reminderChannel: ["erp", "email", "wa"],
} as const;
const HEALTH_ADDRESS = { pattern: /^(https:\/\/\S+)?$/, example: "an address starting with https://, without spaces" } as const;
const HTTPS_ADDRESS = { pattern: /^(https:\/\/.+)?$/i, example: "an address starting with https://" } as const;
const MONEY_LIMIT = 1_000_000_000;

const text = (max = 500, extra: Partial<FieldSpec> = {}): FieldSpec => ({ type: "text", max, ...extra });
const integerField = (extra: Partial<FieldSpec> = {}): FieldSpec => ({ type: "int", ...extra });
const numberField = (extra: Partial<FieldSpec> = {}): FieldSpec => ({ type: "number", ...extra });
const bool: FieldSpec = { type: "bool" };
const date = (extra: Partial<FieldSpec> = {}): FieldSpec => ({ type: "date", ...extra });
const listOf = (max: number, each: FieldSpec): FieldSpec => ({ type: "list", max, each });
const rowsOf = (max: number, row: Readonly<Record<string, FieldSpec>>): FieldSpec => ({ type: "list", max, row });
const oneOf = (options: readonly string[], extra: Partial<FieldSpec> = {}): FieldSpec => ({ type: "text", options, ...extra });

// routes/portal/dev/tickets.ts answers with the ticket row, so its keys are the schema's own property names.
const TICKET_KEYS = ["code", "title", "description", "status", "priority", "type", "module", "assigneeId", "systemCode", "reporterName"] as const;
const TICKET_READ: ReadSpec = { path: "/api/v1/dev/tickets/:code", key: "ticket", watch: ["status", "assigneeId", "priority"], recordKeys: TICKET_KEYS };
const COMMENT_READ: ReadSpec = { path: "/api/v1/dev/tickets/:code", key: "events", listBy: { field: "id", param: "id" }, watch: ["body"], recordKeys: ["id", "kind", "body", "visibility", "authorName", "userId"] };
// A comment is a new row on the ticket, so only what it may move on the ticket is a field of the record it is read from.
const COMMENT_ADD_READ: ReadSpec = { ...TICKET_READ, watch: [], notOnRecord: ["body", "visibility"] };
// routes/sys/meetings/meetings-shared.ts publicMeeting(): the video sits under video.type / video.url.
const MEETING_KEYS = ["id", "title", "start", "end", "roomId", "organizer", "attendees", "notes", "video.type", "video.url", "reminders", "status", "seriesId"] as const;
const MEETING_READ: ReadSpec = { path: "/api/v1/meetings/meetings/:id", key: "meeting", watch: ["status", "start", "end", "roomId"], recordKeys: MEETING_KEYS, notOnRecord: ["scope"] };
const listRead = (path: string, key: string, recordKeys: readonly string[], param = "id", field = "id"): ReadSpec => ({ path, key, listBy: { field, param }, recordKeys });
// Each list below is the GET route's own projection: a drizzle select answers with the schema's property names.
const HEALTH_TARGET_KEYS = ["id", "name", "systemCode", "checkUrl", "dbCheckUrl", "pageUrl", "sort", "active"] as const;
const ACCOUNT_KEYS = ["id", "name", "companies", "vendor", "mainOwner", "control", "itAccess", "status", "billsTo", "registerIds", "nextStep"] as const;
const USER_KEYS = ["id", "email", "username", "name", "permAllow", "permDeny", "active", "lockedUntil", "roles"] as const;
const LINE_KEYS = ["id", "txnDate", "card", "description", "registerId", "amountMyr", "notes", "checkedByHand"] as const;
const CHARGE_KEYS = ["id", "registerId", "accountId", "company", "system", "systemCode", "projectRef", "module", "splitByUsage", "vendor", "serviceType", "usedFor", "plan", "amount", "currency", "billed", "card", "status", "checkedOn", "keyName", "notes", "splits"] as const;
const CARD_KEYS = ["id", "nickname", "bank", "holder", "company", "statementDay", "notes", "last4"] as const;
// routes/billing/index.ts answers invoice lines in their own invoiceLines list; the connector hangs the invoice's own lines on it (see childrenOnFile), so "lines" really is a field of the record the card reads.
const INVOICE_KEYS = ["id", "vendor", "invoiceNo", "invoiceDate", "periodFrom", "periodTo", "billTo", "total", "currency", "chargeId", "statementLineId", "notes", "lines"] as const;
const REF_KEYS = ["ref", "vendor", "name", "chargeId", "inUse"] as const;
const LINK_KEYS = ["id", "code", "name", "rooms", "length", "days", "from", "to", "until", "hosts", "createdIn", "active", "createdBy", "audience"] as const;

const CHARGE_BODY = {
  vendor: text(200, { filled: true }),
  registerId: text(1000),
  company: text(1000),
  system: text(1000),
  serviceType: text(1000),
  usedFor: text(1000),
  plan: text(1000),
  card: text(1000),
  keyName: text(1000),
  projectRef: text(1000),
  module: text(1000),
  notes: text(1000),
  amount: numberField({ nullable: true, least: 0, most: MONEY_LIMIT }),
  currency: oneOf(["USD", "MYR"]),
  billed: oneOf(HUB_LISTS.chargeBilled),
  status: oneOf(HUB_LISTS.chargeStatus),
  checkedOn: date({ nullable: true }),
  systemCode: oneOf(["", ...HUB_LISTS.billingSystem]),
  splitByUsage: bool,
  splits: rowsOf(20, { systemCode: oneOf(HUB_LISTS.billingSystem, { required: true }), percent: numberField({ required: true, least: 0.01, most: 100 }) }),
  accountId: integerField({ nullable: true }),
};
const LINE_BODY = { txnDate: date(), amountMyr: numberField({ least: -MONEY_LIMIT, most: MONEY_LIMIT }), checkedByHand: bool, card: text(1000), description: text(1000), registerId: text(1000), notes: text(1000) };
const CARD_BODY = { nickname: text(60, { filled: true }), bank: text(1000), holder: text(1000), company: text(1000), notes: text(1000), last4: text(4, { pattern: /^(\d{4})?$/, example: "exactly the last 4 digits" }), statementDay: integerField({ nullable: true, least: 1, most: 31 }) };
const INVOICE_BODY = {
  invoiceNo: text(100, { filled: true }),
  invoiceDate: date(),
  vendor: text(200, { filled: true }),
  currency: oneOf(["USD", "MYR"]),
  total: numberField({ least: -MONEY_LIMIT, most: MONEY_LIMIT }),
  billTo: text(300),
  notes: text(1000),
  periodFrom: date({ nullable: true }),
  periodTo: date({ nullable: true }),
  statementLineId: integerField({ nullable: true }),
  chargeId: integerField({ nullable: true }),
  lines: rowsOf(200, {
    id: integerField(),
    invoiceId: integerField(),
    description: text(300),
    projectRef: text(100),
    amount: numberField({ required: true, least: -MONEY_LIMIT, most: MONEY_LIMIT }),
    kind: oneOf(HUB_LISTS.invoiceLineKind, { required: true }),
  }),
};
const ACCOUNT_BODY = {
  name: text(200, { filled: true }),
  companies: text(1000),
  vendor: text(1000),
  mainOwner: text(1000),
  control: text(1000),
  itAccess: text(1000),
  billsTo: text(1000),
  registerIds: text(1000),
  nextStep: text(1000),
  status: oneOf(HUB_LISTS.accountStatus),
};
const HEALTH_TARGET_BODY = {
  name: text(80, { filled: true }),
  checkUrl: text(500, { filled: true, ...HEALTH_ADDRESS }),
  dbCheckUrl: text(500, { nullable: true, ...HEALTH_ADDRESS }),
  pageUrl: text(500, HEALTH_ADDRESS),
  systemCode: text(20, { nullable: true, pattern: /^\S+$|^$/, example: "a system code" }),
  active: bool,
  sort: integerField({ least: 0, most: 999 }),
};
// guestEmails is left out on purpose: inviting people outside the company stays in the hub.
const MEETING_FIELDS = {
  title: text(200, { filled: true }),
  roomId: integerField({ nullable: true }),
  attendees: listOf(200, text(100, { filled: true })),
  // publicMeeting() nests the video, so the before comes from video.type / video.url.
  videoType: oneOf(HUB_LISTS.meetingVideo, { field: "video.type" }),
  videoUrl: text(500, { field: "video.url", ...HTTPS_ADDRESS }),
  notes: text(5000),
  reminders: rowsOf(5, { min: integerField({ required: true, least: 5, most: 10_080 }), ch: listOf(3, oneOf(HUB_LISTS.reminderChannel)) }),
};
// repeat and repeatUntil are read by the booking route only: the change route ignores them (routes/sys/meetings/bookings.ts).
const TICKET_MOVES = { status: oneOf(TICKET_STATUSES), priority: oneOf(TICKET_PRIORITIES), type: oneOf(TICKET_TYPES), assignee_id: integerField({ nullable: true, field: "assigneeId" }), module: text(60, { nullable: true }) };
const MEETING_BODY = {
  ...MEETING_FIELDS,
  start: { type: "datetime", required: true } as FieldSpec,
  end: { type: "datetime", required: true } as FieldSpec,
  repeat: oneOf(HUB_LISTS.meetingRepeat),
  repeatUntil: date(),
};
const MEETING_UPDATE_BODY = {
  ...MEETING_FIELDS,
  start: { type: "datetime" } as FieldSpec,
  end: { type: "datetime" } as FieldSpec,
  scope: oneOf(["one", "following"]),
};
// 0 is Sunday.
const WEEKDAY: FieldSpec = { type: "int", least: 0, most: 6 };
const ROOM_BODY = {
  name: text(80, { required: true, filled: true }),
  location: text(80),
  address: text(300),
  floor: text(80),
  seats: integerField({ required: true, least: 1, most: 500 }),
  equipment: listOf(20, text(40, { filled: true })),
  days: { ...listOf(7, WEEKDAY), field: "open_days" } as FieldSpec,
  openFrom: integerField({ field: "open_from", least: 0, most: 23 }),
  openTo: integerField({ field: "open_to", least: 1, most: 24 }),
  // The rows as the hub shows them carry their ids, which the route ignores.
  closures: rowsOf(100, { id: integerField(), from: date({ required: true }), to: date({ blank: true }), reason: text(120) }),
  color: text(7, { pattern: /^#[0-9a-fA-F]{6}$/, example: "a color like #0b8043" }),
  bufferMin: integerField({ field: "buffer_min", least: 0, most: 120 }),
  maxHours: integerField({ field: "max_hours", least: 0, most: 24 }),
  advanceDays: integerField({ field: "advance_days", least: 0, most: 730 }),
  active: bool,
};
const ROOM_READ: ReadSpec = {
  path: "/api/v1/meetings/bootstrap",
  key: "rooms",
  listBy: { field: "id", param: "id" },
  // Every setting the route replaces wholesale, so a change someone else made is seen before this one lands.
  watch: ["name", "location", "address", "floor", "seats", "equipment", "open_days", "open_from", "open_to", "color", "buffer_min", "max_hours", "advance_days", "active", "closures"],
  recordKeys: ["id", "name", "location", "address", "floor", "seats", "equipment", "open_days", "open_from", "open_to", "color", "buffer_min", "max_hours", "advance_days", "active", "closures"],
};
const LINK_BODY = {
  name: text(80, { filled: true }),
  rooms: listOf(50, integerField()),
  hosts: listOf(20, text(100, { filled: true })),
  days: listOf(7, WEEKDAY),
  length: integerField({ least: 15, most: 480 }),
  from: integerField({ least: 0, most: 23 }),
  to: integerField({ least: 1, most: 24 }),
  audience: oneOf(["anyone", "staff"]),
  until: date({ nullable: true }),
};
// A create the hub refuses without these fields.
const requireFields = (body: Readonly<Record<string, FieldSpec>>, ...names: string[]): Record<string, FieldSpec> =>
  Object.fromEntries(Object.entries(body).map(([key, spec]) => [key, names.includes(key) ? { ...spec, required: true } : spec]));

const SYSTEM_API = "System API: other systems call it with their own API key, never a staff session.";
const SYSTEM_REPORT = "Machine report from another system (its API key), not a person's action.";
const CONNECTOR_ITSELF = "The AI connector's own setup: the connector never manages itself.";
const CRON = "Cron tick: in-process with this isolate's secret only.";
// The owner's rule: the AI connector never deletes anything (delete, remove, trash, discard, archive or hide). No switch
// or tier turns it back on: the entries are excluded and neverDeleteRefusal refuses them again at propose and confirm.
export const NEVER_DELETE_REASON = "the AI app never deletes, removes, archives or hides anything";

// The owner's rule, his answer on 2026-12-24 in his own words: close changing role permissions. So the AI connector
// never changes who may do what, neither a user's roles nor a role's own permissions. Same shape as the delete rule:
// the role entries are excluded, no switch turns them back on, and roles is left out of users_update's body, which
// checkChanges then refuses at propose and again at confirm, a proposal that was already waiting included.
export const NEVER_ROLES_REASON = "the AI app never changes roles or permissions";

// The owner's rule: no AI app may close or open a system, not even through an approval in the hub.
const NEVER_SWITCH_REASON = "the AI app never switches a system to maintenance or back";

type ExcludedArgs = [id: string, method: WriteMethod, path: string, module: string, summary: string, reason: string];
const excluded = (...[id, method, path, module, summary, reason]: ExcludedArgs): CatalogEntry => ({ id, method, path, module, tier: "excluded", summary, needs: null, entity: module, kind: "action", reason });

export const WRITE_CATALOG: readonly CatalogEntry[] = [
  // Tickets (portal): need("it") on /tickets/*.
  { id: "tickets_create", method: "POST", path: "/api/v1/dev/tickets", module: "tickets", tier: "normal", summary: "Log a new IT ticket as the signed-in person (the New ticket button).", needs: IT, entity: "ticket", kind: "create",
    body: { system_code: text(20, { required: true, filled: true }), title: text(200, { required: true, filled: true }), description: text(10_000), type: oneOf(TICKET_TYPES), priority: oneOf(TICKET_PRIORITIES), reporter_name: text(120, { required: true, filled: true }) } },
  { id: "tickets_pickup", method: "POST", path: "/api/v1/dev/tickets/:code/pickup", module: "tickets", tier: "normal", summary: "Pick up a ticket: assign it to me (and In progress if it was Open).", needs: IT, entity: "ticket", kind: "action", verb: "pick up", read: TICKET_READ },
  { id: "tickets_update", method: "PATCH", path: "/api/v1/dev/tickets/:code", module: "tickets", tier: "normal", summary: "Change a ticket's status, priority, type, assignee or module.", needs: IT, entity: "ticket", kind: "update", read: TICKET_READ,
    body: TICKET_MOVES },
  { id: "tickets_reorder", method: "POST", path: "/api/v1/dev/tickets/reorder", module: "tickets", tier: "normal", summary: "Set the Board order of up to 200 tickets (no timeline event).", needs: IT, entity: "ticket", kind: "action", verb: "reorder",
    body: { codes: { ...listOf(200, text(40, { filled: true })), filled: true, required: true } } },
  excluded("tickets_delete", "DELETE", "/api/v1/dev/tickets/:code", "tickets", "Delete a ticket for good, with its comments and files.", NEVER_DELETE_REASON),
  { id: "tickets_comment_add", method: "POST", path: "/api/v1/dev/tickets/:code/comments", module: "tickets", tier: "normal", summary: "Comment on a ticket (internal, or public for the reporter), optionally changing its status, priority, type, assignee or module with it.", needs: IT, entity: "ticket", kind: "create", read: COMMENT_ADD_READ,
    body: { body: text(10_000, { required: true, filled: true }), visibility: oneOf(["public", "internal"], { required: true }), ...TICKET_MOVES } },
  { id: "tickets_comment_edit", method: "PATCH", path: "/api/v1/dev/tickets/:code/comments/:id", module: "tickets", tier: "normal", summary: "Edit the text of my own comment.", needs: IT, entity: "ticket", kind: "update", read: COMMENT_READ,
    body: { body: text(10_000, { required: true, filled: true }) } },
  excluded("tickets_comment_delete", "DELETE", "/api/v1/dev/tickets/:code/comments/:id", "tickets", "Delete a comment and its files (my own, or anyone's with Delete tickets).", NEVER_DELETE_REASON),

  { id: "notifications_read", method: "POST", path: "/api/v1/dev/notifications/read", module: "notifications", tier: "normal", summary: "Mark one notification (id) or all of mine as read.", needs: [["it"]], entity: "notification", kind: "action", verb: "mark read",
    body: { id: integerField({ least: 1 }) } },

  // My account: the email is a sign-in name, so changing it is a sign-in setting.
  // Name only: the sign-in email is what account recovery trusts, so it is never changed through the AI connector.
  { id: "account_update", method: "PATCH", path: "/api/v1/dev/me", module: "account", tier: "normal", summary: "Change my display name (my sign-in email is changed in the hub only).", needs: null, entity: "user", kind: "update", read: { path: "/api/v1/dev/me", key: "user", recordKeys: ["id", "name", "email", "username", "roles", "roleName", "perms", "mustChangePassword"] },
    body: { name: text(60, { required: true, filled: true }) } },
  excluded("account_password", "POST", "/api/v1/dev/me/password", "account", "Change my password.", "Password: passwords never pass through the AI connector."),
  excluded("account_two_step_setup", "POST", "/api/v1/dev/me/two-step/setup", "account", "Set up 2-step sign-in.", "Sign-in settings: passwords and sign-in codes never pass through the AI connector."),
  excluded("account_two_step_enable", "POST", "/api/v1/dev/me/two-step/enable", "account", "Turn on 2-step sign-in.", "Sign-in settings: passwords and sign-in codes never pass through the AI connector."),
  excluded("account_two_step_disable", "POST", "/api/v1/dev/me/two-step/disable", "account", "Turn off 2-step sign-in.", "Sign-in settings: passwords and sign-in codes never pass through the AI connector."),
  excluded("account_presence", "POST", "/api/v1/dev/presence", "account", "Open-tab heartbeat (who is viewing which page).", "Internal heartbeat sent by open browser tabs every minute."),
  excluded("account_page_speed", "POST", "/api/v1/dev/page-speed", "account", "A browser sends how long the hub's own pages took to open.", "Internal timing sent by open browser tabs."),

  // Users: the display name alone. Roles and permissions are closed, see NEVER_ROLES_REASON.
  excluded("users_create", "POST", "/api/v1/dev/admin/users", "users", "Add a hub user with roles.", "Its reply is the new account's first password, and passwords never pass through the AI connector. New sign-in accounts are made in the hub only."),
  // Name only, the owner's rule (也关掉): switching an account off ends that person's access, like a permission change.
  // The route sets only the fields it is given, so roles and active stay as they are. It needs users for a name change.
  { id: "users_update", method: "PATCH", path: "/api/v1/dev/admin/users/:id", module: "users", tier: "high", summary: "Change a user's display name (roles, permissions and switching the account on or off are done in the hub only).", needs: [["users"]], entity: "user", kind: "update", read: listRead("/api/v1/dev/admin/users", "users", USER_KEYS),
    body: { name: text(60, { filled: true }) } },
  excluded("users_reset_password", "POST", "/api/v1/dev/admin/users/:id/reset-password", "users", "Hand a user a new random password.", "Its only output is a new password, and passwords never pass through the AI connector."),
  excluded("users_two_step_off", "POST", "/api/v1/dev/admin/users/:id/two-step-off", "users", "Turn off a user's 2-step sign-in.", "Sign-in settings: passwords and sign-in codes never pass through the AI connector."),
  excluded("users_delete", "DELETE", "/api/v1/dev/admin/users/:id", "users", "Delete a user account (their tickets become unassigned).", NEVER_DELETE_REASON),
  excluded("roles_create", "POST", "/api/v1/dev/admin/roles", "roles", "Create a role with permissions.", NEVER_ROLES_REASON),
  excluded("roles_update", "PATCH", "/api/v1/dev/admin/roles/:key", "roles", "Rename a role or change its permissions.", NEVER_ROLES_REASON),
  excluded("roles_delete", "DELETE", "/api/v1/dev/admin/roles/:key", "roles", "Delete a role (not Admin or Developer).", NEVER_DELETE_REASON),

  // System health.
  excluded("health_close_transfer", "POST", "/api/v1/dev/health/details/close-transfer", "health", "Mark a system's failed transfers as dealt with.", "Closing failed transfers is a person's press on the System health page, never the AI app's."),
  { id: "health_check_now", method: "POST", path: "/api/v1/dev/health/check-now", module: "health", tier: "normal", summary: "Call every switched-on system from outside to check it now (and drop check results older than a week, as the hub's own check does every five minutes).", needs: HEALTH_EDIT, entity: "health_target", kind: "action", verb: "check now", openWorld: true },
  { id: "health_target_create", method: "POST", path: "/api/v1/dev/health/targets", module: "health", tier: "normal", summary: "Add a system for the hub to check.", needs: HEALTH_EDIT, entity: "health_target", kind: "create", body: requireFields(HEALTH_TARGET_BODY, "name", "checkUrl") },
  { id: "health_target_update", method: "PATCH", path: "/api/v1/dev/health/targets/:id", module: "health", tier: "normal", summary: "Change a checked system's name, URLs, order or on/off.", needs: HEALTH_EDIT, entity: "health_target", kind: "update", read: listRead("/api/v1/dev/health", "targets", HEALTH_TARGET_KEYS), body: HEALTH_TARGET_BODY },
  excluded("maintenance_close", "POST", "/api/v1/dev/maintenance/close", "health", "Close a system for maintenance.", NEVER_SWITCH_REASON),
  excluded("maintenance_reopen", "POST", "/api/v1/dev/maintenance/reopen", "health", "Open a system again after maintenance.", NEVER_SWITCH_REASON),
  excluded("maintenance_plan", "POST", "/api/v1/dev/maintenance/plan", "health", "Plan a maintenance for a system, or change the plan.", NEVER_SWITCH_REASON),
  excluded("maintenance_cancel_plan", "POST", "/api/v1/dev/maintenance/cancel-plan", "health", "Cancel a planned maintenance.", NEVER_SWITCH_REASON),
  excluded("maintenance_change_end", "POST", "/api/v1/dev/maintenance/change-end", "health", "Make a running maintenance longer or shorter.", NEVER_SWITCH_REASON),
  excluded("maintenance_ending", "POST", "/api/v1/dev/maintenance/ending", "health", "Choose whether a system opens by itself when the time is up.", NEVER_SWITCH_REASON),
  excluded("maintenance_tester_code", "POST", "/api/v1/dev/maintenance/tester-code", "health", "Make a new tester code for a closed system.", NEVER_SWITCH_REASON),
  excluded("maintenance_emergency_code", "POST", "/api/v1/dev/maintenance/emergency-code", "health", "Make a new emergency code.", NEVER_SWITCH_REASON),
  excluded("maintenance_emergency", "POST", "/api/system-upgrade/emergency", "health", "Open a system again with the emergency code.", NEVER_SWITCH_REASON),
  excluded("health_target_delete", "DELETE", "/api/v1/dev/health/targets/:id", "health", "Stop checking a system and drop its results.", NEVER_DELETE_REASON),

  // Account ownership register (who controls each outside account): records, not access itself.
  { id: "accounts_create", method: "POST", path: "/api/v1/dev/accounts", module: "accounts", tier: "normal", summary: "Add an outside account to the Account ownership register.", needs: ACCOUNTS_EDIT, entity: "account", kind: "create", body: requireFields(ACCOUNT_BODY, "name") },
  { id: "accounts_update", method: "PATCH", path: "/api/v1/dev/accounts/:id", module: "accounts", tier: "normal", summary: "Change an account's owner, control, access, billing or next step.", needs: ACCOUNTS_EDIT, entity: "account", kind: "update", read: listRead("/api/v1/dev/accounts", "accounts", ACCOUNT_KEYS), body: ACCOUNT_BODY },
  excluded("accounts_delete", "DELETE", "/api/v1/dev/accounts/:id", "accounts", "Remove an account from the register.", NEVER_DELETE_REASON),

  // System billing: money, so high, except re-reading the vendor's cost report.
  { id: "billing_line_create", method: "POST", path: "/api/v1/dev/billing/lines", module: "billing", tier: "high", summary: "Add a card statement line.", needs: BILLING_EDIT, entity: "statement_line", kind: "create", body: requireFields(LINE_BODY, "txnDate", "amountMyr") },
  { id: "billing_lines_bulk", method: "POST", path: "/api/v1/dev/billing/lines/bulk", module: "billing", tier: "high", summary: "Add up to 500 statement lines at once.", needs: BILLING_EDIT, entity: "statement_line", kind: "create", body: { lines: { ...rowsOf(500, requireFields(LINE_BODY, "txnDate", "amountMyr")), filled: true, required: true } } },
  { id: "billing_line_update", method: "PATCH", path: "/api/v1/dev/billing/lines/:id", module: "billing", tier: "high", summary: "Change a statement line.", needs: BILLING_EDIT, entity: "statement_line", kind: "update", read: listRead("/api/v1/dev/billing", "lines", LINE_KEYS), body: LINE_BODY },
  excluded("billing_line_delete", "DELETE", "/api/v1/dev/billing/lines/:id", "billing", "Delete a statement line.", NEVER_DELETE_REASON),
  { id: "billing_charge_create", method: "POST", path: "/api/v1/dev/billing/charges", module: "billing", tier: "high", summary: "Add a recurring charge (what a service costs and which card pays).", needs: BILLING_EDIT, entity: "charge", kind: "create", body: requireFields(CHARGE_BODY, "vendor") },
  { id: "billing_charge_update", method: "PATCH", path: "/api/v1/dev/billing/charges/:id", module: "billing", tier: "high", summary: "Change a charge (amount, card, status, split).", needs: BILLING_EDIT, entity: "charge", kind: "update", read: listRead("/api/v1/dev/billing", "charges", CHARGE_KEYS), body: CHARGE_BODY },
  excluded("billing_charge_delete", "DELETE", "/api/v1/dev/billing/charges/:id", "billing", "Delete a charge.", NEVER_DELETE_REASON),
  { id: "billing_card_create", method: "POST", path: "/api/v1/dev/billing/cards", module: "billing", tier: "high", summary: "Add a payment card (nickname and last 4 digits only).", needs: BILLING_EDIT, entity: "card", kind: "create", body: requireFields(CARD_BODY, "nickname") },
  { id: "billing_card_update", method: "PATCH", path: "/api/v1/dev/billing/cards/:id", module: "billing", tier: "high", summary: "Change a payment card's details.", needs: BILLING_EDIT, entity: "card", kind: "update", read: listRead("/api/v1/dev/billing", "cards", CARD_KEYS), body: CARD_BODY },
  excluded("billing_card_delete", "DELETE", "/api/v1/dev/billing/cards/:id", "billing", "Delete a payment card.", NEVER_DELETE_REASON),
  { id: "billing_usage_refresh", method: "POST", path: "/api/v1/dev/billing/usage/refresh", module: "billing", tier: "normal", summary: "Read Anthropic's cost report again (read-only at Anthropic).", needs: BILLING_EDIT, entity: "usage", kind: "action", verb: "refresh", openWorld: true },
  { id: "billing_workspace_update", method: "PATCH", path: "/api/v1/dev/billing/workspaces", module: "billing", tier: "high", summary: "Set which system a vendor workspace's cost is billed to.", needs: BILLING_EDIT, entity: "workspace", kind: "update",
    body: { vendor: text(40, { required: true }), workspaceId: text(200, { required: true }), systemCode: oneOf(["", ...HUB_LISTS.billingSystem], { required: true }) } },
  { id: "billing_invoice_create", method: "POST", path: "/api/v1/dev/billing/invoices", module: "billing", tier: "high", summary: "Record a vendor invoice with its lines (no PDF: files stay in the hub).", needs: BILLING_EDIT, entity: "invoice", kind: "create", body: requireFields(INVOICE_BODY, "invoiceNo", "invoiceDate", "vendor", "currency", "total", "lines") },
  { id: "billing_invoice_update", method: "PATCH", path: "/api/v1/dev/billing/invoices/:id", module: "billing", tier: "high", summary: "Change an invoice and its lines: send every field, a missing one is cleared.", needs: BILLING_EDIT, entity: "invoice", kind: "update", read: listRead("/api/v1/dev/billing", "invoices", INVOICE_KEYS), body: INVOICE_BODY, replacesWholeRecord: true },
  excluded("billing_invoice_delete", "DELETE", "/api/v1/dev/billing/invoices/:id", "billing", "Delete an invoice and its PDF.", NEVER_DELETE_REASON),
  { id: "billing_ref_update", method: "PATCH", path: "/api/v1/dev/billing/refs/:ref", module: "billing", tier: "high", summary: "Name a vendor project ref, mark it in use, or tie it to a charge.", needs: BILLING_EDIT, entity: "project_ref", kind: "update", read: listRead("/api/v1/dev/billing", "projectRefs", REF_KEYS, "ref", "ref"),
    body: { name: text(200), inUse: bool, chargeId: integerField({ nullable: true }) } },

  // Meetings: the portal forwards /api/v1/meetings/* to the meetings code as the person; the route checks organiser and room rights.
  { id: "meetings_create", method: "POST", path: "/api/v1/meetings/meetings", module: "meetings", tier: "normal", summary: "Book a meeting (room and / or video) as the organiser; anyone invited gets an email invite.", needs: null, entity: "meeting", kind: "create", body: MEETING_BODY, openWorld: true },
  { id: "meetings_update", method: "PATCH", path: "/api/v1/meetings/meetings/:id", module: "meetings", tier: "normal", summary: "Change a meeting I organise (time, room, people, notes); the people in it are emailed when the time, the room or the video link moves.", needs: null, entity: "meeting", kind: "update", read: MEETING_READ, openWorld: true,
    body: MEETING_UPDATE_BODY },
  { id: "meetings_cancel", method: "POST", path: "/api/v1/meetings/meetings/:id/cancel", module: "meetings", tier: "high", summary: "Cancel a meeting I organise (or it and the following ones); anyone else in it is emailed.", needs: null, entity: "meeting", kind: "action", verb: "cancel", read: MEETING_READ, openWorld: true,
    body: { scope: oneOf(["one", "following"]) } },
  { id: "meetings_start_end", method: "POST", path: "/api/v1/meetings/meetings/:id/:act", module: "meetings", tier: "normal", summary: "Start a meeting I organise, or end it early (ending frees the room and cannot be undone).", needs: null, entity: "meeting", kind: "action", read: MEETING_READ, params: { act: "start|end" } },
  excluded("meetings_files", "POST", "/api/v1/meetings/meetings/:id/files", "meetings", "Attach files to a meeting.", "File upload: the AI connector reads files (get_meeting_file) but never uploads them; files are handled separately."),
  { id: "meetings_meet_link", method: "POST", path: "/api/v1/meetings/meet-link", module: "meetings", tier: "normal", summary: "Create a new Google Meet link to paste into a meeting.", needs: null, entity: "meeting", kind: "action", verb: "create a Meet link for", openWorld: true },
  { id: "meetings_notifications_read", method: "POST", path: "/api/v1/meetings/notifications/read", module: "meetings", tier: "normal", summary: "Mark all my meeting notifications as read.", needs: null, entity: "meeting_notification", kind: "action", verb: "mark read" },
  { id: "meetings_link_create", method: "POST", path: "/api/v1/meetings/links", module: "meetings", tier: "normal", summary: "Make a guest booking link (a page guests use to book a room).", needs: null, entity: "meeting_link", kind: "create", body: LINK_BODY },
  { id: "meetings_link_update", method: "PATCH", path: "/api/v1/meetings/links/:id", module: "meetings", tier: "normal", summary: "Turn a guest booking link on or off (its maker, hosts or a room manager).", needs: null, entity: "meeting_link", kind: "update", read: listRead("/api/v1/meetings/links", "links", LINK_KEYS), body: { active: { type: "bool", required: true } } },
  excluded("meetings_mail_claim", "POST", "/api/v1/meetings/mail/claim", "meetings", "Claim queued meeting emails to send.", "Internal mail queue of the meetings code."),
  excluded("meetings_mail_results", "POST", "/api/v1/meetings/mail/results", "meetings", "Report sent meeting emails.", "Internal mail queue of the meetings code."),
  { id: "rooms_create", method: "POST", path: "/api/v1/meetings/rooms", module: "meeting_rooms", tier: "normal", summary: "Add a meeting room (seats, hours, rules, closed dates).", needs: ROOMS, entity: "meeting_room", kind: "create", body: ROOM_BODY },
  { id: "rooms_update", method: "PATCH", path: "/api/v1/meetings/rooms/:id", module: "meeting_rooms", tier: "normal", summary: "Replace a room's settings: send every field, a missing one goes back to its default.", needs: ROOMS, entity: "meeting_room", kind: "update", read: ROOM_READ, body: ROOM_BODY, replacesWholeRecord: true },

  // System API: the ERPs' own calls, behind systemAuth or their report keys.
  excluded("sys_health_report", "POST", "/api/v1/sys/health", "sys", "A system reports its own health.", SYSTEM_REPORT),
  excluded("sys_health_details", "POST", "/api/v1/sys/health/details", "sys", "A system sends the details behind its health report.", SYSTEM_REPORT),
  excluded("sys_health_details_results", "POST", "/api/v1/sys/health/details/results", "sys", "A system says what it marked as dealt with.", SYSTEM_REPORT),
  excluded("sys_page_speed_report", "POST", "/api/v1/sys/page-speed", "sys", "A system reports how long its pages took to open.", SYSTEM_REPORT),
  excluded("sys_ai_usage_report", "POST", "/api/v1/sys/ai-usage", "sys", "A system reports its AI usage.", SYSTEM_REPORT),
  excluded("sys_usage_costs_report", "POST", "/api/v1/sys/usage-costs", "sys", "A system reports its usage costs.", SYSTEM_REPORT),
  excluded("sys_meetings_meet_link", "POST", "/api/v1/sys/meetings/meet-link", "sys", "An ERP asks for a Meet link.", SYSTEM_API),
  excluded("sys_meetings_directory", "PUT", "/api/v1/sys/meetings/directory", "sys", "An ERP sends its staff list.", SYSTEM_API),
  excluded("sys_meetings_mail_claim", "POST", "/api/v1/sys/meetings/mail/claim", "sys", "An ERP claims meeting emails to send.", SYSTEM_API),
  excluded("sys_meetings_mail_results", "POST", "/api/v1/sys/meetings/mail/results", "sys", "An ERP reports sent meeting emails.", SYSTEM_API),
  excluded("sys_meetings_notifications_read", "POST", "/api/v1/sys/meetings/notifications/read", "sys", "An ERP marks a person's meeting notifications read.", SYSTEM_API),
  excluded("sys_meetings_create", "POST", "/api/v1/sys/meetings/meetings", "sys", "An ERP books a meeting for its user.", SYSTEM_API),
  excluded("sys_meetings_update", "PATCH", "/api/v1/sys/meetings/meetings/:id", "sys", "An ERP changes a meeting for its user.", SYSTEM_API),
  excluded("sys_meetings_cancel", "POST", "/api/v1/sys/meetings/meetings/:id/cancel", "sys", "An ERP cancels a meeting for its user.", SYSTEM_API),
  excluded("sys_meetings_start_end", "POST", "/api/v1/sys/meetings/meetings/:id/:act", "sys", "An ERP starts or ends a meeting.", SYSTEM_API),
  excluded("sys_meetings_files", "POST", "/api/v1/sys/meetings/meetings/:id/files", "sys", "An ERP attaches meeting files.", SYSTEM_API),
  excluded("sys_meetings_rooms_create", "POST", "/api/v1/sys/meetings/rooms", "sys", "An ERP room manager adds a room.", SYSTEM_API),
  excluded("sys_meetings_rooms_update", "PATCH", "/api/v1/sys/meetings/rooms/:id", "sys", "An ERP room manager changes a room.", SYSTEM_API),
  excluded("sys_meetings_links_create", "POST", "/api/v1/sys/meetings/links", "sys", "An ERP user makes a guest link.", SYSTEM_API),
  excluded("sys_meetings_links_update", "PATCH", "/api/v1/sys/meetings/links/:id", "sys", "An ERP user turns a guest link on or off.", SYSTEM_API),
  excluded("sys_meetings_public_book", "POST", "/api/v1/sys/meetings/public/links/:code/book", "sys", "A guest books through a link.", SYSTEM_API),
  excluded("sys_meetings_public_cancel", "POST", "/api/v1/sys/meetings/public/bookings/:token/cancel", "sys", "A guest cancels their booking.", SYSTEM_API),
  excluded("sys_tickets_create", "POST", "/api/v1/sys/tickets", "sys", "An ERP user reports a ticket.", SYSTEM_API),
  excluded("sys_tickets_reply", "POST", "/api/v1/sys/tickets/:code/replies", "sys", "An ERP user replies on their ticket.", SYSTEM_API),
  excluded("sys_tickets_confirm", "POST", "/api/v1/sys/tickets/:code/confirm", "sys", "An ERP user confirms their ticket is fixed.", SYSTEM_API),
  excluded("sys_tickets_edit", "PATCH", "/api/v1/sys/tickets/:code", "sys", "An ERP user edits their own open ticket.", SYSTEM_API),

  excluded("auth_login", "POST", "/api/v1/auth/login", "auth", "Sign in.", "Sign-in endpoint."),
  excluded("auth_login_code", "POST", "/api/v1/auth/login/code", "auth", "Enter the sign-in code.", "Sign-in endpoint."),
  excluded("auth_logout", "POST", "/api/v1/auth/logout", "auth", "Sign out.", "Sign-in endpoint."),
  excluded("auth_forgot_password", "POST", "/api/v1/auth/forgot", "auth", "Email a password reset link.", "Sign-in endpoint."),
  excluded("auth_reset_password", "POST", "/api/v1/auth/reset", "auth", "Choose a new password from an emailed link.", "Sign-in endpoint."),

  excluded("mcp_rpc", "POST", "/api/mcp", "ai_connector", "The MCP endpoint.", "The MCP endpoint itself."),
  excluded("mcp_rpc_delete", "DELETE", "/api/mcp", "ai_connector", "MCP session end (always 405).", "The MCP endpoint itself."),
  excluded("mcp_oauth_register", "POST", "/api/mcp/oauth/register", "ai_connector", "An AI app registers itself.", "OAuth endpoint."),
  excluded("mcp_oauth_token", "POST", "/api/mcp/oauth/token", "ai_connector", "An AI app swaps a code for a token.", "OAuth token endpoint."),
  excluded("ai_connector_request", "POST", "/api/v1/ai-connector/me/request", "ai_connector", "Ask for AI connector access.", CONNECTOR_ITSELF),
  excluded("ai_connector_revoke_mine", "POST", "/api/v1/ai-connector/me/revoke", "ai_connector", "Disconnect one of my AI apps.", CONNECTOR_ITSELF),
  excluded("ai_connector_approve", "POST", "/api/v1/ai-connector/approvals/:id/approve", "ai_connector", "Approve a high-risk AI action I proposed.", "Approval is the person's own click in the hub; the AI app can never approve its own proposal."),
  excluded("ai_connector_reject", "POST", "/api/v1/ai-connector/approvals/:id/reject", "ai_connector", "Reject a high-risk AI action I proposed.", "Approval is the person's own click in the hub; the AI app can never approve its own proposal."),
  excluded("ai_connector_consent", "POST", "/api/v1/ai-connector/consent/:id", "ai_connector", "Allow or deny an AI app (OAuth consent).", "OAuth consent: only in the person's own browser session."),
  excluded("ai_connector_switches", "POST", "/api/v1/ai-connector/admin/actions", "ai_connector", "Turn AI action switches on or off.", CONNECTOR_ITSELF),
  excluded("ai_connector_switches_all", "POST", "/api/v1/ai-connector/admin/actions/all", "ai_connector", "Turn every AI action switch on or off at once.", CONNECTOR_ITSELF),
  excluded("ai_connector_decide_request", "POST", "/api/v1/ai-connector/admin/requests/:id/:decision", "ai_connector", "Approve or reject an access request.", CONNECTOR_ITSELF),
  excluded("ai_connector_grant", "POST", "/api/v1/ai-connector/admin/access", "ai_connector", "Give a person AI connector access.", CONNECTOR_ITSELF),
  excluded("ai_connector_remove", "DELETE", "/api/v1/ai-connector/admin/access/:userId", "ai_connector", "Take AI connector access away.", CONNECTOR_ITSELF),
  excluded("ai_connector_revoke", "POST", "/api/v1/ai-connector/admin/revoke", "ai_connector", "Disconnect someone's AI app.", CONNECTOR_ITSELF),
  excluded("ai_connector_leak_check", "POST", "/api/v1/ai-connector/admin/leak-check", "ai_connector", "Run the leak check for a person.", CONNECTOR_ITSELF),
  excluded("hub_notices_read", "POST", "/api/v1/dev/notices/read", "ai_connector", "Mark my hub notices as read.", "Reading is the person's own act in the hub."),
  excluded("ai_brief_tick", "POST", "/api/v1/ai-brief/tick", "ai_connector", "Tell people their morning brief and alerts are ready.", CRON),
  excluded("ai_brief_settings", "PUT", "/api/v1/ai-brief/me", "ai_connector", "My morning brief settings.", CONNECTOR_ITSELF),
  excluded("group_report_tick", "POST", "/api/v1/group-report/tick", "ai_connector", "Build the monthly group report.", CRON),
  excluded("group_report_connect", "POST", "/api/v1/group-report/connect/:system", "ai_connector", "Connect the group report to a system (OAuth).", "OAuth to another system: tokens never pass through the AI connector."),
  excluded("group_report_disconnect", "POST", "/api/v1/group-report/disconnect/:system", "ai_connector", "Disconnect the group report from a system.", "OAuth to another system: tokens never pass through the AI connector."),
  excluded("group_report_build", "POST", "/api/v1/group-report/build", "ai_connector", "Build the group report now.", CONNECTOR_ITSELF),
];

export const HIGH_SWITCH = "mcp.write.high";
export const MAIN_SWITCH_NAME = "Allow AI actions";
export const HIGH_SWITCH_NAME = "High-risk actions";
export const moduleSwitchKey = (module: string): string => `mcp.write.${module}`;

export const WRITE_MODULES: readonly string[] = [...new Set(WRITE_CATALOG.filter((entry) => entry.tier !== "excluded").map((entry) => entry.module))];

export const MODULE_LABELS: Record<string, string> = {
  tickets: "Tickets (create, comment, assign, status, priority, pick up)",
  notifications: "Ticket notifications (mark read)",
  account: "My account (display name, sign-in email)",
  users: "Users (change display name)",
  // Roles has no switch of its own any more, but a past switch change still names it on the switch history page.
  roles: "Roles and permissions",
  health: "System health (checks and checked systems)",
  accounts: "Account ownership register",
  billing: "System billing (charges, cards, statement lines, invoices)",
  meetings: "Meetings (book, change, start / end, cancel, guest links)",
  meeting_rooms: "Meeting rooms (add and change rooms)",
};

// A switch as the AI Connector page names it.
export const moduleName = (module: string): string => (MODULE_LABELS[module] ?? module).replace(/\s*\(.*\)$/, "");
const askForSwitch = (name: string): string => `Someone with Manage users must turn on "${name}" on the hub's AI Connector page.`;
export const MAIN_SWITCH_OFF = `AI actions are switched off. ${askForSwitch(MAIN_SWITCH_NAME)}`;

// One line per module for the AI Connector page: what its switch lets the AI change.
export const MODULE_CHANGES: Record<string, string> = {
  tickets: "Log tickets, comment, pick up, change status, priority, type or assignee, reorder the Board.",
  notifications: "Mark ticket notifications as read.",
  account: "Change the person's own display name.",
  users: "Change a user's display name.",
  health: "Run health checks and add or change checked systems.",
  accounts: "Add and change accounts in the Account ownership register.",
  billing: "Charges, payment cards, statement lines, vendor invoices and cost settings.",
  meetings: "Book, change, start, end and cancel meetings, Meet links and guest booking links.",
  meeting_rooms: "Add meeting rooms and change their settings.",
};

export type WriteSwitches = { main: boolean; high: boolean; modules: Record<string, boolean> };
export const NO_WRITE_SWITCHES: WriteSwitches = { main: false, high: false, modules: {} };

export function holdsNeeds(perms: readonly string[], needs: readonly (readonly string[])[] | null | undefined): boolean {
  if (needs === null || needs === undefined) return true;
  return needs.some((group) => group.every((permission) => perms.includes(permission)));
}

// Words that mean a record goes away or out of sight. Matched anywhere in a path or action id, so a param value
// that happens to contain one is refused too (refusing is the safe side).
const DELETE_WORDS = /delete|remove|trash|discard|(?<!un)archive|(?<!un)hide|hidden|purge|destroy|erase|wipe|dispos(?:e|al)/i;
// Body flags that delete or hide a record: { deleted: true }, { is_trashed: 1 }, { archived_at: "…" }, { hidden: true }.
const DELETE_FLAG_KEY = /^(is_?)?(deleted?|trash(ed)?|archived?|removed?|discard(ed)?|hidden|hide|purged?|disposed?)(_?at)?$/i;
const DELETE_STATES = new Set(["deleted", "trashed", "archived", "removed", "discarded", "hidden", "purged", "disposed"]);

function deleteFlagIn(node: unknown, depth = 0): string | null {
  if (depth > 8 || node === null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const element of node) {
      const found = deleteFlagIn(element, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const [key, fieldValue] of Object.entries(node as Record<string, unknown>)) {
    const truthy = fieldValue !== null && fieldValue !== undefined && fieldValue !== false && fieldValue !== 0 && fieldValue !== "" && fieldValue !== "0" && fieldValue !== "false";
    if (DELETE_FLAG_KEY.test(key) && truthy) return key;
    if (/^(visible|is_?visible|shown)$/i.test(key) && (fieldValue === false || fieldValue === 0 || fieldValue === "false")) return key;
    if (/^(status|state)$/i.test(key) && typeof fieldValue === "string" && DELETE_STATES.has(fieldValue.trim().toLowerCase())) return `${key}: ${fieldValue}`;
    const found = deleteFlagIn(fieldValue, depth + 1);
    if (found) return found;
  }
  return null;
}

// Body keys that set who may do what: { roles: [...] }, { permissions: [...] }, { permAllow: "tickets" }.
const ROLE_FIELD_KEY = /^(roles?|role_?keys?|perms?|permissions?|perm_?(allow|deny))$/i;
// A path whose own segment is the roles register.
const ROLE_PATH = /(^|\/)roles?(\/|$)/i;

function findRoleFieldIn(node: unknown, depth = 0): string | null {
  if (depth > 8 || node === null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const element of node) {
      const found = findRoleFieldIn(element, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const [key, fieldValue] of Object.entries(node as Record<string, unknown>)) {
    if (ROLE_FIELD_KEY.test(key)) return key;
    const found = findRoleFieldIn(fieldValue, depth + 1);
    if (found) return found;
  }
  return null;
}

// True for any entry that writes roles or permissions, whatever its tier says.
export function isRolesEntry(entry: CatalogEntry): boolean {
  if (ROLE_PATH.test(entry.path)) return true;
  return Object.keys(entry.body ?? {}).some((key) => ROLE_FIELD_KEY.test(key));
}

// The run-time refusal: by the roles register in the path, or by a role or permission field in the body.
export function neverRolesRefusal(path: string, body?: unknown): string | null {
  if (ROLE_PATH.test(path)) return `Not done: ${NEVER_ROLES_REASON}. Change roles in the IT Hub.`;
  if (findRoleFieldIn(body)) return `Not done: ${NEVER_ROLES_REASON}. Change roles in the IT Hub.`;
  return null;
}

// True for any entry that deletes, removes, trashes, discards, archives or hides, whatever its tier says.
export function isDeleteEntry(entry: CatalogEntry): boolean {
  if (entry.method === "DELETE" || entry.kind === "delete") return true;
  if (DELETE_WORDS.test(entry.id) || DELETE_WORDS.test(entry.path)) return true;
  return Object.keys(entry.body ?? {}).some((key) => DELETE_FLAG_KEY.test(key));
}

// The run-time refusal: by method DELETE, by a delete word in the path, or by a delete / hide flag in the body.
export function neverDeleteRefusal(method: string, path: string, body?: unknown): string | null {
  if (method.toUpperCase() === "DELETE" || DELETE_WORDS.test(path) || deleteFlagIn(body)) return `Not done: ${NEVER_DELETE_REASON}. Do it in the IT Hub.`;
  return null;
}

// What an action really reaches, in plain words: the verb the card opens with, a line naming the rows it touches
// beyond the one in the target, and what it cannot take back. One place, beside the routes each of these calls.
// Each sentence states the rule the route itself follows, so it is true whatever the body turns out to carry.
export function describeReach(
  entry: CatalogEntry,
  params: Readonly<Record<string, string>>,
  body: Readonly<Record<string, unknown>>,
  record: Readonly<Record<string, unknown>> | null,
): { verb: string; lines: Sentence[]; warnings: Sentence[] } {
  const lines: Sentence[] = [];
  const warnings: Sentence[] = [];
  let verb = entry.verb ?? entry.id;
  // routes/sys/meetings/bookings.ts:128 starts it; the else branch ends it and bookings.ts:127 then refuses to start it again.
  // The new end is max(start + 5 minutes, min(end, now)), so a meeting ended in its first five minutes keeps the room that long.
  if (entry.id === "meetings_start_end") {
    verb = params.act === "end" ? "end" : "start";
    if (params.act === "end") warnings.push(say`Ending it closes the meeting and frees the room from now, except in its first five minutes, which the room keeps. It cannot be started again afterwards.`);
  }
  // bookings.ts:91 and :115 take every later meeting in the series, and ignore the scope when the meeting is in none.
  // save-meeting.ts:92 skips a later one whose room or people are busy by then.
  if (entry.id === "meetings_update" || entry.id === "meetings_cancel") {
    if (body.scope === "following") {
      lines.push(
        record?.seriesId
          ? say`This meeting and every later meeting in its series, not this one alone${own(entry.id === "meetings_update" ? " (a later one whose room or people are busy by then is left as it is)" : "")}.`
          : say`This meeting only: it is not part of a repeating series, so no later meeting is touched.`,
      );
    }
  }
  // bookings.ts:58 turns repeat and repeatUntil into one meeting per occurrence, and save-meeting.ts:33 skips the ones that clash.
  const repeat = HUB_LISTS.meetingRepeat.find((choice) => choice === body.repeat);
  if (entry.id === "meetings_create" && repeat && repeat !== "none") {
    const until = formatDay(body.repeatUntil);
    lines.push(say`One meeting is booked for each repeat (${own(findCodeWord("", "repeat", repeat) ?? repeat)}) up to ${own(until ?? "the last repeat date")}, not one meeting. A date whose room or people are busy is skipped.`);
  }
  // save-meeting.ts:141 mails people newly invited, and the rest only when the time, the room or the video link moved;
  // cancel-meeting.ts mails the others. So the card states the rule, never a promise that an email will go out.
  if (entry.id === "meetings_create") warnings.push(say`Anyone invited is emailed an invite. An invite that has gone out cannot be called back.`);
  if (entry.id === "meetings_update") warnings.push(say`Anyone newly invited is emailed, and so is everyone else if this changes the time, the room or the video link. An email that has gone out cannot be called back.`);
  if (entry.id === "meetings_cancel") warnings.push(say`Anyone else in the meeting is emailed the cancellation. An email that has gone out cannot be called back.`);
  // Both routes mark every unread notification of the person's read; neither takes one id.
  if (entry.id === "notifications_read" && body.id === undefined) lines.push(say`Every unread notification of yours, not one.`);
  if (entry.id === "meetings_notifications_read") lines.push(say`Every unread meeting notification of yours, not one.`);
  return { verb, lines, warnings };
}

// Reads a record's field, walking a dotted path ("video.type") the way the GET route nests it.
export function readFieldAt(record: Readonly<Record<string, unknown>> | null, path: string): unknown {
  let here: unknown = record;
  for (const step of path.split(".")) {
    if (!here || typeof here !== "object" || Array.isArray(here)) return undefined;
    here = (here as Record<string, unknown>)[step];
  }
  return here;
}

// Child rows a route replaces wholesale (delete then insert). Through the AI connector none may be lost:
// every row on file must still be in the proposed list, and a list left out means "keep what is there".
type ChildList = { field: string; label: string; keyOf?: (row: Record<string, unknown>) => string; keepWhenMissing?: (row: Record<string, unknown>) => Record<string, unknown> };
export const CHILD_LISTS: Readonly<Record<string, ChildList>> = {
  // Invoice lines carry no id the client sends back, so the count may not drop.
  billing_invoice_update: { field: "lines", label: "invoice lines", keepWhenMissing: (row) => ({ ...row }) },
  billing_charge_update: { field: "splits", label: "splits", keyOf: (row) => String(row.systemCode ?? "") },
  // The route clears closures when the field is left out, so the ones on file are sent again.
  rooms_update: { field: "closures", label: "closures", keyOf: (row) => `${String(row.from ?? "")}..${String(row.to ?? "")}`, keepWhenMissing: (row) => ({ ...row }) },
};

export function keepChildren(entryId: string, body: Readonly<Record<string, unknown>>, existing: readonly unknown[] | null): { ok: true; body: Record<string, unknown> } | { ok: false; refusal: string } {
  const spec = CHILD_LISTS[entryId];
  const onFile = (existing ?? []).filter((row): row is Record<string, unknown> => !!row && typeof row === "object");
  if (!spec) return { ok: true, body: { ...body } };
  // A route that replaces the whole record wants the list even when there is nothing on file to keep.
  if (onFile.length === 0) return { ok: true, body: spec.keepWhenMissing ? { [spec.field]: [], ...body } : { ...body } };
  const refuse = (why: string) => ({ ok: false as const, refusal: `Not done: ${NEVER_DELETE_REASON}, and ${why}.` });
  // A charge split by usage, or given one system with no split list, has its splits cleared by the route.
  if (entryId === "billing_charge_update" && (body.splitByUsage === true || body.splitByUsage === 1 || (!(spec.field in body) && typeof body.systemCode === "string" && body.systemCode))) {
    return refuse(`this would clear the charge's ${onFile.length} ${spec.label}`);
  }
  if (!(spec.field in body)) return spec.keepWhenMissing ? { ok: true, body: { ...body, [spec.field]: onFile.map(spec.keepWhenMissing) } } : { ok: true, body: { ...body } };
  const proposed = Array.isArray(body[spec.field]) ? (body[spec.field] as unknown[]).filter((row): row is Record<string, unknown> => !!row && typeof row === "object") : [];
  if (!spec.keyOf) return proposed.length < onFile.length ? refuse(`this would drop lines: ${onFile.length} ${spec.label} are on file and only ${proposed.length} were sent`) : { ok: true, body: { ...body } };
  const sent = new Set(proposed.map(spec.keyOf));
  const lost = onFile.map(spec.keyOf).filter((key) => !sent.has(key));
  return lost.length ? refuse(`this would drop ${spec.label} that are on file: ${lost.map((key) => key.split("..").map((part) => formatDay(part) ?? part).join(" to ")).join(", ")}`) : { ok: true, body: { ...body } };
}

// A value longer than this is named by its length in a refusal, the way the card names one it cannot show.
const MAX_NAMED_VALUE = 200;

// A route that replaces the whole record resets any field left out, which no card could show as a change the person asked for.
// So every field is required, and the refusal names the ones missing with the value they hold now.
export function missingWholeRecordFields(entry: CatalogEntry, body: Readonly<Record<string, unknown>>, record: Readonly<Record<string, unknown>> | null): string | null {
  if (!entry.replacesWholeRecord || !record) return null;
  // A child list left out is kept by keepChildren, not reset, so it is not missing.
  const keptChildField = CHILD_LISTS[entry.id]?.field;
  const missing = Object.keys(entry.body ?? {}).filter((key) => !(key in body) && key !== keptChildField);
  if (!missing.length) return null;
  const naming = missing.map((key) => `${labelField(key)} (now ${showHeld(entry.entity, key, readFieldAt(record, entry.body?.[key]?.field ?? key))})`);
  return `This would replace the whole ${nameRecordType(entry.entity)}, and anything left out goes back to its default. Say these too, or keep what they are now: ${naming.join(", ")}.`;
}

function showHeld(entity: string, key: string, held: unknown): string {
  if (held === undefined || held === null || held === "") return "empty";
  const written = Array.isArray(held) ? held.map((value) => (key === "days" ? (WEEKDAY_NAMES[Number(value)] ?? value) : typeof value === "object" ? "1 row" : value)).join(", ") || "none" : (findCodeWord(entity, key, held) ?? (key === "active" ? formatYesNo(held) : null) ?? (key === "openFrom" || key === "openTo" ? formatHour(held) : null) ?? String(held));
  return written.length > MAX_NAMED_VALUE ? `${written.length} characters` : written;
}

// The plain refusal naming the switch an admin must turn on, or null when every switch the entry needs is on.
export function switchRefusal(entry: CatalogEntry, switches: WriteSwitches): string | null {
  const never = (why: string) => `${nameAction(entry.id)} cannot be done through the AI app: ${why}. Do it in the IT Hub.`;
  if (isDeleteEntry(entry)) return never(NEVER_DELETE_REASON);
  if (isRolesEntry(entry)) return never(NEVER_ROLES_REASON);
  if (entry.tier === "excluded") return "This cannot be done through the AI app. Do it in the IT Hub.";
  if (!switches.main) return MAIN_SWITCH_OFF;
  if (!switches.modules[entry.module]) return `AI actions on ${moduleName(entry.module)} are switched off. ${askForSwitch(moduleName(entry.module))}`;
  if (entry.tier === "high" && !switches.high) return `${nameAction(entry.id)} is a high-risk change and high-risk AI actions are switched off. ${askForSwitch(HIGH_SWITCH_NAME)}`;
  return null;
}

export const mayAct = (entry: CatalogEntry, perms: readonly string[], switches: WriteSwitches): boolean => switchRefusal(entry, switches) === null && holdsNeeds(perms, entry.needs);

export const catalogEntry = (id: string): CatalogEntry | undefined => WRITE_CATALOG.find((entry) => entry.id === id);

export const paramNames = (path: string): string[] => [...path.matchAll(/:([A-Za-z]+)/g)].map((match) => match[1]);

// Ids, codes, keys and refs: letters, digits, dot, dash, underscore; never a slash, so a target cannot climb out of its route.
const DEFAULT_PARAM = "[A-Za-z0-9][A-Za-z0-9_.-]{0,63}";

const paramPattern = (entry: CatalogEntry, name: string): string => entry.params?.[name] ?? DEFAULT_PARAM;

const pathRegex = (entry: CatalogEntry): RegExp =>
  new RegExp(`^${entry.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:([A-Za-z]+)/g, (_match, name: string) => `(${paramPattern(entry, name)})`)}$`);

// No percent-encoding anywhere in a connector path: a decoded %2F or %2E could reach a different route than the one checked.
export const hasPercent = (path: string): boolean => path.includes("%");

export function fillPath(entry: CatalogEntry, params: Record<string, string>): string | null {
  if (Object.values(params).some((paramValue) => hasPercent(String(paramValue)))) return null;
  let filled = entry.path;
  for (const name of paramNames(entry.path)) {
    const paramValue = params[name] ?? "";
    if (!new RegExp(`^(${paramPattern(entry, name)})$`).test(paramValue)) return null;
    filled = filled.replace(`:${name}`, paramValue);
  }
  return filled;
}

// The before-read's ids pass the same rule as the write's: no "/", "%", "?" or "#", and never a "." or ".." segment.
export function fillReadPath(read: ReadSpec, params: Record<string, string>): string | null {
  const safe = new RegExp(`^${DEFAULT_PARAM}$`);
  let hasUnsafeValue = false;
  const filled = read.path.replace(/:([A-Za-z]+)/g, (_match, name: string) => {
    const paramValue = params[name] ?? "";
    if (!safe.test(paramValue)) hasUnsafeValue = true;
    return paramValue;
  });
  return hasUnsafeValue ? null : filled;
}

// The fence: a method + path an action may write, only when its entry is not excluded and never a delete.
// Roles needs no clause here: every roles entry is excluded, and switchRefusal refuses one whatever its tier says.
export function writableEntryFor(method: string, path: string): CatalogEntry | null {
  if (hasPercent(path) || neverDeleteRefusal(method, path)) return null;
  const upper = method.toUpperCase();
  return WRITE_CATALOG.find((entry) => entry.tier !== "excluded" && !isDeleteEntry(entry) && entry.method === upper && pathRegex(entry).test(path)) ?? null;
}

export function catalogEntryFor(method: string, path: string): CatalogEntry | null {
  if (hasPercent(path)) return null;
  const upper = method.toUpperCase();
  return WRITE_CATALOG.find((entry) => entry.method === upper && pathRegex(entry).test(path)) ?? null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// 31 February parses as 3 March, so the day must come back as it was written.
const isRealDay = (day: string): boolean => {
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
};

// A field as a person calls it: its label, and for a row of a list also which row.
type Named = { key: string; label: string; entity: string };

function numberProblem({ label }: Named, spec: FieldSpec, amount: number): string | null {
  const { least, most } = spec;
  if ((least === undefined || amount >= least) && (most === undefined || amount <= most)) return null;
  return least === undefined ? `${label} must be ${most} or less.` : most === undefined ? `${label} must be ${least} or more.` : `${label} must be from ${least} to ${most}.`;
}

function textProblem({ key, label, entity }: Named, spec: FieldSpec, words: string): string | null {
  if (spec.max !== undefined && words.length > spec.max) return `${label} is longer than ${spec.max} characters.`;
  if (spec.options && !spec.options.includes(words)) return `${label} must be one of: ${listChoices(entity, key, spec.options)}.`;
  if (spec.filled && !words.trim()) return `${label} cannot be left empty.`;
  return spec.pattern && !spec.pattern.test(words) ? `${label} must be ${spec.example}.` : null;
}

function listProblem(named: Named, spec: FieldSpec, list: readonly unknown[]): string | null {
  const { label } = named;
  if (spec.max !== undefined && list.length > spec.max) return `${label} has more than ${spec.max} entries.`;
  if (spec.filled && !list.length) return `${label} cannot be empty.`;
  for (const [i, value] of list.entries()) {
    const entry = { ...named, label: `${label} ${i + 1}` };
    const problem = spec.row ? rowProblem(entry, spec.row, value) : spec.each ? fieldProblem(entry, spec.each, value) : null;
    if (problem) return problem;
  }
  return null;
}

function rowProblem(named: Named, fields: Readonly<Record<string, FieldSpec>>, row: unknown): string | null {
  const { label } = named;
  if (!row || typeof row !== "object" || Array.isArray(row)) return `${label} must have: ${listFieldLabels(Object.keys(fields))}.`;
  const values = row as Record<string, unknown>;
  const unknownKeys = Object.keys(values).filter((key) => !(key in fields));
  if (unknownKeys.length) return `${label}: there is no ${listFieldLabels(unknownKeys)} here. It can have: ${listFieldLabels(Object.keys(fields))}.`;
  for (const [key, spec] of Object.entries(fields)) {
    if (values[key] === undefined) {
      if (spec.required) return `${label}: ${labelField(key)} is needed.`;
      continue;
    }
    const problem = fieldProblem({ ...named, key, label: `${label}: ${labelField(key)}` }, spec, values[key]);
    if (problem) return problem;
  }
  return null;
}

function fieldProblem(named: Named, spec: FieldSpec, fieldValue: unknown): string | null {
  const { label } = named;
  if (fieldValue === null) return spec.nullable ? null : `${label} cannot be left empty.`;
  switch (spec.type) {
    case "text":
      return typeof fieldValue === "string" ? textProblem(named, spec, fieldValue) : `${label} must be text.`;
    case "int":
      return Number.isInteger(fieldValue) ? numberProblem(named, spec, fieldValue as number) : `${label} must be a whole number.`;
    case "number":
      return typeof fieldValue === "number" && Number.isFinite(fieldValue) ? numberProblem(named, spec, fieldValue) : `${label} must be a number.`;
    case "bool":
      return typeof fieldValue === "boolean" ? null : `${label} must be Yes or No.`;
    case "date":
      if (spec.blank && fieldValue === "") return null;
      return typeof fieldValue === "string" && ISO_DATE.test(fieldValue) && isRealDay(fieldValue) ? null : `${label} must be a real date, such as 2026-12-14.`;
    case "datetime":
      return typeof fieldValue === "string" && ISO_TIME.test(fieldValue) && isRealDay(fieldValue.slice(0, 10)) && !Number.isNaN(Date.parse(fieldValue))
        ? null
        : `${label} must be a real date and time, with its time zone (Malaysia is +08:00).`;
    case "list":
      return Array.isArray(fieldValue) ? listProblem(named, spec, fieldValue) : `${label} must be a list.`;
    case "json":
      return JSON.stringify(fieldValue).length > (spec.max ?? 50_000) ? `${label} is too large.` : null;
  }
}

// What a field takes, in words, for list_write_actions.
export function describeField(spec: FieldSpec): string {
  const range = spec.least !== undefined && spec.most !== undefined ? ` (${spec.least} to ${spec.most})` : "";
  const inner = spec.row ? ` of { ${Object.entries(spec.row).map(([key, rowSpec]) => `${key}: ${describeField(rowSpec)}`).join("; ")} }` : spec.each ? ` of ${describeField(spec.each)}` : "";
  const options = spec.options ? ` (${spec.options.map((option) => option || "blank").join(" | ")})` : "";
  return `${spec.type}${options}${range}${inner}${spec.example ? `, ${spec.example}` : ""}${spec.required ? ", required" : ""}${spec.nullable ? ", may be null" : ""}`;
}

// Only the entry's own keys, each of its declared type; the route still validates the values itself.
export function checkChanges(entry: CatalogEntry, changes: unknown): { ok: true; body: Record<string, unknown> } | { ok: false; message: string } {
  const spec = entry.body ?? {};
  if (changes === undefined || changes === null) changes = {};
  if (typeof changes !== "object" || Array.isArray(changes)) return { ok: false, message: "Say which fields to change and their new values." };
  const body = changes as Record<string, unknown>;
  const allowed = Object.keys(spec);
  const unknownKeys = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknownKeys.length) return { ok: false, message: `"${nameAction(entry.id)}" cannot change ${listFieldLabels(unknownKeys)}. ${allowed.length ? `It can change: ${listFieldLabels(allowed)}.` : "It takes no changes."}` };
  for (const [key, fieldSpec] of Object.entries(spec)) {
    if (!(key in body) || body[key] === undefined) {
      if (fieldSpec.required) return { ok: false, message: `${labelField(key)} is needed for "${nameAction(entry.id)}".` };
      continue;
    }
    const problem = fieldProblem({ key, label: labelField(key), entity: entry.entity }, fieldSpec, body[key]);
    if (problem) return { ok: false, message: problem };
  }
  if (entry.kind === "update" && allowed.length && Object.keys(body).length === 0) return { ok: false, message: `Say at least one thing to change: ${listFieldLabels(allowed)}.` };
  return { ok: true, body: Object.fromEntries(Object.entries(body).filter(([, fieldValue]) => fieldValue !== undefined)) };
}
