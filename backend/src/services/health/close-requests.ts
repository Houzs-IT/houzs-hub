// "Mark as dealt with": a person presses in the hub, and the system hears it in the answer to its next details message.
import { and, desc, eq, gte, inArray, lt } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import type { HealthDetails } from "../../db/schema";
import { nowIso } from "../tickets";

const requestsTable = schema.healthCloseRequests;
export type CloseRequest = typeof requestsTable.$inferSelect;

// The transfers IT may close, by system. Customer payments belong to Finance and clock records to HR: never here.
const IT_TRANSFERS: Record<string, readonly string[]> = {
  HC: ["email_outbox", "venture_portal_outbox", "sync_command", "scan_jobs", "connect_signals", "mail_inbox"],
};
export const canItClose = (system: string, transfer: string): boolean => IT_TRANSFERS[system]?.includes(transfer) ?? false;

// A press the system never heard must not take effect hours later.
const WAIT_MS = 30 * 60_000;
const SHOWN_MS = 24 * 60 * 60_000;

const isoBefore = (elapsedMs: number) => new Date(Date.now() - elapsedMs).toISOString();

const expireUnheard = (db: DB, system: string) =>
  db.update(requestsTable).set({ state: "expired" }).where(and(eq(requestsTable.systemCode, system), eq(requestsTable.state, "asked"), lt(requestsTable.askedAt, isoBefore(WAIT_MS))));

export async function listWaitingRequests(db: DB, system: string) {
  await expireUnheard(db, system);
  const rows = await db.select().from(requestsTable).where(and(eq(requestsTable.systemCode, system), eq(requestsTable.state, "asked"))).limit(20);
  return rows.map(({ id, transfer, through, askedName }) => ({ id, transfer, through, asked_by: askedName }));
}

// The newest request of each transfer in the last day.
export async function readRecentRequests(db: DB, system: string): Promise<CloseRequest[]> {
  await expireUnheard(db, system);
  const rows = await db.select().from(requestsTable).where(and(eq(requestsTable.systemCode, system), gte(requestsTable.askedAt, isoBefore(SHOWN_MS)))).orderBy(desc(requestsTable.askedAt)).limit(100);
  return rows.filter((row, index) => rows.findIndex((newer) => newer.transfer === row.transfer) === index);
}

export type CloseRefusal = { error: string; status: 400 | 403 | 404 | 409 };

export function checkCloseRequest(system: string, transfer: string, through: string, details: HealthDetails | null): { label: string; open: number } | CloseRefusal {
  const section = details?.sections.transfers;
  const row = section?.rows.find((candidate) => candidate.key === transfer);
  if (!section || !row) return { error: "This transfer is not in the newest details. Refresh the page and try again.", status: 404 };
  if (!canItClose(system, transfer) || row.can_close !== true) return { error: "IT cannot mark this transfer as dealt with. The people who handle it do that in the system itself.", status: 403 };
  if (!section.read_at || !Number.isFinite(Date.parse(through)) || Date.parse(through) > Date.parse(section.read_at)) return { error: "The list has changed. Refresh the page and try again.", status: 400 };
  if (!row.open) return { error: "Nothing is open on this transfer now.", status: 409 };
  return { label: String(row.label), open: Number(row.open) };
}

// Null when somebody else's press on the same transfer is still waiting.
export async function askToClose(db: DB, asked: { systemCode: string; transfer: string; label: string; through: string; askedBy: number; askedName: string }): Promise<CloseRequest | null> {
  await expireUnheard(db, asked.systemCode);
  const [row] = await db.insert(requestsTable).values({ ...asked, askedAt: nowIso() }).onConflictDoNothing().returning();
  return row ?? null;
}

export type CloseResult = { id: number; ok: boolean; closed: number | null; error: string | null };

export function readCloseResults(body: unknown): CloseResult[] | null {
  const sentResults = body && typeof body === "object" ? (body as { results?: unknown }).results : null;
  if (!Array.isArray(sentResults)) return null;
  return sentResults.slice(0, 20).flatMap((sentResult: Record<string, unknown> | null) =>
    sentResult && Number.isInteger(sentResult.id)
      ? [{
          id: Number(sentResult.id),
          ok: sentResult.ok === true,
          closed: Number.isInteger(sentResult.closed) ? Number(sentResult.closed) : null,
          error: typeof sentResult.error === "string" ? sentResult.error.slice(0, 300) : null,
        }]
      : [],
  );
}

// An answer that comes after the wait ran out is still the truth; one already given is not overwritten.
export async function saveCloseResults(db: DB, system: string, results: CloseResult[]): Promise<void> {
  for (const result of results) {
    await db
      .update(requestsTable)
      .set({ state: result.ok ? "done" : "failed", answeredAt: nowIso(), closed: result.closed, error: result.ok ? null : result.error ?? "No reason given" })
      .where(and(eq(requestsTable.id, result.id), eq(requestsTable.systemCode, system), inArray(requestsTable.state, ["asked", "expired"])));
  }
}
