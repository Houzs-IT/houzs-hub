import { eq, gte, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import { DAY_PARTS, partOfSlot, SLOT_MINUTES } from "../day-parts";
import { mytNow, plusDays } from "../mcp/proactive";
import type { GoldenSignal, SignalStatus } from "./signals";

// The golden signals as the staff's own browsers measured them, judged by one rule for every system: the limits
// Hookka ERP uses for itself (3 s is a wait, more than 1 opening in 20 is a pattern, a single server error counts).
export type StaffSignal = { signal: GoldenSignal; status: SignalStatus; note: string };
export type OpeningSlot = { slot: number; opened: number; slow: number };
// hoursAgo: 0 is the clock hour now.
export type RequestHour = { hoursAgo: number; asked: number; over1500: number; over2000: number; failed: number };

const SLOW_WAITS_MIN = 20;
const SLOW_WAITS_SHARE = 0.05;
const P95_SHARE = 0.05;
// From this many server errors in one hour it is trouble; below it, single errors.
const TROUBLE_ERRORS = 5;
const CRITICAL_ERRORS = 10;
const OVER_AFTER_HOURS = 2;
const OVER_REQUESTS_MIN = 20;
const HOURS_READ = 24;

const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);
const share = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

export function rateOpenings(openings: OpeningSlot[]): StaffSignal[] {
  const opened = sum(openings, (row) => row.opened);
  if (!opened) return [];
  const slow = sum(openings, (row) => row.slow);
  const inPart = (key: string) => openings.filter((row) => partOfSlot(row.slot).key === key);
  // The part before the shift is the end of last night, so it is never the latest one.
  const latestKey = [...DAY_PARTS].reverse().find((part) => inPart(part.key).some((row) => row.opened && (part.key !== "night" || row.slot >= part.fromSlot)))?.key ?? "night";
  const latest = inPart(latestKey);
  const isPattern = slow >= SLOW_WAITS_MIN && slow > opened * SLOW_WAITS_SHARE;
  // A bad afternoon is over when the evening is quiet.
  const isStillSlow = sum(latest, (row) => row.slow) > sum(latest, (row) => row.opened) * SLOW_WAITS_SHARE;
  const note = slow ? `Staff waited over 3 s on ${slow} of ${opened} pages opened today (${share(slow, opened)})` : `None of ${opened} pages opened today took over 3 s`;
  return [{ signal: "speed", status: isPattern && isStillSlow ? "warning" : "ok", note }];
}

export function rateRequests(hours: RequestHour[]): StaffSignal[] {
  const day = hours.filter((row) => row.hoursAgo < HOURS_READ);
  const asked = sum(day, (row) => row.asked);
  if (!asked) return [];
  const failed = sum(day, (row) => row.failed);
  const over1500 = sum(day, (row) => row.over1500);
  const over2000 = sum(day, (row) => row.over2000);
  const recent = day.filter((row) => row.hoursAgo < OVER_AFTER_HOURS);
  const recentAsked = sum(recent, (row) => row.asked);
  const troubleHours = day.filter((row) => row.failed >= TROUBLE_ERRORS);
  const isOver =
    recentAsked >= OVER_REQUESTS_MIN && !troubleHours.some((row) => row.hoursAgo < OVER_AFTER_HOURS) && troubleHours.length <= 2 && sum(recent, (row) => row.failed) <= recentAsked / 50;
  const errors: SignalStatus = !failed || isOver ? "ok" : failed > CRITICAL_ERRORS ? "critical" : "warning";
  // Measured in the browser, so the staff's own internet is in it: slow is worth a warning, never red by itself.
  const isRecentFast = recentAsked >= OVER_REQUESTS_MIN && sum(recent, (row) => row.over1500) < recentAsked * P95_SHARE;
  const isSlow = over1500 >= asked * P95_SHARE && !isRecentFast;
  return [
    { signal: "speed", status: isSlow ? "warning" : "ok", note: `${share(over1500, asked)} of requests took over 1.5 s, ${share(over2000, asked)} over 2 s (24 h)` },
    { signal: "load", status: "ok", note: `${asked} requests in 24 h` },
    { signal: "errors", status: errors, note: failed ? `${failed} server error${failed === 1 ? "" : "s"} in 24 h${isOver ? ", over since at least 2 hours" : ""}` : `No server errors in ${asked} requests (24 h)` },
  ];
}

// The 2990s company works inside the Houzs ERP: the same program and database, so its waits are the Houzs ERP's.
const SAME_PROGRAM: Record<string, string> = { "2990": "HC" };
const programOf = (systemCode: string) => SAME_PROGRAM[systemCode] ?? systemCode;

export async function readStaffSignals(db: DB, nowMs: number = Date.now()): Promise<Map<string, StaffSignal[]>> {
  const { day, minutes } = mytNow(nowMs);
  const yesterday = plusDays(day, -1);
  const { pageSpeedSlots: slots, pageSpeedTotals: totals } = schema;
  const [openings, requestSlots] = await Promise.all([
    db
      .select({ system: slots.systemCode, slot: slots.slot, opened: sql<number>`sum(${slots.opened})::int`, slow: sql<number>`sum(${slots.slow})::int` })
      .from(slots)
      .where(eq(slots.day, day))
      .groupBy(slots.systemCode, slots.slot),
    db.select().from(totals).where(gte(totals.day, yesterday)),
  ]);
  const hourNow = Math.floor(minutes / 60);
  const slotsPerHour = 60 / SLOT_MINUTES;
  const systems = new Map<string, { openings: OpeningSlot[]; hours: Map<number, RequestHour> }>();
  const of = (systemCode: string) => {
    const program = programOf(systemCode);
    if (!systems.has(program)) systems.set(program, { openings: [], hours: new Map() });
    return systems.get(program)!;
  };
  for (const { system, ...opening } of openings) of(system).openings.push(opening);
  for (const row of requestSlots) {
    const hoursAgo = hourNow - Math.floor(row.slot / slotsPerHour) + (row.day === day ? 0 : 24);
    const { hours } = of(row.systemCode);
    const earlier = hours.get(hoursAgo) ?? { hoursAgo, asked: 0, over1500: 0, over2000: 0, failed: 0 };
    hours.set(hoursAgo, { hoursAgo, asked: earlier.asked + row.asked, over1500: earlier.over1500 + row.over1500, over2000: earlier.over2000 + row.over2000, failed: earlier.failed + row.failed });
  }
  return new Map([...systems].map(([code, measured]) => [code, [...rateOpenings(measured.openings), ...rateRequests([...measured.hours.values()])]]));
}

// The health page and the morning summary go on without them.
export const readStaffSignalsOrNone = (db: DB, nowMs?: number): Promise<Map<string, StaffSignal[]>> =>
  readStaffSignals(db, nowMs).catch((error) => {
    console.error("[staff-waits]", error);
    return new Map();
  });
