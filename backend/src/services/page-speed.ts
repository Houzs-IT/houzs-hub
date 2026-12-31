import { and, eq, gte, lt, sql } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import { mytNow, plusDays } from "./mcp/proactive";
import { addSentSplit, addSplits, foldSplit, readSplit, splitAverages, type PageSpeedSplit } from "./page-speed-split";
import { deleteOldPageSpeedTimes } from "./page-speed-times";

export type PageSpeedDevice = "phone" | "desktop";
export type PageSpeedRow = { page: string; device: PageSpeedDevice; opened: number; totalMs: number; worstMs: number; slow: number; stuck: number; split: PageSpeedSplit };
export type PageSpeedPerson = { key: string; name: string };
export type PageSpeedFilter = { days: number; system: string; device: PageSpeedDevice | null };

export const MAX_REPORT_BYTES = 64 * 1024;
const MAX_ROWS = 100;
const MAX_OPENED = 1_000;
const MAX_MS = 60_000;
const SLOW_MS = 3_000;
const KEEP_DAYS = 30;
const MAX_GROUPS = 300;
const MAX_PEOPLE = 100;

const speed = schema.pageSpeed;

const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isPagePattern = (value: unknown): value is string => typeof value === "string" && value.length <= 120 && /^(\/|phone:)[^\x00-\x1f]*$/.test(value);

function readRow(raw: unknown): PageSpeedRow | null {
  const sent = asRecord(raw);
  if (!sent) return null;
  const { page, device, n, total_ms: totalMs, worst_ms: worstMs, slow_n: slow, stuck_n: stuck } = sent;
  if (!isPagePattern(page) || (device !== "phone" && device !== "desktop")) return null;
  if (!isCount(n) || !isCount(totalMs) || !isCount(worstMs) || !isCount(slow) || !isCount(stuck) || n === 0) return null;
  const opened = Math.min(n, MAX_OPENED);
  const timing = { opened, totalMs: Math.min(totalMs, opened * MAX_MS), worstMs: Math.min(worstMs, MAX_MS), slow: Math.min(slow, opened), stuck: Math.min(stuck, opened) };
  return { page, device, ...timing, split: readSplit(sent.parts, timing.opened, timing.totalMs, timing.slow) };
}

// One upsert cannot touch a row twice, so rows of the same page and device are added up here.
export function readPageSpeedRows(body: unknown): PageSpeedRow[] | null {
  const sentRows = asRecord(body)?.rows;
  if (!Array.isArray(sentRows)) return null;
  const merged = new Map<string, PageSpeedRow>();
  for (const sentRow of sentRows.slice(0, MAX_ROWS)) {
    const row = readRow(sentRow);
    if (!row) continue;
    const key = `${row.device} ${row.page}`;
    const earlier = merged.get(key);
    merged.set(
      key,
      earlier
        ? { ...row, opened: earlier.opened + row.opened, totalMs: earlier.totalMs + row.totalMs, worstMs: Math.max(earlier.worstMs, row.worstMs), slow: earlier.slow + row.slow, stuck: earlier.stuck + row.stuck, split: addSplits(earlier.split, row.split) }
        : row,
    );
  }
  return [...merged.values()];
}

// The person another system vouches for. The hub's own pages take theirs from the session instead.
export function readPageSpeedPerson(body: unknown): PageSpeedPerson | null {
  const person = asRecord(asRecord(body)?.person);
  const key = typeof person?.key === "string" ? person.key.trim().slice(0, 60) : "";
  if (!key) return null;
  const name = typeof person?.name === "string" ? person.name.trim().slice(0, 80) : "";
  return { key, name: name || key };
}

export async function savePageSpeed(db: DB, systemCode: string, person: PageSpeedPerson, rows: PageSpeedRow[], nowMs: number = Date.now()): Promise<void> {
  if (!rows.length) return;
  const day = mytNow(nowMs).day;
  await db
    .insert(speed)
    .values(rows.map(({ split, ...row }) => ({ ...row, ...split, day, systemCode, personKey: person.key, personName: person.name })))
    .onConflictDoUpdate({
      target: [speed.day, speed.systemCode, speed.page, speed.device, speed.personKey],
      set: {
        personName: sql`excluded.person_name`,
        opened: sql`page_speed.opened + excluded.opened`,
        totalMs: sql`page_speed.total_ms + excluded.total_ms`,
        worstMs: sql`greatest(page_speed.worst_ms, excluded.worst_ms)`,
        slow: sql`page_speed.slow + excluded.slow`,
        stuck: sql`page_speed.stuck + excluded.stuck`,
        ...addSentSplit,
      },
    });
}

const firstDayOf = (days: number, nowMs: number) => plusDays(mytNow(nowMs).day, 1 - days);

export function readPageSpeedFilter(query: (name: string) => string | undefined): PageSpeedFilter {
  const days = Number(query("days"));
  const device = query("device");
  return { days: days === 1 || days === KEEP_DAYS ? days : 7, system: query("system") ?? "", device: device === "phone" || device === "desktop" ? device : null };
}

const matching = ({ days, system, device }: PageSpeedFilter, nowMs: number) =>
  and(gte(speed.day, firstDayOf(days, nowMs)), system ? eq(speed.systemCode, system) : undefined, device ? eq(speed.device, device) : undefined);

const sums = {
  opened: sql<number>`sum(${speed.opened})::int`,
  averageMs: sql<number>`round(sum(${speed.totalMs}) / sum(${speed.opened}))::int`,
  worstMs: sql<number>`max(${speed.worstMs})::int`,
  slow: sql<number>`sum(${speed.slow})::int`,
  stuck: sql<number>`sum(${speed.stuck})::int`,
};
const slowestFirst = [sql`sum(${speed.slow}) desc`, sql`sum(${speed.totalMs}) / sum(${speed.opened}) desc`];

export async function summarisePageSpeed(db: DB, filter: PageSpeedFilter, nowMs: number = Date.now()) {
  const [groups, systems] = await Promise.all([
    db
      .select({
        system: speed.systemCode,
        page: speed.page,
        device: speed.device,
        ...sums,
        ...splitAverages,
        staff: sql<number>`count(distinct ${speed.personKey})::int`,
        slowStaff: sql<number>`(count(distinct ${speed.personKey}) filter (where ${speed.slow} > 0))::int`,
        total: sql<number>`(count(*) over ())::int`,
        // A window FILTER may not hold an aggregate, so the slow groups are counted as ones and zeros.
        slowTotal: sql<number>`(sum(case when round(sum(${speed.totalMs}) / sum(${speed.opened})) > ${sql.raw(String(SLOW_MS))} then 1 else 0 end) over ())::int`,
      })
      .from(speed)
      .where(matching(filter, nowMs))
      .groupBy(speed.systemCode, speed.page, speed.device)
      .orderBy(...slowestFirst, speed.systemCode, speed.page, speed.device)
      .limit(MAX_GROUPS),
    db
      .selectDistinct({ code: speed.systemCode, name: sql<string>`coalesce(${schema.systems.name}, ${speed.systemCode})` })
      .from(speed)
      .leftJoin(schema.systems, eq(schema.systems.code, speed.systemCode))
      .where(gte(speed.day, firstDayOf(KEEP_DAYS, nowMs)))
      .orderBy(speed.systemCode),
  ]);
  return {
    pages: groups.map(({ total, slowTotal, ...group }) => foldSplit(group)),
    total: groups[0]?.total ?? 0,
    slowTotal: groups[0]?.slowTotal ?? 0,
    systems,
  };
}

export async function listPageSpeedStaff(db: DB, filter: PageSpeedFilter, page: string, nowMs: number = Date.now()) {
  const people = await db
    .select({ key: speed.personKey, name: sql<string>`(array_agg(${speed.personName} order by ${speed.day} desc))[1]`, ...sums, ...splitAverages })
    .from(speed)
    .where(and(matching(filter, nowMs), eq(speed.page, page)))
    .groupBy(speed.personKey)
    .orderBy(...slowestFirst, speed.personKey)
    .limit(MAX_PEOPLE);
  return people.map(foldSplit);
}

export async function deleteOldPageSpeed(db: DB, nowMs: number = Date.now()): Promise<void> {
  await db.delete(speed).where(lt(speed.day, firstDayOf(KEEP_DAYS, nowMs)));
  await deleteOldPageSpeedTimes(db, KEEP_DAYS, nowMs);
}
