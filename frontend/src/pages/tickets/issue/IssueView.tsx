import { ChevronDown, ChevronLeft, ChevronUp, Ellipsis, Maximize2, MessageSquare, Trash2, UserPlus, X } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, json, type TicketEvent, type TicketFull } from "../../../api/client";
import { ACTIVE, isReporterWaiting } from "../../../lib/labels";
import { MENU_MOTION } from "../../../lib/motion-presets";
import { usePoll } from "../../../lib/use-poll";
import { TypeIcon } from "../../../components/Bits";
import { useOutside } from "../../../components/FilterButton";
import { useHub } from "../../../components/hub-context";
import { AgeChip, RepliedMark } from "../../../components/TicketMarks";
import { Attachments } from "./Attachments";
import { ActivityItem } from "./Activity";
import { Composer } from "./Composer";
import { TicketDates, TicketProperties } from "./Properties";
import { McpErrorReport } from "./McpErrorReport";

type Detail = { ticket: TicketFull; events: TicketEvent[] };

interface IssueViewProps {
  code: string;
  variant: "panel" | "page";
  onClose?: () => void;
  onStep?: (direction: -1 | 1) => void;
}

const ICON_BUTTON = "btn-subtle tap w-9 px-0 max-sm:w-8";

function SheetSection({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="mt-4 border-t border-line-subtle pt-3.5">
      <h2 className="mb-1.5 text-body font-bold text-ink">{title}</h2>
      {children}
    </section>
  );
}

function MoreMenu({ disabled, onDelete }: { disabled: boolean; onDelete: () => void }): JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const close = useCallback(() => setIsOpen(false), []);
  const ref = useOutside<HTMLDivElement>(isOpen, close);
  return (
    <div ref={ref} className="relative">
      <button type="button" className={ICON_BUTTON} title="More" aria-label="More" aria-haspopup="menu" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        <Ellipsis className="h-4 w-4" />
      </button>
      <AnimatePresence>
      {isOpen && (
        <m.div {...MENU_MOTION} role="menu" aria-label="More" className="absolute origin-top-right right-0 top-full z-30 mt-1 min-w-[180px] rounded-[10px] bg-overlay p-1.5 shadow-overlay">
          <button
            type="button"
            role="menuitem"
            autoFocus
            disabled={disabled}
            className="tap flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-body text-loz-red-ink hover:bg-loz-red"
            onClick={() => {
              setIsOpen(false);
              onDelete();
            }}
          >
            <Trash2 className="h-4 w-4" /> Delete
          </button>
        </m.div>
      )}
      </AnimatePresence>
    </div>
  );
}

export default function IssueView({ code, variant, onClose, onStep }: IssueViewProps) {
  const { me, users, refresh, version, changedCode } = useHub();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<"all" | "comments" | "history">("all");
  const navigate = useNavigate();
  const confirmDelete = useRef<HTMLDialogElement>(null);
  const confirmAssign = useRef<HTMLDialogElement>(null);
  const [pendingAssigneeId, setPendingAssigneeId] = useState<{ value: number | null } | null>(null);
  const composerRef = useRef<HTMLDivElement>(null);

  function jumpToReply() {
    composerRef.current?.scrollIntoView({ block: "start" });
    composerRef.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }

  const load = useCallback(() => {
    api<Detail>(`/tickets/${code}`)
      .then((loadedDetail) => {
        setDetail(loadedDetail);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [code]);

  useEffect(load, [load]);
  // Live updates about other tickets do not reload this one.
  const seenVersion = useRef(version);
  useEffect(() => {
    if (version === seenVersion.current) return;
    seenVersion.current = version;
    if (!changedCode || changedCode === code) load();
  }, [version, changedCode, code, load]);
  usePoll(load, 60_000);

  async function patch(body: Record<string, unknown>, path = "") {
    setSaving(true);
    try {
      await api(`/tickets/${code}${path}`, path ? { method: "POST" } : json("PATCH", body));
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    confirmDelete.current?.close();
    setSaving(true);
    try {
      await api(`/tickets/${code}`, { method: "DELETE" });
      if (onClose) onClose();
      else navigate("/tickets");
      refresh();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  }

  if (!detail) {
    return (
      <div className={variant === "panel" ? "flex h-full flex-col" : ""}>
        {variant === "panel" && (
          <div className="flex justify-end border-b border-line px-4 py-3 md:px-6">
            <button className="btn-subtle px-2" title="Close" aria-label="Close" onClick={onClose}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        <div className={`flex flex-wrap items-center gap-3 p-8 text-sm text-ink-subtle ${error ? "" : "animate-[fade-in_200ms_ease-out_250ms_both]"}`} role={error ? "alert" : undefined}>
          {error ?? "Loading..."}
          {error && (
            <button className="btn-default" onClick={load}>
              Try again
            </button>
          )}
        </div>
      </div>
    );
  }

  const { ticket, events } = detail;
  const created = events.find((event) => event.kind === "created");
  const visibleEvents = events
    .filter((event) => event.kind !== "created" || tab !== "comments")
    .filter((event) => (tab === "comments" ? event.kind === "comment" : tab === "history" ? event.kind !== "comment" : true))
    .slice()
    .reverse();
  const assignee = users.find((user) => user.id === ticket.assigneeId);
  const canPickUp = ACTIVE.includes(ticket.status) && !ticket.assigneeId;

  // Taking a ticket off a colleague is confirmed first; handing over your own or an unassigned one is not.
  function requestAssign(nextAssigneeId: number | null): void {
    if (nextAssigneeId === ticket.assigneeId) return;
    const isSomeoneElses = ticket.assigneeId !== null && ticket.assigneeId !== me.id;
    if (!isSomeoneElses) {
      patch({ assignee_id: nextAssigneeId });
      return;
    }
    setPendingAssigneeId({ value: nextAssigneeId });
    confirmAssign.current?.showModal();
  }

  function closeAssignConfirm(): void {
    confirmAssign.current?.close();
  }

  const nextAssignee = pendingAssigneeId && users.find((user) => user.id === pendingAssigneeId.value);
  const assignAction = !pendingAssigneeId ? "" : pendingAssigneeId.value === null ? "Unassign" : pendingAssigneeId.value === me.id ? "Take ticket" : "Reassign";

  const isReplied = isReporterWaiting({ last_public_actor: ticket.lastPublicActor, status: ticket.status });
  const canDelete = Boolean(me.perms?.includes("delete_tickets"));
  const askDelete = (): void => confirmDelete.current?.showModal();

  const marks = (
    <div className="flex min-h-7 flex-wrap items-center gap-2">
      <AgeChip createdAt={ticket.createdAt} />
      {isReplied && <RepliedMark />}
      {canPickUp && (
        <button className="btn-primary ml-auto px-3.5" disabled={saving} onClick={() => patch({}, "/pickup")}>
          <UserPlus className="h-4 w-4" /> Pick up
        </button>
      )}
    </div>
  );

  const deleteDialog = (
      <dialog
        ref={confirmDelete}
        className="card w-[400px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40"
      >
        <div className="border-b border-line px-5 py-3 text-title font-bold">Delete ticket</div>
        <p className="px-5 py-4 text-sm leading-6 text-ink-subtle">
          Delete <span className="font-semibold text-ink">{ticket.code}</span> with all its comments and files? This action cannot be undone.
        </p>
        <div className="flex justify-end gap-2 px-5 pb-4">
          <button className="btn-default" autoFocus onClick={() => confirmDelete.current?.close()}>
            Cancel
          </button>
          <button className="btn border border-loz-red-ink bg-loz-red-ink text-surface hover:opacity-90" onClick={remove}>
            Delete
          </button>
        </div>
      </dialog>
  );

  const assignDialog = (
    <dialog ref={confirmAssign} onClose={() => setPendingAssigneeId(null)} className="card w-[400px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40">
      <div className="border-b border-line px-5 py-3 text-title font-bold">{assignAction}</div>
      <div className="px-5 py-4 text-sm leading-6 text-ink-subtle">
        <p>
          <span className="font-semibold text-ink">{ticket.code}</span> is assigned to <span className="font-semibold text-ink">{assignee?.name ?? "someone else"}</span>.
        </p>
        <p className="mt-1">
          {pendingAssigneeId?.value === null
            ? "Leave it unassigned?"
            : pendingAssigneeId?.value === me.id
              ? "Take it over?"
              : `Hand it to ${nextAssignee?.name ?? "this person"}?`}{" "}
          They will get a notice.
        </p>
      </div>
      <div className="flex justify-end gap-2 px-5 pb-4">
        <button className="btn-default" autoFocus onClick={closeAssignConfirm}>
          Cancel
        </button>
        <button
          className="btn-primary"
          onClick={() => {
            const next = pendingAssigneeId;
            closeAssignConfirm();
            if (next) patch({ assignee_id: next.value });
          }}
        >
          {assignAction}
        </button>
      </div>
    </dialog>
  );

  const properties = (
    <TicketProperties
      ticket={ticket}
      people={users}
      disabled={saving}
      isPaired={variant === "panel"}
      // Pick up already assigns you (and moves Open to On Going), so only one of them shows.
      canAssignToMe={ticket.assigneeId !== me.id && !canPickUp}
      onAssign={requestAssign}
      onAssignToMe={() => requestAssign(me.id)}
      onChange={patch}
    />
  );

  const description = (
    <>
      <div className="whitespace-pre-wrap break-words text-body-lg leading-[1.6] text-ink">{ticket.description || <span className="text-ink-subtlest">No description</span>}</div>
      {created && <Attachments items={created.attachments} />}
    </>
  );

  const reportTitle = ticket.sourceKind === "mcp_error" ? "MCP error report" : "System report";
  const dates = (
    <>
      <TicketDates ticket={ticket} />
      <Link to={`/audit?entity=ticket&id=${encodeURIComponent(ticket.code)}`} className="tap mt-3 inline-flex items-center text-meta font-semibold text-primary hover:underline">
        Audit trail: who changed what
      </Link>
    </>
  );

  const composer = <Composer code={code} status={ticket.status} onDone={refresh} />;

  const activity = (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body font-bold text-ink">Activity</h2>
        <div role="group" aria-label="Show activity" className="inline-flex gap-0.5 rounded-[9px] border border-line bg-surface p-[3px] text-meta">
          {(["all", "comments", "history"] as const).map((tabName) => (
            <button
              key={tabName}
              aria-pressed={tab === tabName}
              onClick={() => setTab(tabName)}
              className={`tap min-h-7 rounded-md px-2.5 font-semibold ${tab === tabName ? "bg-primary-soft text-primary" : "text-ink-subtle hover:text-ink"}`}
            >
              {tabName === "all" ? "All" : tabName === "comments" ? "Comments" : "History"}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-3 space-y-3">
        {visibleEvents.map((event) => (
          <ActivityItem key={event.id} code={code} e={event} onChanged={refresh} />
        ))}
        {visibleEvents.length === 0 && <p className="text-body text-ink-subtle">No comments yet.</p>}
      </div>
    </>
  );

  const codeChip = (
    <div className="flex min-w-0 items-center gap-2">
      <TypeIcon type={ticket.type} size={18} />
      <Link to={`/tickets/${ticket.code}`} className="tap inline-flex items-center shrink-0 whitespace-nowrap font-docno text-meta font-semibold text-accent hover:underline">
        {ticket.code}
      </Link>
      <span className={`truncate text-meta text-ink-subtlest ${variant === "panel" ? "max-md:hidden" : ""}`}>{ticket.system_name}</span>
    </div>
  );

  const errorBanner = error && (
    <div role="alert" className="rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
      {error}
    </div>
  );

  if (variant === "panel") {
    return (
      <div className="flex h-full min-h-0 animate-[fade-in_180ms_ease-out] flex-col motion-reduce:animate-none">
        <header className="shrink-0 border-b border-line px-4 pb-3.5 pt-2.5">
          <div className="flex items-center gap-2">
            {codeChip}
            <div className="ml-auto flex shrink-0 items-center">
              {onStep && (
                <>
                  <button className={ICON_BUTTON} title="Previous ticket" aria-label="Previous ticket" onClick={() => onStep(-1)}>
                    <ChevronUp className="h-4 w-4" />
                  </button>
                  <button className={ICON_BUTTON} title="Next ticket" aria-label="Next ticket" onClick={() => onStep(1)}>
                    <ChevronDown className="h-4 w-4" />
                  </button>
                </>
              )}
              <Link to={`/tickets/${ticket.code}`} className={ICON_BUTTON} title="Open full page" aria-label="Open full page">
                <Maximize2 className="h-4 w-4" />
              </Link>
              {canDelete && <MoreMenu disabled={saving} onDelete={askDelete} />}
              <button className={ICON_BUTTON} title="Close" aria-label="Close" onClick={onClose}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <h1 className="mb-1.5 mt-2 break-words text-heading font-bold leading-[1.35] text-ink">{ticket.title}</h1>
          <p className="mb-1.5 text-meta text-ink-subtle md:hidden">{ticket.system_name}</p>
          {marks}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pb-5 pt-2 [scrollbar-color:rgb(var(--line))_transparent] [scrollbar-width:thin]">
          {errorBanner}
          {properties}
          <SheetSection title="Description">{description}</SheetSection>
          {ticket.meta && (
            <SheetSection title={reportTitle}>
              <McpErrorReport meta={ticket.meta} />
            </SheetSection>
          )}
          <SheetSection title="Dates">{dates}</SheetSection>
          <section className="mt-4 border-t border-line-subtle pt-3">{activity}</section>
        </div>
        <div className="shrink-0 border-t border-line bg-surface px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-2.5">{composer}</div>
        {deleteDialog}
        {assignDialog}
      </div>
    );
  }

  return (
    <div className="ticket-tones">
      <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-line pb-4">
        <Link to="/tickets" className="tap inline-flex items-center gap-1 text-body font-medium text-primary transition-colors duration-150 hover:underline">
          <ChevronLeft className="h-4 w-4" /> All tickets
        </Link>
        <span className="truncate text-body text-ink-subtlest">/ {ticket.system_name}</span>
        <div className="ml-auto flex items-center gap-2">
          <button className="btn-default px-3 transition-colors duration-150" onClick={jumpToReply}>
            <MessageSquare className="h-4 w-4" /> Reply
          </button>
          {canDelete && <MoreMenu disabled={saving} onDelete={askDelete} />}
        </div>
      </div>

      <div className="mb-6 max-w-4xl space-y-2">
        {codeChip}
        <h1 className="break-words text-display font-bold leading-tight text-ink">{ticket.title}</h1>
        {marks}
      </div>
      {errorBanner && <div className="mb-4 max-w-4xl">{errorBanner}</div>}

      <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
        <main className="min-w-0 flex-1 space-y-4 xl:max-w-4xl">
          <section className="card p-4">
            <h2 className="mb-1.5 text-body font-bold text-ink">Description</h2>
            {description}
          </section>
          {ticket.meta && (
            <section className="card p-4">
              <h2 className="mb-1.5 text-body font-bold text-ink">{reportTitle}</h2>
              <McpErrorReport meta={ticket.meta} />
            </section>
          )}
          <section className="card p-4">
            <div ref={composerRef} className="mb-4 scroll-mt-4 border-b border-line-subtle pb-4">
              {composer}
            </div>
            {activity}
          </section>
        </main>
        <aside className="max-xl:contents xl:space-y-4 xl:sticky xl:top-6 xl:w-96 xl:shrink-0">
          <section className="card px-4 py-2 max-xl:order-first">{properties}</section>
          <section className="card p-4">
            <h2 className="mb-2 text-body font-bold text-ink">Dates</h2>
            {dates}
          </section>
        </aside>
      </div>
      {deleteDialog}
      {assignDialog}
    </div>
  );
}
