// Which rooms are free this minute. Kept free of value imports so the backend test run can load it.
import type { Meeting, Room } from "./meetings";

export type LoadedRange = { from: number; to: number };

const MINUTE = 60_000;

export function coversToday(loaded: LoadedRange | null, now: number): boolean {
  if (!loaded) return false;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dayStart = today.getTime();
  today.setDate(today.getDate() + 1);
  return loaded.from <= dayStart && loaded.to >= today.getTime();
}

function isOpen(room: Room, now: number): boolean {
  const time = new Date(now);
  const hour = time.getHours() + time.getMinutes() / 60;
  const day = [time.getFullYear(), time.getMonth() + 1, time.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
  const isClosedDate = room.closures.some((closure) => closure.from <= day && day <= closure.to);
  return room.open_days.includes(time.getDay()) && hour >= room.open_from && hour < room.open_to && !isClosedDate;
}

// A booking also holds the room for the gap the room needs before and after it.
export function freeRoomsNow(rooms: Room[], meetings: Meeting[], now: number): Room[] {
  return rooms.filter((room) => {
    const gap = room.buffer_min * MINUTE;
    const isTaken = meetings.some(
      (meeting) => meeting.roomId === room.id && meeting.status !== "ended" && Date.parse(meeting.start) - gap <= now && now < Date.parse(meeting.end) + gap,
    );
    return room.active && !isTaken && isOpen(room, now);
  });
}
