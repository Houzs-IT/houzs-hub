import type { TicketMeta } from "../../../api/client";

type ReportRow = { label: string; value: string; isCode?: boolean; isWide?: boolean };

// Systems send these keys with an AI connector wrong-answer report (docs/system-api.md); anything else shows under Other.
const REPORT_FIELDS: { key: string; label: string; isCode?: boolean; isWide?: boolean }[] = [
  { key: "question", label: "Question", isWide: true },
  { key: "mcp_value", label: "MCP number" },
  { key: "staff_value", label: "Staff number" },
  { key: "metric_id", label: "Metric", isCode: true },
  { key: "metric_definition", label: "Metric definition", isWide: true },
  { key: "system", label: "System" },
  { key: "call_id", label: "Call id", isCode: true },
  { key: "mcp_version", label: "MCP version", isCode: true },
  { key: "note", label: "Note", isWide: true },
];

function showValue(fieldValue: unknown): string {
  if (fieldValue === null || fieldValue === undefined || fieldValue === "") return "";
  if (typeof fieldValue === "string") return fieldValue;
  if (typeof fieldValue === "number" || typeof fieldValue === "boolean") return String(fieldValue);
  if (typeof fieldValue === "object" && !Array.isArray(fieldValue)) {
    const definition = (fieldValue as Record<string, unknown>).definition_text ?? (fieldValue as Record<string, unknown>).definition;
    if (typeof definition === "string") return definition;
  }
  return JSON.stringify(fieldValue);
}

export function listReportRows(meta: TicketMeta): ReportRow[] {
  const knownKeys = new Set(REPORT_FIELDS.map((field) => field.key));
  const reportRows: ReportRow[] = REPORT_FIELDS.map((field) => ({ label: field.label, value: showValue(meta[field.key]), isCode: field.isCode, isWide: field.isWide })).filter(
    (reportRow) => reportRow.value !== "",
  );
  const otherEntries = Object.entries(meta).filter(([key, fieldValue]) => !knownKeys.has(key) && showValue(fieldValue) !== "");
  if (otherEntries.length) reportRows.push({ label: "Other", value: otherEntries.map(([key, fieldValue]) => `${key}: ${showValue(fieldValue)}`).join("\n"), isWide: true });
  return reportRows;
}

export function McpErrorReport({ meta }: { meta: TicketMeta }): JSX.Element {
  const reportRows = listReportRows(meta);
  if (!reportRows.length) return <div className="text-sm text-ink-subtlest">The system sent no details.</div>;
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      {reportRows.map((reportRow) => (
        <div key={reportRow.label} className={`min-w-0 ${reportRow.isWide ? "sm:col-span-2" : ""}`}>
          <dt className="mb-1 text-micro font-bold uppercase tracking-wider text-ink-subtlest">{reportRow.label}</dt>
          <dd className={`whitespace-pre-wrap break-words text-sm text-ink ${reportRow.isCode ? "font-docno" : ""}`}>{reportRow.value}</dd>
        </div>
      ))}
    </dl>
  );
}
