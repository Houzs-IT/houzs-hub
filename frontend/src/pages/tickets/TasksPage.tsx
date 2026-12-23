import { Search } from "lucide-react";
import * as m from "motion/react-m";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type Status, type TicketRow } from "../../api/client";
import { TypeIcon } from "../../components/Bits";
import { useHub } from "../../components/hub-context";
import { AgeChip, PriorityMark, RepliedMark, StatusPill } from "../../components/TicketMarks";
import { fmtAgo } from "../../lib/format";
import { BOARD_COLUMNS, PRIORITY_LABEL, STATUS_LABEL, isReporterWaiting } from "../../lib/labels";
import { TAB_LINE_TRANSITION } from "../../lib/motion-presets";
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
  onOpen: () => void;
}

function TaskRow({ ticket, systemName, isSelected, onOpen }: TaskRowProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={isSelected || undefined}
      className={`appear grid w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-x-2.5 border-b border-line-subtle px-4 py-2.5 text-left last:border-0 focus-visible:-outline-offset-2 sm:grid-cols-[20px_minmax(0,1fr)_76px_132px_104px] ${
        isSelected ? "bg-primary-soft" : "hover:bg-surface-2"
      }`}
    >
      <TypeIcon type={ticket.type} size={18} />
      <span className="min-w-0">
        <span className="block break-words text-body-lg font-semibold text-ink">{ticket.title}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-meta text-ink-subtlest">
          <span className="whitespace-nowrap font-docno font-semibold text-accent">{ticket.code}</span>
          <span>{systemName}</span>
          <span className="sm:hidden">{STATUS_LABEL[ticket.status]}</span>
          {isReporterWaiting(ticket) && <RepliedMark />}
        </span>
      </span>
      <span className="hidden sm:inline-flex">
        <PriorityMark priority={ticket.priority} />
      </span>
      <span className="hidden sm:inline-flex">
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
    <div role="group" aria-label="Show tickets by status" className="flex min-w-0 gap-4 overflow-x-auto [scrollbar-width:none] 2xl:shrink-0">
      {counts.map(([tab, count]) => (
        <button
          key={tab}
          type="button"
          aria-pressed={picked === tab}
          onClick={() => onPick(picked === tab ? "all" : tab)}
          className={`tap relative flex shrink-0 items-center gap-1.5 whitespace-nowrap py-3 text-body font-semibold focus-visible:-outline-offset-2 ${picked === tab ? "text-ink" : "text-ink-subtle hover:text-ink"}`}
        >
          {tab === "all" ? "All" : STATUS_LABEL[tab]}
          <span
            className={`min-w-[22px] rounded-full px-1.5 text-center text-meta font-semibold tabular-nums leading-[18px] transition-colors duration-200 ${picked === tab ? "bg-primary text-primary-on" : "bg-surface-2 text-ink-subtle"}`}
          >
            {count}
          </span>
          {picked === tab && <m.span aria-hidden layoutId="task-tab-line" layoutDependency={picked} transition={TAB_LINE_TRANSITION} className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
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
  const [searchText, setSearchText] = useState("");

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

  const systemName = (code: string): string => systems.find((system) => system.code === code)?.name ?? code;
  const query = searchText.trim().toLowerCase();
  const isMatch = (ticket: TicketRow): boolean => [ticket.title, ticket.code, ticket.reporter_name, systemName(ticket.system_code)].some((text) => text.toLowerCase().includes(query));
  const groups = groupTasks((picked === "all" ? active.tickets : [...active.tickets, ...done.tickets].filter((ticket) => ticket.status === picked)).filter(isMatch));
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
      {!tasks && !error && <div className="late py-16 text-center text-sm text-ink-subtle">Loading...</div>}
      {tasks && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_280px] 2xl:grid-cols-[minmax(0,1fr)_340px]">
          <section className="card overflow-hidden">
            <div className="mx-4 flex flex-col border-b border-line 2xl:flex-row 2xl:items-center 2xl:justify-between 2xl:gap-4">
              <StatusTabs counts={counts} picked={picked} onPick={(tab) => filters.set({ tab: tab === "all" ? null : tab })} />
              <label className="relative max-2xl:mb-3 max-2xl:border-t max-2xl:border-line max-2xl:pt-3 2xl:min-w-0 2xl:max-w-60 2xl:flex-1">
                <Search aria-hidden className="pointer-events-none absolute bottom-0 left-3 my-auto h-4 w-4 text-ink-subtlest max-2xl:top-3 2xl:top-0" />
                <input
                  type="search"
                  aria-label="Search tasks"
                  placeholder="Search tasks"
                  className="input h-8 w-full rounded-full pl-9"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                />
              </label>
            </div>
            {groups.map((group) => (
              <div key={group.status}>
                <h2 className="px-4 pb-1 pt-3 text-meta font-bold text-ink-subtle">
                  {STATUS_LABEL[group.status]} · {query ? group.tickets.length : countOf(group.status)}
                </h2>
                {group.tickets.map((ticket) => (
                  <TaskRow
                    key={ticket.code}
                    ticket={ticket}
                    systemName={systemName(ticket.system_code)}
                    isSelected={selected === ticket.code}
                    onOpen={() => openTicket(ticket.code)}
                  />
                ))}
              </div>
            ))}
            {groups.length === 0 && <p className="px-4 py-16 text-center text-sm text-ink-subtle">{query ? `No tasks match “${searchText.trim()}”.` : picked === "all" ? "Nothing is assigned to you right now." : `You have no ${STATUS_LABEL[picked]} tickets.`}</p>}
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
            <aside aria-label="Suggestions" className="appear grid gap-4">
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
