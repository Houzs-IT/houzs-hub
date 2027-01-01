import type { HealthReport, HealthStatus } from "../../api/client";
import { fmtDateTime } from "../../lib/format";
import type { Cell, Sheet } from "../billing/xlsx";

export type DetailStatus = HealthStatus | "not_measured";
type Cells = Record<string, string | number | boolean | null>;
export type Section<Row extends Cells> = { status: DetailStatus; summary: string; read_at: string | null; total: number; rows: Row[] };
export type JobRow = { name: string; status: DetailStatus; note: string; last_at: string | null; last_good_at: string | null };
export type TransferRow = {
  key: string;
  label: string;
  status: DetailStatus;
  note: string;
  handled_by: string;
  can_close: boolean;
  open: number | null;
  waiting: number | null;
  oldest_waiting_min: number | null;
  failed: number | null;
  refused: number | null;
  older: number | null;
  last_good_at: string | null;
};
export type TransferItem = { transfer: string; what: string; status: string; reason: string; at: string | null };
export type ErrorRow = { kind: string; place: string; message: string; count: number | null; people: number | null; last_at: string | null };
export type BackupRow = { name: string; status: DetailStatus; note: string; last_at: string | null };
export type DatabaseRow = { name: string; status: DetailStatus; value: string; note: string; read_at: string | null };
export type ServiceRow = { name: string; status: DetailStatus; value: string; note: string; last_at: string | null };
export type SignInRow = { who: string; kind: string; count: number | null; last_at: string | null };
export type SlowCallRow = {
  view: string;
  period: string;
  name: string;
  company: string;
  count: number | null;
  usual_ms: number | null;
  slow_ms: number | null;
  very_slow_ms: number | null;
  worst_ms: number | null;
  total_s: number | null;
  slow_share: string;
  database_ms: number | null;
  database_trips: string;
  failed: number | null;
};
export type MemoryHourRow = { from: string | null; status: DetailStatus; free_percent: number | null; overflow_percent: number | null; load: string; connections: number | null; note: string };
export type Sections = {
  jobs?: Section<JobRow>;
  transfers?: Section<TransferRow>;
  transfer_items?: Section<TransferItem>;
  errors?: Section<ErrorRow>;
  backups?: Section<BackupRow>;
  database?: Section<DatabaseRow>;
  services?: Section<ServiceRow>;
  sign_ins?: Section<SignInRow>;
  slow_server?: Section<SlowCallRow>;
  memory_hours?: Section<MemoryHourRow>;
};
export type SectionKey = Exclude<keyof Sections, "transfer_items">;
export type CloseRequest = { id: number; transfer: string; askedName: string; askedAt: string; state: "asked" | "done" | "failed" | "expired"; answeredAt: string | null; closed: number | null; error: string | null };
export type DetailsAnswer = { receivedAt: string | null; sections: Sections; requests: CloseRequest[] };

export const STATUS_LOOKS: Record<DetailStatus, { pill: string; label: string }> = {
  ok: { pill: "bg-loz-green text-loz-green-ink", label: "OK" },
  warning: { pill: "bg-loz-orange text-loz-orange-ink", label: "Warning" },
  critical: { pill: "bg-loz-red text-loz-red-ink", label: "Problem" },
  off: { pill: "bg-loz-grey text-loz-grey-ink", label: "Not set up" },
  not_measured: { pill: "bg-loz-grey text-loz-grey-ink", label: "Not measured" },
};
export const isWrong = (status: DetailStatus): boolean => status === "warning" || status === "critical";

// A figure the system could not read is not known to be wrong.
export const isUnread = (check: { status: HealthStatus; value: string; summary: string }): boolean =>
  check.status === "warning" && (check.value.toLowerCase() === "not measured" || /^could not (be (checked|read|measured)|read)\b/i.test(check.summary));

// Where each of the report's own checks is explained further down.
const SECTION_OF_CHECK: Record<string, SectionKey> = {
  jobs: "jobs",
  queues: "transfers",
  email: "transfers",
  crashes: "errors",
  backup: "backups",
  github_checks: "backups",
  ledger: "backups",
  db_load: "database",
  db_size: "database",
  db_memory: "database",
  services: "services",
  connections: "services",
  logins: "sign_ins",
};

export type Trouble = { key: string; status: DetailStatus; what: string; why: string; handledBy: string; section: SectionKey | null };

// What the hub itself found when it called the system from outside, whatever the system's own report says.
export type OutsideFault = "down" | "stuck" | null;
const OUTSIDE_FAULTS = {
  down: { what: "The system does not answer", why: "The hub called it from outside and got no good answer." },
  stuck: { what: "The database is stuck", why: "The system opens, but its database leaves questions unanswered, so screens fail now and then." },
};

const RANKS: Record<DetailStatus, number> = { off: 0, ok: 0, not_measured: 1, warning: 2, critical: 3 };

// A check and a transfer about the same thing. Houzs ERP files its emails under another name in the transfers.
const isSameThing = (checkKey: string, transferKey: string): boolean => transferKey === checkKey || (checkKey === "email" && transferKey === "email_outbox");

// Worst first. The transfers are named one by one, each with the people who handle it, in place of the one check on them
// all. That check stays when no transfer explains it. A check on one transfer is left out too, unless it says something worse.
export function listTroubles(report: HealthReport | null, sections: Sections, outsideFault: OutsideFault): Trouble[] {
  const outside = outsideFault ? [{ key: "outside", status: "critical", ...OUTSIDE_FAULTS[outsideFault], handledBy: "IT", section: null } satisfies Trouble] : [];
  const hasDetails = Object.keys(sections).length > 0;
  const fromTransfers = (sections.transfers?.rows ?? [])
    .filter((transfer) => isWrong(transfer.status) || transfer.status === "not_measured")
    .map((transfer): Trouble => ({ key: `transfer:${transfer.key}`, status: transfer.status, what: transfer.label, why: transfer.note, handledBy: transfer.handled_by, section: "transfers" }));
  const isToldByTransfer = (check: HealthReport["checks"][number]) =>
    (sections.transfers?.rows ?? []).some((transfer) => isSameThing(check.key, transfer.key) && RANKS[transfer.status] >= RANKS[isUnread(check) ? "not_measured" : check.status]);
  const fromChecks = (report?.checks ?? [])
    .filter((check) => isWrong(check.status) && !(check.key === "queues" && fromTransfers.length) && !isToldByTransfer(check))
    .map((check): Trouble => {
      const section = SECTION_OF_CHECK[check.key];
      return { key: `check:${check.key}`, status: isUnread(check) ? "not_measured" : check.status, what: check.label, why: check.summary, handledBy: hasDetails ? "IT" : "", section: section && sections[section] ? section : null };
    });
  const database = report?.db && !report.db.ok ? [{ key: "db", status: "critical", what: "Database", why: report.db.error ?? "did not answer", handledBy: hasDetails ? "IT" : "", section: null } satisfies Trouble] : [];
  return [...outside, ...database, ...fromChecks, ...fromTransfers].sort((first, second) => RANKS[second.status] - RANKS[first.status]);
}

export const countHidden = (transfer: TransferRow, items: TransferItem[]): number => Math.max(0, (transfer.open ?? 0) - items.filter((row) => row.transfer === transfer.key).length);

export function sayRequest(request: CloseRequest, system: string): string {
  const asker = request.askedName;
  if (request.state === "asked") return `Asked by ${asker}, ${fmtDateTime(request.askedAt)}. Waiting for ${system} to confirm, usually within 5 minutes.`;
  if (request.state === "done") return `${asker} marked ${request.closed ?? "them"} as dealt with. ${system} confirmed ${fmtDateTime(request.answeredAt)}.`;
  if (request.state === "failed") return `${system} could not mark them as dealt with: ${request.error ?? "no reason given"}. Try again.`;
  return `${system} did not answer within 30 minutes. Press again when it sends its report.`;
}

// The line at the top of a system's page. A figure nobody could read is never part of "All systems normal".
export function sayHeadline(report: HealthReport, outsideFault: OutsideFault, isStale: boolean): { look: "good" | "warned" | "bad" | "unknown"; words: string } {
  if (outsideFault) return { look: "bad", words: OUTSIDE_FAULTS[outsideFault].what };
  if (isStale) return { look: "unknown", words: "Not known now" };
  const unreadCount = report.checks.filter(isUnread).length;
  const wrongCount = report.checks.filter((check) => isWrong(check.status)).length - unreadCount;
  if (!report.ok) return { look: "bad", words: "Something needs attention" };
  if (wrongCount) return { look: "warned", words: `Working, but ${wrongCount === 1 ? "1 thing needs" : `${wrongCount} things need`} attention` };
  if (unreadCount) return { look: "unknown", words: `Nothing wrong found, but ${unreadCount === 1 ? "1 figure" : `${unreadCount} figures`} could not be read` };
  return { look: "good", words: "All systems normal" };
}

export const sayShown = (shown: number, total: number): string => (total > shown ? `Showing ${shown} of ${total}` : `${total} in all`);

const heads = (labels: string[]): Cell[] => labels.map((label) => ({ v: label, s: "head" }));
const sayTime = (iso: string | null) => (iso ? fmtDateTime(iso) : "");

const noteOf = (section: Section<Cells>): Cell[] => [{ v: section.read_at ? `Read ${sayTime(section.read_at)}. ${sayShown(section.rows.length, section.total)}.` : section.summary, s: "note" }];

export function buildErrorSheets(errors: Section<ErrorRow>): Sheet[] {
  return [{
    name: "Errors",
    widths: [18, 34, 70, 10, 10, 20],
    rows: [noteOf(errors), heads(["Kind", "Where", "Error", "Times", "Staff", "Last seen"]), ...errors.rows.map((row): Cell[] => [row.kind, row.place, row.message, row.count, row.people, sayTime(row.last_at)])],
  }];
}

// Each list the system sent, in its own order: one view over one period.
export function listCallViews(rows: SlowCallRow[]): { key: string; label: string; rows: SlowCallRow[] }[] {
  const views = new Map<string, SlowCallRow[]>();
  for (const row of rows) {
    const label = `${row.view}, ${row.period}`;
    views.set(label, [...(views.get(label) ?? []), row]);
  }
  return [...views].map(([label, viewRows]) => ({ key: label, label, rows: viewRows }));
}

export function buildCallSheets(calls: Section<SlowCallRow>): Sheet[] {
  return [{
    name: "Calls",
    widths: [26, 14, 50, 14, 10, 12, 14, 14, 12, 12, 12, 14, 14, 10],
    rows: [
      noteOf(calls),
      heads(["List", "Period", "Call", "Company", "Times", "Usual ms", "Slow 1 in 20 ms", "Slow 1 in 100 ms", "Worst ms", "Total s", "Over 3 s", "Database ms", "Database trips", "Failed"]),
      ...calls.rows.map((row): Cell[] => [row.view, row.period, row.name, row.company, row.count, row.usual_ms, row.slow_ms, row.very_slow_ms, row.worst_ms, row.total_s, row.slow_share, row.database_ms, row.database_trips, row.failed]),
    ],
  }];
}

export function buildTransferSheets(transfers: Section<TransferRow>, items: Section<TransferItem> | undefined): Sheet[] {
  const labels = new Map(transfers.rows.map((row) => [row.key, row.label]));
  return [
    {
      name: "Transfers",
      widths: [32, 14, 12, 12, 12, 14, 20, 60],
      rows: [
        noteOf(transfers),
        heads(["Transfer", "Status", "Not sent", "Refused", "Waiting", "Handled by", "Last arrived", "Note"]),
        ...transfers.rows.map((row): Cell[] => [row.label, STATUS_LOOKS[row.status].label, row.open, row.refused, row.waiting, row.handled_by, sayTime(row.last_good_at), row.note]),
      ],
    },
    {
      name: "Not sent",
      widths: [32, 34, 14, 70, 20],
      rows: [...(items ? [noteOf(items)] : []), heads(["Transfer", "What", "Status", "Reason", "When"]), ...(items?.rows ?? []).map((row): Cell[] => [labels.get(row.transfer) ?? row.transfer, row.what, row.status, row.reason, sayTime(row.at)])],
    },
  ];
}
