import { Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type Status, type TicketRow } from "../../api/client";
import { useHub } from "../../components/hub-context";
import { BOARD_COLUMNS, STATUS_LABEL } from "../../lib/labels";
import { useFilters } from "../../lib/use-filters";
import { usePoll } from "../../lib/use-poll";
import ProjectShell from "./ProjectShell";
import { NextTaskCard, OldestCard, StatusTabs, TaskRow } from "./TaskParts";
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
  const tabs = [{ key: "all", label: "All", count: active.total }, ...BOARD_COLUMNS.map((status) => ({ key: status, label: STATUS_LABEL[status], count: countOf(status) }))];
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
              <StatusTabs tabs={tabs} picked={picked} onPick={(tab) => filters.set({ tab: tab === "all" || tab === picked ? null : tab })} />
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
              {nextTask && <NextTaskCard title="Start here" ticket={nextTask} onOpen={() => openTicket(nextTask.code)} />}
              <OldestCard tickets={oldestTasks(active.tickets, OLDEST_SHOWN)} systemName={systemName} onOpen={openTicket} />
            </aside>
          )}
        </div>
      )}
    </ProjectShell>
  );
}
