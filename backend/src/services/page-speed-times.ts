import { and, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import { DAY_PARTS, SLOT_MINUTES } from "./day-parts";
import { mytNow, plusDays } from "./mcp/proactive";
import type { PageSpeedDevice, PageSpeedFilter, PageSpeedRow } from "./page-speed";

// What the pages were waiting for, sent beside the page timings since the day each system's own release added it.
export type RequestRow = { page: string; device: PageSpeedDevice; path: string; slow: number; failed: number; worstMs: number };
export type RequestCounts = { asked: number; over1500: number; over2000: number; failed: number; rows: RequestRow[] };

const MAX_REQUEST_ROWS = 50;
const MAX_ASKED = 20_000;
const MAX_MS = 60_000;
const PAGES_PER_PART = 3;
const REQUESTS_PER_PAGE = 5;

const slots = schema.pageSpeedSlots;
const requests = schema.pageSpeedRequests;
const totals = schema.pageSpeedTotals;

const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isPattern = (value: unknown, start: RegExp): value is string => typeof value === "string" && value.length <= 120 && start.test(value) && !/[\x00-\x1f]/.test(value);

function readRequestRow(raw: unknown): RequestRow | null {
  const sent = asRecord(raw);
  if (!sent) return null;
  const { page, device, path, slow_n: slow, failed_n: failed, worst_ms: worstMs } = sent;
  if (!isPattern(page, /^(\/|phone:)/) || !isPattern(path, /^\//) || (device !== "phone" && device !== "desktop")) return null;
  if (!isCount(slow) || !isCount(failed) || !isCount(worstMs) || slow + failed === 0) return null;
  return { page, device, path, slow: Math.min(slow, MAX_ASKED), failed: Math.min(failed, MAX_ASKED), worstMs: Math.min(worstMs, MAX_MS) };
}

// Null when a system does not send them yet, or sent nonsense: its page timings are still kept.
export function readRequestCounts(body: unknown): RequestCounts | null {
  const sent = asRecord(asRecord(body)?.requests);
  if (!sent) return null;
  const { n: asked, over_1500: over1500, over_2000: over2000, failed_n: failed, slow } = sent;
  if (!isCount(asked) || !isCount(over1500) || !isCount(over2000) || !isCount(failed) || asked === 0) return null;
  const merged = new Map<string, RequestRow>();
  for (const sentRow of Array.isArray(slow) ? slow.slice(0, MAX_REQUEST_ROWS) : []) {
    const row = readRequestRow(sentRow);
    if (!row) continue;
    const key = `${row.page} ${row.device} ${row.path}`;
    const earlier = merged.get(key);
    merged.set(key, earlier ? { ...row, slow: earlier.slow + row.slow, failed: earlier.failed + row.failed, worstMs: Math.max(earlier.worstMs, row.worstMs) } : row);
  }
  const capped = Math.min(asked, MAX_ASKED);
  return {
    asked: capped,
    over1500: Math.min(over1500, capped),
    over2000: Math.min(over2000, capped),
    failed: Math.min(failed, capped),
    // Two browsers adding to the same rows in another order would each wait for the other.
    rows: [...merged].sort(([first], [second]) => (first < second ? -1 : 1)).map(([, row]) => row),
  };
}

export async function savePageSpeedTimes(db: DB, systemCode: string, personKey: string, rows: PageSpeedRow[], counts: RequestCounts | null, nowMs: number = Date.now()): Promise<void> {
  const { day, minutes } = mytNow(nowMs);
  const moment = { day, slot: Math.floor(minutes / SLOT_MINUTES), systemCode };
  if (rows.length) {
    await db
      .insert(slots)
      .values(rows.map(({ totalMs: _totalMs, split: _split, ...row }) => ({ ...moment, ...row, personKey })))
      .onConflictDoUpdate({
        target: [slots.day, slots.slot, slots.systemCode, slots.page, slots.device, slots.personKey],
        set: {
          opened: sql`page_speed_slots.opened + excluded.opened`,
          worstMs: sql`greatest(page_speed_slots.worst_ms, excluded.worst_ms)`,
          slow: sql`page_speed_slots.slow + excluded.slow`,
          stuck: sql`page_speed_slots.stuck + excluded.stuck`,
        },
      });
  }
  if (!counts) return;
  if (counts.rows.length) {
    await db
      .insert(requests)
      .values(counts.rows.map((row) => ({ ...moment, ...row })))
      .onConflictDoUpdate({
        target: [requests.day, requests.slot, requests.systemCode, requests.page, requests.device, requests.path],
        set: {
          slow: sql`page_speed_requests.slow + excluded.slow`,
          failed: sql`page_speed_requests.failed + excluded.failed`,
          worstMs: sql`greatest(page_speed_requests.worst_ms, excluded.worst_ms)`,
        },
      });
  }
  const { rows: _rows, ...sums } = counts;
  await db
    .insert(totals)
    .values({ ...moment, ...sums })
    .onConflictDoUpdate({
      target: [totals.day, totals.slot, totals.systemCode],
      set: {
        asked: sql`page_speed_totals.asked + excluded.asked`,
        over1500: sql`page_speed_totals.over_1500 + excluded.over_1500`,
        over2000: sql`page_speed_totals.over_2000 + excluded.over_2000`,
        failed: sql`page_speed_totals.failed + excluded.failed`,
      },
    });
}

const firstDayOf = (days: number, nowMs: number) => plusDays(mytNow(nowMs).day, 1 - days);

const partKey: SQL<string> = sql`case ${sql.join(
  DAY_PARTS.slice(0, -1).map((part) => sql`when ${slots.slot} >= ${sql.raw(String(part.fromSlot))} and ${slots.slot} < ${sql.raw(String(part.toSlot))} then ${sql.raw(`'${part.key}'`)}`),
  sql` `,
)} else ${sql.raw(`'${DAY_PARTS[DAY_PARTS.length - 1].key}'`)} end`;

const slotSums = {
  opened: sql<number>`sum(${slots.opened})::int`,
  slow: sql<number>`sum(${slots.slow})::int`,
  stuck: sql<number>`sum(${slots.stuck})::int`,
  worstMs: sql<number>`max(${slots.worstMs})::int`,
};

const matching = ({ days, system, device }: PageSpeedFilter, nowMs: number, page?: string) =>
  and(gte(slots.day, firstDayOf(days, nowMs)), system ? eq(slots.systemCode, system) : undefined, device ? eq(slots.device, device) : undefined, page ? eq(slots.page, page) : undefined);

export type SlowPart = { key: string; label: string; hours: string; opened: number; slow: number; stuck: number; pages: { system: string; page: string; device: PageSpeedDevice; opened: number; slow: number; worstMs: number }[] };

// One line for each part of the day that had openings, with the pages people waited on most.
export async function readSlowParts(db: DB, filter: PageSpeedFilter, nowMs: number = Date.now()): Promise<SlowPart[]> {
  const ranked = db
    .select({
      part: sql<string>`${partKey}`.as("part"),
      system: slots.systemCode,
      page: slots.page,
      device: slots.device,
      opened: slotSums.opened.as("opened"),
      slow: slotSums.slow.as("slow"),
      worstMs: slotSums.worstMs.as("worst"),
      place: sql<number>`(row_number() over (partition by ${partKey} order by sum(${slots.slow}) desc, max(${slots.worstMs}) desc))::int`.as("place"),
    })
    .from(slots)
    .where(matching(filter, nowMs))
    .groupBy(partKey, slots.systemCode, slots.page, slots.device)
    .as("ranked");
  const [sums, pages] = await Promise.all([
    db.select({ part: partKey, ...slotSums }).from(slots).where(matching(filter, nowMs)).groupBy(partKey),
    db.select().from(ranked).where(and(sql`${ranked.place} <= ${PAGES_PER_PART}`, sql`${ranked.slow} > 0`)).orderBy(ranked.place),
  ]);
  return DAY_PARTS.flatMap(({ key, label, hours }) => {
    const sum = sums.find((row) => row.part === key);
    if (!sum) return [];
    return [{ key, label, hours, opened: sum.opened, slow: sum.slow, stuck: sum.stuck, pages: pages.filter((row) => row.part === key).map(({ part: _part, place: _place, ...page }) => page) }];
  });
}

// One page on one device: when in the day it was slow, and the requests it waited for.
export async function readPageWaits(db: DB, filter: PageSpeedFilter, page: string, nowMs: number = Date.now()) {
  const [sums, waitedFor] = await Promise.all([
    db.select({ part: partKey, ...slotSums }).from(slots).where(matching(filter, nowMs, page)).groupBy(partKey),
    db
      .select({ path: requests.path, slow: sql<number>`sum(${requests.slow})::int`, failed: sql<number>`sum(${requests.failed})::int`, worstMs: sql<number>`max(${requests.worstMs})::int` })
      .from(requests)
      .where(and(gte(requests.day, firstDayOf(filter.days, nowMs)), eq(requests.systemCode, filter.system), eq(requests.page, page), filter.device ? eq(requests.device, filter.device) : undefined))
      .groupBy(requests.path)
      .orderBy(desc(sql`sum(${requests.slow} + ${requests.failed})`), desc(sql`max(${requests.worstMs})`), requests.path)
      .limit(REQUESTS_PER_PAGE),
  ]);
  const parts = DAY_PARTS.flatMap(({ key, label, hours }) => {
    const sum = sums.find((row) => row.part === key);
    return sum ? [{ key, label, hours, opened: sum.opened, slow: sum.slow, worstMs: sum.worstMs }] : [];
  });
  return { parts, requests: waitedFor };
}

export async function deleteOldPageSpeedTimes(db: DB, keepDays: number, nowMs: number = Date.now()): Promise<void> {
  const firstDay = firstDayOf(keepDays, nowMs);
  for (const table of [slots, requests, totals]) await db.delete(table).where(lt(table.day, firstDay));
}
