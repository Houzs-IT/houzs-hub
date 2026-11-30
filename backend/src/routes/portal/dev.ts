import { and, asc, count, desc, eq, gt, inArray, ilike, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { schema, type DB } from "../../db/client";
import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TYPES,
  type User,
  type Ticket,
  type TicketStatus,
} from "../../db/schema";
import { need } from "../../middleware/dev-auth";
import { EMAIL_RE, MIN_PASSWORD, hashPassword, verifyPassword } from "../../services/crypto";
import {
  ACTIVE_STATUSES,
  InputError,
  addEvent,
  announceNewTicket,
  createTicket,
  nowIso,
  oneOf,
  readInput,
  saveAttachments,
  str,
  streamAttachment,
  TooLargeError,
  validateFiles,
} from "../../services/tickets";
import { buildReport, type ReportRange } from "../../services/report";
import type { DevApp } from "../../types";
import { broadcastTicketChanges, getLiveRoom } from "../../live";
import accounts from "../billing/accounts";
import admin, { isUniqueViolation } from "./admin";
import billing from "../billing";
import health from "./health";
import notifications, { countUnread } from "./notifications";

const dev = new Hono<DevApp>();
dev.use("/tickets", need("it"));
dev.use("/tickets/*", need("it"));
dev.use("/tickets/*", broadcastTicketChanges);
dev.use("/attachments/*", need("it"));

dev.onError((err, c) => {
  if (err instanceof InputError) return c.json({ error: err.message }, 400);
  if (err instanceof TooLargeError) return c.json({ error: err.message }, 413);
  throw err;
});

const ticketsTable = schema.tickets;
const PAGE_SIZE = 50;

dev.route("/admin", admin);
dev.route("/health", health);
dev.route("/accounts", accounts);
dev.route("/billing", billing);
dev.route("/notifications", notifications);

dev.get("/live", need("it"), (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "Expected a WebSocket" }, 426);
  return getLiveRoom(c.env.LIVE).fetch(c.req.raw);
});

dev.get("/me", (c) => {
  const { id, name, email, username, roles, roleName, perms, mustChangePassword } = c.get("user");
  return c.json({ user: { id, name, email, username, roles, roleName, perms, mustChangePassword } });
});

// An empty email clears it; old ticket comments keep the name they were written under.
dev.patch("/me", async (c) => {
  const me = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; email?: unknown };
  const set: { name?: string; email?: string | null } = {};
  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 60) return c.json({ error: "Display name must be 1 to 60 characters" }, 400);
    set.name = name;
  }
  if (body.email !== undefined) {
    const email = (typeof body.email === "string" ? body.email.trim().toLowerCase() : "") || null;
    if (email && !EMAIL_RE.test(email)) return c.json({ error: "Enter a valid email address or leave it empty" }, 400);
    // Without a username the email is the only way to sign in.
    if (!email && !me.username) return c.json({ error: "You have no username, so your email cannot be removed" }, 400);
    set.email = email;
  }
  if (Object.keys(set).length === 0) return c.json({ error: "Nothing to change" }, 400);
  try {
    const [user] = await c.get("db")
      .update(schema.users)
      .set(set)
      .where(eq(schema.users.id, me.id))
      .returning({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        username: schema.users.username,
      });
    return c.json({ user: { ...user, roles: me.roles, roleName: me.roleName, perms: me.perms } });
  } catch (error) {
    if (isUniqueViolation(error)) return c.json({ error: "That email is already used by another account" }, 409);
    throw error;
  }
});

dev.post("/me/password", async (c) => {
  const me = c.get("user");
  const body = (await c.req.json().catch(() => ({}))) as { current?: unknown; next?: unknown };
  const current = typeof body.current === "string" ? body.current : "";
  const next = typeof body.next === "string" ? body.next : "";
  // A first sign-in just proved the handed-out password, and that session can do nothing else.
  const isFirstPassword = Boolean(me.mustChangePassword);
  if (!isFirstPassword && (!me.passwordHash || !(await verifyPassword(current, me.passwordHash)))) {
    return c.json({ error: "Your current password is wrong" }, 400);
  }
  if (next.length < MIN_PASSWORD || next.length > 200) {
    return c.json({ error: `The new password needs at least ${MIN_PASSWORD} characters` }, 400);
  }
  await c.get("db")
    .update(schema.users)
    .set({ passwordHash: await hashPassword(next), mustChangePassword: 0 })
    .where(eq(schema.users.id, me.id));
  return c.json({ ok: true });
});

// Heartbeat: tabs check in every 60s; 150s of silence is away, 15 minutes drops them off the list.
// ponytail: 2 DB writes per tab per minute; carry presence over the LiveRoom
// socket (no DB at all) if tab counts grow.
const LISTED_MS = 15 * 60_000;

dev.post("/presence", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { page?: unknown };
  // Only same-site paths; the list links to them.
  const page = typeof body.page === "string" && /^\/(?!\/)/.test(body.page) ? body.page.slice(0, 200) : null;
  const db = c.get("db");
  const usersTable = schema.users;
  await db.update(usersTable).set({ viewingPage: page }).where(eq(usersTable.id, c.get("user").id));
  const now = Date.now();
  const rows = await db
    .select({ id: usersTable.id, page: usersTable.viewingPage, lastSeenAt: usersTable.lastSeenAt })
    .from(usersTable)
    .where(and(eq(usersTable.active, 1), gt(usersTable.lastSeenAt, new Date(now - LISTED_MS).toISOString())));
  // Idle time from the server clock, so a skewed laptop clock cannot misplace anyone.
  const online = rows.map((row) => ({ id: row.id, page: row.page, idleSeconds: Math.max(0, Math.round((now - Date.parse(row.lastSeenAt!)) / 1000)) }));
  return c.json({ online });
});

// ponytail: whole table on purpose; users is bounded by IT staff headcount. Paginate if that stops being true.
dev.get("/users", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email })
    .from(schema.users)
    .where(eq(schema.users.active, 1))
    .orderBy(asc(schema.users.name));
  return c.json({ users: rows });
});

// ponytail: whole table on purpose; systems is bounded by the handful of integrated apps. Paginate if that stops being true.
dev.get("/systems", async (c) => {
  const db = c.get("db");
  const rows = await db
    .select({ code: schema.systems.code, name: schema.systems.name, active: schema.systems.active })
    .from(schema.systems)
    .orderBy(asc(schema.systems.code));
  return c.json({ systems: rows });
});

const parseCommaList = (rawValue: string | undefined) => (rawValue ? rawValue.split(",").map((x) => x.trim()).filter(Boolean) : []);

function pick<T extends string>(rawValue: string | undefined, allowed: readonly T[]): T[] {
  return parseCommaList(rawValue).filter((x): x is T => (allowed as readonly string[]).includes(x));
}

// Every filter takes a comma list; status "active" = the open-ish set, assignee "me", "none" or user ids.
function filterWhere(query: Record<string, string | undefined>, me: User, withStatus: boolean): SQL | undefined {
  const parts: (SQL | undefined)[] = [];
  const systems = parseCommaList(query.system);
  if (systems.length) parts.push(inArray(ticketsTable.systemCode, systems));
  const priorities = pick(query.priority, TICKET_PRIORITIES);
  if (priorities.length) parts.push(inArray(ticketsTable.priority, priorities));
  const types = pick(query.type, TICKET_TYPES);
  if (types.length) parts.push(inArray(ticketsTable.type, types));

  const assignees = parseCommaList(query.assignee);
  if (assignees.length) {
    const ids = assignees.map((a) => (a === "me" ? me.id : Number(a))).filter((n) => Number.isInteger(n) && n > 0);
    parts.push(
      or(
        ids.length ? inArray(ticketsTable.assigneeId, ids) : undefined,
        assignees.includes("none") ? isNull(ticketsTable.assigneeId) : undefined,
      ) ?? sql`false`,
    );
  }

  const reporters = parseCommaList(query.reporter);
  if (reporters.length) parts.push(inArray(ticketsTable.reporterName, reporters));

  // ponytail: '%term%' cannot use a btree index, so search scans the filtered set. Add a pg_trgm
  // GIN index on code, legacy_code, title and reporter_name if "All statuses" searches get slow.
  if (query.q?.trim()) {
    const term = `%${query.q.trim()}%`;
    // ilike: Postgres like is case-sensitive, and the search box should not be.
    parts.push(or(ilike(ticketsTable.code, term), ilike(ticketsTable.legacyCode, term), ilike(ticketsTable.title, term), ilike(ticketsTable.reporterName, term)));
  }
  if (withStatus && query.status && query.status !== "all") {
    const statuses = query.status === "active" ? [...ACTIVE_STATUSES] : pick(query.status, TICKET_STATUSES);
    if (statuses.length) parts.push(inArray(ticketsTable.status, statuses));
  }
  return and(...parts);
}

const PRIORITY_RANK = sql`CASE ${ticketsTable.priority} WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END`;
const STATUS_RANK = sql`CASE ${ticketsTable.status} WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 WHEN 'on_hold' THEN 2
  WHEN 'testing' THEN 3 WHEN 'waiting_reporter' THEN 4 WHEN 'resolved' THEN 5 WHEN 'closed' THEN 6 ELSE 7 END`;

function orderFor(sort: string | undefined, dir: string | undefined) {
  const direction = dir === "asc" ? asc : desc;
  switch (sort) {
    case "created":
      return [direction(ticketsTable.createdAt)];
    case "priority":
      return [direction(PRIORITY_RANK), desc(ticketsTable.updatedAt)];
    case "status":
      return [direction(STATUS_RANK), desc(ticketsTable.updatedAt)];
    // ponytail: no (system_code, id) index; fine while filters keep the set small.
    case "key":
      return [direction(ticketsTable.systemCode), direction(ticketsTable.id)];
    case "assignee":
      return [direction(schema.users.name), desc(ticketsTable.updatedAt)];
    case "updated":
      return [direction(ticketsTable.updatedAt)];
    // Hand-sorted Board order. Cards not placed yet show first, most urgent on top.
    case "board":
      return [sql`${ticketsTable.boardRank} ASC NULLS FIRST`, asc(PRIORITY_RANK), desc(ticketsTable.updatedAt)];
    default:
      return [direction(ticketsTable.createdAt)];
  }
}

dev.get("/tickets", async (c) => {
  const db = c.get("db");
  const query = c.req.query();
  const page = Math.max(1, Number(query.page) || 1);
  // 200 covers the Board; it shows "N of total" when there are more.
  const pageSize = Math.min(200, Math.max(1, Number(query.page_size) || PAGE_SIZE));
  const where = filterWhere(query, c.get("user"), true);

  const [rows, [total]] = await Promise.all([
    db
      .select({
        code: ticketsTable.code,
        legacy_code: ticketsTable.legacyCode,
        system_code: ticketsTable.systemCode,
        type: ticketsTable.type,
        priority: ticketsTable.priority,
        status: ticketsTable.status,
        title: ticketsTable.title,
        reporter_name: ticketsTable.reporterName,
        reporter_department: ticketsTable.reporterDepartment,
        assignee_id: ticketsTable.assigneeId,
        assignee_name: schema.users.name,
        last_public_actor: ticketsTable.lastPublicActor,
        created_at: ticketsTable.createdAt,
        updated_at: ticketsTable.updatedAt,
      })
      .from(ticketsTable)
      .leftJoin(schema.users, eq(schema.users.id, ticketsTable.assigneeId))
      .where(where)
      .orderBy(...orderFor(query.sort, query.dir))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(ticketsTable).where(where),
  ]);

  return c.json({ tickets: rows, total: total?.n ?? 0, page, page_size: pageSize });
});

dev.get("/tickets/stats", async (c) => {
  const db = c.get("db");
  const [bySystem, mine, unreadNotifications] = await Promise.all([
    db
      .select({ system: ticketsTable.systemCode, n: count() })
      .from(ticketsTable)
      .where(inArray(ticketsTable.status, [...ACTIVE_STATUSES]))
      .groupBy(ticketsTable.systemCode),
    db
      .select({ n: count() })
      .from(ticketsTable)
      .where(and(eq(ticketsTable.assigneeId, c.get("user").id), inArray(ticketsTable.status, [...ACTIVE_STATUSES]))),
    c.get("user").perms.includes("notifications") ? countUnread(db, c.get("user")) : 0,
  ]);
  return c.json({
    active_by_system: Object.fromEntries(bySystem.map((r) => [r.system, r.n])),
    my_active: mine[0]?.n ?? 0,
    unread_notifications: unreadNotifications,
  });
});

// ponytail: distinct over the whole table; reporters are bounded by staff across the systems. Index reporter_name if it slows.
dev.get("/tickets/reporters", async (c) => {
  const db = c.get("db");
  const rows = await db.selectDistinct({ name: ticketsTable.reporterName }).from(ticketsTable).orderBy(asc(ticketsTable.reporterName));
  return c.json({ reporters: rows.map((r) => r.name) });
});

// The reporter's own app never lists these: sys routes match reporter_external_id, and this id belongs to no reporter.
const WALK_IN_REPORTER_ID = "hub:walk-in";

dev.post("/tickets", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const { fields, files } = await readInput(c);
  const systemCode = str(fields.system_code, 20);
  if (!systemCode) throw new InputError("system_code is required");
  const [system] = await db
    .select({ code: schema.systems.code })
    .from(schema.systems)
    .where(and(eq(schema.systems.code, systemCode), eq(schema.systems.active, 1)))
    .limit(1);
  if (!system) throw new InputError(`No active system ${systemCode}`);

  const ticket = await createTicket(c.env, db, {
    systemCode,
    reporterExternalId: WALK_IN_REPORTER_ID,
    createdBy: { authorKind: "developer", authorName: me.name, userId: me.id },
    fields,
    files,
  });
  c.executionCtx.waitUntil(announceNewTicket(c.env, ticket));
  return c.json({ code: ticket.code }, 201);
});

dev.get("/tickets/report", async (c) => {
  const rangeParam = c.req.query("range");
  const range: ReportRange = rangeParam === "6" || rangeParam === "12" ? (Number(rangeParam) as 6 | 12) : rangeParam === "last" ? "last" : "this";
  return c.json(await buildReport(c.get("db"), range));
});

// Internal comments included and marked, trimmed; from/to are ISO instants, to exclusive, at most 400 days apart.
const DIGEST_MAX_MS = 400 * 86_400_000;
const DIGEST_TEXT = 400;

dev.get("/tickets/digest", async (c) => {
  const db = c.get("db");
  const query = c.req.query();
  const fromMs = Date.parse(query.from ?? "");
  const toMs = Date.parse(query.to ?? "");
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || toMs - fromMs > DIGEST_MAX_MS) {
    return c.json({ error: "from and to must be dates, from before to, at most 400 days apart" }, 400);
  }
  const from = new Date(fromMs).toISOString();
  const to = new Date(toMs).toISOString();
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
  const systems = parseCommaList(query.system);
  const where = and(
    sql`${ticketsTable.createdAt}::timestamptz >= ${from}::timestamptz`,
    sql`${ticketsTable.createdAt}::timestamptz < ${to}::timestamptz`,
    systems.length ? inArray(ticketsTable.systemCode, systems) : undefined,
  );
  const [rows, [total]] = await Promise.all([
    db
      .select({
        id: ticketsTable.id,
        code: ticketsTable.code,
        system_code: ticketsTable.systemCode,
        system_name: schema.systems.name,
        type: ticketsTable.type,
        priority: ticketsTable.priority,
        status: ticketsTable.status,
        module: ticketsTable.module,
        title: ticketsTable.title,
        description: sql<string>`left(${ticketsTable.description}, ${DIGEST_TEXT})`,
        reporter_name: ticketsTable.reporterName,
        reporter_department: ticketsTable.reporterDepartment,
        assignee_name: schema.users.name,
        created_at: ticketsTable.createdAt,
        updated_at: ticketsTable.updatedAt,
      })
      .from(ticketsTable)
      .leftJoin(schema.users, eq(schema.users.id, ticketsTable.assigneeId))
      .leftJoin(schema.systems, eq(schema.systems.code, ticketsTable.systemCode))
      .where(where)
      .orderBy(desc(ticketsTable.createdAt))
      .limit(limit),
    db.select({ n: count() }).from(ticketsTable).where(where),
  ]);
  const eventsTable = schema.ticketEvents;
  const ids = rows.map((r) => r.id);
  const latest = ids.length
    ? await db
        .selectDistinctOn([eventsTable.ticketId], {
          ticket_id: eventsTable.ticketId,
          author_name: eventsTable.authorName,
          author_kind: eventsTable.authorKind,
          visibility: eventsTable.visibility,
          created_at: eventsTable.createdAt,
          body: sql<string>`left(${eventsTable.body}, ${DIGEST_TEXT})`,
        })
        .from(eventsTable)
        .where(and(inArray(eventsTable.ticketId, ids), eq(eventsTable.kind, "comment"), sql`coalesce(${eventsTable.body}, '') <> ''`))
        .orderBy(eventsTable.ticketId, desc(eventsTable.createdAt), desc(eventsTable.id))
    : [];
  const byTicket = new Map(latest.map((comment) => [comment.ticket_id, comment]));
  return c.json({
    from,
    to,
    total: total?.n ?? 0,
    tickets: rows.map(({ id, ...ticketFields }) => {
      const latestComment = byTicket.get(id);
      return { ...ticketFields, latest_comment: latestComment ? { author_name: latestComment.author_name, author_kind: latestComment.author_kind, visibility: latestComment.visibility, created_at: latestComment.created_at, body: latestComment.body } : null };
    }),
  });
});

async function findTicket(db: DB, code: string) {
  const [row] = await db.select().from(ticketsTable).where(eq(ticketsTable.code, code)).limit(1);
  return row ?? null;
}

dev.get("/tickets/:code", async (c) => {
  const db = c.get("db");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);

  const [events, attachments, [system], modules] = await Promise.all([
    db.select().from(schema.ticketEvents).where(eq(schema.ticketEvents.ticketId, ticket.id)).orderBy(asc(schema.ticketEvents.id)),
    db
      .select({
        id: schema.ticketAttachments.id,
        event_id: schema.ticketAttachments.eventId,
        filename: schema.ticketAttachments.filename,
        mime: schema.ticketAttachments.mime,
        size: schema.ticketAttachments.size,
      })
      .from(schema.ticketAttachments)
      .where(eq(schema.ticketAttachments.ticketId, ticket.id)),
    db.select({ name: schema.systems.name }).from(schema.systems).where(eq(schema.systems.code, ticket.systemCode)),
    db
      .selectDistinct({ module: ticketsTable.module })
      .from(ticketsTable)
      .where(and(eq(ticketsTable.systemCode, ticket.systemCode), isNotNull(ticketsTable.module)))
      .orderBy(ticketsTable.module),
  ]);

  return c.json({
    ticket: { ...ticket, system_name: system?.name ?? ticket.systemCode },
    events: events.map((e) => ({ ...e, attachments: attachments.filter((a) => a.event_id === e.id) })),
    modules: modules.map((m) => m.module!),
  });
});

type Changes = {
  status?: TicketStatus;
  priority?: Ticket["priority"];
  type?: Ticket["type"];
  assigneeId?: number | null;
  module?: string | null;
};

// Status and assignee changes are public timeline events; priority, type and module stay internal.
// ponytail: the events insert and the ticket update are two statements without a
// transaction; wrap them in db.transaction if a half-applied change is ever seen.
async function applyChanges(db: DB, ticket: Ticket, me: User, changes: Changes, at: string) {
  const patch: Partial<Ticket> = {};
  const events: (typeof schema.ticketEvents.$inferInsert)[] = [];
  const event = (kind: "assign" | "status" | "priority" | "type" | "module", visibility: "public" | "internal", fromValue: string | null, toValue: string | null) =>
    events.push({ ticketId: ticket.id, kind, visibility, authorKind: "developer", authorName: me.name, userId: me.id, fromValue, toValue, createdAt: at });
  let publicTouch = false;

  if (changes.assigneeId !== undefined && changes.assigneeId !== ticket.assigneeId) {
    const ids = [changes.assigneeId, ticket.assigneeId].filter((id): id is number => id !== null);
    const names = new Map(
      (await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ids))).map((u) => [u.id, u.name]),
    );
    if (changes.assigneeId !== null && !names.has(changes.assigneeId)) throw new InputError("Unknown user");
    event("assign", "public", ticket.assigneeId ? (names.get(ticket.assigneeId) ?? null) : null, changes.assigneeId ? names.get(changes.assigneeId)! : null);
    patch.assigneeId = changes.assigneeId;
    if (changes.assigneeId !== null && !ticket.pickedUpAt) patch.pickedUpAt = at;
    publicTouch = true;
  }

  if (changes.status && changes.status !== ticket.status) {
    event("status", "public", ticket.status, changes.status);
    patch.status = changes.status;
    patch.resolvedAt = changes.status === "resolved" ? at : changes.status === "closed" ? ticket.resolvedAt : null;
    patch.closedAt = changes.status === "closed" || changes.status === "rejected" ? at : null;
    // Its place in the old column means nothing in the new one; it lands on top.
    patch.boardRank = null;
    publicTouch = true;
  }

  for (const field of ["priority", "type"] as const) {
    const next = changes[field];
    if (next && next !== ticket[field]) {
      event(field, "internal", ticket[field], next);
      (patch as Record<string, unknown>)[field] = next;
    }
  }

  if (changes.module !== undefined && changes.module !== ticket.module) {
    event("module", "internal", ticket.module, changes.module);
    patch.module = changes.module;
  }

  if (events.length) await db.insert(schema.ticketEvents).values(events);
  if (publicTouch) {
    patch.lastPublicActivityAt = at;
    patch.lastPublicActor = "developer";
  }
  if (Object.keys(patch).length) {
    patch.updatedAt = at;
    await db.update(ticketsTable).set(patch).where(eq(ticketsTable.id, ticket.id));
  }
}

function parseChanges(fields: Record<string, string | undefined>): Changes {
  const changes: Changes = {};
  if (fields.status) changes.status = oneOf(fields.status, TICKET_STATUSES);
  if (fields.priority) changes.priority = oneOf(fields.priority, TICKET_PRIORITIES);
  if (fields.type) changes.type = oneOf(fields.type, TICKET_TYPES);
  if (fields.assignee_id !== undefined) {
    if (fields.assignee_id === "" || fields.assignee_id === "null") changes.assigneeId = null;
    else if (/^\d+$/.test(fields.assignee_id)) changes.assigneeId = Number(fields.assignee_id);
    else throw new InputError("assignee_id must be a user id or null");
  }
  if (fields.module !== undefined) changes.module = fields.module === "null" ? null : fields.module.trim().slice(0, 60) || null;
  return changes;
}

dev.post("/tickets/:code/pickup", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  if (ticket.assigneeId && ticket.assigneeId !== me.id) {
    return c.json({ error: "Already picked up by someone else" }, 409);
  }
  if (ticket.status === "closed" || ticket.status === "rejected") {
    return c.json({ error: "Ticket is closed" }, 409);
  }
  await applyChanges(
    db,
    ticket,
    me,
    { assigneeId: me.id, status: ticket.status === "open" ? "in_progress" : undefined },
    nowIso(),
  );
  return c.json({ ok: true });
});

dev.patch("/tickets/:code", async (c) => {
  const db = c.get("db");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) fields[key] = value === null ? "null" : String(value);
  await applyChanges(db, ticket, c.get("user"), parseChanges(fields), nowIso());
  return c.json({ ok: true });
});

// Not a timeline event and no updated_at bump, so the List and the reporter see nothing.
// ponytail: under a filter only the visible cards are renumbered, so hidden ones can tie;
// the priority tie-break keeps that tidy. Switch to fractional ranks if it ever confuses people.
dev.post("/tickets/reorder", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { codes?: unknown };
  const codes = body.codes;
  if (!Array.isArray(codes) || codes.length === 0 || codes.length > 200 || !codes.every((code) => typeof code === "string")) {
    throw new InputError("codes must be a list of 1 to 200 ticket codes");
  }
  const orderedCodes = sql`ARRAY[${sql.join(codes.map((code) => sql`${code}`), sql`, `)}]::text[]`;
  await c.get("db").update(ticketsTable).set({ boardRank: sql`array_position(${orderedCodes}, ${ticketsTable.code})` }).where(inArray(ticketsTable.code, codes));
  return c.json({ ok: true });
});

// Comments and attachments go with it (ON DELETE CASCADE).
dev.delete("/tickets/:code", need("delete_tickets"), async (c) => {
  const db = c.get("db");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  const files = await db
    .select({ key: schema.ticketAttachments.r2Key })
    .from(schema.ticketAttachments)
    .where(eq(schema.ticketAttachments.ticketId, ticket.id));
  await db.delete(ticketsTable).where(eq(ticketsTable.id, ticket.id));
  if (files.length) await c.env.FILES.delete(files.map((f) => f.key));
  return c.json({ ok: true });
});

// Multipart; an optional status moves the ticket in the same action (reply + Waiting Reporter).
dev.post("/tickets/:code/comments", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);

  const { fields, files } = await readInput(c);
  validateFiles(files);
  const body = str(fields.body, 10000);
  if (!body && files.length === 0) throw new InputError("body or files required");
  const visibility = oneOf(fields.visibility, ["public", "internal"] as const, "public");

  const at = nowIso();
  const commentEvent = await addEvent(db, ticket.id, {
    kind: "comment",
    visibility,
    authorKind: "developer",
    authorName: me.name,
    userId: me.id,
    body,
    at,
  });
  await saveAttachments(c.env, db, ticket, commentEvent.id, files);

  if (visibility === "public") {
    await db
      .update(ticketsTable)
      .set({ lastPublicActivityAt: at, lastPublicActor: "developer", updatedAt: at })
      .where(eq(ticketsTable.id, ticket.id));
  } else {
    await db.update(ticketsTable).set({ updatedAt: at }).where(eq(ticketsTable.id, ticket.id));
  }

  const changes = parseChanges({ status: fields.status });
  if (changes.status) {
    const fresh = (await findTicket(db, ticket.code))!;
    await applyChanges(db, fresh, me, changes, at);
  }
  return c.json({ ok: true, event_id: commentEvent.id }, 201);
});

async function findComment(db: DB, code: string, id: string) {
  if (!/^\d+$/.test(id)) return null;
  const [row] = await db
    .select({ event: schema.ticketEvents })
    .from(schema.ticketEvents)
    .innerJoin(ticketsTable, eq(ticketsTable.id, schema.ticketEvents.ticketId))
    .where(and(eq(ticketsTable.code, code), eq(schema.ticketEvents.id, Number(id)), eq(schema.ticketEvents.kind, "comment")))
    .limit(1);
  return row?.event ?? null;
}

// Only the author edits, and only the text; files stay as they were.
dev.patch("/tickets/:code/comments/:id", async (c) => {
  const db = c.get("db");
  const comment = await findComment(db, c.req.param("code"), c.req.param("id"));
  if (!comment) return c.json({ error: "Not found" }, 404);
  if (comment.userId !== c.get("user").id) return c.json({ error: "You can only edit your own comments" }, 403);
  const fields = (await c.req.json().catch(() => ({}))) as { body?: unknown };
  const body = str(typeof fields.body === "string" ? fields.body : undefined, 10000);
  if (!body) {
    const [file] = await db
      .select({ id: schema.ticketAttachments.id })
      .from(schema.ticketAttachments)
      .where(eq(schema.ticketAttachments.eventId, comment.id))
      .limit(1);
    if (!file) throw new InputError("A comment with no files needs some text");
  }
  const at = nowIso();
  await db.update(schema.ticketEvents).set({ body, editedAt: at }).where(eq(schema.ticketEvents.id, comment.id));
  await db.update(ticketsTable).set({ updatedAt: at }).where(eq(ticketsTable.id, comment.ticketId));
  return c.json({ ok: true });
});

// The author, or anyone who may delete tickets. Its files go too.
dev.delete("/tickets/:code/comments/:id", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const comment = await findComment(db, c.req.param("code"), c.req.param("id"));
  if (!comment) return c.json({ error: "Not found" }, 404);
  if (comment.userId !== me.id && !me.perms.includes("delete_tickets")) {
    return c.json({ error: "You can only delete your own comments" }, 403);
  }
  const files = await db
    .select({ key: schema.ticketAttachments.r2Key })
    .from(schema.ticketAttachments)
    .where(eq(schema.ticketAttachments.eventId, comment.id));
  await db.delete(schema.ticketEvents).where(eq(schema.ticketEvents.id, comment.id));
  await db.update(ticketsTable).set({ updatedAt: nowIso() }).where(eq(ticketsTable.id, comment.ticketId));
  if (files.length) await c.env.FILES.delete(files.map((f) => f.key));
  return c.json({ ok: true });
});

dev.get("/attachments/:id", async (c) => {
  const db = c.get("db");
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Not found" }, 404);
  const [attachment] = await db.select().from(schema.ticketAttachments).where(eq(schema.ticketAttachments.id, id)).limit(1);
  if (!attachment) return c.json({ error: "Not found" }, 404);
  return streamAttachment(c.env, attachment, c.req.raw.headers);
});

export default dev;
