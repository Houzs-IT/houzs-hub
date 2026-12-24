// When each room can be booked on one day, by the same rules a booking has to pass.
import { conflictsIn, DAY, HOUR, MIN, atLocal, inHours, localDay, type Busy, type Draft, type Room } from "./index.ts";

const SLOT = 15 * MIN;
export type RoomDay = { id: number; name: string; location: string; floor: string; seats: number; equipment: string[]; maxHours: number | null; freeTimes: { start: string; end: string }[]; closedReason: string | null };
export type RoomCheck = { isFree: boolean; reason: string | null; isOutsideHours: boolean };

const toIso = (time: number): string => new Date(time).toISOString();
const roundUp = (time: number): number => Math.ceil(time / SLOT) * SLOT;
const draftFor = (room: Room, start: number, end: number): Draft => ({ id: null, start, end, roomId: room.id, people: [] });

export function describeRoomDay(room: Room, busy: readonly Busy[], date: string, now: number): RoomDay {
  const { id, name, location, floor, seats, equipment } = room;
  const base = { id, name, location, floor, seats, equipment, maxHours: room.max_hours || null };
  const dayStart = atLocal(date, 0);
  const opens = dayStart + room.open_from * HOUR;
  const closes = dayStart + room.open_to * HOUR;
  // A little into the day: the first instant after the last day allowed still counts as that day.
  const [closedRule] = conflictsIn([], [room], draftFor(room, opens + SLOT, opens + 2 * SLOT), now).rules;
  const closedReason = closedRule ?? (room.open_days.includes(localDay(dayStart)) ? null : `${room.name} does not open on that day of the week.`);
  if (closedReason) return { ...base, freeTimes: [], closedReason };
  const buffer = room.buffer_min * MIN;
  const taken = busy.filter((slot) => slot.room_id === room.id).sort((left, right) => left.start - right.start);
  const freeTimes: RoomDay["freeTimes"] = [];
  let from = roundUp(Math.max(opens, now));
  for (const slot of [...taken, { start: closes + buffer, end: closes + DAY }]) {
    const until = Math.min(closes, slot.start - buffer);
    if (until - from >= SLOT) freeTimes.push({ start: toIso(from), end: toIso(until) });
    from = Math.max(from, roundUp(slot.end + buffer));
  }
  return { ...base, freeTimes, closedReason: null };
}

// One exact time. Staff may book outside a room's opening hours, so that is said, not refused.
export function checkRoom(room: Room, busy: readonly Busy[], start: number, end: number, now: number): RoomCheck {
  const { room: booked, rules } = conflictsIn([...busy], [room], draftFor(room, start, end), now);
  const reason = rules[0] ?? (booked ? "Already booked at that time." : end <= now ? "That time has passed." : null);
  return { isFree: reason === null, reason, isOutsideHours: !inHours(room, start, end) };
}
