import * as m from "motion/react-m";
import type { ReactNode } from "react";
import type { TicketRow } from "../../api/client";
import { Avatar, TypeIcon } from "../../components/Bits";
import { AgeChip, PriorityMark, RepliedMark, StatusPill } from "../../components/TicketMarks";
import { fmtAgo } from "../../lib/format";
import { PRIORITY_LABEL, STATUS_LABEL, isReporterWaiting } from "../../lib/labels";
import { TAB_LINE_TRANSITION } from "../../lib/motion-presets";

const TASK_COLUMNS = "sm:grid-cols-[20px_minmax(0,1fr)_76px_132px_104px]";
const OWNED_COLUMNS = `${TASK_COLUMNS} xl:grid-cols-[20px_minmax(0,1fr)_76px_132px_140px_104px]`;

interface TaskRowProps {
  ticket: TicketRow;
  systemName: string;
  isSelected: boolean;
  onOpen: () => void;
  details?: ReactNode;
  owner?: ReactNode;
}

export function TaskRow({ ticket, systemName, isSelected, onOpen, details, owner }: TaskRowProps): JSX.Element {
  return (
    <div
      onClick={(event) => {
        event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
        onOpen();
      }}
      className={`appear grid w-full cursor-pointer grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line-subtle px-4 py-2.5 text-left last:border-0 has-[[data-open]:focus-visible]:outline has-[[data-open]:focus-visible]:outline-2 has-[[data-open]:focus-visible]:-outline-offset-2 has-[[data-open]:focus-visible]:outline-primary ${
        owner ? OWNED_COLUMNS : TASK_COLUMNS
      } ${isSelected ? "bg-primary-soft" : "hover:bg-surface-2"}`}
    >
      <TypeIcon type={ticket.type} size={18} />
      <div className="min-w-0">
        <button type="button" data-open aria-current={isSelected || undefined} className="block w-full break-words text-left text-body-lg font-semibold text-ink outline-none focus-visible:outline-none">
          {ticket.title}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-ink-subtlest">
          <span className="whitespace-nowrap font-docno font-semibold text-accent">{ticket.code}</span>
          <span>{systemName}</span>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            From
            <Avatar name={ticket.reporter_name} size={18} />
            <span className="min-w-0 break-words">{ticket.reporter_name}</span>
          </span>
          {details}
          <span className="sm:hidden">{STATUS_LABEL[ticket.status]}</span>
          {isReporterWaiting(ticket) && <RepliedMark />}
          {owner && <span className="xl:hidden">{owner}</span>}
        </div>
      </div>
      <span className="hidden sm:inline-flex">
        <PriorityMark priority={ticket.priority} />
      </span>
      <span className="hidden sm:inline-flex">
        <StatusPill status={ticket.status} />
      </span>
      {owner && <span className="hidden min-w-0 xl:block">{owner}</span>}
      <span className="justify-self-end">
        <AgeChip createdAt={ticket.created_at} />
      </span>
    </div>
  );
}

export interface StatusTab {
  key: string;
  label: string;
  count: number;
}

export function StatusTabs({ tabs, picked, onPick }: { tabs: StatusTab[]; picked: string; onPick: (tab: string) => void }): JSX.Element {
  return (
    <div role="group" aria-label="Show tickets by status" className="flex min-w-0 gap-3.5 overflow-x-auto [scrollbar-width:none] 2xl:shrink-0">
      {tabs.map((tab) => (
        <button
          key={tab.key}
          type="button"
          aria-pressed={picked === tab.key}
          onClick={() => onPick(tab.key)}
          className={`tap relative flex shrink-0 items-center gap-1.5 whitespace-nowrap py-3 text-body font-semibold focus-visible:-outline-offset-2 ${picked === tab.key ? "text-ink" : "text-ink-subtle hover:text-ink"}`}
        >
          {tab.label}
          <span
            className={`min-w-[22px] rounded-full px-1.5 text-center text-meta font-semibold tabular-nums leading-[18px] transition-colors duration-200 ${picked === tab.key ? "bg-primary text-primary-on" : "bg-surface-2 text-ink-subtle"}`}
          >
            {tab.count}
          </span>
          {picked === tab.key && <m.span aria-hidden layoutId="task-tab-line" layoutDependency={picked} transition={TAB_LINE_TRANSITION} className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
        </button>
      ))}
    </div>
  );
}

export function NextTaskCard({ title, ticket, onOpen }: { title: string; ticket: TicketRow; onOpen: () => void }): JSX.Element {
  const reason = isReporterWaiting(ticket) ? `and ${ticket.reporter_name} has replied` : `and was submitted by ${ticket.reporter_name} ${fmtAgo(ticket.created_at)}`;
  return (
    <section className="card px-4 py-3.5">
      <h2 className="mb-1.5 text-body-lg font-bold text-ink">{title}</h2>
      <p className="mb-2.5 break-words text-body text-ink-subtle">
        “{ticket.title}” is {PRIORITY_LABEL[ticket.priority].toLowerCase()} priority {reason}.
      </p>
      <button type="button" className="btn-primary px-3.5" onClick={onOpen}>
        Open ticket
      </button>
    </section>
  );
}

export function OldestCard({ tickets, systemName, onOpen }: { tickets: TicketRow[]; systemName: (code: string) => string; onOpen: (code: string) => void }): JSX.Element {
  return (
    <section className="card px-4 pb-1.5 pt-3.5">
      <h2 className="mb-1.5 text-body-lg font-bold text-ink">Oldest active</h2>
      {tickets.map((ticket) => (
        <button
          key={ticket.code}
          type="button"
          onClick={() => onOpen(ticket.code)}
          className="group flex w-full items-center gap-3 border-t border-line-subtle py-2 text-left text-body font-semibold text-ink"
        >
          <span className="min-w-0 flex-1 break-words group-hover:text-primary">
            {ticket.title}
            <span className="block text-meta font-normal text-ink-subtlest">
              {systemName(ticket.system_code)} · {STATUS_LABEL[ticket.status]}
            </span>
          </span>
          <AgeChip createdAt={ticket.created_at} />
        </button>
      ))}
    </section>
  );
}
