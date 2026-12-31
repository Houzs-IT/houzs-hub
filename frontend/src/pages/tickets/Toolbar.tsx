import { Search, SlidersHorizontal } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Status } from "../../api/client";
import { ACTIVE, PRIORITIES, PRIORITY_LABEL, STATUSES, STATUS_LABEL, TYPES, TYPE_LABEL } from "../../lib/labels";
import { useFilters } from "../../lib/use-filters";
import { Avatar, PriorityIcon, TypeIcon } from "../../components/Bits";
import FilterButton from "../../components/FilterButton";
import { useHub } from "../../components/hub-context";

export function statusSelection(raw: string | null): Status[] {
  if (raw === "all") return [];
  if (!raw || raw === "active") return ACTIVE;
  return raw.split(",") as Status[];
}

export default function Toolbar({ showStatus = true, showAssignee = true }: { showStatus?: boolean; showAssignee?: boolean }) {
  const { me, users, systems } = useHub();
  const filters = useFilters();
  const [searchText, setSearchText] = useState(filters.get("q") ?? "");
  const [reporters, setReporters] = useState<string[]>([]);

  useEffect(() => {
    api<{ reporters: string[] }>("/tickets/reporters")
      .then((response) => setReporters(response.reporters))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const debounceTimer = setTimeout(() => {
      if ((filters.get("q") ?? "") !== searchText) filters.set({ q: searchText || null });
    }, 300);
    return () => clearTimeout(debounceTimer);
  }, [searchText]);

  useEffect(() => setSearchText(filters.get("q") ?? ""), [filters.get("q")]);

  const statusSel = statusSelection(filters.get("status"));
  const statusDefault = !filters.get("status");
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const activeFilterCount =
    ["system", "type", "priority", "assignee", "reporter"].filter((key) => filters.list(key).length).length + (showStatus && !statusDefault ? 1 : 0);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1 sm:flex-none">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle" />
        <input className="input block w-full pl-8 sm:w-56" data-kept={searchText === (filters.get("q") ?? "") ? "" : undefined} aria-label="Search tickets" placeholder="Search tickets" value={searchText} onChange={(event) => setSearchText(event.target.value)} />
      </div>
      <button className="btn-default sm:hidden" onClick={() => setIsFiltersOpen((open) => !open)} aria-expanded={isFiltersOpen}>
        <SlidersHorizontal className="h-4 w-4" /> Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}
      </button>
      {/* On phones the filters fold behind the Filters button; from sm up the wrapper disappears. */}
      <div className={`${isFiltersOpen ? "flex" : "hidden"} w-full flex-wrap items-center gap-2 sm:contents`}>
        <FilterButton
          label="System"
          options={systems.map((s) => ({ value: s.code, label: `${s.name} (${s.code})` }))}
          selected={filters.list("system")}
          onChange={(selectedValues) => filters.set({ system: selectedValues })}
        />
        <FilterButton
          label="Type"
          options={TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t], icon: <TypeIcon type={t} /> }))}
          selected={filters.list("type")}
          onChange={(selectedValues) => filters.set({ type: selectedValues })}
        />
        {showStatus && (
          <FilterButton
            label={statusDefault ? "Status: Active" : "Status"}
            isDefault={statusDefault}
            options={STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            selected={statusSel}
            onChange={(selectedStatuses) => {
              const isDefault = selectedStatuses.length === ACTIVE.length && ACTIVE.every((status) => selectedStatuses.includes(status));
              filters.set({ status: isDefault ? null : selectedStatuses.length ? selectedStatuses : "all" });
            }}
          />
        )}
        <FilterButton
          label="Priority"
          options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p], icon: <PriorityIcon priority={p} /> }))}
          selected={filters.list("priority")}
          onChange={(selectedValues) => filters.set({ priority: selectedValues })}
        />
        {showAssignee && (
          <FilterButton
            label="Assignee"
            options={[
              { value: "none", label: "Unassigned", icon: <Avatar name={null} size={20} /> },
              { value: "me", label: "Me", icon: <Avatar name={me.name} size={20} /> },
              ...users
                .filter((user) => user.id !== me.id)
                .map((user) => ({ value: String(user.id), label: user.name, icon: <Avatar name={user.name} size={20} /> })),
            ]}
            selected={filters.list("assignee")}
            onChange={(selectedValues) => filters.set({ assignee: selectedValues })}
          />
        )}
        {/* A name from a shared link stays listed even if no ticket carries it any more. */}
        <FilterButton
          label="Reporter"
          searchable
          options={[...new Set([...reporters, ...filters.list("reporter")])].map((reporter) => ({ value: reporter, label: reporter, icon: <Avatar name={reporter} size={20} /> }))}
          selected={filters.list("reporter")}
          onChange={(selectedValues) => filters.set({ reporter: selectedValues })}
        />
        {(filters.hasFilters || (showStatus && !statusDefault)) && (
          <button className="btn-subtle" onClick={filters.clear}>
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
}
