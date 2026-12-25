import { eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { schema, type DB, type DbOrTransaction } from "../db/client";
import { TICKET_PRIORITIES, TICKET_TYPES, type AuthorKind, type EventKind, type Ticket, type TicketMeta, type Visibility } from "../db/schema";
import { getLiveRoom } from "../live";
import type { Env } from "../types";

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
// Any file type is accepted, so only these open in the browser; the rest download, so an uploaded .html or .svg cannot run script on the hub's origin.
const INLINE_MIME = /^(image\/(png|jpeg|gif|webp|bmp|heic|heif)|video\/mp4|video\/quicktime|application\/pdf)$/;
// Browsers label a .zip as application/zip, application/x-zip-compressed (Windows) or nothing at all.
const isZip = (file: File) => file.name.toLowerCase().endsWith(".zip");
const mimeOf = (file: File) => (isZip(file) ? "application/zip" : file.type || "application/octet-stream");

export const nowIso = () => new Date().toISOString();

// The reporter may edit only while IT has not picked the request up: still open, no assignee. Returns the refusal text, or null to allow.
export function editRefusal(ticket: { status: string; assigneeId: number | null }): string | null {
  return ticket.status !== "open" || ticket.assigneeId ? "IT has this request now. Reply on it instead." : null;
}

export class InputError extends Error {}
export class TooLargeError extends Error {}

const MAX_BODY_BYTES = MAX_FILES * MAX_FILE_BYTES + 1024 * 1024;

export type Input = { fields: Record<string, string>; files: File[] };

// A null means "leave it out", except in clearable fields, where it means "clear it" and arrives as the word null.
export async function readInput(c: Context, clearable: readonly string[] = []): Promise<Input> {
  const contentType = c.req.header("Content-Type") ?? "";
  // formData() buffers the whole body, so refuse oversized ones before reading.
  // Chunked uploads carry no Content-Length; validateFiles still caps those.
  if (Number(c.req.header("Content-Length")) > MAX_BODY_BYTES) throw new TooLargeError("Upload is too large (5 files, 10 MB each)");
  if (contentType.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const fields: Record<string, string> = {};
    const files: File[] = [];
    for (const [fieldName, fieldValue] of form.entries()) {
      if (typeof fieldValue === "string") fields[fieldName] = fieldValue;
      else if (fieldName === "files" && fieldValue.size > 0) files.push(fieldValue);
    }
    return { fields, files };
  }
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  // Objects such as meta stay JSON text, not "[object Object]".
  for (const fieldName of clearable) if (body[fieldName] === null) fields[fieldName] = "null";
  for (const [fieldName, fieldValue] of Object.entries(body)) if (fieldValue != null) fields[fieldName] = typeof fieldValue === "object" ? JSON.stringify(fieldValue) : String(fieldValue);
  return { fields, files: [] };
}

export function validateFiles(files: File[]) {
  if (files.length > MAX_FILES) throw new InputError(`At most ${MAX_FILES} files`);
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES) throw new InputError(`${file.name} is larger than 10 MB`);
  }
}

export function str(value: string | undefined, max: number): string | null {
  const trimmed = (value ?? "").trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

export function oneOf<T extends string>(value: string | undefined, allowed: readonly T[], fallback?: T): T {
  if (value && (allowed as readonly string[]).includes(value)) return value as T;
  if (fallback !== undefined && !value) return fallback;
  throw new InputError(`Must be one of: ${allowed.join(", ")}`);
}

export async function nextTicketCode(db: DB, systemCode: string): Promise<string> {
  const [row] = await db
    .update(schema.ticketSequences)
    .set({ nextN: sql`${schema.ticketSequences.nextN} + 1` })
    .where(eq(schema.ticketSequences.systemCode, systemCode))
    .returning({ next: schema.ticketSequences.nextN });
  if (!row) throw new Error(`No sequence for system ${systemCode}`);
  return `${systemCode}-${String(row.next - 1).padStart(4, "0")}`;
}

export async function addEvent(
  db: DbOrTransaction,
  ticketId: number,
  event: {
    kind: EventKind;
    visibility: Visibility;
    authorKind: AuthorKind;
    authorName: string;
    userId?: number | null;
    body?: string | null;
    fromValue?: string | null;
    toValue?: string | null;
    at?: string;
  },
) {
  const [row] = await db
    .insert(schema.ticketEvents)
    .values({
      ticketId,
      kind: event.kind,
      visibility: event.visibility,
      authorKind: event.authorKind,
      authorName: event.authorName,
      userId: event.userId ?? null,
      body: event.body ?? null,
      fromValue: event.fromValue ?? null,
      toValue: event.toValue ?? null,
      createdAt: event.at ?? nowIso(),
    })
    .returning();
  return row;
}

type StoredFile = Pick<typeof schema.ticketAttachments.$inferInsert, "r2Key" | "filename" | "mime" | "size" | "createdAt">;

// The files go to storage before the transaction that records them, so a slow upload never holds the ticket locked.
export async function storeFiles(env: Env, ticketCode: string, files: File[]): Promise<StoredFile[]> {
  const at = nowIso();
  return Promise.all(
    files.map(async (file) => {
      const safeName = file.name.replace(/[^\w.\-]+/g, "_").slice(-80) || "file";
      const key = `tickets/${ticketCode}/${crypto.randomUUID()}-${safeName}`;
      await env.FILES.put(key, file.stream(), { httpMetadata: { contentType: mimeOf(file) } });
      return { r2Key: key, filename: file.name.slice(0, 200), mime: mimeOf(file), size: file.size, createdAt: at };
    }),
  );
}

export async function addAttachments(db: DbOrTransaction, ticketId: number, eventId: number, storedFiles: StoredFile[]) {
  if (storedFiles.length) await db.insert(schema.ticketAttachments).values(storedFiles.map((storedFile) => ({ ticketId, eventId, ...storedFile })));
}

function byteSpan(range: R2Range, size: number): { start: number; end: number } {
  if ("suffix" in range) return { start: Math.max(0, size - range.suffix), end: size - 1 };
  const start = range.offset ?? 0;
  const end = range.length === undefined ? size - 1 : Math.min(size - 1, start + range.length - 1);
  return { start, end };
}

// The video player seeks with Range requests; without a 206 reply browsers cannot jump ahead.
export async function streamAttachment(env: Env, attachment: { r2Key: string; mime: string; filename: string }, requestHeaders: Headers) {
  const isRangeRequest = requestHeaders.has("Range");
  const storedFile = await env.FILES.get(attachment.r2Key, isRangeRequest ? { range: requestHeaders } : undefined);
  if (!storedFile) return new Response("Not found", { status: 404 });
  const headers = new Headers({
    "Content-Type": attachment.mime,
    "Content-Disposition": `${INLINE_MIME.test(attachment.mime) ? "inline" : "attachment"}; filename="${attachment.filename.replace(/"/g, "")}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=3600",
    "Accept-Ranges": "bytes",
  });
  if (!isRangeRequest || !storedFile.range) {
    headers.set("Content-Length", String(storedFile.size));
    return new Response(storedFile.body, { headers });
  }
  const { start, end } = byteSpan(storedFile.range, storedFile.size);
  headers.set("Content-Range", `bytes ${start}-${end}/${storedFile.size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(storedFile.body, { status: 206, headers });
}

export interface TicketCreator {
  authorKind: AuthorKind;
  authorName: string;
  userId: number | null;
}

export type TicketExtras = { meta: TicketMeta | null; sourceKind: string | null; idempotencyKey: string | null };

export interface NewTicketInput {
  systemCode: string;
  reporterExternalId: string;
  createdBy: TicketCreator;
  fields: Record<string, string>;
  files: File[];
  extras?: TicketExtras;
}

export async function createTicket(env: Env, db: DB, input: NewTicketInput): Promise<Ticket> {
  const { systemCode, reporterExternalId, createdBy, fields, files, extras } = input;
  validateFiles(files);
  const title = str(fields.title, 200);
  const reporterName = str(fields.reporter_name, 120);
  if (!title) throw new InputError("title is required");
  if (!reporterName) throw new InputError("reporter_name is required");
  // Checked before any file is stored, so a refused ticket leaves none behind.
  const type = oneOf(fields.type, TICKET_TYPES, "bug");
  // Urgent was dropped; a system still on an older build may send it.
  const priority = oneOf(fields.priority === "urgent" ? "high" : fields.priority, TICKET_PRIORITIES, "medium");

  const now = nowIso();
  const code = await nextTicketCode(db, systemCode);
  const storedFiles = await storeFiles(env, code, files);
  return db.transaction(async (tx) => {
    const [ticket] = await tx
      .insert(schema.tickets)
      .values({
        code,
        systemCode,
        type,
        priority,
        status: "open",
        title,
        description: str(fields.description, 10000) ?? "",
        // Reporters rarely say when it happened; submission time is the best guess.
        occurredAt: str(fields.occurred_at, 40) ?? now,
        reporterExternalId,
        reporterName,
        reporterEmail: str(fields.reporter_email, 200),
        reporterPhone: str(fields.reporter_phone, 40),
        reporterDepartment: str(fields.reporter_department, 120),
        pageUrl: str(fields.page_url, 1000),
        module: str(fields.module, 60),
        userAgent: str(fields.user_agent, 500),
        appVersion: str(fields.app_version, 60),
        meta: extras?.meta ?? null,
        sourceKind: extras?.sourceKind ?? null,
        idempotencyKey: extras?.idempotencyKey ?? null,
        lastPublicActivityAt: now,
        lastPublicActor: createdBy.authorKind,
        reporterSeenAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const createdEvent = await addEvent(tx, ticket.id, { kind: "created", visibility: "public", ...createdBy, at: now });
    await addAttachments(tx, ticket.id, createdEvent.id, storedFiles);
    return ticket;
  });
}

export async function announceNewTicket(env: Env, ticket: Ticket, creatorId: number | null): Promise<void> {
  const ticketRow = {
    code: ticket.code,
    legacy_code: ticket.legacyCode,
    system_code: ticket.systemCode,
    type: ticket.type,
    priority: ticket.priority,
    status: ticket.status,
    title: ticket.title,
    reporter_name: ticket.reporterName,
    reporter_department: ticket.reporterDepartment,
    assignee_id: null,
    assignee_name: null,
    last_public_actor: ticket.lastPublicActor,
    created_at: ticket.createdAt,
    updated_at: ticket.updatedAt,
  };
  await getLiveRoom(env.LIVE).broadcast(JSON.stringify({ type: "ticket.created", ticket: ticketRow, creator_id: creatorId }));
}

export const ACTIVE_STATUSES =["open", "in_progress", "on_hold", "testing", "waiting_reporter"] as const;
