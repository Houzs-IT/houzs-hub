import { Clock, MessageSquare } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, json, type Status, type TicketRow } from "../../api/client";
import { Avatar, PriorityPill, TypeIcon } from "../../components/Bits";
import { useHub } from "../../components/hub-context";
import ProjectShell from "./ProjectShell";
import { copyGhost, prefersReducedMotion, useCardMotion, type Landing } from "./board-motion";
import { fmtAgo } from "../../lib/format";
import { BOARD_COLUMNS, STATUS_COLUMN_STYLE, STATUS_DOT_STYLE, STATUS_HINT, STATUS_LABEL, isReporterWaiting, systemTagStyle } from "../../lib/labels";
import { useFilters } from "../../lib/use-filters";
import { usePoll } from "../../lib/use-poll";

// Pointer events, not HTML5 drag and drop: that never works on touch screens and some browsers (Vivaldi) block it.
const MOUSE_START_PX = 5;
const TOUCH_HOLD_MS = 350;
const TOUCH_SLOP_PX = 8;
const EDGE_SCROLL_PX = 48;

type DropSpot = { column: Status; before: string | null };

interface Drag {
  ticket: TicketRow;
  pointerId: number;
  startX: number;
  startY: number;
  grabX: number;
  grabY: number;
  width: number;
  height: number;
  origin: DropSpot;
  isTouch: boolean;
  isActive: boolean;
}

interface Dragging {
  code: string;
  height: number;
  origin: DropSpot;
}

interface Ghost {
  ticket: TicketRow;
  left: number;
  top: number;
  width: number;
}

function isSameSpot(first: DropSpot | null, second: DropSpot | null): boolean {
  return first?.column === second?.column && first?.before === second?.before;
}

function CardBody({ ticket }: { ticket: TicketRow }): JSX.Element {
  return (
    <>
      <div className="flex items-center gap-1.5">
        <TypeIcon type={ticket.type} />
        <span
          className={`inline-flex h-5 items-center rounded border px-1.5 font-docno text-[11px] font-semibold ${systemTagStyle(ticket.system_code)}`}
        >
          {ticket.code}
        </span>
        <span className="ml-auto">
          <PriorityPill priority={ticket.priority} />
        </span>
      </div>
      <div className="mt-2 break-words text-[14px] font-bold leading-5 text-ink">{ticket.title}</div>
      <div className="mt-3 flex items-center gap-2">
        <Avatar name={ticket.assignee_name} size={24} />
        <span className={`min-w-0 truncate text-[12px] font-semibold ${ticket.assignee_name ? "text-ink" : "text-ink-subtlest"}`}>
          {ticket.assignee_name ?? "Unassigned"}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {isReporterWaiting(ticket) && (
            <span title="The reporter replied" className="inline-flex items-center gap-1 text-xs font-medium text-primary">
              <MessageSquare className="h-3.5 w-3.5" /> Replied
            </span>
          )}
          <span
            title="Time since it was submitted"
            className="inline-flex h-6 items-center gap-1 rounded-md border border-line px-1.5 text-[11px] font-semibold text-ink-subtle"
          >
            <Clock className="h-3.5 w-3.5" /> {fmtAgo(ticket.created_at)}
          </span>
        </span>
      </div>
    </>
  );
}

function dropSpotAt(x: number, y: number, draggedCode: string): DropSpot | null {
  const column = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-column]");
  if (!column) return null;
  const below = [...column.querySelectorAll<HTMLElement>("[data-card]")].find((card) => {
    if (card.dataset.card === draggedCode) return false;
    const rect = card.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  return { column: column.dataset.column as Status, before: below?.dataset.card ?? null };
}

export default function BoardPage() {
  const { version, refresh } = useHub();
  const filters = useFilters();
  const navigate = useNavigate();
  const [tickets, setTickets] = useState<TicketRow[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Kept apart from `error` so the reload after a refused move cannot wipe the reason.
  const [moveError, setMoveError] = useState<string | null>(null);
  const [dragging, setDragging] = useState<Dragging | null>(null);
  const [spot, setSpot] = useState<DropSpot | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const drag = useRef<Drag | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout>>();
  const justDropped = useRef(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const landing = useRef<Landing | null>(null);
  useCardMotion(boardRef, landing);

  // ponytail: one capped page across all columns; switch to per-column pages with "show more" past ~200 open tickets.
  const query = filters.apiQuery({ status: BOARD_COLUMNS.join(","), page_size: "200", sort: "board" });
  query.delete("page");
  const qs = query.toString();

  const load = useCallback(() => {
    api<{ tickets: TicketRow[]; total: number }>(`/tickets?${qs}`)
      .then((ticketsResponse) => {
        setTickets(ticketsResponse.tickets);
        setTotal(ticketsResponse.total);
        setError(null);
      })
      .catch((error: Error) => setError(error.message));
  }, [qs]);
  useEffect(load, [load, version]);
  usePoll(load, 60_000);

  // The tickets array is in display order, so splicing the card in is the new column order.
  async function place(code: string, { column, before }: DropSpot) {
    const card = tickets?.find((t) => t.code === code);
    if (!tickets || !card) return;
    const next = tickets.filter((t) => t.code !== code);
    const at = before ? next.findIndex((t) => t.code === before) : -1;
    next.splice(at < 0 ? next.length : at, 0, { ...card, status: column });
    const codesIn = (list: TicketRow[]) => list.filter((t) => t.status === column).map((t) => t.code);
    const codes = codesIn(next);
    if (card.status === column && codes.join() === codesIn(tickets).join()) return;

    setMoveError(null);
    setTickets(next);
    try {
      if (card.status !== column) await api(`/tickets/${code}`, json("PATCH", { status: column }));
      await api("/tickets/reorder", json("POST", { codes }));
      refresh();
    } catch (error) {
      setMoveError(`${code} was not moved: ${(error as Error).message}`);
      load();
    }
  }

  const placeRef = useRef(place);
  placeRef.current = place;

  function startDrag(event: ReactPointerEvent<HTMLDivElement>, draggedTicket: TicketRow) {
    if (event.button !== 0) return;
    const isTouch = event.pointerType !== "mouse";
    const rect = event.currentTarget.getBoundingClientRect();
    const columnCards = tickets?.filter((ticket) => ticket.status === draggedTicket.status) ?? [];
    const nextCard = columnCards[columnCards.findIndex((ticket) => ticket.code === draggedTicket.code) + 1];
    drag.current = {
      ticket: draggedTicket,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      origin: { column: draggedTicket.status, before: nextCard?.code ?? null },
      isTouch,
      isActive: false,
    };
    // A finger has to hold still first, so a quick swipe still scrolls the board.
    if (isTouch) holdTimer.current = setTimeout(() => activate(event.clientX, event.clientY), TOUCH_HOLD_MS);
  }

  function activate(x: number, y: number) {
    const dragState = drag.current;
    if (!dragState) return;
    dragState.isActive = true;
    setDragging({ code: dragState.ticket.code, height: dragState.height, origin: dragState.origin });
    setGhost({ ticket: dragState.ticket, left: x - dragState.grabX, top: y - dragState.grabY, width: dragState.width });
    setSpot(dropSpotAt(x, y, dragState.ticket.code));
  }

  function endDrag() {
    clearTimeout(holdTimer.current);
    drag.current = null;
    setDragging(null);
    setGhost(null);
    setSpot(null);
  }

  useEffect(() => {
    function onMove(event: PointerEvent) {
      const dragState = drag.current;
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const distance = Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY);
      if (!dragState.isActive) {
        if (dragState.isTouch) {
          if (distance > TOUCH_SLOP_PX) endDrag();
        } else if (distance >= MOUSE_START_PX) activate(event.clientX, event.clientY);
        return;
      }
      setGhost((currentGhost) => currentGhost && { ...currentGhost, left: event.clientX - dragState.grabX, top: event.clientY - dragState.grabY });
      const nextSpot = dropSpotAt(event.clientX, event.clientY, dragState.ticket.code);
      setSpot((current) => (isSameSpot(current, nextSpot) ? current : nextSpot));
      const scroller = boardRef.current?.parentElement;
      const rect = scroller?.getBoundingClientRect();
      if (scroller && rect) {
        if (event.clientX < rect.left + EDGE_SCROLL_PX) scroller.scrollBy({ left: -16 });
        else if (event.clientX > rect.right - EDGE_SCROLL_PX) scroller.scrollBy({ left: 16 });
      }
      const columnCardList = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-column]")?.querySelector<HTMLElement>("[data-cards]");
      const listRect = columnCardList?.getBoundingClientRect();
      if (columnCardList && listRect) {
        if (event.clientY < listRect.top + EDGE_SCROLL_PX) columnCardList.scrollBy({ top: -16 });
        else if (event.clientY > listRect.bottom - EDGE_SCROLL_PX) columnCardList.scrollBy({ top: 16 });
      }
    }
    function onUp(event: PointerEvent) {
      const dragState = drag.current;
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      if (dragState.isActive) {
        // The click that follows a drop must not also open the ticket.
        justDropped.current = true;
        setTimeout(() => (justDropped.current = false));
        const ghostCopy = ghostRef.current && !prefersReducedMotion() ? copyGhost(ghostRef.current) : null;
        if (ghostCopy) landing.current = { code: dragState.ticket.code, ghostCopy };
        const target = dropSpotAt(event.clientX, event.clientY, dragState.ticket.code);
        if (target) placeRef.current(dragState.ticket.code, target);
      }
      endDrag();
    }
    function onCancel(event: PointerEvent) {
      if (drag.current?.pointerId === event.pointerId) endDrag();
    }
    // Once a held card is moving, the finger drags the card instead of scrolling the page.
    function onTouchMove(event: TouchEvent) {
      if (drag.current?.isActive) event.preventDefault();
    }
    function onContextMenu(event: Event) {
      if (drag.current?.isTouch) event.preventDefault();
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      document.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("contextmenu", onContextMenu);
      clearTimeout(holdTimer.current);
    };
  }, []);

  const selected = filters.get("selected");
  const shownError = moveError ?? error;

  return (
    <ProjectShell view="Board" showStatus={false}>
      {shownError && (
        <div role="alert" className="mb-3 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          {shownError}
        </div>
      )}
      {tickets && total > tickets.length && (
        <div className="mb-3 text-[12.5px] text-ink-subtle">
          Showing {tickets.length} of {total} tickets. Use the filters to narrow it down.
        </div>
      )}
      {!tickets && !error && <div className="py-16 text-center text-sm text-ink-subtle">Loading...</div>}
      <div ref={boardRef} className={`flex h-full min-h-[400px] gap-3 ${dragging ? "cursor-grabbing select-none" : ""}`}>
        {BOARD_COLUMNS.map((col) => {
          const cards = tickets?.filter((t) => t.status === col) ?? [];
          const isDropTarget = dragging !== null && spot?.column === col;
          // While dragging, the cards part around an empty slot; off the board the slot stays where the card came from.
          const slot = dragging && (spot ?? dragging.origin);
          const slotBefore = slot?.column === col ? slot.before : undefined;
          const placeholder = dragging && (
            <div
              aria-hidden
              style={{ height: dragging.height }}
              className="shrink-0 rounded-[10px] border-2 border-dashed border-primary/40 bg-primary/5"
            />
          );
          const hasVisibleCard = cards.some((t) => t.code !== dragging?.code);
          return (
            <div
              key={col}
              data-column={col}
              className={`flex min-w-[272px] max-w-[360px] flex-1 shrink-0 flex-col rounded-[10px] border transition-[background-color,border-color,box-shadow] motion-reduce:transition-none ${
                isDropTarget ? "border-primary/50 bg-primary-soft shadow-[0_0_0_3px_rgb(var(--primary)/0.12)]" : STATUS_COLUMN_STYLE[col]
              }`}
            >
              <div className="flex items-start gap-2.5 px-3 pb-2 pt-3">
                <span aria-hidden className={`mt-[5px] h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT_STYLE[col]}`} />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-[13px] font-bold text-ink">{STATUS_LABEL[col]}</h2>
                    <span className="rounded-md border border-line bg-surface px-1.5 text-[11px] font-semibold tabular-nums leading-[18px] text-ink-subtle">
                      {cards.length}
                    </span>
                  </div>
                  <p className="truncate text-[12px] text-ink-subtle">{STATUS_HINT[col]}</p>
                </div>
              </div>
              <div data-cards className="relative flex flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3 pt-1.5">
                {cards.map((ticket, i) => {
                  // The dragged card is flattened, not removed: a touch drag stops getting move events once its starting element leaves the page.
                  const isDragSource = dragging?.code === ticket.code;
                  return (
                    <Fragment key={ticket.code}>
                      {slotBefore === ticket.code && placeholder}
                      <div
                        data-card={ticket.code}
                        onPointerDown={(event) => startDrag(event, ticket)}
                        onClick={() => !justDropped.current && filters.set({ selected: ticket.code })}
                        onDoubleClick={() => navigate(`/tickets/${ticket.code}`)}
                        role="button"
                        tabIndex={0}
                        aria-label={`${ticket.code} ${ticket.title}`}
                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                        onKeyDown={(event) => {
                          if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                            event.preventDefault();
                            const target = event.key === "ArrowUp" ? i - 1 : i + 2;
                            if (target < 0 || target > cards.length) return;
                            place(ticket.code, { column: col, before: cards[target]?.code ?? null });
                            requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card="${ticket.code}"]`)?.focus());
                            return;
                          }
                          if (event.key !== "Enter" && event.key !== " ") return;
                          event.preventDefault();
                          filters.set({ selected: ticket.code });
                        }}
                        className={`cursor-pointer select-none rounded-[10px] border bg-surface shadow-stone outline-none [-webkit-touch-callout:none] transition-colors hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary ${
                          selected === ticket.code ? "border-primary ring-2 ring-primary/25" : "border-line"
                        } ${isDragSource ? "-mb-2 h-0 overflow-hidden !border-0 p-0 opacity-0" : "p-3"}`}
                      >
                        <CardBody ticket={ticket} />
                      </div>
                    </Fragment>
                  );
                })}
                {slotBefore === null && placeholder}
                {tickets && !hasVisibleCard && slotBefore === undefined && (
                  <div className="rounded-[10px] border-2 border-dashed border-line py-6 text-center text-xs text-ink-subtle">Drop here</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {ghost && (
        <div
          ref={ghostRef}
          aria-hidden
          style={{ left: ghost.left, top: ghost.top, width: ghost.width }}
          className="pointer-events-none fixed z-[60] rotate-2 scale-[1.03] rounded-[10px] border border-primary bg-surface p-3 shadow-overlay animate-[board-lift_160ms_ease-out] motion-reduce:animate-none"
        >
          <CardBody ticket={ghost.ticket} />
        </div>
      )}
    </ProjectShell>
  );
}
