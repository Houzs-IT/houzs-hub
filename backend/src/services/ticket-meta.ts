import { and, eq } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import type { Ticket, TicketMeta } from "../db/schema";
import { InputError, type TicketExtras } from "./tickets";

export const META_MAX_BYTES = 8 * 1024;
const SOURCE_KIND_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

export function readMeta(rawMeta: string | undefined): TicketMeta | null {
  const trimmed = (rawMeta ?? "").trim();
  if (!trimmed) return null;
  // Raw text may carry spacing; refuse only what could never fit once compacted, before parsing it.
  if (trimmed.length > META_MAX_BYTES * 4) throw new InputError(`meta is larger than ${META_MAX_BYTES} bytes`);
  let parsedMeta: unknown;
  try {
    parsedMeta = JSON.parse(trimmed);
  } catch {
    throw new InputError("meta must be a JSON object");
  }
  if (!parsedMeta || typeof parsedMeta !== "object" || Array.isArray(parsedMeta)) throw new InputError("meta must be a JSON object");
  if (measureJsonbBytes(parsedMeta) > META_MAX_BYTES) throw new InputError(`meta is larger than ${META_MAX_BYTES} bytes`);
  return parsedMeta as TicketMeta;
}

const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;
// With the u flag a surrogate pair is one code point, so this matches only a lone half, which Postgres refuses.
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

function checkMetaText(text: string): void {
  if (text.includes("\u0000")) throw new InputError("meta must not contain the \\u0000 character");
  if (LONE_SURROGATE.test(text)) throw new InputError("meta contains broken Unicode text");
}

// The size of the text Postgres prints for this jsonb: a space after every comma and colon, numbers in plain digits.
// Refusing exponent forms keeps the plain-digit form as short as JavaScript's, and unsafe integers would lose digits.
export function measureJsonbBytes(metaValue: unknown, depth = 0): number {
  if (depth > 20) throw new InputError("meta is nested too deeply");
  if (metaValue === null || typeof metaValue === "boolean") return String(metaValue).length;
  if (typeof metaValue === "number") {
    const numberText = String(metaValue);
    if (!Number.isFinite(metaValue) || Math.abs(metaValue) > Number.MAX_SAFE_INTEGER || numberText.includes("e")) {
      throw new InputError("meta numbers must be plain and within the safe range; send very large or very small numbers as text");
    }
    return numberText.length;
  }
  if (typeof metaValue === "string") {
    checkMetaText(metaValue);
    return utf8Bytes(JSON.stringify(metaValue));
  }
  if (Array.isArray(metaValue)) {
    const itemBytes = metaValue.reduce((total: number, element: unknown) => total + measureJsonbBytes(element, depth + 1), 0);
    return 2 + itemBytes + Math.max(0, metaValue.length - 1) * 2;
  }
  if (typeof metaValue === "object") {
    const entries = Object.entries(metaValue as Record<string, unknown>);
    const entryBytes = entries.reduce((total, [key, entryValue]) => {
      checkMetaText(key);
      return total + utf8Bytes(JSON.stringify(key)) + 2 + measureJsonbBytes(entryValue, depth + 1);
    }, 0);
    return 2 + entryBytes + Math.max(0, entries.length - 1) * 2;
  }
  throw new InputError("meta must be plain JSON");
}

// What Postgres refuses in meta that the checks above should already have caught: a plain 400, never a 500.
export function metaRefusal(error: unknown): string | null {
  for (let current: unknown = error, depth = 0; current && typeof current === "object" && depth < 4; depth++) {
    const { code, constraint_name: constraintName } = current as { code?: unknown; constraint_name?: unknown };
    if (code === "23514" && constraintName === "tickets_meta_size_check") return `meta must be a JSON object of at most ${META_MAX_BYTES} bytes`;
    const message = String((current as { message?: unknown }).message ?? "");
    if (code === "22P05" || (code === "22P02" && /json|unicode/i.test(message))) return "meta contains text the database cannot store";
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

// A key is unique per system, but only its first reporter may see the ticket behind it.
export function repeatReply(ticket: Pick<Ticket, "code" | "status" | "createdAt" | "reporterExternalId">, reporterId: string) {
  if (ticket.reporterExternalId !== reporterId) {
    return { status: 409 as const, body: { error: "This idempotency_key was already used for another reporter's ticket. Send a new key." } };
  }
  return { status: 200 as const, body: { code: ticket.code, status: ticket.status, created_at: ticket.createdAt, repeated: true } };
}

export function readTicketExtras(fields: Record<string, string>): TicketExtras {
  const sourceKind = (fields.source_kind ?? "").trim() || null;
  if (sourceKind && !SOURCE_KIND_PATTERN.test(sourceKind)) throw new InputError("source_kind must be lower-case letters, digits or _ (up to 40)");
  const idempotencyKey = (fields.idempotency_key ?? "").trim() || null;
  if (idempotencyKey && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) throw new InputError("idempotency_key must be 8 to 128 letters, digits or . _ : -");
  return { meta: readMeta(fields.meta), sourceKind, idempotencyKey };
}

export function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 4; depth++) {
    if (typeof current === "object" && (current as { code?: unknown }).code === "23505") return true;
    current = typeof current === "object" ? (current as { cause?: unknown }).cause : null;
  }
  return false;
}

// A retry with the same key gets the first ticket back. Two retries at once both reach the insert: the unique index refuses the second, which then reads the first.
export async function createTicketOnce<T>(
  idempotencyKey: string | null,
  steps: { findExisting: () => Promise<T | null>; create: () => Promise<T> },
): Promise<{ ticket: T; isRepeat: boolean }> {
  if (!idempotencyKey) return { ticket: await steps.create(), isRepeat: false };
  const earlierTicket = await steps.findExisting();
  if (earlierTicket) return { ticket: earlierTicket, isRepeat: true };
  try {
    return { ticket: await steps.create(), isRepeat: false };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const racedTicket = await steps.findExisting();
    if (!racedTicket) throw error;
    return { ticket: racedTicket, isRepeat: true };
  }
}

export async function findTicketByIdempotencyKey(db: DB, systemCode: string, idempotencyKey: string): Promise<Ticket | null> {
  const [ticket] = await db
    .select()
    .from(schema.tickets)
    .where(and(eq(schema.tickets.systemCode, systemCode), eq(schema.tickets.idempotencyKey, idempotencyKey)))
    .limit(1);
  return ticket ?? null;
}

export function readSince(rawSince: string | undefined): string | null {
  const trimmed = (rawSince ?? "").trim();
  if (!trimmed) return null;
  const sinceMs = Date.parse(trimmed);
  if (!Number.isFinite(sinceMs)) throw new InputError("since must be a date or ISO time, e.g. 2026-12-01T00:00:00Z");
  return new Date(sinceMs).toISOString();
}
