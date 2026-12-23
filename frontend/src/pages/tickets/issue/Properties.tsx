import { ExternalLink, Mail, Phone } from "lucide-react";
import type { ReactNode } from "react";
import type { Status, TicketFull, User } from "../../../api/client";
import { Avatar, TypeIcon } from "../../../components/Bits";
import { PriorityMark, StatusPill } from "../../../components/TicketMarks";
import { fmtDateTime } from "../../../lib/format";
import { PRIORITIES, PRIORITY_DOT_STYLE, PRIORITY_LABEL, STATUSES, STATUS_DOT_STYLE, STATUS_LABEL, TYPES, TYPE_LABEL } from "../../../lib/labels";
import { FieldMenu, ModuleField } from "./Fields";

const CONTACT_LINK = "tap inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md border border-line px-2 text-meta font-medium text-primary hover:border-primary/50";

function PropertyRow({ label, className = "", children }: { label: string; className?: string; children: ReactNode }): JSX.Element {
  return (
    <div className={`grid min-h-[38px] grid-cols-[96px_minmax(0,1fr)] items-center text-body ${className}`}>
      <span className="text-ink-subtlest">{label}</span>
      {children}
    </div>
  );
}

const dot = (style: string): JSX.Element => <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${style}`} />;

interface TicketPropertiesProps {
  ticket: TicketFull;
  people: User[];
  modules: string[];
  disabled: boolean;
  isPaired: boolean;
  canAssignToMe: boolean;
  onAssign: (assigneeId: number | null) => void;
  onAssignToMe: () => void;
  onChange: (changes: Record<string, unknown>) => void;
}

function ReporterRows({ ticket }: { ticket: TicketFull }): JSX.Element {
  return (
    <>
      <PropertyRow label="Reporter">
        <div className="flex min-w-0 items-center gap-2 px-2 py-1 font-semibold text-ink">
          <Avatar name={ticket.reporterName} size={24} />
          <span className="min-w-0 break-words leading-[1.3]">
            {ticket.reporterName}
            {ticket.reporterDepartment && <span className="block text-meta font-normal text-ink-subtlest">{ticket.reporterDepartment}</span>}
          </span>
        </div>
      </PropertyRow>
      {(ticket.reporterPhone || ticket.reporterEmail) && (
        <div className="mb-1.5 ml-[104px] mt-0.5 flex flex-wrap gap-1.5">
          {ticket.reporterPhone && (
            <a
              className={CONTACT_LINK}
              href={`https://wa.me/${ticket.reporterPhone.replace(/\D/g, "").replace(/^0/, "60")}`}
              title="Open in WhatsApp"
              aria-label={`WhatsApp ${ticket.reporterPhone}`}
              target="_blank"
              rel="noreferrer"
            >
              <Phone className="h-3 w-3" /> {ticket.reporterPhone}
            </a>
          )}
          {ticket.reporterEmail && (
            <a className={CONTACT_LINK} href={`mailto:${ticket.reporterEmail}`}>
              <Mail className="h-3 w-3 shrink-0" /> <span className="break-all">{ticket.reporterEmail}</span>
            </a>
          )}
        </div>
      )}
    </>
  );
}

export function TicketProperties({ ticket, people, modules, disabled, isPaired, canAssignToMe, onAssign, onAssignToMe, onChange }: TicketPropertiesProps): JSX.Element {
  const assignee = people.find((person) => person.id === ticket.assigneeId);
  const pairedRow = isPaired ? "sm:grid-cols-[56px_minmax(0,1fr)]" : "";
  return (
    <div>
      <PropertyRow label="Status">
        <FieldMenu<Status>
          label="Status"
          value={ticket.status}
          disabled={disabled}
          choices={STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status], mark: dot(STATUS_DOT_STYLE[status]) }))}
          onPick={(status) => onChange({ status })}
        >
          <StatusPill status={ticket.status} />
        </FieldMenu>
      </PropertyRow>
      <PropertyRow label="Assignee">
        <FieldMenu<number | null>
          label="Assignee"
          value={ticket.assigneeId}
          disabled={disabled}
          choices={[
            { value: null, label: "Unassigned", mark: <Avatar name={null} size={20} /> },
            ...people.map((person) => ({ value: person.id, label: person.name, mark: <Avatar name={person.name} size={20} /> })),
          ]}
          onPick={onAssign}
        >
          <Avatar name={assignee?.name} size={24} />
          <span className={`truncate ${assignee ? "" : "text-ink-subtlest"}`}>{assignee?.name ?? "Unassigned"}</span>
        </FieldMenu>
      </PropertyRow>
      {canAssignToMe && (
        <button type="button" className="tap ml-[104px] text-meta font-medium text-primary hover:underline disabled:opacity-50" disabled={disabled} onClick={onAssignToMe}>
          Assign to me
        </button>
      )}
      <div className={isPaired ? "sm:grid sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] sm:gap-x-3" : ""}>
        <PropertyRow label="Priority">
          <FieldMenu
            label="Priority"
            value={ticket.priority}
            disabled={disabled}
            choices={PRIORITIES.map((priority) => ({ value: priority, label: PRIORITY_LABEL[priority], mark: dot(PRIORITY_DOT_STYLE[priority]) }))}
            onPick={(priority) => onChange({ priority })}
          >
            <PriorityMark priority={ticket.priority} />
          </FieldMenu>
        </PropertyRow>
        <PropertyRow label="Type" className={pairedRow}>
          <FieldMenu
            label="Type"
            value={ticket.type}
            disabled={disabled}
            align="right"
            choices={TYPES.map((type) => ({ value: type, label: TYPE_LABEL[type], mark: <TypeIcon type={type} /> }))}
            onPick={(type) => onChange({ type })}
          >
            <TypeIcon type={ticket.type} size={18} />
            <span className="truncate">{TYPE_LABEL[ticket.type]}</span>
          </FieldMenu>
        </PropertyRow>
        <PropertyRow label="System">
          <span className="truncate px-2 font-semibold text-ink" title={ticket.system_name}>
            {ticket.system_name}
          </span>
        </PropertyRow>
        <PropertyRow label="Module" className={pairedRow}>
          <ModuleField key={ticket.module ?? ""} value={ticket.module} options={modules} disabled={disabled} onSave={(module) => onChange({ module })} />
        </PropertyRow>
      </div>
      <ReporterRows ticket={ticket} />
      {ticket.pageUrl && (
        <PropertyRow label="Page">
          <a className="tap block break-all px-2 py-1.5 font-medium text-primary hover:underline" href={ticket.pageUrl} target="_blank" rel="noreferrer">
            {ticket.pageUrl.replace(/^https?:\/\//, "")}
            <ExternalLink aria-hidden className="ml-1 inline h-3 w-3 align-[-1px]" />
          </a>
        </PropertyRow>
      )}
      {ticket.legacyCode && (
        <PropertyRow label="Sheet ID">
          <span className="px-2 font-semibold text-ink">{ticket.legacyCode}</span>
        </PropertyRow>
      )}
    </div>
  );
}

export function TicketDates({ ticket }: { ticket: TicketFull }): JSX.Element {
  const entries: { label: string; at: string | null; dotStyle: string }[] = [
    // Tickets from before occurred_at defaulted to submission time fall back to it here too.
    { label: "Occurred", at: ticket.occurredAt ?? ticket.createdAt, dotStyle: STATUS_DOT_STYLE.open },
    { label: "Submitted", at: ticket.createdAt, dotStyle: STATUS_DOT_STYLE.open },
    { label: "Picked up", at: ticket.pickedUpAt, dotStyle: STATUS_DOT_STYLE.in_progress },
    { label: "Done", at: ticket.resolvedAt, dotStyle: STATUS_DOT_STYLE.resolved },
    { label: "Closed", at: ticket.closedAt, dotStyle: STATUS_DOT_STYLE.closed },
    { label: "Last updated", at: ticket.updatedAt, dotStyle: "bg-primary" },
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
      {entries
        .filter((entry) => entry.at)
        .map((entry) => (
          <div key={entry.label}>
            <dt className="flex items-center gap-1.5 text-meta text-ink-subtlest">
              {dot(entry.dotStyle)} {entry.label}
            </dt>
            <dd className="ml-3.5 mt-0.5 text-body font-semibold tabular-nums text-ink">{fmtDateTime(entry.at)}</dd>
          </div>
        ))}
    </dl>
  );
}
