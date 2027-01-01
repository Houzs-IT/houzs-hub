import { findSystem } from "./systems";

const MALAYSIA_OFFSET_MS = 8 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

// from and to: minutes of the Malaysian day. code: only for this system, null for every one.
export type BadTime = { from: number; to: number; code: string | null; words: string };

export const BAD_TIMES: BadTime[] = [
  { from: 7 * 60 + 30, to: 9 * 60 + 30, code: null, words: "Staff clock in between 7:30 am and 9:30 am." },
  { from: 17 * 60, to: 19 * 60, code: null, words: "Staff clock out between 5:00 pm and 7:00 pm." },
  { from: 0, to: 15, code: "HC", words: "The daily stock close at 12:05 am does not run while Houzs ERP is closed." },
  { from: 10 * 60, to: 10 * 60 + 30, code: "HC", words: "The daily jobs from 10:00 am to 10:30 am do not run while Houzs ERP is closed." },
];

// What goes wrong for staff or for the daily jobs when these systems are closed from start to end.
export function findBadTimes(codes: string[], startMs: number, endMs: number): string[] {
  if (!codes.some((code) => findSystem(code)?.isTest === false)) return [];
  const firstDayMs = Math.floor((startMs + MALAYSIA_OFFSET_MS) / DAY_MS) * DAY_MS - MALAYSIA_OFFSET_MS;
  return BAD_TIMES.filter(({ from, to, code }) => {
    if (code !== null && !codes.includes(code)) return false;
    for (let dayMs = firstDayMs; dayMs < endMs; dayMs += DAY_MS) {
      if (startMs < dayMs + to * MINUTE_MS && endMs > dayMs + from * MINUTE_MS) return true;
    }
    return false;
  }).map(({ words }) => words);
}
