// The details behind a system's health report: cut to the columns the page draws, so an unknown field is never kept.
import type { DetailRow, DetailSection, DetailStatus, HealthDetails } from "../../db/schema";

type Kind = "text" | "time" | "count" | "flag" | "status";
const COLUMNS: Record<string, Record<string, Kind>> = {
  jobs: { name: "text", status: "status", note: "text", last_at: "time", last_good_at: "time" },
  transfers: { key: "text", label: "text", status: "status", note: "text", handled_by: "text", can_close: "flag", open: "count", waiting: "count", oldest_waiting_min: "count", failed: "count", refused: "count", older: "count", last_good_at: "time" },
  transfer_items: { transfer: "text", what: "text", status: "text", reason: "text", at: "time" },
  errors: { kind: "text", place: "text", message: "text", count: "count", people: "count", last_at: "time" },
  backups: { name: "text", status: "status", note: "text", last_at: "time" },
  database: { name: "text", status: "status", value: "text", note: "text", read_at: "time" },
  services: { name: "text", status: "status", value: "text", note: "text", last_at: "time" },
  sign_ins: { who: "text", kind: "text", count: "count", last_at: "time" },
  slow_server: { view: "text", period: "text", name: "text", company: "text", count: "count", usual_ms: "count", slow_ms: "count", very_slow_ms: "count", worst_ms: "count", total_s: "count", slow_share: "text", database_ms: "count", database_trips: "text", failed: "count" },
  memory_hours: { from: "time", status: "status", free_percent: "count", overflow_percent: "count", load: "text", connections: "count", note: "text" },
};
const STATUSES: DetailStatus[] = ["ok", "warning", "critical", "off", "not_measured"];
const ROWS_KEPT = 100;
// Up to 100 of each transfer, so the one pressed shows its own. The slow calls hold seven lists in one section.
const MORE_ROWS_KEPT: Record<string, number> = { transfer_items: 500, slow_server: 200 };
const TEXT_CHARS = 300;

const asRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
// Postgres refuses a NUL and half an emoji inside jsonb, and one such row would lose the whole message.
const readText = (value: unknown) => (typeof value === "string" ? Array.from(value.replaceAll("\0", "")).slice(0, TEXT_CHARS).join("").replace(/[\uD800-\uDFFF]/gu, "") : "");
const readCount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null);
const readTime = (value: unknown) => (typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
const readStatus = (value: unknown): DetailStatus => STATUSES.find((status) => status === value) ?? "not_measured";

const READERS: Record<Kind, (value: unknown) => string | number | boolean | null> = {
  text: readText,
  time: readTime,
  count: readCount,
  flag: (value) => value === true,
  status: readStatus,
};

function readSection(name: string, rawSection: Record<string, unknown>): DetailSection {
  const columns = Object.entries(COLUMNS[name]);
  const sentRows = Array.isArray(rawSection.rows) ? rawSection.rows : [];
  const rows = sentRows.slice(0, MORE_ROWS_KEPT[name] ?? ROWS_KEPT).flatMap((sentRow): DetailRow[] => {
    const rawRow = asRecord(sentRow);
    return rawRow ? [Object.fromEntries(columns.map(([column, kind]) => [column, READERS[kind](rawRow[column])]))] : [];
  });
  return { status: readStatus(rawSection.status), summary: readText(rawSection.summary), read_at: readTime(rawSection.read_at), total: Math.max(readCount(rawSection.total) ?? 0, rows.length), rows };
}

export function readDetails(body: unknown): HealthDetails | null {
  const sentSections = asRecord(asRecord(body)?.sections);
  if (!sentSections) return null;
  const sections = Object.keys(COLUMNS).flatMap((name) => {
    const rawSection = asRecord(sentSections[name]);
    return rawSection ? [[name, readSection(name, rawSection)] as const] : [];
  });
  return { time: readTime(asRecord(body)?.time), sections: Object.fromEntries(sections) };
}
