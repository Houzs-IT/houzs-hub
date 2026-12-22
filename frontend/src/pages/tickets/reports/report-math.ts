import { type Priority, type Report, type ReportAge, type Status } from "../../../api/client";
import { PRIORITIES, PRIORITY_LABEL, SLA_HOURS } from "../../../lib/labels";

export const AGES: { key: ReportAge; label: string }[] = [
  { key: "d0", label: "< 7 days" },
  { key: "d7", label: "7-14 days" },
  { key: "d14", label: "14-30 days" },
  { key: "d30", label: "30+ days" },
];

// Waiting on someone outside IT: the reporter, or parked on purpose.
export const WAITING: Status[] = ["waiting_reporter", "on_hold"];

export const DAY = 86_400_000;

export const BAR = { submitted: "var(--chart-dev)", done: "var(--chart-done)", backlog: "var(--chart-backlog)" };

export const shortMonth = (key: string) => new Date(`${key.slice(0, 7)}-01T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" });

export const longMonth = (key: string) => new Date(`${key.slice(0, 7)}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export const longDay = (key: string) =>
  new Date(`${key}T00:00:00Z`).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export const daysOld = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / DAY);

export function percentile(values: number[], fraction: number) {
  if (!values.length) return null;
  const sortedValues = [...values].sort((a, b) => a - b);
  const rank = (sortedValues.length - 1) * fraction;
  const lo = Math.floor(rank);
  return sortedValues[lo] + (sortedValues[Math.ceil(rank)] - sortedValues[lo]) * (rank - lo);
}

export function duration(hours: number | null) {
  if (hours === null) return "-";
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  if (hours < 24) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} d`;
}

// SLA: done within its priority's hours, not counting time in Waiting Reporter.
// Imported tickets have no real times and count as neither met nor missed.
type Timed = { priority: Priority; it_hours: number | null };

const metSla = (x: Timed) => x.it_hours !== null && x.it_hours <= SLA_HOURS[x.priority];

export function slaRate(rows: Timed[]) {
  const timed = rows.filter((x) => x.it_hours !== null);
  return timed.length ? Math.round((timed.filter(metSla).length / timed.length) * 100) : null;
}

export const pct = (n: number | null) => (n === null ? "-" : `${n}%`);

export const slaUsed = (t: OpenTicket) => (Date.now() - Date.parse(t.created_at)) / 3_600_000 - t.waiting_hours;

export const pastSla = (t: OpenTicket) => !t.legacy && slaUsed(t) > SLA_HOURS[t.priority];

// Targets are whole days or hours, so no decimals.
export const slaTarget = (p: Priority) => (SLA_HOURS[p] % 24 === 0 ? `${SLA_HOURS[p] / 24} d` : `${SLA_HOURS[p]} h`);

export const SLA_NOTE = `SLA: ${PRIORITIES.map((p) => `${PRIORITY_LABEL[p]} ${slaTarget(p)}`).join(", ")} from submitted to done, not counting time in Waiting Reporter.`;

export function axisTicks(max: number) {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((multiplier) => multiplier * pow).find((candidate) => candidate >= raw && Number.isInteger(candidate)) ?? Math.ceil(raw);
  const ticks = [];
  for (let tick = 0; tick < max + step; tick += step) ticks.push(tick);
  return ticks;
}

export type Mine = <T extends { sys: string }>(rows: T[]) => T[];

export type SystemList = { code: string; name: string }[];

export const STATUS_COLUMNS: Status[] = ["open", "in_progress", "testing", "waiting_reporter", "on_hold"];

export type OpenTicket = Report["open_tickets"][number];
