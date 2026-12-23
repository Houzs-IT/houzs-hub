import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Status, type TicketRow } from "../../api/client";
import { Avatar } from "../../components/Bits";
import { useHub } from "../../components/hub-context";
import { fmtAgo } from "../../lib/format";
import { ACTIVE, STATUSES, STATUS_LABEL } from "../../lib/labels";
import { useFilters } from "../../lib/use-filters";
import { usePoll } from "../../lib/use-poll";
import ProjectShell from "./ProjectShell";
import { NextTaskCard, OldestCard, StatusTabs, TaskRow } from "./TaskParts";
import Toolbar from "./Toolbar";

const PAGE_SIZE = 50;
const OLDEST_SHOWN = 3;

const SORTS = [
  { key: "queue", label: "Status", firstDir: "asc" },
  { key: "priority", label: "Priority", firstDir: "asc" },
  { key: "assignee", label: "Assignee", firstDir: "asc" },
  { key: "created", label: "Created", firstDir: "desc" },
  { key: "updated", label: "Updated", firstDir: "desc" },
  { key: "key", label: "Key", firstDir: "asc" },
] as const;

interface TicketPage {
  tickets: TicketRow[];
  total: number;
  status_counts?: Partial<Record<Status, number>>;
}

interface ListData {
  page: TicketPage;
  unassigned: TicketRow | null;
  oldest: TicketRow[];
}

function groupByStatus(tickets: TicketRow[]): { status: Status; tickets: TicketRow[] }[] {
  return STATUSES.map((status) => ({ status, tickets: tickets.filter((ticket) => ticket.status === status) })).filter((group) => group.tickets.length > 0);
}

function TicketOwner({ ticket, onPickUp }: { ticket: TicketRow; onPickUp: () => void }): JSX.Element {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-meta font-semibold text-ink-subtle">
      <Avatar name={ticket.assignee_name} size={20} />
      {!ticket.assignee_id && ACTIVE.includes(ticket.status) ? (
        <button
          type="button"
          className="tap rounded text-primary hover:underline [@media(hover:none)]:-my-3"
          onClick={(event) => {
            event.stopPropagation();
            onPickUp();
          }}
        >
          Pick up
        </button>
      ) : (
        <span className="truncate">{ticket.assignee_name ?? "Unassigned"}</span>
      )}
    </span>
  );
}

export default function ListPage(): JSX.Element {
  const { version, refresh, systems } = useHub();
  const filters = useFilters();
  const [listData, setListData] = useState<ListData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sort = SORTS.find((option) => option.key === filters.get("sort")) ?? SORTS[0];
  const dir = filters.get("dir") ?? "desc";
  const isGrouped = sort.key === "queue";
  const pickedStatus = filters.get("status") ?? "active";
  const pageQuery = filters.apiQuery({ page_size: String(PAGE_SIZE), counts: "1", status: pickedStatus, sort: sort.key }).toString();
  const oldestQuery = filters.apiQuery({ page: "1", page_size: String(OLDEST_SHOWN), status: "active", sort: "created", dir: "asc" }).toString();
  const unassignedQuery = filters.get("assignee") ? null : filters.apiQuery({ page: "1", page_size: "1", status: "open", assignee: "none", sort: "queue" }).toString();

  const latestQuery = useRef(pageQuery);
  latestQuery.current = pageQuery;
  const load = useCallback(() => {
    Promise.all([
      api<TicketPage>(`/tickets?${pageQuery}`),
      api<TicketPage>(`/tickets?${oldestQuery}`),
      unassignedQuery ? api<TicketPage>(`/tickets?${unassignedQuery}`) : null,
    ])
      .then(([page, oldest, unassigned]) => {
        if (latestQuery.current !== pageQuery) return;
        setListData({ page, oldest: oldest.tickets, unassigned: unassigned?.tickets[0] ?? null });
        setError(null);
      })
      .catch((loadError: Error) => setError(loadError.message));
  }, [pageQuery, oldestQuery, unassignedQuery]);
  useEffect(load, [load, version]);
  usePoll(load, 60_000);

  async function pickUp(code: string): Promise<void> {
    try {
      await api(`/tickets/${code}/pickup`, { method: "POST" });
      refresh();
    } catch (pickUpError) {
      setError((pickUpError as Error).message);
    }
  }

  const countOf = (statuses: Status[]): number => statuses.reduce((sum, status) => sum + (listData?.page.status_counts?.[status] ?? 0), 0);
  const activeCount = countOf(ACTIVE);
  const tabs = [
    { key: "active", label: "Active", count: activeCount },
    ...STATUSES.map((status) => ({ key: status, label: STATUS_LABEL[status], count: countOf([status]) })),
    { key: "all", label: "All", count: countOf(STATUSES) },
  ];
  if (!tabs.some((tab) => tab.key === pickedStatus)) {
    const linkedStatuses = STATUSES.filter((status) => pickedStatus.split(",").includes(status));
    tabs.unshift({ key: pickedStatus, label: linkedStatuses.map((status) => STATUS_LABEL[status]).join(" + "), count: countOf(linkedStatuses) });
  }

  const tickets = listData?.page.tickets ?? [];
  const total = listData?.page.total ?? 0;
  const pageNumber = Number(filters.get("page") ?? 1);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const selected = filters.get("selected");
  const systemName = (code: string): string => systems.find((system) => system.code === code)?.name ?? code;
  const openTicket = (code: string): void => filters.set({ selected: code });
  const unassigned = listData?.unassigned;

  const renderRow = (ticket: TicketRow): JSX.Element => (
    <TaskRow
      key={ticket.code}
      ticket={ticket}
      systemName={systemName(ticket.system_code)}
      isSelected={selected === ticket.code}
      onOpen={() => openTicket(ticket.code)}
      details={
        <>
          <span>From {ticket.reporter_name}</span>
          <span>Updated {fmtAgo(ticket.updated_at)}</span>
        </>
      }
      owner={<TicketOwner ticket={ticket} onPickUp={() => pickUp(ticket.code)} />}
    />
  );

  return (
    <ProjectShell view="List" summary={listData ? `${activeCount} active ${activeCount === 1 ? "ticket" : "tickets"} across the whole team` : undefined} ticketCodes={tickets.map((ticket) => ticket.code)}>
      {error && (
        <div role="alert" className="mb-3 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          {error}
        </div>
      )}
      {!listData && !error && <div className="late py-16 text-center text-sm text-ink-subtle">Loading...</div>}
      {listData && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_260px]">
          <section className="card">
            <div className="mx-4 border-b border-line">
              <StatusTabs tabs={tabs} picked={pickedStatus} onPick={(tab) => filters.set({ status: tab === "active" || tab === pickedStatus ? null : tab })} />
            </div>
            <div className="relative z-20 border-b border-line px-4 py-3">
              <Toolbar>
                <div className="flex items-center gap-2 max-sm:w-full">
                  <select
                    aria-label="Sort by"
                    className="input h-9 max-sm:flex-1"
                    value={sort.key}
                    onChange={(event) => {
                      const next = SORTS.find((option) => option.key === event.target.value) ?? SORTS[0];
                      filters.set(next.key === "queue" ? { sort: null, dir: null } : { sort: next.key, dir: next.firstDir });
                    }}
                  >
                    {SORTS.map((option) => (
                      <option key={option.key} value={option.key}>
                        Sort: {option.label}
                      </option>
                    ))}
                  </select>
                  {!isGrouped && (
                    <button
                      type="button"
                      className="btn-default h-9 px-2.5"
                      onClick={() => filters.set({ dir: dir === "desc" ? "asc" : "desc" })}
                      aria-label={dir === "desc" ? "Sorted descending, switch to ascending" : "Sorted ascending, switch to descending"}
                    >
                      {dir === "desc" ? <ArrowDown className="h-4 w-4" /> : <ArrowUp className="h-4 w-4" />}
                    </button>
                  )}
                </div>
              </Toolbar>
            </div>
            <div className="overflow-hidden rounded-b-[10px]">
              {isGrouped
                ? groupByStatus(tickets).map((group) => (
                    <div key={group.status}>
                      <h2 className="px-4 pb-1 pt-3 text-meta font-bold text-ink-subtle">
                        {STATUS_LABEL[group.status]} · {countOf([group.status])}
                      </h2>
                      {group.tickets.map(renderRow)}
                    </div>
                  ))
                : tickets.map(renderRow)}
              {tickets.length === 0 && <p className="px-4 py-16 text-center text-sm text-ink-subtle">No tickets match these filters.</p>}
            </div>
            {pageCount > 1 && (
              <div className="flex items-center justify-between border-t border-line-subtle px-4 py-2 text-meta text-ink-subtle">
                <span>{total} tickets</span>
                <div className="flex items-center gap-1">
                  <button className="btn-subtle px-2" aria-label="Previous page" disabled={pageNumber <= 1} onClick={() => filters.set({ page: String(pageNumber - 1) })}>
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="px-2">
                    {pageNumber} / {pageCount}
                  </span>
                  <button className="btn-subtle px-2" aria-label="Next page" disabled={pageNumber >= pageCount} onClick={() => filters.set({ page: String(pageNumber + 1) })}>
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </section>
          {listData.oldest.length > 0 && (
            <aside aria-label="Suggestions" className="appear grid gap-4">
              {unassigned && <NextTaskCard title="Nobody has this yet" ticket={unassigned} onOpen={() => openTicket(unassigned.code)} />}
              <OldestCard tickets={listData.oldest} systemName={systemName} onOpen={openTicket} />
            </aside>
          )}
        </div>
      )}
    </ProjectShell>
  );
}
