import { KanbanSquare, List } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { prefersReducedMotion } from "./board-motion";
import { useFilters } from "../../lib/use-filters";
import IssueView from "./issue/IssueView";
import { useHub } from "../../components/hub-context";
import Toolbar from "./Toolbar";

const DRAWER_OUT_MS = 130;

export default function ProjectShell({
  view,
  summary,
  ticketCodes,
  children,
  showStatus = true,
  showAssignee = true,
}: {
  view: "List" | "Board" | "My queue";
  summary?: string;
  ticketCodes: string[];
  children: ReactNode;
  showStatus?: boolean;
  showAssignee?: boolean;
}) {
  const filters = useFilters();
  const { systems } = useHub();
  const isBoard = view === "Board";
  // Opened from a system in the sidebar: the system names the page and the view moves to the eyebrow.
  const systemCodes = filters.list("system");
  const system = view !== "My queue" && systemCodes.length === 1 ? systems.find((candidate) => candidate.code === systemCodes[0]) : undefined;
  const { search } = useLocation();
  const selected = filters.get("selected");
  const keep = new URLSearchParams(search);
  keep.delete("selected");
  keep.delete("page");
  const qs = keep.toString() ? `?${keep}` : "";
  // My queue's "assigned to me" lives in code, not the URL, so carry it over to the Board.
  const boardKeep = new URLSearchParams(keep);
  if (view === "My queue") boardKeep.set("assignee", "me");
  const boardQs = boardKeep.toString() ? `?${boardKeep}` : "";

  const drawerRef = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closePanel = (): void => filters.set({ selected: null });
  const step = (direction: -1 | 1): void => {
    const position = ticketCodes.indexOf(selected ?? "");
    const next = position < 0 ? 0 : (position + direction + ticketCodes.length) % ticketCodes.length;
    filters.set({ selected: ticketCodes[next] ?? null });
  };
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;

  const [shownCode, setShownCode] = useState<string | null>(selected);
  if (selected && selected !== shownCode) setShownCode(selected);
  const isClosing = !selected && shownCode !== null;
  useEffect(() => {
    if (!isClosing) return;
    const done = setTimeout(() => setShownCode(null), prefersReducedMotion() ? 0 : DRAWER_OUT_MS);
    return () => clearTimeout(done);
  }, [isClosing]);

  // Focus moves into the panel on open and back to the opener on close; switching tickets leaves it put.
  const isOpen = Boolean(selected);
  useEffect(() => {
    if (!isOpen) {
      opener.current?.focus({ preventScroll: true });
      opener.current = null;
      return;
    }
    if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    drawerRef.current?.focus({ preventScroll: true });
  }, [isOpen]);

  // Escape closes the drawer, unless a menu, the delete dialog or a text field should get it first.
  useEffect(() => {
    if (!selected) return;
    function closeOnEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      const isInField = event.target instanceof HTMLElement && event.target.closest("input, textarea, select, [contenteditable]");
      if (isInField || document.querySelector("dialog[open], [role=menu], [role=listbox], [aria-modal=true]")) return;
      closePanelRef.current();
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [selected]);

  const tab = ({ isActive }: { isActive: boolean }) =>
    `tap flex items-center gap-1.5 whitespace-nowrap rounded px-3.5 py-1.5 text-label font-semibold uppercase tracking-wider transition-colors duration-150 ${
      isActive ? "bg-primary text-primary-on shadow-sm" : "text-ink-subtle hover:bg-primary-soft hover:text-primary"
    }`;

  return (
    <div className={`relative flex h-full overflow-hidden ${isBoard ? "ticket-tones" : ""}`}>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phones shrink the title so the List/Board switch shares its row. */}
        <div className={`px-4 pt-4 md:px-8 ${isBoard ? "sm:pt-5" : "sm:pt-6"}`}>
          <div className={`flex justify-between gap-3 ${isBoard ? "items-start" : "flex-wrap items-end"}`}>
            {isBoard ? (
              <div className="min-w-0">
                <h1 className="text-display-sm font-extrabold leading-[1.45] tracking-tight text-ink">{system?.name ?? view}</h1>
                <p className="min-h-[19px] text-body text-ink-subtle">{summary}</p>
              </div>
            ) : (
              <div>
                <div className="eyebrow">Houzs Hub · Tickets{system && ` · ${view}`}</div>
                <h1 className="text-heading-lg font-extrabold tracking-tight text-ink sm:mt-1 sm:text-display">{system?.name ?? view}</h1>
              </div>
            )}
            <div className="inline-flex shrink-0 rounded-[9px] border border-line bg-surface p-1 shadow-stone">
              <NavLink to={`/tickets${qs}`} end className={tab}>
                <List className="h-3.5 w-3.5" /> List
              </NavLink>
              <NavLink to={`/board${boardQs}`} className={tab}>
                <KanbanSquare className="h-3.5 w-3.5" /> Board
              </NavLink>
            </div>
          </div>
          <div className={`relative z-20 py-3 ${isBoard ? "" : "sm:py-4"}`}>
            <Toolbar showStatus={showStatus} showAssignee={showAssignee} />
          </div>
        </div>
        <div className="min-h-0 flex-1 scroll-pt-10 overflow-auto px-4 pb-8 md:px-8">{children}</div>
      </div>

      {/* No backdrop: the list or board stays clickable. */}
      {shownCode && (
        <aside
          ref={drawerRef}
          tabIndex={-1}
          aria-hidden={isClosing}
          aria-label="Ticket details"
          className={`ticket-tones absolute inset-y-0 right-0 z-20 flex w-full flex-col border-line bg-surface shadow-overlay outline-none sm:fixed sm:z-40 sm:w-[500px] sm:border-l ${
            isClosing ? "pointer-events-none animate-[drawer-out_130ms_ease-in_forwards]" : "animate-[drawer-in_260ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none"
          }`}
        >
          <IssueView key={shownCode} code={shownCode} variant="panel" onClose={closePanel} onStep={ticketCodes.length > 1 ? step : undefined} />
        </aside>
      )}
    </div>
  );
}
