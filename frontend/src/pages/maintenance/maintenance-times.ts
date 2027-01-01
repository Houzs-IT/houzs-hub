const MALAYSIA_OFFSET_MS = 8 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

// When most staff clock in and out, in minutes of the Malaysian day.
const CLOCK_HOURS = [
  { from: 7 * 60 + 30, to: 9 * 60 + 30, words: "07:30 to 09:30" },
  { from: 17 * 60, to: 19 * 60, words: "17:00 to 19:00" },
];

// The clock-in and clock-out times a closing runs into, in words; null when it touches neither.
export function findClockHours(startMs: number, endMs: number): string | null {
  const firstDayMs = Math.floor((startMs + MALAYSIA_OFFSET_MS) / DAY_MS) * DAY_MS - MALAYSIA_OFFSET_MS;
  const met = CLOCK_HOURS.filter(({ from, to }) => {
    for (let dayMs = firstDayMs; dayMs < endMs; dayMs += DAY_MS) {
      if (startMs < dayMs + to * MINUTE_MS && endMs > dayMs + from * MINUTE_MS) return true;
    }
    return false;
  });
  return met.length ? met.map(({ words }) => words).join(" and ") : null;
}

const timeFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", hour: "2-digit", minute: "2-digit", hour12: false });
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short" });

// The day is only said when it is not today.
export function sayTime(iso: string | null, nowMs: number): string {
  if (!iso) return "-";
  const at = new Date(iso);
  const day = dayFormat.format(at);
  return day === dayFormat.format(new Date(nowMs)) ? timeFormat.format(at) : `${day}, ${timeFormat.format(at)}`;
}

export function sayLength(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.round(minutes / 6) / 10;
  return `${hours} hours`;
}
