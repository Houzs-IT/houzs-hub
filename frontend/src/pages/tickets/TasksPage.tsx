import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type Status, type TicketRow } from "../../api/client";
import { TypeIcon } from "../../components/Bits";
import { useHub } from "../../components/hub-context";
import { AgeChip, PriorityMark, RepliedMark, StatusPill } from "../../components/TicketMarks";
import { fmtAgo } from "../../lib/format";
import { BOARD_COLUMNS, PRIORITY_LABEL, STATUS_LABEL, isReporterWaiting } from "../../lib/labels";
import { useFilters } from "../../lib/use-filters";
import { usePoll } from "../../lib/use-poll";
import ProjectShell from "./ProjectShell";
import { groupTasks, oldestTasks, pickNextTask } from "./task-order";

// Finished work loads on its own, so years of Done tickets cannot push active ones past the server's 200 cap.
const ACTIVE_PAGE_SIZE = 200;
const DONE_PAGE_SIZE = 50;
const OLDEST_SHOWN = 3;

interface TicketPage {
  tickets: TicketRow[];
  total: number;
}

interface Tasks {
  active: TicketPage;
  done: TicketPage;
}

interface TaskRowProps {
  ticket: TicketRow;
  systemName: string;
  isSelected: boolean;
  isSheetOpen: boolean;
  onOpen: () => void;
}

function TaskRow({ ticket, systemName, isSelected, isSheetOpen, onOpen }: TaskRowProps): JSX.Element {
  const wideOnly = isSheetOpen ? "hidden sm:max-lg:inline-flex" : "hidden sm:inline-flex";
  const wideColumns = isSheetOpen ? "sm:max-lg:grid-cols-[20px_minmax(0,1fr)_76px_132px_104px]" : "sm:grid-cols-[20px_minmax(0,1fr)_76px_132px_104px]";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={isSelected || undefined}
      className={`grid w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line-subtle px-4 py-2.5 text-left last:border-0 focus-visible:-outline-offset-2 ${wideColumns} ${
        isSelected ? "bg-primary-soft" : "hover:bg-surface-2"
      }`}
    >
      <TypeIcon type={ticket.type} size={18} />
      <span className="min-w-0">
        <span className="block break-words text-body-lg font-semibold text-ink">{ticket.title}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-ink-subtlest">
          <span className="whitespace-nowrap font-docno font-semibold text-accent">{ticket.code}</span>
          <span>{systemName}</span>
          <span className={isSheetOpen ? "sm:max-lg:hidden" : "sm:hidden"}>{STATUS_LABEL[ticket.status]}</span>
          {isReporterWaiting(ticket) && <RepliedMark />}
        </span>
      </span>
      <span className={wideOnly}>
        <PriorityMark priority={ticket.priority} />
      </span>
      <span className={wideOnly}>
        <StatusPill status={ticket.status} />
      </span>
      <span className="justify-self-end">
        <AgeChip createdAt={ticket.created_at} />
      </span>
    </button>
  );
}

function StatusTabs({ counts, picked, onPick }: { counts: [Status | "all", number][]; picked: Status | "all"; onPick: (tab: Status | "all") => void }): JSX.Element {
  return (
    <div role="group" aria-label="Show tickets by status" className="flex gap-1 overflow-x-auto border-b border-line px-2.5 [scrollbar-width:none]">
      {counts.map(([tab, count]) => (
        <button
          key={tab}
          type="button"
          aria-pressed={picked === tab}
          onClick={() => onPick(picked === tab ? "all" : tab)}
          className={`tap shrink-0 border-b-2 px-2 pb-2.5 pt-3 text-body font-semibold focus-visible:-outline-offset-2 ${picked === tab ? "border-primary text-ink" : "border-transparent text-ink-subtle hover:text-ink"}`}
        >
          {tab === "all" ? "All" : STATUS_LABEL[tab]}
          <span className="ml-1 text-meta text-ink-subtlest">{count}</span>
        </button>
      ))}
    </div>
  );
}

function NextTaskCard({ ticket, onOpen }: { ticket: TicketRow; onOpen: () => void }): JSX.Element {
  const reason = isReporterWaiting(ticket) ? "and the reporter has replied" : `and was submitted ${fmtAgo(ticket.created_at)}`;
  return (
    <section className="card px-4 py-3.5">
      <h2 className="mb-1.5 text-body-lg font-bold text-ink">Start here</h2>
      <p className="mb-2.5 break-words text-body text-ink-subtle">
        “{ticket.title}” is {PRIORITY_LABEL[ticket.priority].toLowerCase()} priority {reason}.
      </p>
      <button type="button" className="btn-primary px-3.5" onClick={onOpen}>
        Open ticket
      </button>
    </section>
  );
}

export default function TasksPage(): JSX.Element {
  const { version, systems } = useHub();
  const filters = useFilters();
  const [tasks, setTasks] = useState<Tasks | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([
      api<TicketPage>(`/tickets?assignee=me&status=active&page_size=${ACTIVE_PAGE_SIZE}`),
      api<TicketPage>(`/tickets?assignee=me&status=resolved&sort=updated&page_size=${DONE_PAGE_SIZE}`),
    ])
      .then(([active, done]) => {
        setTasks({ active, done });
        setError(null);
      })
      .catch((loadError: Error) => setError(loadError.message));
  }, []);
  useEffect(load, [load, version]);
  usePoll(load, 60_000);

  const active = tasks?.active ?? { tickets: [], total: 0 };
  const done = tasks?.done ?? { tickets: [], total: 0 };
  const countOf = (status: Status): number => (status === "resolved" ? done.total : active.tickets.filter((ticket) => ticket.status === status).length);
  const counts: [Status | "all", number][] = [["all", active.total], ...BOARD_COLUMNS.map((status): [Status, number] => [status, countOf(status)])];
  const picked = BOARD_COLUMNS.find((status) => status === filters.get("tab")) ?? "all";
  const groups = groupTasks(picked === "all" ? active.tickets : [...active.tickets, ...done.tickets].filter((ticket) => ticket.status === picked));

  const systemName = (code: string): string => systems.find((system) => system.code === code)?.name ?? code;
  const systemCount = new Set(active.tickets.map((ticket) => ticket.system_code)).size;
  const summary = tasks ? `${active.total} active ${active.total === 1 ? "ticket" : "tickets"}${systemCount ? ` in ${systemCount} ${systemCount === 1 ? "system" : "systems"}` : ""}` : undefined;

  const selected = filters.get("selected");
  const openTicket = (code: string): void => filters.set({ selected: code });
  const nextTask = pickNextTask(active.tickets);
  const shownPage = picked === "resolved" ? done : active;
  const isCut = tasks !== null && shownPage.total > shownPage.tickets.length;

  return (
    <ProjectShell view="My tasks" summary={summary} ticketCodes={groups.flatMap((group) => group.tickets.map((ticket) => ticket.code))}>
      {error && (
        <div role="alert" className="mb-3 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          {error}
        </div>
      )}
      {!tasks && !error && <div className="py-16 text-center text-sm text-ink-subtle">Loading...</div>}
      {tasks && (
        <div className={`grid grid-cols-[minmax(0,1fr)] items-start gap-4 ${selected ? "" : "xl:grid-cols-[minmax(0,1fr)_280px] 2xl:grid-cols-[minmax(0,1fr)_340px]"}`}>
          <section className="card overflow-hidden">
            <StatusTabs counts={counts} picked={picked} onPick={(tab) => filters.set({ tab: tab === "all" ? null : tab })} />
            {groups.map((group) => (
              <div key={group.status}>
                <h2 className="px-4 pb-1 pt-3 text-meta font-bold text-ink-subtle">
                  {STATUS_LABEL[group.status]} · {countOf(group.status)}
                </h2>
                {group.tickets.map((ticket) => (
                  <TaskRow
                    key={ticket.code}
                    ticket={ticket}
                    systemName={systemName(ticket.system_code)}
                    isSelected={selected === ticket.code}
                    isSheetOpen={selected !== null}
                    onOpen={() => openTicket(ticket.code)}
                  />
                ))}
              </div>
            ))}
            {groups.length === 0 && <p className="px-4 py-16 text-center text-sm text-ink-subtle">{picked === "all" ? "Nothing is assigned to you right now." : `You have no ${STATUS_LABEL[picked]} tickets.`}</p>}
            {isCut && (
              <p className="border-t border-line-subtle px-4 py-3 text-meta text-ink-subtle">
                Showing {shownPage.tickets.length} of {shownPage.total}.{" "}
                <Link className="font-semibold text-primary hover:underline" to={`/tickets?assignee=me${picked === "all" ? "" : `&status=${picked}`}`}>
                  See all in List
                </Link>
              </p>
            )}
          </section>
          {active.tickets.length > 0 && (
            <aside aria-label="Suggestions" className={`grid gap-4 ${selected ? "lg:hidden" : ""}`}>
              {nextTask && <NextTaskCard ticket={nextTask} onOpen={() => openTicket(nextTask.code)} />}
              <section className="card px-4 pb-1.5 pt-3.5">
                <h2 className="mb-1.5 text-body-lg font-bold text-ink">Oldest active</h2>
                {oldestTasks(active.tickets, OLDEST_SHOWN).map((ticket) => (
                  <button
                    key={ticket.code}
                    type="button"
                    onClick={() => openTicket(ticket.code)}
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
            </aside>
          )}
        </div>
      )}
    </ProjectShell>
  );
}
