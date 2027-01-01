import type { BadTime } from "./maintenance-api";

const MALAYSIA_OFFSET_MS = 8 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

// The server decides with the same rule; here it only warns while somebody is still choosing.
export function findBadTimes(badTimes: BadTime[], codes: string[], startMs: number, endMs: number): string[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !codes.some((code) => !code.endsWith("-TEST"))) return [];
  const firstDayMs = Math.floor((startMs + MALAYSIA_OFFSET_MS) / DAY_MS) * DAY_MS - MALAYSIA_OFFSET_MS;
  const isMet = ({ from, to, code }: BadTime) => {
    if (code !== null && !codes.includes(code)) return false;
    for (let dayMs = firstDayMs; dayMs < endMs && dayMs < startMs + 2 * DAY_MS; dayMs += DAY_MS) {
      if (startMs < dayMs + to * MINUTE_MS && endMs > dayMs + from * MINUTE_MS) return true;
    }
    return false;
  };
  return badTimes.filter(isMet).map(({ words }) => words);
}

const timeFormat = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kuala_Lumpur", hour: "numeric", minute: "2-digit", hour12: true });
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", weekday: "short", day: "numeric", month: "short" });

export const sayDay = (ms: number): string => dayFormat.format(ms).replace(",", "");
const sayClock = (ms: number): string => timeFormat.format(ms).replace(/\s/g, " ").toLowerCase();

// The day is only said when it is not today.
export function sayTime(iso: string | null, nowMs: number): string {
  const atMs = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(atMs)) return "-";
  return sayDay(atMs) === sayDay(nowMs) ? sayClock(atMs) : `${sayDay(atMs)}, ${sayClock(atMs)}`;
}

const yearFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", year: "numeric" });
// For lines that may be read a year later.
export const sayMoment = (iso: string): string => `${sayDay(Date.parse(iso))} ${yearFormat.format(Date.parse(iso))}, ${sayClock(Date.parse(iso))}`;

// "Sat 9 Jan, 10:00 pm to 1:00 am": the day of the end is said from 24 hours on, as the systems say it.
export function saySpan(startIso: string, endIso: string): string {
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const isShort = sayDay(startMs) === sayDay(endMs) || endMs - startMs < DAY_MS;
  return `${sayDay(startMs)}, ${sayClock(startMs)} to ${isShort ? sayClock(endMs) : `${sayDay(endMs)}, ${sayClock(endMs)}`}`;
}

export function sayLength(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} hours`;
}

// What the date and time boxes hold is always Malaysian time, wherever the person sits.
export function splitTime(ms: number): { date: string; time: string } {
  const local = new Date(ms + MALAYSIA_OFFSET_MS).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}
export const joinTime = (date: string, time: string): number => Date.parse(`${date}T${time}:00+08:00`);
