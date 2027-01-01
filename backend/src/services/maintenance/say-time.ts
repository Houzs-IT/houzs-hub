const MALAYSIA = "Asia/Kuala_Lumpur";
const timeFormat = new Intl.DateTimeFormat("en-US", { timeZone: MALAYSIA, hour: "numeric", minute: "2-digit", hour12: true });
const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: MALAYSIA, weekday: "short", day: "numeric", month: "short" });

// "10:00 pm" today and "Sat 9 Jan, 10:00 pm" on any other day, in Malaysian time.
export function sayTime(iso: string, nowMs: number): string {
  const at = new Date(iso);
  const time = timeFormat.format(at).replace(/\s/g, " ").toLowerCase();
  const day = dayFormat.format(at).replace(",", "");
  return day === dayFormat.format(new Date(nowMs)).replace(",", "") ? time : `${day}, ${time}`;
}

// The end names its day only when it is another one than the start's.
export const saySpan = (startsAt: string, endsAt: string, nowMs: number): string => `${sayTime(startsAt, nowMs)} to ${sayTime(endsAt, Date.parse(startsAt))}`;
