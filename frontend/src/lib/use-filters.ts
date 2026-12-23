import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

const FILTER_KEYS = ["system", "type", "priority", "assignee", "reporter", "status", "q"] as const;

const split = (value: string | null) => (value ? value.split(",").filter(Boolean) : []);

export function useFilters() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation();

  function set(patch: Record<string, string | string[] | null>) {
    const isTicketOpen = !!params.get("selected");
    const isSelecting = "selected" in patch && !!patch.selected;
    // Opening a ticket adds a history entry so phone Back closes it; closing it steps back instead of adding another.
    if ("selected" in patch && !patch.selected && state?.openedTicket) {
      navigate(-1);
      return;
    }
    const nextParams = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      const joined = Array.isArray(value) ? value.join(",") : value;
      if (joined) nextParams.set(key, joined);
      else nextParams.delete(key);
    }
    if (!("page" in patch) && !("selected" in patch)) nextParams.delete("page");
    if (isSelecting && !isTicketOpen) setParams(nextParams, { state: { openedTicket: true } });
    // Switching tickets keeps the entry flag; any other change drops it so a later close replaces in place.
    else setParams(nextParams, { replace: true, state: isSelecting ? state : null });
  }

  function apiQuery(overrides: Record<string, string> = {}) {
    const q = new URLSearchParams();
    for (const key of [...FILTER_KEYS, "sort", "dir", "page"]) {
      const value = params.get(key);
      if (value) q.set(key, value);
    }
    for (const [key, value] of Object.entries(overrides)) q.set(key, value);
    return q;
  }

  const active = FILTER_KEYS.some((k) => k !== "status" && params.get(k));

  return {
    params,
    get: (k: string) => params.get(k),
    list: (k: string) => split(params.get(k)),
    set,
    apiQuery,
    hasFilters: active,
    clear: () => set(Object.fromEntries([...FILTER_KEYS, "sort", "dir"].map((k) => [k, null]))),
  };
}
