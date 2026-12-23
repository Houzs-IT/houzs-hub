import { Clock, MessageSquare } from "lucide-react";
import type { Priority, Status } from "../api/client";
import { fmtAgo, fmtDateTime } from "../lib/format";
import { PRIORITY_DOT_STYLE, PRIORITY_LABEL, STATUS_DOT_STYLE, STATUS_LABEL, STATUS_STYLE } from "../lib/labels";

export function StatusPill({ status }: { status: Status }): JSX.Element {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-[9px] py-[3px] text-meta font-semibold ${STATUS_STYLE[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function StatusMark({ status }: { status: Status }): JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line px-2 py-0.5 text-meta font-semibold text-ink-subtle">
      <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_STYLE[status]}`} />
      {STATUS_LABEL[status]}
    </span>
  );
}

export function PriorityMark({ priority }: { priority: Priority }): JSX.Element {
  return (
    <span className="inline-flex items-center gap-1.5 text-meta font-semibold text-ink-subtle">
      <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT_STYLE[priority]}`} />
      {PRIORITY_LABEL[priority]}
    </span>
  );
}

export function AgeChip({ createdAt }: { createdAt: string }): JSX.Element {
  return (
    <span
      title={`Time since it was submitted, ${fmtDateTime(createdAt)}`}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-line px-[7px] py-0.5 text-meta font-semibold text-ink-subtle"
    >
      <Clock aria-hidden className="h-[13px] w-[13px]" /> {fmtAgo(createdAt)}
    </span>
  );
}

export function RepliedMark({ isIconOnly = false }: { isIconOnly?: boolean }): JSX.Element {
  return (
    <span title="The reporter replied" className="inline-flex shrink-0 items-center gap-1 text-meta font-semibold text-primary">
      <MessageSquare aria-hidden className={isIconOnly ? "h-[15px] w-[15px]" : "h-[13px] w-[13px]"} />
      <span className={isIconOnly ? "sr-only" : ""}>Replied</span>
    </span>
  );
}
