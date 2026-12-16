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
  if (new TextEncoder().encode(JSON.stringify(parsedMeta)).length > META_MAX_BYTES) throw new InputError(`meta is larger than ${META_MAX_BYTES} bytes`);
  return parsedMeta as TicketMeta;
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
