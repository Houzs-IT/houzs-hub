// A short freeze falls between two of the hub's 5-minute looks, but the staff's browsers sit in it. Counted by half hour,
// the smallest step that is stored.
import { sql } from "drizzle-orm";
import type { DB } from "../../db/client";
import { SLOT_MINUTES } from "../day-parts";
import { programOf } from "./programs";
import type { StaffSignal } from "./staff-waits";

const STOPPED_MIN = 10;
const PEOPLE_MIN = 3;

type SlotCount = { systemCode: string; day: string; slot: number; stuck: number; failed: number; people: string[] };
// stopped: page openings of 15 seconds or more, and requests the server failed.
export type BrowserStop = { program: string; day: string; slot: number; people: number; stopped: number };

const sayTime = (slot: number) => `${String(Math.floor((slot * SLOT_MINUTES) / 60)).padStart(2, "0")}:${String((slot * SLOT_MINUTES) % 60).padStart(2, "0")}`;
export const sayStop = ({ slot, people, stopped }: BrowserStop) => `pages stopped opening between ${sayTime(slot)} and ${sayTime(slot + 1)} for ${people} people (${stopped} stuck or failed)`;

export function findStops(counts: SlotCount[]): BrowserStop[] {
  const slots = new Map<string, { program: string; day: string; slot: number; people: Set<string>; stopped: number }>();
  for (const { systemCode, day, slot, stuck, failed, people } of counts) {
    const program = programOf(systemCode);
    const key = JSON.stringify([program, day, slot]);
    const counted = slots.get(key) ?? { program, day, slot, people: new Set<string>(), stopped: 0 };
    for (const person of people) counted.people.add(person);
    counted.stopped += stuck + failed;
    slots.set(key, counted);
  }
  return [...slots.values()]
    .map((counted) => ({ ...counted, people: counted.people.size }))
    .filter((counted) => counted.people >= PEOPLE_MIN && counted.stopped >= STOPPED_MIN)
    .sort((first, second) => first.day.localeCompare(second.day) || first.slot - second.slot);
}

// Only half hours in which somebody's page was stuck are read: without one there are no people to count.
export async function readBrowserStops(db: DB, from: string, to: string): Promise<BrowserStop[]> {
  const counts = await db.execute(sql`
    SELECT stuck_slots.system_code AS "systemCode", stuck_slots.day, stuck_slots.slot, stuck_slots.stuck, stuck_slots.people, coalesce(totals.failed, 0)::int AS failed
    FROM (
      SELECT system_code, day, slot, sum(stuck)::int AS stuck, jsonb_agg(DISTINCT person_key) AS people
      FROM page_speed_slots WHERE day >= ${from} AND day <= ${to} AND stuck > 0
      GROUP BY system_code, day, slot
    ) AS stuck_slots
      LEFT JOIN page_speed_totals AS totals USING (day, slot, system_code)
  `);
  return findStops(counts as unknown as SlotCount[]);
}

// Red while it happens and in the half hour after it; later it stays in words, and in the day's history.
export function rateStops(stops: BrowserStop[], slotNow: number): StaffSignal[] {
  const latest = stops[stops.length - 1];
  if (!latest) return [];
  const note = sayStop(latest);
  return [{ signal: "speed", status: slotNow - latest.slot <= 1 ? "critical" : "ok", note: `${note[0]!.toUpperCase()}${note.slice(1)}` }];
}
