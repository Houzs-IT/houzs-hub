import { bigint, integer, jsonb, numeric, pgTable, primaryKey, text } from "drizzle-orm/pg-core";

export const TICKET_TYPES = ["bug", "development"] as const;
export const TICKET_PRIORITIES = ["high", "medium", "low"] as const;
export const TICKET_STATUSES = [
  "open",
  "in_progress",
  "on_hold",
  "testing",
  "waiting_reporter",
  "resolved",
  "closed",
  "rejected",
] as const;

export type TicketType = (typeof TICKET_TYPES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type Visibility = "public" | "internal";
export type AuthorKind = "reporter" | "developer" | "system";
export type EventKind = "created" | "comment" | "status" | "assign" | "priority" | "type" | "module" | "edit";

const id = () => integer("id").primaryKey().generatedByDefaultAsIdentity();

export const systems = pgTable("systems", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
  apiKeyHash: text("api_key_hash"),
  active: integer("active").notNull().default(1),
  createdAt: text("created_at").notNull(),
  lastCallAt: text("last_call_at"),
  lastSendError: text("last_send_error"),
  lastSendErrorAt: text("last_send_error_at"),
});

export const ticketSequences = pgTable("ticket_sequences", {
  systemCode: text("system_code").primaryKey(),
  nextN: integer("next_n").notNull(),
});

export const users = pgTable("users", {
  id: id(),
  email: text("email"),
  name: text("name").notNull(),
  active: integer("active").notNull().default(1),
  createdAt: text("created_at"),
  lastSeenAt: text("last_seen_at"),
  username: text("username"),
  passwordHash: text("password_hash"),
  failedLogins: integer("failed_logins").notNull().default(0),
  lockedUntil: text("locked_until"),
  mustChangePassword: integer("must_change_password").notNull().default(0),
  viewingPage: text("viewing_page"),
  permAllow: text("perm_allow").notNull().default(""),
  permDeny: text("perm_deny").notNull().default(""),
  notificationsSeenId: integer("notifications_seen_id"),
  sessionVersion: integer("session_version").notNull().default(0),
  temporaryPasswordExpiresAt: text("temporary_password_expires_at"),
});

export const userTwoStep = pgTable("user_two_step", {
  userId: integer("user_id").primaryKey(),
  secret: text("secret").notNull(),
  enabledAt: text("enabled_at"),
  lastStep: bigint("last_step", { mode: "number" }).notNull().default(0),
  recoveryCodes: text("recovery_codes").notNull().default("[]"),
  challengeHash: text("challenge_hash"),
  challengeExpiresAt: text("challenge_expires_at"),
});

export const revokedSessions = pgTable("revoked_sessions", {
  jti: text("jti").primaryKey(),
  expiresAt: text("expires_at").notNull(),
});

// Notifications read one by one above users.notificationsSeenId.
export const notificationReads = pgTable(
  "notification_reads",
  {
    userId: integer("user_id").notNull(),
    eventId: integer("event_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.eventId] })],
);

export const roles = pgTable("roles", {
  key: text("key").primaryKey(),
  name: text("name").notNull(),
  permissions: text("permissions").notNull().default(""),
  createdAt: text("created_at"),
});

export const userRoles = pgTable(
  "user_roles",
  {
    userId: integer("user_id").notNull(),
    roleKey: text("role_key").notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.roleKey] })],
);

// A calling system's structured report, e.g. an AI connector's wrong-answer details; 8 KB at most.
export type TicketMeta = Record<string, unknown>;

export const tickets = pgTable("tickets", {
  id: id(),
  code: text("code").notNull(),
  legacyCode: text("legacy_code"),
  systemCode: text("system_code").notNull(),
  type: text("type").$type<TicketType>().notNull(),
  priority: text("priority").$type<TicketPriority>().notNull(),
  status: text("status").$type<TicketStatus>().notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  occurredAt: text("occurred_at"),
  reporterExternalId: text("reporter_external_id").notNull(),
  reporterName: text("reporter_name").notNull(),
  reporterEmail: text("reporter_email"),
  reporterPhone: text("reporter_phone"),
  reporterDepartment: text("reporter_department"),
  pageUrl: text("page_url"),
  module: text("module"),
  userAgent: text("user_agent"),
  appVersion: text("app_version"),
  assigneeId: integer("assignee_id"),
  pickedUpAt: text("picked_up_at"),
  resolvedAt: text("resolved_at"),
  closedAt: text("closed_at"),
  lastPublicActivityAt: text("last_public_activity_at").notNull(),
  lastPublicActor: text("last_public_actor").$type<AuthorKind>().notNull(),
  reporterSeenAt: text("reporter_seen_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  boardRank: integer("board_rank"),
  meta: jsonb("meta").$type<TicketMeta>(),
  sourceKind: text("source_kind"),
  idempotencyKey: text("idempotency_key"),
});

export const ticketEvents = pgTable("ticket_events", {
  id: id(),
  ticketId: integer("ticket_id").notNull(),
  kind: text("kind").$type<EventKind>().notNull(),
  visibility: text("visibility").$type<Visibility>().notNull(),
  authorKind: text("author_kind").$type<AuthorKind>().notNull(),
  authorName: text("author_name").notNull(),
  userId: integer("user_id"),
  body: text("body"),
  fromValue: text("from_value"),
  toValue: text("to_value"),
  createdAt: text("created_at").notNull(),
  editedAt: text("edited_at"),
});

export const ticketAttachments = pgTable("ticket_attachments", {
  id: id(),
  ticketId: integer("ticket_id").notNull(),
  eventId: integer("event_id").notNull(),
  r2Key: text("r2_key").notNull(),
  filename: text("filename").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  createdAt: text("created_at").notNull(),
});

export const ACCOUNT_STATUSES = ["yes", "partly", "not_yet", "cant_move"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

// Outside accounts and who controls them. Never passwords, keys or card numbers.
export const accounts = pgTable("accounts", {
  id: id(),
  name: text("name").notNull(),
  companies: text("companies").notNull().default(""),
  vendor: text("vendor").notNull().default(""),
  mainOwner: text("main_owner").notNull().default(""),
  control: text("control").notNull().default(""),
  itAccess: text("it_access").notNull().default(""),
  status: text("status").$type<AccountStatus>().notNull().default("not_yet"),
  billsTo: text("bills_to").notNull().default(""),
  registerIds: text("register_ids").notNull().default(""),
  nextStep: text("next_step").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

// Company cards, last 4 digits only.
export const cards = pgTable("cards", {
  id: id(),
  nickname: text("nickname").notNull(),
  last4: text("last4").notNull().default(""),
  bank: text("bank").notNull().default(""),
  holder: text("holder").notNull().default(""),
  company: text("company").notNull().default(""),
  statementDay: integer("statement_day"),
  notes: text("notes").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

export const CHARGE_STATUSES = ["confirmed", "to_confirm", "to_fill_in", "not_active", "cancelled"] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];
export const CHARGE_BILLED = ["", "monthly", "yearly", "credit", "usage"] as const;
export const CURRENCIES = ["USD", "MYR"] as const;
// The systems a bill can belong to. Same list as the CHECK constraints in the database.
export const BILLING_SYSTEMS = [
  ["CONTS", "Conts ERP"],
  ["HC", "Houzs ERP"],
  ["HK", "Hookka"],
  ["CONNECT", "Houzs Connect"],
  ["2990", "2990s"],
  ["HUB", "IT Hub"],
  ["CARRES", "Carres"],
] as const;
export const BILLING_SYSTEM_CODES: readonly string[] = BILLING_SYSTEMS.map(([code]) => code);

export const charges = pgTable("charges", {
  id: id(),
  registerId: text("register_id").notNull().default(""),
  accountId: integer("account_id"),
  company: text("company").notNull().default(""),
  // The sheet's free-text System, kept for reference; systemCode is what counts.
  system: text("system").notNull().default(""),
  systemCode: text("system_code").notNull().default(""),
  projectRef: text("project_ref").notNull().default(""),
  module: text("module").notNull().default(""),
  // 1: shared across systems each month by the vendor's usage per workspace (usage_costs).
  splitByUsage: integer("split_by_usage").notNull().default(0),
  vendor: text("vendor").notNull(),
  serviceType: text("service_type").notNull().default(""),
  usedFor: text("used_for").notNull().default(""),
  plan: text("plan").notNull().default(""),
  // numeric comes back from Postgres as a string; the API turns it into a number.
  amount: numeric("amount", { precision: 12, scale: 2 }),
  currency: text("currency").notNull().default("USD"),
  billed: text("billed").notNull().default(""),
  card: text("card").notNull().default(""),
  status: text("status").$type<ChargeStatus>().notNull().default("to_confirm"),
  checkedOn: text("checked_on"),
  keyName: text("key_name").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

// A shared charge's share per system, in percent; the rows add up to 100.
export const chargeSplits = pgTable(
  "charge_splits",
  {
    chargeId: integer("charge_id").notNull(),
    systemCode: text("system_code").notNull(),
    percent: numeric("percent", { precision: 5, scale: 2 }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.chargeId, table.systemCode] })],
);

export const statementLines = pgTable("statement_lines", {
  id: id(),
  txnDate: text("txn_date").notNull(),
  card: text("card").notNull().default(""),
  description: text("description").notNull().default(""),
  registerId: text("register_id").notNull().default(""),
  amountMyr: numeric("amount_myr", { precision: 12, scale: 2 }).notNull(),
  notes: text("notes").notNull().default(""),
  checkedByHand: integer("checked_by_hand").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

export const INVOICE_LINE_KINDS = ["charge", "tax", "discount", "rounding"] as const;

export const invoices = pgTable("invoices", {
  id: id(),
  vendor: text("vendor").notNull(),
  invoiceNo: text("invoice_no").notNull(),
  invoiceDate: text("invoice_date").notNull(),
  periodFrom: text("period_from"),
  periodTo: text("period_to"),
  billTo: text("bill_to").notNull().default(""),
  total: numeric("total", { precision: 12, scale: 2 }).notNull(),
  currency: text("currency").notNull().default("USD"),
  chargeId: integer("charge_id"),
  statementLineId: integer("statement_line_id"),
  fileKey: text("file_key"),
  fileName: text("file_name").notNull().default(""),
  notes: text("notes").notNull().default(""),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

export const invoiceLines = pgTable("invoice_lines", {
  id: id(),
  invoiceId: integer("invoice_id").notNull(),
  description: text("description").notNull().default(""),
  projectRef: text("project_ref").notNull().default(""),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  kind: text("kind").$type<(typeof INVOICE_LINE_KINDS)[number]>().notNull().default("charge"),
});

export const projectRefs = pgTable("project_refs", {
  ref: text("ref").primaryKey(),
  vendor: text("vendor").notNull(),
  name: text("name").notNull().default(""),
  chargeId: integer("charge_id"),
  inUse: integer("in_use").notNull().default(1),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

// A vendor's workspaces (Anthropic) and the system each one is for.
export const vendorWorkspaces = pgTable(
  "vendor_workspaces",
  {
    vendor: text("vendor").notNull(),
    workspaceId: text("workspace_id").notNull(),
    name: text("name").notNull().default(""),
    systemCode: text("system_code").notNull().default(""),
    updatedAt: text("updated_at").notNull(),
    updatedBy: text("updated_by"),
  },
  (table) => [primaryKey({ columns: [table.vendor, table.workspaceId] })],
);

// `usd` is in `currency` (Meta's WhatsApp is ringgit); a month's cost is kept on its first day.
export const usageCosts = pgTable(
  "usage_costs",
  {
    day: text("day").notNull(),
    vendor: text("vendor").notNull(),
    workspaceId: text("workspace_id").notNull(),
    usd: numeric("usd", { precision: 14, scale: 6 }).notNull(),
    currency: text("currency").notNull().default("USD"),
  },
  (table) => [primaryKey({ columns: [table.day, table.vendor, table.workspaceId] })],
);

// Used as shares of the real workspace cost, never as money.
export const moduleUsage = pgTable(
  "module_usage",
  {
    day: text("day").notNull(),
    vendor: text("vendor").notNull(),
    sourceSystem: text("source_system").notNull(),
    systemCode: text("system_code").notNull(),
    module: text("module").notNull(),
    usd: numeric("usd", { precision: 14, scale: 6 }).notNull(),
    calls: integer("calls").notNull().default(0),
    receivedAt: text("received_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.vendor, table.sourceSystem, table.systemCode, table.module] })],
);

export const healthTargets = pgTable("health_targets", {
  id: id(),
  name: text("name").notNull(),
  systemCode: text("system_code"),
  checkUrl: text("check_url").notNull(),
  dbCheckUrl: text("db_check_url"),
  pageUrl: text("page_url").notNull().default(""),
  sort: integer("sort").notNull().default(0),
  active: integer("active").notNull().default(1),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedBy: text("updated_by"),
});

export const healthChecks = pgTable("health_checks", {
  id: id(),
  targetId: integer("target_id").notNull(),
  checkedAt: text("checked_at").notNull(),
  ok: integer("ok").notNull(),
  status: integer("status"),
  ms: integer("ms"),
  version: text("version"),
  error: text("error"),
  dbAsked: integer("db_asked"),
  dbFailed: integer("db_failed"),
  dbMs: integer("db_ms"),
  dbError: text("db_error"),
});

export const healthReports = pgTable("health_reports", {
  id: id(),
  systemCode: text("system_code").notNull(),
  receivedAt: text("received_at").notNull(),
  ok: integer("ok").notNull(),
  report: jsonb("report").$type<HealthReport>().notNull(),
});

export const pageSpeed = pgTable(
  "page_speed",
  {
    day: text("day").notNull(),
    systemCode: text("system_code").notNull(),
    page: text("page").notNull(),
    device: text("device").$type<"phone" | "desktop">().notNull(),
    personKey: text("person_key").notNull(),
    personName: text("person_name").notNull(),
    opened: integer("opened").notNull(),
    totalMs: bigint("total_ms", { mode: "number" }).notNull(),
    worstMs: integer("worst_ms").notNull(),
    slow: integer("slow").notNull(),
    stuck: integer("stuck").notNull(),
    splitOpened: integer("split_opened").notNull().default(0),
    splitMs: bigint("split_ms", { mode: "number" }).notNull().default(0),
    serverMs: bigint("server_ms", { mode: "number" }).notNull().default(0),
    networkMs: bigint("network_ms", { mode: "number" }).notNull().default(0),
    codeMs: bigint("code_ms", { mode: "number" }).notNull().default(0),
    slowSplitOpened: integer("slow_split_opened").notNull().default(0),
    slowMs: bigint("slow_ms", { mode: "number" }).notNull().default(0),
    slowServerMs: bigint("slow_server_ms", { mode: "number" }).notNull().default(0),
    slowNetworkMs: bigint("slow_network_ms", { mode: "number" }).notNull().default(0),
    slowCodeMs: bigint("slow_code_ms", { mode: "number" }).notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.systemCode, table.page, table.device, table.personKey] })],
);

export const pageSpeedSlots = pgTable(
  "page_speed_slots",
  {
    day: text("day").notNull(),
    slot: integer("slot").notNull(),
    systemCode: text("system_code").notNull(),
    page: text("page").notNull(),
    device: text("device").$type<"phone" | "desktop">().notNull(),
    personKey: text("person_key").notNull(),
    opened: integer("opened").notNull(),
    worstMs: integer("worst_ms").notNull(),
    slow: integer("slow").notNull(),
    stuck: integer("stuck").notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.slot, table.systemCode, table.page, table.device, table.personKey] })],
);

export const pageSpeedRequests = pgTable(
  "page_speed_requests",
  {
    day: text("day").notNull(),
    slot: integer("slot").notNull(),
    systemCode: text("system_code").notNull(),
    page: text("page").notNull(),
    device: text("device").$type<"phone" | "desktop">().notNull(),
    path: text("path").notNull(),
    slow: integer("slow").notNull(),
    failed: integer("failed").notNull(),
    worstMs: integer("worst_ms").notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.slot, table.systemCode, table.page, table.device, table.path] })],
);

export const pageSpeedTotals = pgTable(
  "page_speed_totals",
  {
    day: text("day").notNull(),
    slot: integer("slot").notNull(),
    systemCode: text("system_code").notNull(),
    asked: integer("asked").notNull(),
    over1500: integer("over_1500").notNull(),
    over2000: integer("over_2000").notNull(),
    failed: integer("failed").notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.slot, table.systemCode] })],
);

export const healthAlerts = pgTable("health_alerts", {
  key: text("key").primaryKey(),
  system: text("system").notNull(),
  what: text("what").notNull(),
  since: text("since").notNull(),
  emailedAt: text("emailed_at"),
});

export const healthDays = pgTable(
  "health_days",
  {
    day: text("day").notNull(),
    targetId: integer("target_id").notNull(),
    checks: integer("checks").notNull(),
    okCount: integer("ok_count").notNull(),
    avgMs: integer("avg_ms"),
    maxMs: integer("max_ms"),
    downMinutes: integer("down_minutes").notNull(),
    criticals: integer("criticals").notNull().default(0),
    warnings: integer("warnings").notNull().default(0),
    dbStuckMinutes: integer("db_stuck_minutes").notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.day, table.targetId] })],
);

export const domainExpiry = pgTable("domain_expiry", {
  domain: text("domain").primaryKey(),
  expiresAt: text("expires_at"),
  outcome: text("outcome").$type<"ok" | "hidden" | "failed">().notNull(),
  failedDays: integer("failed_days").notNull().default(0),
  checkedAt: text("checked_at").notNull(),
});

export const backupChecks = pgTable("backup_checks", {
  systemCode: text("system_code").primaryKey(),
  outcome: text("outcome").$type<"stored" | "not_set_up" | "failed" | "none" | "no_key" | "unread">().notNull(),
  lastStoredAt: text("last_stored_at"),
  note: text("note").notNull().default(""),
  checkedAt: text("checked_at").notNull(),
});

export const egressDays = pgTable(
  "egress_days",
  {
    day: text("day").notNull(),
    organization: text("organization").notNull(),
    uncachedBytes: bigint("uncached_bytes", { mode: "number" }).notNull(),
    cachedBytes: bigint("cached_bytes", { mode: "number" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.organization] })],
);

export const jobFailures = pgTable("job_failures", {
  job: text("job").primaryKey(),
  since: text("since").notNull(),
  runs: integer("runs").notNull(),
  error: text("error").notNull(),
});

export const healthDetails = pgTable("health_details", {
  systemCode: text("system_code").primaryKey(),
  receivedAt: text("received_at").notNull(),
  details: jsonb("details").$type<HealthDetails>().notNull(),
});

export const healthCloseRequests = pgTable("health_close_requests", {
  id: id(),
  systemCode: text("system_code").notNull(),
  transfer: text("transfer").notNull(),
  label: text("label").notNull(),
  through: text("through").notNull(),
  askedBy: integer("asked_by").notNull(),
  askedName: text("asked_name").notNull(),
  askedAt: text("asked_at").notNull(),
  state: text("state").$type<"asked" | "done" | "failed" | "expired">().notNull().default("asked"),
  answeredAt: text("answered_at"),
  closed: integer("closed"),
  error: text("error"),
});

export type DetailStatus = HealthStatus | "not_measured";
export type DetailRow = Record<string, string | number | boolean | null>;
export type DetailSection = { status: DetailStatus; summary: string; read_at: string | null; total: number; rows: DetailRow[] };
export type HealthDetails = { time: string | null; sections: Record<string, DetailSection> };

export type HealthStatus = "ok" | "warning" | "critical" | "off";
export type HealthReport = {
  ok: boolean;
  time: string | null;
  // When the running version of the system was published (optional; The Conts sends it).
  published_at: string | null;
  db: { ok: boolean; latency_ms: number | null; error?: string } | null;
  storage: { bound: boolean; ok: boolean; latency_ms: number | null } | null;
  counts: Record<string, number | string | null>;
  checks: { key: string; label: string; value: string; status: HealthStatus; summary: string; detail?: string }[];
  problems: { at: string; what: string; where?: string | null; error?: string | null }[];
};

export type Ticket = typeof tickets.$inferSelect;
export type TicketEvent = typeof ticketEvents.$inferSelect;
export type User = typeof users.$inferSelect;
