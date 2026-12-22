import { ArrowRight, Lock } from "lucide-react";
import { useState, type ReactNode } from "react";
import { type Status, type TicketEvent } from "../../../api/client";
import { fmtAgo, fmtDateTime } from "../../../lib/format";
import { PRIORITY_LABEL, TYPE_LABEL } from "../../../lib/labels";
import { Avatar, Lozenge } from "../../../components/Bits";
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
        {ticketEvent.fromValue && <Lozenge status={ticketEvent.fromValue as Status} />}
        <ArrowRight className="h-3.5 w-3.5 text-ink-subtlest" />
        {ticketEvent.toValue && <Lozenge status={ticketEvent.toValue as Status} />}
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
    <span className="text-xs text-ink-subtlest" title={fmtDateTime(ticketEvent.createdAt)}>
      {fmtAgo(ticketEvent.createdAt)}
    </span>
  );
  if (ticketEvent.kind === "comment") {
    const internal = ticketEvent.visibility === "internal";
    return (
      <div className="flex gap-3">
        <Avatar name={name} size={32} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{name}</span>
            {ticketEvent.authorKind === "reporter" && <span className="text-xs text-ink-subtlest">Reporter</span>}
            {internal ? (
              <span className="pill bg-loz-yellow text-loz-yellow-ink">
                <Lock className="h-3 w-3" /> Internal note
              </span>
            ) : (
              ticketEvent.authorKind === "developer" && (
                <span className="pill bg-primary-soft text-primary-ink">
                  Reply to reporter
                </span>
              )
            )}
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
            <div className={`mt-1 rounded ${internal ? "border-l-4 border-note-line bg-note px-3 py-2" : ""}`}>
              {ticketEvent.body && <div className="whitespace-pre-wrap break-words text-sm leading-6">{ticketEvent.body}</div>}
              <Attachments items={ticketEvent.attachments} />
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-3">
      <Avatar name={name} size={32} />
      <div className="min-w-0 flex-1 pt-1 text-sm text-ink">
        <span className="font-semibold">{name}</span> <span className="text-ink-subtle">{historyText(ticketEvent)}</span>
        <div>{when}</div>
        {ticketEvent.body && <div className="mt-0.5 break-words text-xs text-ink-subtle">{ticketEvent.body}</div>}
      </div>
    </div>
  );
}
