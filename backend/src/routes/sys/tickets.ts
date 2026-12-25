import { and, asc, count, desc, eq, gte, inArray, isNull, or, gt, sql } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import { TICKET_STATUSES, type Ticket } from "../../db/schema";
import { broadcastTicketChanges } from "../../live";
import {
  InputError,
  addAttachments,
  addEvent,
  announceNewTicket,
  createTicket,
  editRefusal,
  nowIso,
  readInput,
  storeFiles,
  str,
  streamAttachment,
  TooLargeError,
  validateFiles,
} from "../../services/tickets";
import type { SysApp } from "../../types";
import { audit, auditMany } from "../../services/audit";
import { createTicketOnce, findTicketByIdempotencyKey, metaRefusal, readSince, readTicketExtras, repeatReply } from "../../services/ticket-meta";

// X-Reporter-Id "system" is the system itself: with source_kind it lists every reporter's tickets of that kind in the calling system.
const SYSTEM_REPORTER_ID = "system";

// Every call is scoped to the calling system + X-Reporter-Id; a reporter sees only their own tickets and public events.
const sys = new Hono<SysApp>();
sys.use("/tickets/:code/*", broadcastTicketChanges);

sys.onError(async (err, c) => {
  // A failed ticket send shows on the Integrations page until the next good one.
  const systemCode = c.get("systemCode");
  if (systemCode && c.req.method === "POST" && c.req.path.endsWith("/tickets")) {
    await getDb(c.env)
      .update(schema.systems)
      .set({ lastSendError: err.message.slice(0, 300), lastSendErrorAt: nowIso() })
      .where(eq(schema.systems.code, systemCode))
      .catch((error) => console.error("could not record send error", error));
  }
  if (err instanceof InputError) return c.json({ error: err.message }, 400);
  if (err instanceof TooLargeError) return c.json({ error: err.message }, 413);
  const refusal = metaRefusal(err);
  if (refusal) return c.json({ error: refusal }, 400);
  throw err;
});

const ticketsTable = schema.tickets;

const unreadExpr = sql<number>`CASE WHEN ${ticketsTable.lastPublicActor} = 'developer'
  AND (${ticketsTable.reporterSeenAt} IS NULL OR ${ticketsTable.lastPublicActivityAt} > ${ticketsTable.reporterSeenAt}) THEN 1 ELSE 0 END`;

function publicTicket(row: Ticket, assigneeName: string | null) {
  return {
    code: row.code,
    type: row.type,
    priority: row.priority,
    status: row.status,
    title: row.title,
    description: row.description,
    occurred_at: row.occurredAt,
    page_url: row.pageUrl,
    assignee_name: assigneeName,
    picked_up_at: row.pickedUpAt,
    resolved_at: row.resolvedAt,
    closed_at: row.closedAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

async function ownTicket(c: { get: (key: "systemCode" | "reporterId") => string }, db: ReturnType<typeof getDb>, code: string) {
  const [row] = await db
    .select()
    .from(ticketsTable)
    .where(and(eq(ticketsTable.code, code), eq(ticketsTable.systemCode, c.get("systemCode")), eq(ticketsTable.reporterExternalId, c.get("reporterId"))))
    .limit(1);
  return row ?? null;
}

sys.post("/tickets", async (c) => {
  const db = getDb(c.env);
  const { fields, files } = await readInput(c);
  const systemCode = c.get("systemCode");
  const extras = readTicketExtras(fields);
  const { ticket, isRepeat } = await createTicketOnce(extras.idempotencyKey, {
    findExisting: () => findTicketByIdempotencyKey(db, systemCode, extras.idempotencyKey ?? ""),
    create: () =>
      createTicket(c.env, db, {
        systemCode,
        reporterExternalId: c.get("reporterId"),
        createdBy: { authorKind: "reporter", authorName: str(fields.reporter_name, 120) ?? "", userId: null },
        fields,
        files,
        extras,
      }),
  });
  if (isRepeat) {
    const repeated = repeatReply(ticket, c.get("reporterId"));
    return c.json(repeated.body, repeated.status);
  }
  await audit(
    c,
    { entity: "ticket", entityId: ticket.code, action: "create", after: { code: ticket.code, systemCode, type: ticket.type, priority: ticket.priority, status: ticket.status, title: ticket.title, description: ticket.description, module: ticket.module, reporterName: ticket.reporterName, reporterDepartment: ticket.reporterDepartment, pageUrl: ticket.pageUrl, sourceKind: ticket.sourceKind }, note: files.length ? `${files.length} file(s)` : null },
    db,
    ticket.reporterName,
  );
  await db
    .update(schema.systems)
    .set({ lastSendError: null, lastSendErrorAt: null })
    .where(eq(schema.systems.code, systemCode));
  c.executionCtx.waitUntil(announceNewTicket(c.env, ticket, null));

  return c.json({ code: ticket.code, status: ticket.status, created_at: ticket.createdAt }, 201);
});

sys.get("/tickets", async (c) => {
  const db = getDb(c.env);
  const status = c.req.query("status");
  const statuses = status ? status.split(",").filter((s) => (TICKET_STATUSES as readonly string[]).includes(s)) : [];
  const sourceKind = str(c.req.query("source_kind"), 40);
  const since = readSince(c.req.query("since"));
  const isSystemWide = c.get("reporterId") === SYSTEM_REPORTER_ID && sourceKind !== null;

  const where = and(
    eq(ticketsTable.systemCode, c.get("systemCode")),
    isSystemWide ? undefined : eq(ticketsTable.reporterExternalId, c.get("reporterId")),
    statuses.length ? inArray(ticketsTable.status, statuses as Ticket["status"][]) : undefined,
    sourceKind ? eq(ticketsTable.sourceKind, sourceKind) : undefined,
    since ? gte(ticketsTable.createdAt, since) : undefined,
  );
  // Optional paging. Without page / page_size it still returns the newest 200, as systems already expect.
  const page = Math.max(1, Number(c.req.query("page")) || 1);
  const pageSize = Math.min(200, Math.max(1, Number(c.req.query("page_size")) || 200));

  const [rows, [total]] = await Promise.all([
    db
      .select({
        code: ticketsTable.code,
        type: ticketsTable.type,
        priority: ticketsTable.priority,
        status: ticketsTable.status,
        title: ticketsTable.title,
        created_at: ticketsTable.createdAt,
        updated_at: ticketsTable.updatedAt,
        assignee_name: schema.users.name,
        unread: unreadExpr,
        source_kind: ticketsTable.sourceKind,
        // The system's own structured report, for its loop runner; a person's list never carries it.
        meta: isSystemWide ? ticketsTable.meta : sql<null>`NULL`,
      })
      .from(ticketsTable)
      .leftJoin(schema.users, eq(schema.users.id, ticketsTable.assigneeId))
      .where(where)
      .orderBy(desc(ticketsTable.updatedAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ ticketCount: count() }).from(ticketsTable).where(where),
  ]);

  return c.json({
    tickets: rows.map((r) => {
      const { meta, ...listedTicket } = r;
      return isSystemWide ? { ...listedTicket, meta, unread: r.unread === 1 } : { ...listedTicket, unread: r.unread === 1 };
    }),
    total: total?.ticketCount ?? 0,
    page,
    page_size: pageSize,
  });
});

sys.get("/tickets/unread-count", async (c) => {
  const db = getDb(c.env);
  const [row] = await db
    .select({ ticketCount: count() })
    .from(ticketsTable)
    .where(
      and(
        eq(ticketsTable.systemCode, c.get("systemCode")),
        eq(ticketsTable.reporterExternalId, c.get("reporterId")),
        eq(ticketsTable.lastPublicActor, "developer"),
        or(isNull(ticketsTable.reporterSeenAt), gt(ticketsTable.lastPublicActivityAt, ticketsTable.reporterSeenAt)),
      ),
    );
  return c.json({ unread: row?.ticketCount ?? 0 });
});

sys.get("/tickets/:code", async (c) => {
  const db = getDb(c.env);
  const ticket = await ownTicket(c, db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);

  const [assignee] = ticket.assigneeId
    ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, ticket.assigneeId))
    : [];

  const events = await db
    .select()
    .from(schema.ticketEvents)
    .where(and(eq(schema.ticketEvents.ticketId, ticket.id), eq(schema.ticketEvents.visibility, "public")))
    .orderBy(asc(schema.ticketEvents.id));

  const eventIds = events.map((e) => e.id);
  const attachmentRows = eventIds.length
    ? await db
        .select({
          id: schema.ticketAttachments.id,
          event_id: schema.ticketAttachments.eventId,
          filename: schema.ticketAttachments.filename,
          mime: schema.ticketAttachments.mime,
          size: schema.ticketAttachments.size,
        })
        .from(schema.ticketAttachments)
        .where(inArray(schema.ticketAttachments.eventId, eventIds))
    : [];

  await db.update(ticketsTable).set({ reporterSeenAt: nowIso() }).where(eq(ticketsTable.id, ticket.id));

  return c.json({
    ticket: publicTicket(ticket, assignee?.name ?? null),
    events: events.map((event) => ({
      id: event.id,
      kind: event.kind,
      author_kind: event.authorKind,
      author_name: event.authorName,
      body: event.body,
      from_value: event.fromValue,
      to_value: event.toValue,
      created_at: event.createdAt,
      edited_at: event.editedAt,
      attachments: attachmentRows.filter((attachment) => attachment.event_id === event.id),
    })),
  });
});

// The reporter fixes the title or details of a request IT has not picked up yet. Once IT has it, what IT is working
// from stays as it was, so the answer is 409.
sys.patch("/tickets/:code", async (c) => {
  const db = getDb(c.env);
  const ticket = await ownTicket(c, db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  const refusal = editRefusal(ticket);
  if (refusal) return c.json({ error: refusal }, 409);
  const { fields } = await readInput(c);
  const title = str(fields.title, 200);
  if (!title) throw new InputError("title is required");
  const now = nowIso();
  // The status check above ran on an earlier read: IT may have taken the ticket since, so the write repeats it.
  const saved = await db
    .update(ticketsTable)
    .set({ title, description: str(fields.description, 10000) ?? "", updatedAt: now })
    .where(and(eq(ticketsTable.id, ticket.id), eq(ticketsTable.status, "open"), isNull(ticketsTable.assigneeId)))
    .returning({ id: ticketsTable.id });
  if (saved.length === 0) return c.json({ error: "IT has this request now. Reply on it instead." }, 409);
  await addEvent(db, ticket.id, {
    kind: "edit",
    visibility: "public",
    authorKind: "reporter",
    authorName: ticket.reporterName,
    at: now,
  });
  return c.json({ ok: true, code: ticket.code, updated_at: now });
});

sys.post("/tickets/:code/replies", async (c) => {
  const db = getDb(c.env);
  const ticket = await ownTicket(c, db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  if (ticket.status === "closed" || ticket.status === "rejected") {
    return c.json({ error: "Ticket is closed. Please open a new one." }, 409);
  }

  const { fields, files } = await readInput(c);
  validateFiles(files);
  const body = str(fields.body, 10000);
  if (!body && files.length === 0) throw new InputError("body or files required");

  const now = nowIso();
  const storedFiles = await storeFiles(c.env, ticket.code, files);
  // A reply on Waiting Reporter means the ball is back with dev. Done stays Done; dev decides what happens next.
  const status = ticket.status === "waiting_reporter" ? "in_progress" : ticket.status;
  const commentId = await db.transaction(async (tx) => {
    const replyEvent = await addEvent(tx, ticket.id, {
      kind: "comment",
      visibility: "public",
      authorKind: "reporter",
      authorName: ticket.reporterName,
      body,
      at: now,
    });
    await addAttachments(tx, ticket.id, replyEvent.id, storedFiles);

    if (status !== ticket.status) {
      await addEvent(tx, ticket.id, {
        kind: "status",
        visibility: "public",
        authorKind: "system",
        authorName: "System",
        fromValue: ticket.status,
        toValue: status,
        at: now,
      });
    }

    await tx
      .update(ticketsTable)
      .set({
        status,
        resolvedAt: status === "in_progress" ? null : ticket.resolvedAt,
        lastPublicActivityAt: now,
        lastPublicActor: "reporter",
        reporterSeenAt: now,
        updatedAt: now,
      })
      .where(eq(ticketsTable.id, ticket.id));
    return replyEvent.id;
  });
  await auditMany(
    c,
    [
      { entity: "ticket", entityId: ticket.code, action: "comment_add", after: { commentId, visibility: "public", body, files: files.map((file) => file.name) } },
      { entity: "ticket", entityId: ticket.code, action: "status", before: { status: ticket.status }, after: { status }, note: "Reporter replied" },
    ],
    db,
    ticket.reporterName,
  );

  return c.json({ ok: true, status }, 201);
});

sys.post("/tickets/:code/confirm", async (c) => {
  const db = getDb(c.env);
  const ticket = await ownTicket(c, db, c.req.param("code"));
  if (!ticket) return c.json({ error: "Not found" }, 404);
  if (ticket.status !== "resolved") return c.json({ error: "Only a resolved ticket can be confirmed" }, 409);

  const now = nowIso();
  await addEvent(db, ticket.id, {
    kind: "status",
    visibility: "public",
    authorKind: "reporter",
    authorName: ticket.reporterName,
    fromValue: "resolved",
    toValue: "closed",
    at: now,
  });
  await db
    .update(ticketsTable)
    .set({
      status: "closed",
      closedAt: now,
      lastPublicActivityAt: now,
      lastPublicActor: "reporter",
      reporterSeenAt: now,
      updatedAt: now,
    })
    .where(eq(ticketsTable.id, ticket.id));
  await audit(c, { entity: "ticket", entityId: ticket.code, action: "confirm", before: { status: "resolved" }, after: { status: "closed" }, note: "Reporter confirmed the fix" }, db, ticket.reporterName);
  return c.json({ ok: true, status: "closed" });
});

sys.get("/attachments/:id", async (c) => {
  const db = getDb(c.env);
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "Not found" }, 404);
  const [attachment] = await db
    .select({ r2Key: schema.ticketAttachments.r2Key, mime: schema.ticketAttachments.mime, filename: schema.ticketAttachments.filename })
    .from(schema.ticketAttachments)
    .innerJoin(ticketsTable, eq(ticketsTable.id, schema.ticketAttachments.ticketId))
    .innerJoin(schema.ticketEvents, eq(schema.ticketEvents.id, schema.ticketAttachments.eventId))
    .where(
      and(
        eq(schema.ticketAttachments.id, id),
        eq(ticketsTable.systemCode, c.get("systemCode")),
        eq(ticketsTable.reporterExternalId, c.get("reporterId")),
        eq(schema.ticketEvents.visibility, "public"),
      ),
    )
    .limit(1);
  if (!attachment) return c.json({ error: "Not found" }, 404);
  return streamAttachment(c.env, attachment, c.req.raw.headers);
});

export default sys;
