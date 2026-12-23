import { ArrowRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { type Status, type TicketEvent } from "../../../api/client";
import { fmtAgo, fmtDateTime } from "../../../lib/format";
import { PRIORITY_LABEL, TYPE_LABEL } from "../../../lib/labels";
import { Avatar } from "../../../components/Bits";
import { StatusPill } from "../../../components/TicketMarks";
import { Attachments } from "./Attachments";
import { CommentActions, CommentEditor } from "./Comments";

function assignText(ticketEvent: TicketEvent): ReactNode {
  if (!ticketEvent.toValue) return ticketEvent.fromValue === ticketEvent.authorName ? <>dropped the ticket</> : <>unassigned {ticketEvent.fromValue}</>;
  if (ticketEvent.toValue === ticketEvent.authorName) return <>picked up the ticket</>;
  return <>assigned the ticket to <b className="font-semibold">{ticketEvent.toValue}</b></>;
}

function historyText(ticketEvent: TicketEvent): ReactNode {
  if (ticketEvent.kind === "created") return <>created the ticket</>;
  if (ticketEvent.kind === "edit") return <>edited the request</>;
  if (ticketEvent.kind === "assign") return assignText(ticketEvent);
  if (ticketEvent.kind === "status")
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        changed the Status
        {ticketEvent.fromValue && <StatusPill status={ticketEvent.fromValue as Status} />}
        <ArrowRight className="h-3.5 w-3.5 text-ink-subtlest" />
        {ticketEvent.toValue && <StatusPill status={ticketEvent.toValue as Status} />}
      </span>
    );
  if (ticketEvent.kind === "module")
    return ticketEvent.toValue ? (
      <>
        set the Module to <b className="font-semibold">{ticketEvent.toValue}</b>
        {ticketEvent.fromValue && <> (was {ticketEvent.fromValue})</>}
      </>
    ) : (
      <>cleared the Module {ticketEvent.fromValue}</>
    );
  const label = (rawValue: string | null) =>
    ticketEvent.kind === "priority" ? PRIORITY_LABEL[rawValue as keyof typeof PRIORITY_LABEL] ?? rawValue : TYPE_LABEL[rawValue as keyof typeof TYPE_LABEL] ?? rawValue;
  return (
    <>
      changed the {ticketEvent.kind === "priority" ? "Priority" : "Type"} from <b className="font-semibold">{label(ticketEvent.fromValue)}</b> to{" "}
      <b className="font-semibold">{label(ticketEvent.toValue)}</b>
    </>
  );
}

export function ActivityItem({ code, e: ticketEvent, onChanged }: { code: string; e: TicketEvent; onChanged: () => void }) {
  const [isEditing, setIsEditing] = useState(false);
  const name = ticketEvent.authorKind === "system" ? "System" : ticketEvent.authorName;
  const when = (
    <span className="text-meta text-ink-subtlest" title={fmtDateTime(ticketEvent.createdAt)}>
      {fmtAgo(ticketEvent.createdAt)}
    </span>
  );
  if (ticketEvent.kind === "comment") {
    const internal = ticketEvent.visibility === "internal";
    const kindLabel = ticketEvent.authorKind === "reporter" ? "Reporter" : internal ? "Internal note" : ticketEvent.authorKind === "developer" ? "Reply to reporter" : null;
    return (
      <div className="flex gap-2.5">
        <Avatar name={name} size={24} />
        <div className="min-w-0 flex-1">
          <div className="flex min-h-6 flex-wrap items-center gap-x-1.5">
            <span className="text-body font-bold">{name}</span>
            {kindLabel && <span className="text-meta text-ink-subtlest">{kindLabel} ·</span>}
            {when}
            {ticketEvent.editedAt && (
              <span className="text-xs text-ink-subtlest" title={`Edited ${fmtDateTime(ticketEvent.editedAt)}`}>
                (edited)
              </span>
            )}
            {!isEditing && <CommentActions code={code} e={ticketEvent} onEdit={() => setIsEditing(true)} onDone={onChanged} />}
          </div>
          {isEditing ? (
            <CommentEditor code={code} e={ticketEvent} onClose={() => setIsEditing(false)} onDone={onChanged} />
          ) : (
            <div className={internal ? "mt-[3px] rounded-md bg-note px-2.5 py-1.5" : ""}>
              {ticketEvent.body && <div className="whitespace-pre-wrap break-words text-body leading-[1.5]">{ticketEvent.body}</div>}
              <Attachments items={ticketEvent.attachments} />
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2.5">
      <Avatar name={name} size={24} />
      <div className="min-w-0 flex-1 pt-0.5 text-body text-ink">
        <span className="font-bold">{name}</span> {historyText(ticketEvent)} <span className="text-meta text-ink-subtlest">·</span> {when}
        {ticketEvent.body && <div className="mt-0.5 break-words text-xs text-ink-subtle">{ticketEvent.body}</div>}
      </div>
    </div>
  );
}
