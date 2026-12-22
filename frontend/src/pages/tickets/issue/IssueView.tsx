import { Bot, CalendarClock, ChevronLeft, ExternalLink, FileText, Mail, Maximize2, MessageSquare, Phone, Tag, Trash2, UserPlus, Users, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, json, type TicketEvent, type TicketFull } from "../../../api/client";
import { fmtDateTime } from "../../../lib/format";
import { ACTIVE, PRIORITIES, PRIORITY_DOT_STYLE, PRIORITY_LABEL, STATUS_DOT_STYLE, TYPES, TYPE_LABEL, systemTagStyle } from "../../../lib/labels";
import { usePoll } from "../../../lib/use-poll";
import { Avatar, TypeIcon } from "../../../components/Bits";
import { useHub } from "../../../components/hub-context";
import { Attachments } from "./Attachments";
import { ActivityItem } from "./Activity";
import { Composer } from "./Comments";
import { AssigneeField, ChoiceGroup, ModuleField, StatusButton } from "./Fields";
import { McpErrorReport } from "./McpErrorReport";

type Detail = { ticket: TicketFull; events: TicketEvent[]; modules?: string[] };

const SECTION_TONES = {
  blue: { card: "border-loz-blue-ink/25 bg-loz-blue/40", header: "border-loz-blue-ink/20 bg-loz-blue", ink: "text-loz-blue-ink" },
  purple: { card: "border-loz-purple-ink/25 bg-loz-purple/40", header: "border-loz-purple-ink/20 bg-loz-purple", ink: "text-loz-purple-ink" },
  green: { card: "border-loz-green-ink/25 bg-loz-green/40", header: "border-loz-green-ink/20 bg-loz-green", ink: "text-loz-green-ink" },
  yellow: { card: "border-loz-yellow-ink/25 bg-loz-yellow/40", header: "border-loz-yellow-ink/20 bg-loz-yellow", ink: "text-loz-yellow-ink" },
} as const;

type SectionTone = keyof typeof SECTION_TONES;

interface SectionProps {
  title: string;
  icon: LucideIcon;
  tone: SectionTone;
  children: ReactNode;
}

function Section({ title, icon: Icon, tone, children }: SectionProps): JSX.Element {
  const { card, header, ink } = SECTION_TONES[tone];
  return (
    <section className={`card ${card}`}>
      <div className={`flex items-center gap-2.5 rounded-t-[9px] border-b px-4 py-2.5 ${header}`}>
        <span aria-hidden className={`grid h-6 w-6 place-items-center rounded-md bg-surface/70 ${ink}`}>
          <Icon className="h-3.5 w-3.5" strokeWidth={2.5} />
        </span>
        <h2 className={`text-micro font-bold uppercase tracking-brand ${ink}`}>{title}</h2>
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

function FieldLabel({ children }: { children: ReactNode }): JSX.Element {
  return <div className="mb-1 text-micro font-bold uppercase tracking-wider text-ink-subtlest">{children}</div>;
}

interface TimelineEntry {
  label: string;
  at: string | null;
  dot: string;
}

function Timeline({ entries }: { entries: TimelineEntry[] }): JSX.Element {
  const shownEntries = entries.filter((entry) => entry.at);
  return (
    <ol className="relative space-y-3 before:absolute before:bottom-1.5 before:left-[4px] before:top-1.5 before:w-px before:bg-line">
      {shownEntries.map((entry) => (
        <li key={entry.label} className="relative flex items-baseline gap-3 pl-5">
          <span aria-hidden className={`absolute left-0 top-[5px] h-[9px] w-[9px] rounded-full ring-2 ring-surface ${entry.dot}`} />
          <span className="w-24 shrink-0 text-xs font-semibold text-ink-subtle">{entry.label}</span>
          <span className="text-sm tabular-nums text-ink">{entry.at && fmtDateTime(entry.at)}</span>
        </li>
      ))}
    </ol>
  );
}

export default function IssueView({ code, variant, onClose }: { code: string; variant: "panel" | "page"; onClose?: () => void }) {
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
    composerRef.current?.querySelector("button")?.focus({ preventScroll: true });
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
        <div className="flex flex-wrap items-center gap-3 p-8 text-sm text-ink-subtle" role={error ? "alert" : undefined}>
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
    setPendingAssigneeId(null);
  }

  const nextAssignee = pendingAssigneeId && users.find((user) => user.id === pendingAssigneeId.value);
  const assignAction = !pendingAssigneeId ? "" : pendingAssigneeId.value === null ? "Unassign" : pendingAssigneeId.value === me.id ? "Take ticket" : "Reassign";

  const statusControls = (
    <div className="flex flex-wrap items-center gap-2">
      <StatusButton status={ticket.status} disabled={saving} onChange={(nextStatus) => patch({ status: nextStatus })} />
      {canPickUp && (
        <button className="btn-primary px-3.5" disabled={saving} onClick={() => patch({}, "/pickup")}>
          <UserPlus className="h-4 w-4" /> Pick up
        </button>
      )}
    </div>
  );

  const deleteButton = me.perms?.includes("delete_tickets") && (
    <button
      className="btn bg-loz-red px-3 text-loz-red-ink transition-colors duration-150 hover:brightness-95"
      disabled={saving}
      onClick={() => confirmDelete.current?.showModal()}
    >
      <Trash2 className="h-4 w-4" /> Delete
    </button>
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
          They will see the change in the ticket history.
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

  const overview = (
      <Section title="Overview" icon={Users} tone="blue">
        <div className="space-y-3">
          <div className="flex items-start gap-3 rounded-lg bg-surface/80 p-3">
            <Avatar name={assignee?.name} size={32} />
            <div className="min-w-0 flex-1">
              <FieldLabel>Assignee</FieldLabel>
              <AssigneeField value={ticket.assigneeId} people={users} disabled={saving} onPick={requestAssign} />
              {/* Pick up already assigns you (and moves Open to On Going), so only one of them shows. */}
              {ticket.assigneeId !== me.id && !canPickUp && (
                <button
                  className="tap inline-flex items-center text-xs font-medium text-primary hover:underline disabled:opacity-50"
                  disabled={saving}
                  onClick={() => requestAssign(me.id)}
                >
                  Assign to me
                </button>
              )}
            </div>
          </div>
          <div className="flex items-start gap-3 rounded-lg bg-surface/80 p-3">
            <Avatar name={ticket.reporterName} size={32} />
            <div className="min-w-0 flex-1">
              <FieldLabel>Reporter</FieldLabel>
              <div className="truncate text-sm font-semibold text-ink">{ticket.reporterName}</div>
              {ticket.reporterDepartment && <div className="text-xs text-ink-subtle">{ticket.reporterDepartment}</div>}
              {(ticket.reporterPhone || ticket.reporterEmail) && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ticket.reporterPhone && (
                    <a
                      className="tap inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-medium text-primary hover:border-primary/50"
                      href={`https://wa.me/${ticket.reporterPhone.replace(/\D/g, "").replace(/^0/, "60")}`}
                      title="Open in WhatsApp"
                      aria-label={`WhatsApp ${ticket.reporterPhone}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Phone className="h-3 w-3" /> {ticket.reporterPhone}
                    </a>
                  )}
                  {ticket.reporterEmail && (
                    <a
                      className="tap inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-line bg-surface px-2 py-0.5 text-xs font-medium text-primary hover:border-primary/50"
                      href={`mailto:${ticket.reporterEmail}`}
                    >
                      <Mail className="h-3 w-3 shrink-0" /> <span className="break-all">{ticket.reporterEmail}</span>
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-3 pt-1">
          <div>
            <FieldLabel>Priority</FieldLabel>
            <ChoiceGroup
              label="Priority"
              value={ticket.priority}
              disabled={saving}
              onPick={(priority) => patch({ priority })}
              choices={PRIORITIES.map((priority) => ({
                value: priority,
                label: PRIORITY_LABEL[priority],
                mark: <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT_STYLE[priority]}`} />,
              }))}
            />
          </div>
          <div>
            <FieldLabel>Type</FieldLabel>
            <ChoiceGroup
              label="Type"
              value={ticket.type}
              disabled={saving}
              onPick={(type) => patch({ type })}
              choices={TYPES.map((type) => ({ value: type, label: TYPE_LABEL[type], mark: <TypeIcon type={type} /> }))}
            />
          </div>
          </div>
        </div>
      </Section>
  );

  const properties = (
      <Section title="Properties" icon={Tag} tone="purple">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0">
            <FieldLabel>System</FieldLabel>
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              <span className={`inline-flex h-5 items-center rounded border px-1.5 font-docno text-micro ${systemTagStyle(ticket.systemCode)}`}>{ticket.systemCode}</span>
              <span className="truncate">{ticket.system_name}</span>
            </div>
          </div>
          <div className="min-w-0">
            <FieldLabel>Module</FieldLabel>
            <ModuleField key={ticket.module ?? ""} value={ticket.module} options={detail.modules ?? []} disabled={saving} onSave={(module) => patch({ module })} />
          </div>
          {ticket.pageUrl && (
            <div className="min-w-0 sm:col-span-2">
              <FieldLabel>Page</FieldLabel>
              <a className="break-all text-sm text-primary hover:underline" href={ticket.pageUrl} target="_blank" rel="noreferrer">
                {ticket.pageUrl}
                <ExternalLink className="ml-1 inline h-3 w-3 align-[-1px]" />
              </a>
            </div>
          )}
          {ticket.legacyCode && (
            <div className="min-w-0">
              <FieldLabel>Sheet ID</FieldLabel>
              <div className="font-docno text-sm text-ink">{ticket.legacyCode}</div>
            </div>
          )}
        </div>
      </Section>
  );

  const timeline = (
      <Section title="Timeline" icon={CalendarClock} tone="green">
        <Timeline
          entries={[
            // Tickets from before occurred_at defaulted to submission time fall back to it here too.
            { label: "Occurred", at: ticket.occurredAt ?? ticket.createdAt, dot: STATUS_DOT_STYLE.open },
            { label: "Picked up", at: ticket.pickedUpAt, dot: STATUS_DOT_STYLE.in_progress },
            { label: "Done", at: ticket.resolvedAt, dot: STATUS_DOT_STYLE.resolved },
            { label: "Closed", at: ticket.closedAt, dot: STATUS_DOT_STYLE.closed },
            { label: "Last updated", at: ticket.updatedAt, dot: "bg-primary" },
          ]}
        />
        <Link to={`/audit?entity=ticket&id=${encodeURIComponent(ticket.code)}`} className="tap mt-3 inline-flex min-h-10 items-center text-meta font-semibold text-primary-ink underline underline-offset-2">
          Audit trail: who changed what
        </Link>
      </Section>
  );

  const description = (
      <Section title="Description" icon={FileText} tone="yellow">
        <div className="whitespace-pre-wrap break-words text-sm leading-6">{ticket.description || <span className="text-ink-subtlest">No description</span>}</div>
        {created && created.attachments.length > 0 && (
          <div className="mt-4 border-t border-loz-yellow-ink/20 pt-3">
            <FieldLabel>Attachments ({created.attachments.length})</FieldLabel>
            <Attachments items={created.attachments} />
          </div>
        )}
      </Section>
  );

  const mcpReport = ticket.meta && (
      <Section title={ticket.sourceKind === "mcp_error" ? "MCP error report" : "System report"} icon={Bot} tone="blue">
        <McpErrorReport meta={ticket.meta} />
      </Section>
  );

  const composer = <Composer code={code} status={ticket.status} onDone={refresh} />;

  const activity = (composerSlot: ReactNode): JSX.Element => (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="section-title">Activity</div>
        <div role="group" aria-label="Show activity" className="inline-flex gap-0.5 rounded-lg border border-line bg-surface-2 p-0.5 text-meta">
          {(["all", "comments", "history"] as const).map((tabName) => (
            <button
              key={tabName}
              aria-pressed={tab === tabName}
              onClick={() => setTab(tabName)}
              className={`tap rounded-md px-2.5 py-1 font-semibold ${tab === tabName ? "bg-surface text-ink shadow-stone" : "text-ink-subtle hover:text-ink"}`}
            >
              {tabName === "all" ? "All" : tabName === "comments" ? "Comments" : "History"}
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-5">
        {composerSlot}
        {visibleEvents.map((event) => (
          <ActivityItem key={event.id} code={code} e={event} onChanged={refresh} />
        ))}
      </div>
    </div>
  );

  const codeChip = (
    <div className="flex min-w-0 items-center gap-2 text-sm text-ink-subtle">
      <TypeIcon type={ticket.type} />
      <Link
        to={`/tickets/${ticket.code}`}
        title={ticket.system_name}
        className={`inline-flex h-6 shrink-0 items-center rounded border px-2 font-docno text-meta font-semibold hover:underline ${systemTagStyle(ticket.systemCode)}`}
      >
        {ticket.code}
      </Link>
      <span className="truncate text-xs">{ticket.system_name}</span>
    </div>
  );

  const errorBanner = error && (
    <div role="alert" className="rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
      {error}
    </div>
  );

  if (variant === "panel") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className="shrink-0 space-y-3 border-b border-line px-4 pb-4 pt-3 sm:px-6">
          <div className="flex items-center gap-2">
            {codeChip}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <button className="btn-default px-3" onClick={jumpToReply}>
                <MessageSquare className="h-4 w-4" /> Reply
              </button>
              <Link to={`/tickets/${ticket.code}`} className="btn-subtle px-2" title="Open full page" aria-label="Open full page">
                <Maximize2 className="h-4 w-4" />
              </Link>
              <button className="btn-subtle px-2" title="Close" aria-label="Close" onClick={onClose}>
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
          <h1 className="break-words text-heading font-extrabold leading-snug tracking-tight text-ink">{ticket.title}</h1>
          <div className="flex flex-wrap items-center gap-2">
            {statusControls}
            <span className="ml-auto">{deleteButton}</span>
          </div>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
          {errorBanner}
          {overview}
          {description}
          {mcpReport}
          {properties}
          {timeline}
          {activity(
            <div ref={composerRef} className="scroll-mt-4">
              {composer}
            </div>,
          )}
        </div>
        {deleteDialog}
        {assignDialog}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-2 border-b border-line pb-4">
        <Link to="/tickets" className="tap inline-flex items-center gap-1 text-body font-medium text-primary transition-colors duration-150 hover:underline">
          <ChevronLeft className="h-4 w-4" /> All tickets
        </Link>
        <span className="truncate text-body text-ink-subtlest">/ {ticket.system_name}</span>
        <div className="ml-auto flex items-center gap-2">
          <button className="btn-default px-3 transition-colors duration-150" onClick={jumpToReply}>
            <MessageSquare className="h-4 w-4" /> Reply
          </button>
          {deleteButton}
        </div>
      </div>

      <div className="mb-6 max-w-4xl space-y-2">
        {codeChip}
        <h1 className="break-words text-display-lg font-extrabold leading-tight tracking-tight text-ink sm:text-display-lg">{ticket.title}</h1>
      </div>
      {errorBanner && <div className="mb-4 max-w-4xl">{errorBanner}</div>}

      <div className="flex flex-col gap-8 xl:flex-row xl:items-start">
        <main className="min-w-0 flex-1 space-y-6 xl:max-w-4xl">
          {description}
          {mcpReport}
          {activity(
            <div ref={composerRef} className="scroll-mt-4">
              {composer}
            </div>,
          )}
        </main>
        <aside className="space-y-6 xl:sticky xl:top-6 xl:w-96 xl:shrink-0">
          {statusControls}
          {overview}
          {properties}
          {timeline}
        </aside>
      </div>
      {deleteDialog}
      {assignDialog}
    </div>
  );
}
