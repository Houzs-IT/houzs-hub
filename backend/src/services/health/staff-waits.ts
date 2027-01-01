import { and, eq, gt, gte, sql } from "drizzle-orm";
import { schema, type DB } from "../../db/client";
import { DAY_PARTS, partOfSlot, SLOT_MINUTES } from "../day-parts";
import { mytNow, plusDays } from "../mcp/proactive";
import { readBrowserStops, rateStops } from "./browser-stops";
import { programOf } from "./programs";
import type { GoldenSignal, SignalStatus } from "./signals";

// The golden signals as the staff's own browsers measured them, judged by one rule for every system
// (3 s is a wait, more than 1 opening in 20 is a pattern). Single server errors are named but light nothing.
export type StaffSignal = { signal: GoldenSignal; status: SignalStatus; note: string };
export type OpeningSlot = { slot: number; opened: number; slow: number };
// hoursAgo: 0 is the clock hour now.
export type RequestHour = { hoursAgo: number; asked: number; over1500: number; over2000: number; failed: number };
export type FailingAddress = { path: string; failed: number };

const SLOW_WAITS_MIN = 20;
const SLOW_WAITS_SHARE = 0.05;
// A quiet day never reaches 20 waits. Three people, so one slow internet line is not taken for the system.
const QUIET_DAY_OPENED_MIN = 30;
const QUIET_DAY_SHARE = 0.2;
const QUIET_DAY_PEOPLE_MIN = 3;
const P95_SHARE = 0.05;
// From this many server errors in one hour it is trouble; below it, single errors.
const TROUBLE_ERRORS = 5;
// Otherwise by their share of all requests, so a busy system is not red for what it serves; a few at least.
const WARNING_ERRORS_MIN = 3;
const WARNING_ERRORS_SHARE = 0.005;
const CRITICAL_ERRORS_MIN = 10;
const CRITICAL_ERRORS_SHARE = 0.02;
const OVER_AFTER_HOURS = 2;
const OVER_REQUESTS_MIN = 20;
const ADDRESSES_NAMED = 3;
const HOURS_READ = 24;

const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);
const share = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

// slowPeople: how many different people waited over 3 s today.
export function rateOpenings(openings: OpeningSlot[], slowPeople: number): StaffSignal[] {
  const opened = sum(openings, (row) => row.opened);
  if (!opened) return [];
  const slow = sum(openings, (row) => row.slow);
  const inPart = (key: string) => openings.filter((row) => partOfSlot(row.slot).key === key);
  // The part before the shift is the end of last night, so it is never the latest one.
  const latestKey = [...DAY_PARTS].reverse().find((part) => inPart(part.key).some((row) => row.opened && (part.key !== "night" || row.slot >= part.fromSlot)))?.key ?? "night";
  const latest = inPart(latestKey);
  const isBusyPattern = slow >= SLOW_WAITS_MIN && slow > opened * SLOW_WAITS_SHARE;
  const isQuietDayPattern = opened >= QUIET_DAY_OPENED_MIN && slow >= opened * QUIET_DAY_SHARE && slowPeople >= QUIET_DAY_PEOPLE_MIN;
  const isTooFew = opened < QUIET_DAY_OPENED_MIN && !isBusyPattern;
  // A bad afternoon is over when the evening is quiet.
  const isStillSlow = sum(latest, (row) => row.slow) > sum(latest, (row) => row.opened) * SLOW_WAITS_SHARE;
  const note = slow ? `Staff waited over 3 s on ${slow} of ${opened} pages opened today (${share(slow, opened)})` : `None of ${opened} pages opened today took over 3 s`;
  if (isTooFew) return [{ signal: "speed", status: "not_watched", note: `${note}: too few to judge` }];
  return [{ signal: "speed", status: (isBusyPattern || isQuietDayPattern) && isStillSlow ? "warning" : "ok", note }];
}

const sayErrors = (failed: number, addresses: FailingAddress[]) => {
  const named = addresses.slice(0, ADDRESSES_NAMED).map((address) => `${address.path} (${address.failed})`);
  return `${failed} server error${failed === 1 ? "" : "s"} in 24 h${named.length ? `: ${named.join(", ")}${addresses.length > ADDRESSES_NAMED ? ` and ${addresses.length - ADDRESSES_NAMED} more addresses` : ""}` : ""}`;
};

// addresses: what failed in the same 24 hours, most failures first.
export function rateRequests(hours: RequestHour[], addresses: FailingAddress[]): StaffSignal[] {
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
  // The clock hour now may be a minute old, so the one before it counts as now too.
  const isFailingNow = recent.some((row) => row.failed >= CRITICAL_ERRORS_MIN && row.failed > row.asked * CRITICAL_ERRORS_SHARE);
  const isNotable = troubleHours.length > 0 || (failed >= WARNING_ERRORS_MIN && failed > asked * WARNING_ERRORS_SHARE);
  const errors: SignalStatus = isFailingNow ? "critical" : isNotable && !isOver ? "warning" : "ok";
  // Measured in the browser, so the staff's own internet is in it: slow is worth a warning, never red by itself.
  const isRecentFast = recentAsked >= OVER_REQUESTS_MIN && sum(recent, (row) => row.over1500) < recentAsked * P95_SHARE;
  const isSlow = over1500 >= asked * P95_SHARE && !isRecentFast;
  return [
    { signal: "speed", status: isSlow ? "warning" : "ok", note: `${share(over1500, asked)} of requests took over 1.5 s, ${share(over2000, asked)} over 2 s (24 h)` },
    { signal: "load", status: "ok", note: `${asked} requests in 24 h` },
    { signal: "errors", status: errors, note: failed ? `${sayErrors(failed, addresses)}${isNotable && isOver ? ", over since at least 2 hours" : ""}` : `No server errors in ${asked} requests (24 h)` },
  ];
}

export async function readStaffSignals(db: DB, nowMs: number = Date.now()): Promise<Map<string, StaffSignal[]>> {
  const { day, minutes } = mytNow(nowMs);
  const yesterday = plusDays(day, -1);
  const slotNow = Math.floor(minutes / SLOT_MINUTES);
  const { pageSpeedSlots: slots, pageSpeedTotals: totals, pageSpeedRequests: requests } = schema;
  const [openings, slowPeople, requestSlots, failures, stops] = await Promise.all([
    db
      .select({ system: slots.systemCode, slot: slots.slot, opened: sql<number>`sum(${slots.opened})::int`, slow: sql<number>`sum(${slots.slow})::int` })
      .from(slots)
      .where(eq(slots.day, day))
      .groupBy(slots.systemCode, slots.slot),
    db.selectDistinct({ system: slots.systemCode, person: slots.personKey }).from(slots).where(and(eq(slots.day, day), gt(slots.slow, 0))),
    db.select().from(totals).where(gte(totals.day, yesterday)),
    db
      .select({ system: requests.systemCode, path: requests.path, day: requests.day, slot: requests.slot, failed: sql<number>`sum(${requests.failed})::int` })
      .from(requests)
      .where(and(gte(requests.day, yesterday), gt(requests.failed, 0)))
      .groupBy(requests.systemCode, requests.path, requests.day, requests.slot),
    readBrowserStops(db, day, day),
  ]);
  const hourNow = Math.floor(minutes / 60);
  const slotsPerHour = 60 / SLOT_MINUTES;
  const hoursAgoOf = (row: { day: string; slot: number }) => hourNow - Math.floor(row.slot / slotsPerHour) + (row.day === day ? 0 : 24);
  type Measured = { openings: OpeningSlot[]; slowPeople: Set<string>; hours: Map<number, RequestHour>; failures: Map<string, number> };
  const systems = new Map<string, Measured>();
  const of = (systemCode: string) => {
    const program = programOf(systemCode);
    if (!systems.has(program)) systems.set(program, { openings: [], slowPeople: new Set(), hours: new Map(), failures: new Map() });
    return systems.get(program)!;
  };
  for (const { system, ...opening } of openings) of(system).openings.push(opening);
  for (const { system, person } of slowPeople) of(system).slowPeople.add(person);
  for (const row of requestSlots) {
    const hoursAgo = hoursAgoOf(row);
    const { hours } = of(row.systemCode);
    const earlier = hours.get(hoursAgo) ?? { hoursAgo, asked: 0, over1500: 0, over2000: 0, failed: 0 };
    hours.set(hoursAgo, { hoursAgo, asked: earlier.asked + row.asked, over1500: earlier.over1500 + row.over1500, over2000: earlier.over2000 + row.over2000, failed: earlier.failed + row.failed });
  }
  for (const row of failures) {
    if (hoursAgoOf(row) >= HOURS_READ) continue;
    const { failures: counted } = of(row.system);
    counted.set(row.path, (counted.get(row.path) ?? 0) + row.failed);
  }
  return new Map(
    [...systems].map(([code, measured]) => {
      const addresses = [...measured.failures].map(([path, failed]) => ({ path, failed })).sort((first, second) => second.failed - first.failed || first.path.localeCompare(second.path));
      return [code, [...rateStops(stops.filter((stop) => stop.program === code), slotNow), ...rateOpenings(measured.openings, measured.slowPeople.size), ...rateRequests([...measured.hours.values()], addresses)]];
    }),
  );
}

// The health page and the morning summary go on without them.
export const readStaffSignalsOrNone = (db: DB, nowMs?: number): Promise<Map<string, StaffSignal[]>> =>
  readStaffSignals(db, nowMs).catch((error) => {
    console.error("[staff-waits]", error);
    return new Map();
  });
