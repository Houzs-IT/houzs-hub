import { KanbanSquare, List } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { prefersReducedMotion } from "./board-motion";
import { useFilters } from "../../lib/use-filters";
import IssueView from "./issue/IssueView";
import { useHub } from "../../components/hub-context";
import Toolbar from "./Toolbar";

const DRAWER_OUT_MS = 180;

export default function ProjectShell({
  view,
  summary,
  ticketCodes,
  children,
}: {
  view: "List" | "Board" | "My tasks";
  summary?: string;
  // In the order they show on the page, so Previous and Next follow what the user sees.
  ticketCodes: string[];
  children: ReactNode;
}) {
  const filters = useFilters();
  const { systems } = useHub();
  // Opened from a system in the sidebar: the system names the page and the view moves to the eyebrow.
  const systemCodes = filters.list("system");
  const system = view !== "My tasks" && systemCodes.length === 1 ? systems.find((candidate) => candidate.code === systemCodes[0]) : undefined;
  const { search } = useLocation();
  const selected = filters.get("selected");
  const keep = new URLSearchParams(search);
  keep.delete("selected");
  keep.delete("page");
  const qs = keep.toString() ? `?${keep}` : "";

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

  // A closed panel stays mounted while it slides away, so the ticket does not vanish mid-animation.
  const [closingCode, setClosingCode] = useState<string | null>(null);
  const lastShown = useRef<string | null>(null);
  useEffect(() => {
    if (selected) {
      lastShown.current = selected;
      setClosingCode(null);
      return;
    }
    if (!lastShown.current || prefersReducedMotion()) {
      lastShown.current = null;
      return;
    }
    setClosingCode(lastShown.current);
    lastShown.current = null;
    const done = setTimeout(() => setClosingCode(null), DRAWER_OUT_MS);
    return () => clearTimeout(done);
  }, [selected]);
  const shownCode = selected ?? closingCode;
  const isClosing = !selected && closingCode !== null;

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
    <div className="ticket-tones relative flex h-full overflow-hidden">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Phones shrink the title so the List/Board switch shares its row. */}
        <div className={`px-4 pt-4 sm:pt-5 md:px-8 ${view === "My tasks" ? "mx-auto w-full max-w-[1304px]" : ""}`}>
          {view === "List" ? (
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="eyebrow">Houzs Hub · Tickets{system && ` · ${view}`}</div>
                <h1 className="text-heading-lg font-extrabold tracking-tight text-ink sm:mt-1 sm:text-display">{system?.name ?? view}</h1>
              </div>
              <div className="inline-flex rounded-[9px] border border-line bg-surface p-1 shadow-stone">
                <NavLink to={`/tickets${qs}`} end className={tab}>
                  <List className="h-3.5 w-3.5" /> List
                </NavLink>
                <NavLink to={`/board${qs}`} className={tab}>
                  <KanbanSquare className="h-3.5 w-3.5" /> Board
                </NavLink>
              </div>
            </div>
          ) : (
            <div>
              <h1 className="text-display-sm font-extrabold leading-[1.45] tracking-tight text-ink">{system?.name ?? view}</h1>
              <p className="min-h-[19px] text-body text-ink-subtle">{summary}</p>
            </div>
          )}
          {view === "My tasks" ? <div className="h-3.5" /> : <div className="py-3"><Toolbar showStatus={view === "List"} /></div>}
        </div>
        <div className="min-h-0 flex-1 scroll-pt-10 overflow-auto px-4 pb-8 md:px-8">{view === "My tasks" ? <div className="mx-auto max-w-[1240px]">{children}</div> : children}</div>
      </div>

      {/* The panel slides over the page, so nothing behind it moves. On phones it fills the space under the header. */}
      {shownCode && (
        <div
          aria-hidden
          onClick={closePanel}
          className={`fixed inset-0 z-40 bg-black/50 transition-opacity duration-150 max-sm:hidden motion-reduce:transition-none ${
            isClosing ? "pointer-events-none opacity-0" : "animate-[backdrop-in_150ms_ease-out] motion-reduce:animate-none"
          }`}
        />
      )}
      {shownCode && (
        <aside
          ref={drawerRef}
          tabIndex={-1}
          aria-hidden={isClosing}
          aria-label="Ticket details"
          className={`absolute inset-y-0 right-0 z-20 flex w-full flex-col border-line bg-surface shadow-overlay outline-none sm:fixed sm:z-40 sm:w-[500px] sm:border-l ${
            isClosing ? "pointer-events-none animate-[drawer-out_180ms_ease-in_forwards]" : "animate-[drawer-in_220ms_ease-out] motion-reduce:animate-none"
          }`}
        >
          <IssueView key={shownCode} code={shownCode} variant="panel" onClose={closePanel} onStep={ticketCodes.length > 1 ? step : undefined} />
        </aside>
      )}
    </div>
  );
}
