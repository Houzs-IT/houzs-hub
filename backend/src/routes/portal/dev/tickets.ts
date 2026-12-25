import { and, asc, count, desc, eq, inArray, ilike, isNotNull, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { schema, type DB, type DbOrTransaction } from "../../../db/client";
import {
  TICKET_PRIORITIES,
  TICKET_STATUSES,
  TICKET_TYPES,
  type User,
  type Ticket,
  type TicketStatus,
} from "../../../db/schema";
import { need } from "../../../middleware/dev-auth";
import {
  ACTIVE_STATUSES,
  InputError,
  addAttachments,
  addEvent,
  announceNewTicket,
  createTicket,
  nowIso,
  oneOf,
  readInput,
  storeFiles,
  str,
  validateFiles,
} from "../../../services/tickets";
import { buildReport, buildTicketFlow, type ReportRange } from "../../../services/report";
import { cutSnippet, toWordPattern } from "../../../services/search-snippet";
import { audit, auditMany, type AuditEntry } from "../../../services/audit";
import type { DevApp } from "../../../types";
import { countUnread } from "../notifications";
import { WALK_IN_REPORTER_ID } from "../../../services/walk-in-reporter";
import { tellAssignment } from "../../../services/ticket-notices";

const tickets = new Hono<DevApp>();

const ticketsTable = schema.tickets;
const PAGE_SIZE = 50;

const parseCommaList = (rawValue: string | undefined) => (rawValue ? rawValue.split(",").map((x) => x.trim()).filter(Boolean) : []);

function pick<T extends string>(rawValue: string | undefined, allowed: readonly T[]): T[] {
  return parseCommaList(rawValue).filter((x): x is T => (allowed as readonly string[]).includes(x));
}

const escapeLike = (searchText: string): string => searchText.replace(/[\\%_]/g, "\\$&");

type TextMatch = (column: AnyColumn) => SQL;

// ilike: Postgres like is case-sensitive, and the search box should not be.
const isExactly = (searchText: string): TextMatch => (column) => ilike(column, escapeLike(searchText));
const startsWith = (searchText: string): TextMatch => (column) => ilike(column, `${escapeLike(searchText)}%`);
const contains = (searchText: string): TextMatch => (column) => ilike(column, `%${escapeLike(searchText)}%`);
const hasWord = (searchText: string): TextMatch => (column) => sql`${column} ~* ${toWordPattern(searchText)}`;

const matchesHeading = (matchText: TextMatch): SQL | undefined =>
  or(matchText(ticketsTable.code), matchText(ticketsTable.legacyCode), matchText(ticketsTable.title), matchText(ticketsTable.reporterName));

const hasMatchingComment = (matchText: TextMatch): SQL =>
  sql`EXISTS (SELECT 1 FROM ${schema.ticketEvents} WHERE ${schema.ticketEvents.ticketId} = ${ticketsTable.id} AND ${schema.ticketEvents.kind} = 'comment' AND ${matchText(schema.ticketEvents.body)})`;

const newestMatchingComment = (matchText: TextMatch): SQL =>
  sql`(SELECT ${schema.ticketEvents.body} FROM ${schema.ticketEvents} WHERE ${schema.ticketEvents.ticketId} = ${ticketsTable.id}
    AND ${schema.ticketEvents.kind} = 'comment' AND ${matchText(schema.ticketEvents.body)} ORDER BY ${schema.ticketEvents.id} DESC LIMIT 1)`;

// The palette shows only the first few tickets, so the best match must sort first here, not in the browser.
const rankByRelevance = (searchText: string): SQL => {
  const isExact = isExactly(searchText);
  const isWord = hasWord(searchText);
  return sql`CASE WHEN ${or(isExact(ticketsTable.code), isExact(ticketsTable.legacyCode), isExact(ticketsTable.title))} THEN 0
    WHEN ${isExact(ticketsTable.reporterName)} THEN 1
    WHEN ${matchesHeading(startsWith(searchText))} THEN 2
    WHEN ${matchesHeading(isWord)} THEN 3
    WHEN ${or(isWord(ticketsTable.description), hasMatchingComment(isWord))} THEN 4
    WHEN ${matchesHeading(contains(searchText))} THEN 5 ELSE 6 END`;
};

// Empty when the title, code or reporter already shows the match. A whole word further down beats part of a word up there.
const matchedText = (searchText: string): SQL<string | null> => {
  const isWord = hasWord(searchText);
  const isPart = contains(searchText);
  return sql<string | null>`CASE WHEN ${matchesHeading(isWord)} THEN NULL
    WHEN ${isWord(ticketsTable.description)} THEN ${ticketsTable.description}
    ELSE COALESCE(${newestMatchingComment(isWord)}, CASE WHEN ${matchesHeading(isPart)} THEN NULL
      WHEN ${isPart(ticketsTable.description)} THEN ${ticketsTable.description} ELSE ${newestMatchingComment(isPart)} END) END`;
};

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

  const codes = parseCommaList(query.codes);
  if (codes.length) parts.push(inArray(ticketsTable.code, codes));

  const reporters = parseCommaList(query.reporter);
  if (reporters.length) parts.push(inArray(ticketsTable.reporterName, reporters));

  // ponytail: '%term%' cannot use a btree index, so search scans the filtered set. Add a pg_trgm
  // GIN index on the searched ticket columns and ticket_events.body if "All statuses" searches get slow.
  if (query.q?.trim()) {
    const isPart = contains(query.q.trim());
    parts.push(or(matchesHeading(isPart), isPart(ticketsTable.description), hasMatchingComment(isPart)));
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

function orderFor(sort: string | undefined, dir: string | undefined, searchText = "") {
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
    case "relevance":
      return [rankByRelevance(searchText.trim()), desc(ticketsTable.updatedAt)];
    // Hand-sorted Board order. Cards not placed yet show first, most urgent on top.
    case "board":
      return [sql`${ticketsTable.boardRank} ASC NULLS FIRST`, asc(PRIORITY_RANK), desc(ticketsTable.updatedAt)];
    default:
      return [direction(ticketsTable.createdAt)];
  }
}

tickets.get("/tickets", async (c) => {
  const db = c.get("db");
  const query = c.req.query();
  const page = Math.max(1, Number(query.page) || 1);
  // 200 covers the Board; it shows "N of total" when there are more.
  const pageSize = Math.min(200, Math.max(1, Number(query.page_size) || PAGE_SIZE));
  const where = filterWhere(query, c.get("user"), true);
  const searchText = query.q?.trim() ?? "";
  const hasSnippets = query.snippets === "1" && searchText !== "";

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
        ...(hasSnippets ? { matched_text: matchedText(searchText) } : {}),
      })
      .from(ticketsTable)
      .leftJoin(schema.users, eq(schema.users.id, ticketsTable.assigneeId))
      .where(where)
      .orderBy(...orderFor(query.sort, query.dir, query.q))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ n: count() }).from(ticketsTable).where(where),
  ]);

  const listed = hasSnippets ? rows.map(({ matched_text: text, ...ticket }) => ({ ...ticket, snippet: cutSnippet(text ?? null, searchText) })) : rows;
  return c.json({ tickets: listed, total: total?.n ?? 0, page, page_size: pageSize });
});

tickets.get("/tickets/stats", async (c) => {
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
tickets.get("/tickets/reporters", async (c) => {
  const db = c.get("db");
  const rows = await db.selectDistinct({ name: ticketsTable.reporterName }).from(ticketsTable).orderBy(asc(ticketsTable.reporterName));
  return c.json({ reporters: rows.map((r) => r.name) });
});

tickets.post("/tickets", async (c) => {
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
  await audit(c, { entity: "ticket", entityId: ticket.code, action: "create", after: auditedTicket(ticket), note: files.length ? `${files.length} file(s)` : null });
  c.executionCtx.waitUntil(announceNewTicket(c.env, ticket));
  return c.json({ code: ticket.code }, 201);
});

tickets.get("/tickets/report", async (c) => {
  const rangeParam = c.req.query("range");
  const range: ReportRange = rangeParam === "6" || rangeParam === "12" ? (Number(rangeParam) as 6 | 12) : rangeParam === "last" ? "last" : "this";
  return c.json(await buildReport(c.get("db"), range));
});

// from and to are ISO instants, to exclusive.
const RANGE_MAX_MS = 400 * 86_400_000;
function readInstants(query: Record<string, string>): { from: string; to: string } {
  const fromMs = Date.parse(query.from ?? "");
  const toMs = Date.parse(query.to ?? "");
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || toMs - fromMs > RANGE_MAX_MS) {
    throw new InputError("from and to must be dates, from before to, at most 400 days apart");
  }
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

tickets.get("/tickets/flow", async (c) => {
  const { from, to } = readInstants(c.req.query());
  return c.json(await buildTicketFlow(c.get("db"), from, to));
});

// Internal comments included and marked, trimmed.
const DIGEST_TEXT = 400;

tickets.get("/tickets/digest", async (c) => {
  const db = c.get("db");
  const query = c.req.query();
  const { from, to } = readInstants(query);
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

const auditedTicket = (ticket: Ticket) => {
  const { lastPublicActivityAt, lastPublicActor, reporterSeenAt, boardRank, userAgent, ...kept } = ticket;
  return kept;
};

async function findTicket(db: Pick<DB, "select">, code: string) {
  const [row] = await db.select().from(ticketsTable).where(eq(ticketsTable.code, code)).limit(1);
  return row ?? null;
}

tickets.get("/tickets/:code", async (c) => {
  const db = c.get("db");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);

  const [events, attachments, [system]] = await Promise.all([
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
  ]);

  return c.json({
    ticket: { ...ticket, system_name: system?.name ?? ticket.systemCode },
    events: events.map((e) => ({ ...e, attachments: attachments.filter((a) => a.event_id === e.id) })),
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
// Call it inside a transaction, and log the entries it answers with once that has been saved.
async function applyChanges(db: DbOrTransaction, ticket: Ticket, actor: User, changes: Changes, at: string): Promise<AuditEntry[]> {
  const patch: Partial<Ticket> = {};
  const auditEntries: AuditEntry[] = [];
  const auditChange = (action: string, before: Record<string, unknown>, after: Record<string, unknown>) =>
    auditEntries.push({ entity: "ticket", entityId: ticket.code, action, before, after });
  const events: (typeof schema.ticketEvents.$inferInsert)[] = [];
  const event = (kind: "assign" | "status" | "priority" | "type" | "module", visibility: "public" | "internal", fromValue: string | null, toValue: string | null) =>
    events.push({ ticketId: ticket.id, kind, visibility, authorKind: "developer", authorName: actor.name, userId: actor.id, fromValue, toValue, createdAt: at });
  let publicTouch = false;

  if (changes.assigneeId !== undefined && changes.assigneeId !== ticket.assigneeId) {
    const ids = [changes.assigneeId, ticket.assigneeId].filter((id): id is number => id !== null);
    const names = new Map(
      (await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ids))).map((u) => [u.id, u.name]),
    );
    if (changes.assigneeId !== null && !names.has(changes.assigneeId)) throw new InputError("Unknown user");
    event("assign", "public", ticket.assigneeId ? (names.get(ticket.assigneeId) ?? null) : null, changes.assigneeId ? names.get(changes.assigneeId)! : null);
    auditChange(
      "assign",
      { assigneeId: ticket.assigneeId, assignee: ticket.assigneeId ? (names.get(ticket.assigneeId) ?? null) : null },
      { assigneeId: changes.assigneeId, assignee: changes.assigneeId ? (names.get(changes.assigneeId) ?? null) : null },
    );
    patch.assigneeId = changes.assigneeId;
    if (changes.assigneeId !== null && !ticket.pickedUpAt) patch.pickedUpAt = at;
    publicTouch = true;
  }

  if (changes.status && changes.status !== ticket.status) {
    event("status", "public", ticket.status, changes.status);
    auditChange("status", { status: ticket.status }, { status: changes.status });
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
      auditChange("update", { [field]: ticket[field] }, { [field]: next });
      (patch as Record<string, unknown>)[field] = next;
    }
  }

  if (changes.module !== undefined && changes.module !== ticket.module) {
    event("module", "internal", ticket.module, changes.module);
    auditChange("update", { module: ticket.module }, { module: changes.module });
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
  return auditEntries;
}

// Every saved change to a ticket is logged here, and whoever it was given to is told.
async function recordChanges(c: Context<DevApp>, db: DB, code: string, auditEntries: AuditEntry[]) {
  await auditMany(c, auditEntries, db);
  await tellAssignment(db, c.get("user"), code, auditEntries);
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

tickets.post("/tickets/:code/pickup", async (c) => {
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
  // Two people picking it up at once both read it as free above, so the claim itself decides who gets it.
  const auditEntries = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(ticketsTable)
      .set({ assigneeId: me.id })
      .where(and(eq(ticketsTable.id, ticket.id), or(isNull(ticketsTable.assigneeId), eq(ticketsTable.assigneeId, me.id))))
      .returning({ id: ticketsTable.id });
    return claimed ? applyChanges(tx, ticket, me, { assigneeId: me.id, status: ticket.status === "open" ? "in_progress" : undefined }, nowIso()) : null;
  });
  if (!auditEntries) return c.json({ error: "Already picked up by someone else" }, 409);
  if (auditEntries.length) await recordChanges(c, db, ticket.code, auditEntries);
  return c.json({ ok: true });
});

tickets.patch("/tickets/:code", async (c) => {
  const db = c.get("db");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) fields[key] = value === null ? "null" : String(value);
  const auditEntries = await db.transaction((tx) => applyChanges(tx, ticket, c.get("user"), parseChanges(fields), nowIso()));
  if (auditEntries.length) await recordChanges(c, db, ticket.code, auditEntries);
  return c.json({ ok: true });
});

// Not a timeline event and no updated_at bump, so the List and the reporter see nothing.
// ponytail: under a filter only the visible cards are renumbered, so hidden ones can tie;
// the priority tie-break keeps that tidy. Switch to fractional ranks if it ever confuses people.
tickets.post("/tickets/reorder", async (c) => {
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
tickets.delete("/tickets/:code", need("delete_tickets"), async (c) => {
  const db = c.get("db");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  const files = await db
    .select({ key: schema.ticketAttachments.r2Key })
    .from(schema.ticketAttachments)
    .where(eq(schema.ticketAttachments.ticketId, ticket.id));
  await db.delete(ticketsTable).where(eq(ticketsTable.id, ticket.id));
  await audit(c, { entity: "ticket", entityId: ticket.code, action: "delete", before: auditedTicket(ticket), note: files.length ? `${files.length} file(s) removed` : null });
  if (files.length) await c.env.FILES.delete(files.map((f) => f.key));
  return c.json({ ok: true });
});

// Multipart; an optional status moves the ticket in the same action (reply + Waiting Reporter).
tickets.post("/tickets/:code/comments", async (c) => {
  const db = c.get("db");
  const me = c.get("user");
  const ticket = await findTicket(db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);

  const { fields, files } = await readInput(c, ["assignee_id", "module"]);
  validateFiles(files);
  const body = str(fields.body, 10000);
  if (!body && files.length === 0) throw new InputError("body or files required");
  const visibility = oneOf(fields.visibility, ["public", "internal"] as const, "public");

  const changes = parseChanges({ status: fields.status, priority: fields.priority, type: fields.type, assignee_id: fields.assignee_id, module: fields.module });

  const at = nowIso();
  const storedFiles = await storeFiles(c.env, ticket.code, files);
  // The comment and the changes sent with it are saved together or not at all, so a failure never leaves a reply to be sent twice.
  const { commentId, changeEntries } = await db.transaction(async (tx) => {
    const commentEvent = await addEvent(tx, ticket.id, { kind: "comment", visibility, authorKind: "developer", authorName: me.name, userId: me.id, body, at });
    await addAttachments(tx, ticket.id, commentEvent.id, storedFiles);
    await tx
      .update(ticketsTable)
      .set(visibility === "public" ? { lastPublicActivityAt: at, lastPublicActor: "developer", updatedAt: at } : { updatedAt: at })
      .where(eq(ticketsTable.id, ticket.id));
    const fresh = Object.keys(changes).length ? await findTicket(tx, ticket.code) : null;
    return { commentId: commentEvent.id, changeEntries: fresh ? await applyChanges(tx, fresh, me, changes, at) : [] };
  });
  await recordChanges(c, db, ticket.code, [
    { entity: "ticket", entityId: ticket.code, action: "comment_add", after: { commentId, visibility, body, files: files.map((file) => file.name) } },
    ...changeEntries,
  ]);
  return c.json({ ok: true, event_id: commentId }, 201);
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
tickets.patch("/tickets/:code/comments/:id", async (c) => {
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
  await audit(c, { entity: "ticket", entityId: c.req.param("code"), action: "comment_edit", before: { commentId: comment.id, body: comment.body }, after: { commentId: comment.id, body } });
  await db.update(ticketsTable).set({ updatedAt: at }).where(eq(ticketsTable.id, comment.ticketId));
  return c.json({ ok: true });
});

// The author, or anyone who may delete tickets. Its files go too.
tickets.delete("/tickets/:code/comments/:id", async (c) => {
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
  await audit(c, {
    entity: "ticket",
    entityId: c.req.param("code"),
    action: "comment_delete",
    before: { commentId: comment.id, visibility: comment.visibility, author: comment.authorName, body: comment.body, writtenAt: comment.createdAt },
  });
  await db.update(ticketsTable).set({ updatedAt: nowIso() }).where(eq(ticketsTable.id, comment.ticketId));
  if (files.length) await c.env.FILES.delete(files.map((f) => f.key));
  return c.json({ ok: true });
});


export default tickets;
