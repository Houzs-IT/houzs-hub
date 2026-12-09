import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Calendar, MapPin, Paperclip, Pencil, Repeat, StickyNote, Trash2, Users, Video, Bell, X, Mail } from "lucide-react";
import { cn } from "./kit";
import { DateField } from "./kit";
import {
  DAY, DAY_NAMES, HOUR, MIN, REMINDER_OPTIONS, addDays, atHour, busySentences, directoryTree, floorLabel, fmtDay, fmtDayLong, fmtRange, fmtTime,
  hhmm, inUsualHours, isoDay, minutesOfDay, ms, peopleOf, personLine, personName, remLabel, snapMinutes, startOfDay, withTime,
  type ConflictReply, type Draft, type Meeting, type Person, type Room, bestRoom } from "./meetings";
import { prefersReducedMotion } from "../tickets/board-motion";

export const CONTROL =
  "w-full rounded-md border border-border bg-surface px-3 py-2 text-body text-ink placeholder:text-ink-muted focus:border-primary focus:outline-none";
export const LABEL = "flex flex-col gap-1 text-label font-semibold uppercase tracking-wide text-ink-muted";
const FIELD_LABEL = "flex min-w-0 flex-col gap-1 text-body font-medium text-ink";
const FIELD_BOX = "tap h-8 rounded-md border border-border bg-surface px-3 text-body font-normal text-ink placeholder:text-ink-muted focus:border-primary focus:outline-none";
const FIELD_CONTROL = cn(FIELD_BOX, "w-full");
const FIELD_SELECT = cn(FIELD_CONTROL, "field-select");
const FIELD_HINT = "text-meta font-normal text-ink-muted";
const LABEL_ROW = "inline-flex items-center gap-1.5";
const BTN = "tap inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-surface px-3.5 text-body font-medium text-ink hover:bg-surface-2 disabled:opacity-50";
const PRI = "tap inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full bg-primary px-4 text-body font-semibold text-primary-on hover:opacity-90 disabled:opacity-50";
const CHIP = "tap inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-meta font-medium";
export const chip = (on: boolean) => cn(CHIP, on ? "border-primary bg-primary-soft text-primary-ink" : "border-border bg-surface text-ink");
export { BTN, PRI };

export function Veil({ onClose, children, label, wide }: { onClose: () => void; children: ReactNode; label: string; wide?: boolean }) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
  return (
    <div className={cn("fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-4", wide ? "max-sm:p-0" : "max-sm:items-end max-sm:p-0")} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={label} className={cn("max-h-full w-full overflow-auto rounded-2xl bg-surface shadow-xl", wide ? "max-w-[960px] max-sm:h-full max-sm:rounded-none" : "max-w-[540px] p-5 max-sm:max-h-[90dvh] max-sm:rounded-b-none max-sm:pb-[calc(1.25rem+env(safe-area-inset-bottom))] max-sm:animate-[sheet-in_320ms_cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none")}>{children}</div>
    </div>
  );
}

function popStyle(anchorX: number, anchorY: number, width = 440, height = 470): CSSProperties {
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  if (viewportWidth < 640) return { left: 0, right: 0, bottom: 0 };
  let left = anchorX + 12;
  if (left + width > viewportWidth - 12) left = Math.max(12, anchorX - width - 12);
  return { left: left, top: Math.min(Math.max(12, anchorY - 60), Math.max(12, viewportHeight - height - 12)), width: width };
}

export function PersonSearch({ people, exclude, onPick, placeholder, isDropdown = false }: { people: Person[]; exclude: string[]; onPick: (key: string) => void; placeholder: string; isDropdown?: boolean }) {
  const [query, setQuery] = useState("");
  const [isListOpen, setIsListOpen] = useState(isDropdown);
  const pickable = people.filter((p) => !exclude.includes(p.key));
  const hits = query
    ? pickable.filter((p) => `${p.name} ${p.company} ${p.department} ${p.email ?? ""}`.toLowerCase().includes(query.toLowerCase())).slice(0, isDropdown ? undefined : 8)
    : isDropdown && isListOpen ? pickable : [];
  return (
    <div className="relative">
      <input className={isDropdown ? FIELD_SELECT : FIELD_CONTROL} placeholder={placeholder} aria-label={placeholder} value={query} autoFocus={isDropdown}
        onChange={(event) => { setQuery(event.target.value); setIsListOpen(true); }}
        onFocus={() => setIsListOpen(true)} onBlur={() => setIsListOpen(false)}
        onKeyDown={(event) => { if (event.key === "Escape") setIsListOpen(false); }} />
      {isDropdown && isListOpen && query && hits.length === 0 && (
        <div className="absolute inset-x-0 top-full z-30 mt-1 rounded-lg border border-border bg-surface px-3 py-2 text-body text-ink-muted shadow-lg">No one matches "{query}".</div>
      )}
      {hits.length > 0 && (isListOpen || !isDropdown) && (
        <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-64 overflow-auto rounded-lg border border-border bg-surface pb-1 shadow-lg">
          {directoryTree(hits).map(({ company, departments }) => (
            <div key={company} role="group" aria-label={company}>
              <div className="sticky top-0 border-b border-border bg-surface-2 px-3 py-1.5 text-label font-semibold uppercase tracking-wide text-ink-secondary">{company}</div>
              {departments.flatMap((department) => department.people).map((p) => (
                <button key={p.key} type="button" className="tap block w-full px-3 py-2 text-left text-body hover:bg-surface-2" onMouseDown={(event) => event.preventDefault()} onClick={() => { onPick(p.key); setQuery(""); }}>
                  <b>{p.name}</b> <span className="text-meta text-ink-muted">{p.department}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const personRoleLabel = (isOrganiser: boolean, isMe: boolean): string => [isOrganiser ? "Organiser" : null, isMe ? "You" : null].filter(Boolean).join(" · ");
const ICON_BTN ="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2";
const SHEET_OUT_MS = 200;
const SHEET_BREAKPOINT_PX = 640;
const SHEET_ITEM_IN = {
  header: "max-sm:animate-[sheet-item-in_260ms_ease-out_80ms_backwards] motion-reduce:animate-none",
  body: "max-sm:animate-[sheet-item-in_260ms_ease-out_140ms_backwards] motion-reduce:animate-none",
  footer: "max-sm:animate-[sheet-item-in_260ms_ease-out_200ms_backwards] motion-reduce:animate-none",
} as const;

export type MeetingFile ={ id: number; file_name: string; size_bytes: number; mime_type?: string };

export function MeetingDetail(props: {
  m: Meeting; rooms: Room[]; people: Map<string, Person>; me: string; x: number; y: number; color: string;
  history: { at: string; who: string; text: string }[] | null; files: MeetingFile[];
  canChange: boolean; busy: boolean;
  onClose: () => void; onEdit: () => void; onCancel: () => void; onStart: () => void; onEnd: () => void; onFile: (f: MeetingFile) => void;
}) {
  const { m: meeting, people } = props;
  const room = props.rooms.find((z) => z.id === meeting.roomId);
  const org = people.get(meeting.organizer);
  const canEdit = props.canChange && meeting.status !== "ended" && !meeting.guest;
  const [isClosing, setIsClosing] = useState(false);
  const isClosingRef = useRef(false);
  const closeSheet = (): void => {
    if (isClosingRef.current) return;
    if (window.innerWidth >= SHEET_BREAKPOINT_PX || prefersReducedMotion()) { props.onClose(); return; }
    isClosingRef.current = true;
    setIsClosing(true);
    window.setTimeout(props.onClose, SHEET_OUT_MS);
  };
  useEffect(() => {
    const personKey = (event: KeyboardEvent) => { if (event.key === "Escape") closeSheet(); };
    window.addEventListener("keydown", personKey);
    return () => window.removeEventListener("keydown", personKey);
  }, [props]);
  const row = (icon: ReactNode, body: ReactNode) => (<><span className="mt-0.5 text-ink-secondary">{icon}</span><div className="min-w-0">{body}</div></>);
  const cardPosition = popStyle(props.x, props.y);
  // popStyle clamps top for a 470px card, so a taller card must also stop 12px above the viewport bottom.
  const cardStyle: CSSProperties = typeof cardPosition.top === "number" ? { ...cardPosition, maxHeight: `min(85vh, calc(100vh - ${cardPosition.top + 12}px))` } : cardPosition;
  return (
    <>
      <div className={cn("fixed inset-0 z-[39] bg-black/45 sm:bg-transparent motion-reduce:animate-none", isClosing ? "max-sm:animate-[sheet-fade-out_200ms_ease-in_forwards]" : "max-sm:animate-[sheet-fade-in_200ms_ease-out]")} onPointerDown={closeSheet} />
      <div role="dialog" aria-label="Meeting details" className={cn("fixed z-40 flex max-h-[85dvh] flex-col overflow-hidden rounded-[20px] bg-surface p-4 pt-3 shadow-2xl max-sm:rounded-b-none max-sm:pb-[calc(1rem+env(safe-area-inset-bottom))] motion-reduce:animate-none", isClosing ? "pointer-events-none max-sm:animate-[sheet-out_200ms_ease-in_forwards]" : "max-sm:animate-[sheet-in_320ms_cubic-bezier(0.32,0.72,0,1)]")} style={cardStyle}>
        <span aria-hidden="true" className="mx-auto mb-2 block h-1 w-12 shrink-0 rounded-full bg-border sm:hidden" />
        <div className="flex shrink-0 justify-end gap-0.5">
          {canEdit && <button type="button" aria-label="Edit" className={ICON_BTN} onClick={props.onEdit}><Pencil size={17} /></button>}
          {props.canChange && meeting.status !== "ended" && <button type="button" aria-label="Cancel meeting" className={ICON_BTN} onClick={props.onCancel}><Trash2 size={17} /></button>}
          <button type="button" aria-label="Close" className={ICON_BTN} onClick={closeSheet}><X size={17} /></button>
        </div>
        <div className={cn("grid shrink-0 grid-cols-[22px_minmax(0,1fr)] gap-x-3.5 gap-y-3 text-body", SHEET_ITEM_IN.header)}>
          <span className="mt-1.5 h-3.5 w-3.5 rounded" style={{ background: props.color }} />
          <div>
            <div className="text-heading-lg leading-7 text-ink">{meeting.title || "(No title)"}</div>
            <div className="text-ink-secondary">{fmtDayLong(ms(meeting.start))} · {fmtRange(ms(meeting.start), ms(meeting.end))}{meeting.seriesId ? " · repeats" : ""}</div>
            <div className="mt-1.5">
              {meeting.status === "live" ? <span className="rounded-full bg-synced-bg px-2 py-0.5 text-label font-semibold text-synced">In progress{meeting.startedAt ? ` · started ${fmtTime(ms(meeting.startedAt))}` : ""}</span>
                : meeting.status === "ended" ? <span className="rounded-full bg-surface-2 px-2 py-0.5 text-label font-semibold text-ink-secondary">Ended{meeting.endedAt ? ` ${fmtTime(ms(meeting.endedAt))}` : ""}</span>
                : <span className="rounded-full bg-primary-soft px-2 py-0.5 text-label font-semibold text-primary-ink">Coming up</span>}
            </div>
          </div>
          {row(<MapPin size={17} />, room ? [room.name, floorLabel(room.floor), `${room.seats} seats`].filter(Boolean).join(" · ") : "No room")}
          {meeting.video.url && row(<Video size={17} />, <>
            <a href={meeting.video.url} target="_blank" rel="noopener noreferrer" className={cn(PRI, "h-8 no-underline")}>Join {meeting.video.type === "meet" ? "Google Meet" : meeting.video.type === "zoom" ? "Zoom" : "video call"}</a>
            <div className="mt-1 break-all text-meta text-ink-muted">{meeting.video.url}</div>
          </>)}
          {row(<Calendar size={17} />, meeting.guest
            ? <>Guest booking through a link, confirmed automatically<br /><span className="text-ink-secondary">Host: {personLine(meeting.organizer, people)}</span></>
            : <>Booked by <b>{org?.name ?? meeting.organizer}</b>{meeting.bookedBy !== meeting.organizer ? ` (by ${personName(meeting.bookedBy, people)})` : ""}<br /><span className="text-ink-secondary">{[org?.company, org?.department].filter(Boolean).join(" · ")}</span></>)}
          {meeting.guest && row(<Users size={17} />, <><b>{meeting.guest.name}</b>{meeting.guest.company ? ` · ${meeting.guest.company}` : ""}<br /><span className="text-body text-ink-secondary">{meeting.guest.phone} · {meeting.guest.email}</span></>)}
        </div>
        <div className={cn("mt-3 grid min-h-0 flex-1 grid-cols-[22px_minmax(0,1fr)] content-start gap-x-3.5 gap-y-3 overflow-y-auto overscroll-contain pr-2 text-body", SHEET_ITEM_IN.body)}>
          {row(<Users size={17} />, <>
            <b className="font-medium">{peopleOf(meeting).length} {peopleOf(meeting).length === 1 ? "person" : "people"}</b>
            <div className="mt-1 space-y-1.5 text-body">
              {peopleOf(meeting).map((personKey) => <div key={personKey}>{personName(personKey, people)}{personRoleLabel(personKey === meeting.organizer, personKey === props.me) && <span className="ml-1 rounded-full bg-primary-soft px-1.5 py-0.5 text-label font-semibold text-primary-ink">{personRoleLabel(personKey === meeting.organizer, personKey === props.me)}</span>} <span className="text-ink-muted">· {[people.get(personKey)?.company, people.get(personKey)?.department].filter(Boolean).join(" · ")}</span></div>)}
            </div>
          </>)}
          {meeting.notes && row(<StickyNote size={17} />, <span className="whitespace-pre-wrap text-ink-secondary">{meeting.notes}</span>)}
          {props.files.length > 0 && row(<Paperclip size={17} />, <div className="flex flex-wrap gap-1.5">{props.files.map((file) => <button key={file.id} type="button" onClick={() => props.onFile(file)} className={cn(CHIP, "border-border")}>{file.file_name}</button>)}</div>)}
          {meeting.reminders && meeting.reminders.length > 0 && row(<Bell size={17} />, <span className="text-body text-ink-secondary">{meeting.reminders.map((reminder) => `${remLabel(reminder.min)} by ${reminder.ch.map((channel) => (channel === "erp" ? "ERP" : channel === "email" ? "email" : "WhatsApp")).join(" and ")}`).join("; ")}</span>)}
          {meeting.guestEmails && meeting.guestEmails.length > 0 && row(<Mail size={17} />, <span className="text-body text-ink-secondary">Outside guests: {meeting.guestEmails.join(", ")}</span>)}
          {meeting.emails && meeting.emails.length > 0 && row(<Mail size={17} />, (
            <details className="text-body text-ink-secondary" open={meeting.emails.some((sentEmail) => !sentEmail.sentAt)}><summary className="cursor-pointer">Emails · {meeting.emails.filter((sentEmail) => sentEmail.sentAt).length} sent{meeting.emails.some((sentEmail) => !sentEmail.sentAt && sentEmail.error) ? `, ${meeting.emails.filter((sentEmail) => !sentEmail.sentAt && sentEmail.error).length} failed` : ""}</summary>
              {meeting.emails.map((sentEmail, i) => (
                <div key={i} className="mt-1">{({ invite: "Invitation", changed: "Change", cancelled: "Cancellation", reminder: "Reminder", guest_confirm: "Booking confirmation", guest_notice: "Guest booking notice" } as Record<string, string>)[sentEmail.kind] ?? sentEmail.kind} to {sentEmail.to.join(", ")}: {sentEmail.sentAt ? <b className="text-ink">sent</b> : sentEmail.error ? <span className="text-warning-text">not sent, {sentEmail.error}</span> : <span className="text-ink-muted">waiting to send</span>}</div>
              ))}
            </details>
          ))}
          {props.history && props.history.length > 0 && row(<Repeat size={17} />, (
            <details className="text-body text-ink-secondary"><summary className="cursor-pointer">History · {props.history.length}</summary>
              {props.history.map((entry, i) => <div key={i} className="mt-1">{fmtDay(ms(entry.at))} {fmtTime(ms(entry.at))} · <b className="text-ink">{personName(entry.who, people)}</b> {entry.text}</div>)}
            </details>
          ))}
        </div>
        {meeting.status !== "ended" && (
          <div className={cn("mt-3.5 flex shrink-0 flex-wrap items-center gap-2 border-t border-border pt-3", SHEET_ITEM_IN.footer)}>
            {canEdit && <button type="button" className={cn(BTN, "h-11 sm:hidden")} onClick={props.onEdit}>Edit</button>}
            {props.canChange && <>
              {meeting.status === "scheduled" && <button type="button" className={cn(PRI, "h-11 sm:h-9")} disabled={props.busy} onClick={props.onStart}>Start meeting</button>}
              {meeting.status === "live" && <button type="button" className={cn(BTN, "h-11 sm:h-9")} disabled={props.busy} onClick={props.onEnd}>End meeting</button>}
            </>}
            <span className="min-w-[160px] flex-1 text-meta text-ink-secondary">
              {props.canChange ? (meeting.status === "live" ? `Ends by itself at ${fmtTime(ms(meeting.end))}.` : `Starts by itself at ${fmtTime(ms(meeting.start))} if no one presses it.`) :`Only ${org?.name ?? "the organiser"} can start or end it. It starts and ends by itself on time.`}
            </span>
          </div>
        )}
      </div>
    </>
  );
}

const REPEAT_OPTIONS = (start: number): [Draft["repeat"], string][] => [
  ["none", "Does not repeat"], ["daily", "Every day"], ["weekdays", "Every weekday (Mon - Fri)"], ["weekly", `Every week on ${DAY_NAMES[new Date(start).getDay()]}`], ["monthly", `Every month on day ${new Date(start).getDate()}`],
];

// Over-full rooms warn but still book.
function RoomPicker({ rooms, d: draft, busyRooms, onRoom, compact, onOnline }: { rooms: Room[]; d: Draft; busyRooms: Set<number>; onRoom: (id: number | null) => void; compact: boolean; onOnline: (() => void) | null }) {
  const [online, setOnline] = useState(draft.roomId === null && draft.id !== null);
  const count = 1 + draft.attendees.length;
  const best = bestRoom(rooms, count, busyRooms);
  const room = rooms.find((roomOption) => roomOption.id === draft.roomId);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={chip(!online)} onClick={() => { setOnline(false); if (draft.roomId === null) onRoom(best?.id ?? null); }}>In person</button>
        <button type="button" className={chip(online)} onClick={() => { setOnline(true); onRoom(null); onOnline?.(); }}>Online</button>
        {online
          ? <span className="min-w-0 flex-1 text-meta font-normal text-ink-muted">No room. Only people in it can see it.</span>
          : <select aria-label="Room" className={cn(FIELD_BOX, "field-select min-w-[12rem] flex-1 truncate")} value={draft.roomId ?? ""} onChange={(event) => onRoom(event.target.value ? Number(event.target.value) : null)}>
            <option value="" disabled>Pick a room</option>
            {rooms.filter((roomOption) => roomOption.active).map((roomOption) => (
              <option key={roomOption.id} value={roomOption.id}>
                {roomOption.name} · {roomOption.seats} seats{busyRooms.has(roomOption.id) ? " · taken" : " · free"}{best?.id === roomOption.id ? " · best fit" : ""}{inUsualHours(roomOption, draft.start, draft.end) ? "" : " · after hours"}
              </option>
            ))}
          </select>}
      </div>
      {!online && (
        <>
          {room && room.seats < count && (
            <div className="text-meta text-warning-text">
              {count} people, but {room.name} seats {room.seats}. You can still book it.
              {best && best.id !== room.id && <> <button type="button" className="font-semibold underline" onClick={() => onRoom(best.id)}>Use {best.name} ({best.seats} seats)</button></>}
            </div>
          )}
          {room && room.seats >= count && best && best.id !== room.id && room.seats > best.seats * 2 && !compact && (
            <div className="text-meta text-ink-secondary">
              {room.name} is large for {count}. <button type="button" className="font-semibold underline" onClick={() => onRoom(best.id)}>Use {best.name} ({best.seats} seats)</button>
            </div>
          )}
          {room && !inUsualHours(room, draft.start, draft.end) && <div className="text-meta text-warning-text">Outside this room's usual hours ({room.open_from}:00 - {room.open_to}:00). You can still book it; it counts as after hours.</div>}
        </>
      )}
    </div>
  );
}

export function QuickBook(props: {
  draft: Draft; rooms: Room[]; people: Person[]; busyRooms: Set<number>; saving: boolean;
  onClose: () => void; onMore: (draft: Draft) => void; onSave: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState(props.draft);
  return (
    <>
      <div className="fixed inset-0 z-[39]" onPointerDown={props.onClose} />
      <form role="dialog" aria-label="Quick booking" className="fixed z-40 flex max-h-[calc(100dvh-24px)] flex-col overflow-hidden rounded-xl bg-surface shadow-2xl"
        style={popStyle(window.innerWidth / 2 - 220, window.innerHeight / 2 - 160)} onSubmit={(event) => { event.preventDefault(); props.onSave(draft); }}>
        <div className="flex items-center gap-2 border-b border-border py-1.5 pl-4 pr-1.5">
          <h2 className="m-0 min-w-0 flex-1 text-title font-semibold text-ink">Quick booking</h2>
          <button type="button" aria-label="Close" className="tap inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={props.onClose}><X size={18} /></button>
        </div>
        <div className="flex min-h-0 flex-col gap-3 overflow-auto p-4">
          <label className={FIELD_LABEL}><span className={LABEL_ROW}><Pencil size={14} className="text-ink-muted" aria-hidden="true" />Title</span>
            <input autoFocus required className={FIELD_CONTROL} placeholder="Weekly IT sync" value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          </label>
          <div className={cn(LABEL_ROW, "text-body text-ink-secondary")}><Calendar size={14} className="text-ink-muted" aria-hidden="true" />{fmtDayLong(draft.start)} · <b className="font-semibold text-ink">{fmtRange(draft.start, draft.end)}</b></div>
          <div className={FIELD_LABEL}><span className={LABEL_ROW}><MapPin size={14} className="text-ink-muted" aria-hidden="true" />Where</span>
            <RoomPicker rooms={props.rooms} d={draft} busyRooms={props.busyRooms} onRoom={(id) => setDraft({ ...draft, roomId: id })} compact onOnline={null} />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <label className={FIELD_LABEL}><span className={LABEL_ROW}><Repeat size={14} className="text-ink-muted" aria-hidden="true" />Repeat</span>
              <select className={FIELD_SELECT} value={draft.repeat} onChange={(event) => setDraft({ ...draft, repeat: event.target.value as Draft["repeat"], repeatUntil: draft.repeatUntil ?? isoDay(addDays(draft.start, 56)) })}>
                {REPEAT_OPTIONS(draft.start).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {draft.repeat !== "none" && <label className={FIELD_LABEL}>Until<DateField aria-label="Repeat until" fullWidth min={isoDay(draft.start)} value={draft.repeatUntil ?? ""} onChange={(value) => setDraft({ ...draft, repeatUntil: value || null })} /></label>}
          </div>
          <div className={FIELD_LABEL}><span className={LABEL_ROW}><Users size={14} className="text-ink-muted" aria-hidden="true" />People</span>
            {draft.attendees.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {draft.attendees.map((personKey) => <span key={personKey} className="inline-flex h-7 items-center gap-1 rounded-full bg-primary-soft pl-2.5 pr-1 text-meta font-normal text-primary-ink">{props.people.find((x) => x.key === personKey)?.name ?? personKey}<button type="button" aria-label={`Remove ${personKey}`} className="tap inline-flex items-center justify-center rounded-full p-0.5" onClick={() => setDraft({ ...draft, attendees: draft.attendees.filter((a) => a !== personKey) })}><X size={13} /></button></span>)}
              </div>
            )}
            <PersonSearch people={props.people} exclude={[draft.organizer, ...draft.attendees]} placeholder="Add people by name" onPick={(personKey) => setDraft({ ...draft, attendees: [...draft.attendees, personKey] })} />
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-border px-4 py-3">
          <button type="button" className={cn(BTN, "mr-auto")} onClick={() => props.onMore(draft)}>More options</button>
          <button type="button" className={BTN} onClick={props.onClose}>Cancel</button>
          <button className={PRI} disabled={props.saving}>{props.saving ? "Saving..." : "Save"}</button>
        </div>
      </form>
    </>
  );
}

export function ConflictDialog(props: {
  reply: ConflictReply; draft: Draft; rooms: Room[]; people: Map<string, Person>;
  onClose: () => void; onApply: (draft: Draft) => void;
}) {
  const { conflict, suggestTime, suggestRooms } = props.reply;
  const draft = props.draft;
  const room = props.rooms.find((x) => x.id === draft.roomId);
  const durationMs = draft.end - draft.start;
  const suggestedStart = suggestTime ? ms(suggestTime) : null;
  return (
    <Veil onClose={props.onClose} label="Can't book">
      {conflict.rules.length > 0 && (
        <Alert tone="warn" title="This room's rules don't allow it">{conflict.rules.map((x, i) => <p key={i} className="my-1 text-ink-secondary">{x}</p>)}</Alert>
      )}
      {conflict.people.length > 0 && (
        <Alert tone="err" title={conflict.people.length === 1 ? `${personName(conflict.people[0].key, props.people)} is already booked` : `${conflict.people.length} people are already booked`}>
          {busySentences(conflict, props.people).map((sentence, i) => <p key={i} className="my-1 text-ink-secondary">{sentence}</p>)}
          <p className="mt-1.5 text-ink-secondary">You cannot book {conflict.people.length === 1 ? personName(conflict.people[0].key, props.people) : "them"} for {fmtRange(draft.start, draft.end)}.</p>
        </Alert>
      )}
      {conflict.room && (
        <Alert tone="warn" title={`${room?.name ?? "The room"} is taken at that time`}>
          <p className="my-1 text-ink-secondary"><b className="text-ink">{conflict.room.title}</b> has it from {fmtTime(conflict.room.start)} to {fmtTime(conflict.room.end)}{room?.buffer_min ? `, and this room keeps ${room.buffer_min} minutes free between meetings` : ""}.</p>
        </Alert>
      )}
      {(conflict.room || conflict.rules.length > 0) && (suggestRooms.length > 0
        ? <>
          <div className="mb-1.5 mt-2 text-label font-semibold uppercase tracking-wide text-ink-muted">Free at the same time</div>
          <div className="flex flex-col gap-2">
            {suggestRooms.map((a, i) => (
              <div key={a.id} className={cn("flex items-center gap-3 rounded-xl border p-3", i === 0 ? "border-primary bg-primary-soft/40" : "border-border")}>
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: props.rooms.find((x) => x.id === a.id)?.color }} />
                <div className="flex-1"><b>{a.name}</b>{i === 0 && <span className="ml-1.5 rounded-full bg-synced-bg px-2 py-0.5 text-label font-semibold text-synced">Best fit</span>}
                  <div className="text-meta text-ink-secondary">{[`${a.seats} seats`, a.equipment.join(", ") || "No equipment", floorLabel(a.floor)].filter(Boolean).join(" · ")}</div></div>
                <button type="button" className={i === 0 ? PRI : BTN} onClick={() => props.onApply({ ...draft, roomId: a.id })}>Use {a.name}</button>
              </div>
            ))}
          </div>
        </>
        : <p className="text-ink-secondary">No other room with enough seats is free then.</p>)}
      {suggestedStart !== null ? (
        <>
          <div className="mb-1.5 mt-3.5 text-label font-semibold uppercase tracking-wide text-ink-muted">{conflict.people.length ? "Everyone is free from" : "Or keep this room"}</div>
          <div className="flex items-center gap-3 rounded-xl border border-border p-3">
            <div className="flex-1"><b>{fmtDay(suggestedStart)}, {fmtRange(suggestedStart, suggestedStart + durationMs)}</b><div className="text-meta text-ink-secondary">{room ? `${room.name} is free then too` : "Everyone you picked is free"}</div></div>
            <button type="button" className={PRI} onClick={() => props.onApply({ ...draft, start: suggestedStart, end: suggestedStart + durationMs })}>Move to {fmtTime(suggestedStart)}</button>
          </div>
        </>
      ) : <p className="mt-3 text-ink-secondary">No common free time left that day. Pick another day.</p>}
      <div className="mt-4 flex justify-end"><button type="button" className={BTN} onClick={props.onClose}>Back to editing</button></div>
      {conflict.people.length > 0 && <p className="mt-2.5 text-meta text-ink-muted">To go ahead without someone, remove them yourself in the People list. The system never drops anyone for you.</p>}
    </Veil>
  );
}

function Alert({ tone, title, children }: { tone: "warn" | "err"; title: string; children: ReactNode }) {
  return (
    <div className="mb-3.5 flex items-start gap-3">
      <span className={cn("flex h-8 w-8 flex-none items-center justify-center rounded-full font-bold", tone === "err" ? "bg-err-bg text-err" : "bg-warning-bg text-warning-text")}>!</span>
      <div className="flex-1"><h3 className="text-heading font-bold text-ink">{title}</h3>{children}</div>
    </div>
  );
}

export function ScopeQuestion({ title, act, isRepeating, onClose, onPick }: { title: string; act: "save" | "cancel"; isRepeating: boolean; onClose: () => void; onPick: (scope: "one" | "following") => void }) {
  if (!isRepeating) {
    return (
      <Veil onClose={onClose} label="Cancel meeting">
        <h3 className="text-heading font-bold">Cancel this meeting?</h3>
        <p className="my-2 text-ink-secondary">{title} is cancelled and everyone in it gets an email.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Keep it</button>
          <button type="button" className={PRI} onClick={() => onPick("one")}>Cancel meeting</button>
        </div>
      </Veil>
    );
  }
  return (
    <Veil onClose={onClose} label="Repeating meeting">
      <h3 className="text-heading font-bold">{act === "cancel" ? "Cancel repeating meeting" : "Change repeating meeting"}</h3>
      <p className="my-2 text-ink-secondary">{title} repeats. Which ones?</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={BTN} onClick={onClose}>Back</button>
        <button type="button" className={BTN} onClick={() => onPick("one")}>This meeting</button>
        <button type="button" className={PRI} onClick={() => onPick("following")}>This and following</button>
      </div>
    </Veil>
  );
}

export function PeoplePicker({ people, value, exclude, onChange }: { people: Person[]; value: string[]; exclude: string; onChange: (v: string[]) => void }) {
  const tree = useMemo(() => directoryTree(people.filter((p) => p.key !== exclude)), [people, exclude]);
  const own = people.find((x) => x.key === exclude);
  const [companyName, setCompanyName] = useState(() => (own && tree.some((t) => t.company === own.company) ? own.company : tree[0]?.company ?? ""));
  const comp = tree.find((t) => t.company === companyName) ?? tree.at(0);
  const [dept, setDept] = useState(() => own?.department ?? "");
  const dep = comp?.departments.find((x) => x.name === dept) ?? comp?.departments.at(0);
  if (!comp) return <p className="text-ink-muted">No one in the staff list yet.</p>;
  const inDept = dep?.people ?? [];
  const allOn = inDept.length > 0 && inDept.every((p) => value.includes(p.key));
  const toggle = (personKey: string) => onChange(value.includes(personKey) ? value.filter((x) => x !== personKey) : [...value, personKey]);
  return (
    <div className="flex flex-col gap-3">
      <PersonSearch people={people} exclude={[exclude, ...value]} placeholder="Search people in any company" onPick={(personKey) => onChange([...value, personKey])} />
      <div className="-mb-2 text-body font-medium text-ink">Company</div>
      {tree.length > 6
        ? <select className={FIELD_SELECT} value={comp.company} onChange={(event) => { setCompanyName(event.target.value); setDept(""); }} aria-label="Company">{tree.map((t) => <option key={t.company}>{t.company}</option>)}</select>
        : <div className="flex flex-wrap gap-1.5">{tree.map((t) => <button key={t.company} type="button" className={chip(t.company === comp.company)} onClick={() => { setCompanyName(t.company); setDept(""); }}>{t.company}</button>)}</div>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <div>
          <div className="mb-1 text-body font-medium text-ink">Department</div>
          <div className="overflow-hidden rounded-lg border border-border">
            {comp.departments.map((x) => {
              const selectedCount = x.people.filter((p) => value.includes(p.key)).length;
              return (
                <button key={x.name} type="button" onClick={() => setDept(x.name)} className={cn("tap flex h-8 w-full items-center border-b border-border/60 px-3 text-left text-body last:border-b-0", x === dep ? "bg-primary-soft font-medium" : "bg-surface")}>
                  {x.name}<span className={cn("ml-auto text-meta", selectedCount ? "text-synced" : "text-ink-muted")}>{selectedCount ? (selectedCount === x.people.length ? `All ${selectedCount}` : `${selectedCount} of ${x.people.length}`) : x.people.length}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <div className="mb-1 text-body font-medium text-ink">People in {dep?.name}</div>
          <div className="overflow-hidden rounded-lg border border-border">
            <label className="tap flex h-8 cursor-pointer items-center gap-2.5 bg-surface-2 px-3 text-body font-medium">
              <input type="checkbox" className="accent-[rgb(var(--primary))]" checked={allOn} onChange={() => onChange(allOn ? value.filter((v) => !inDept.some((p) => p.key === v)) : [...new Set([...value, ...inDept.map((p) => p.key)])])} />Whole department
            </label>
            {inDept.map((p) => (
              <label key={p.key} className="tap flex h-8 cursor-pointer items-center gap-2.5 border-t border-border/60 px-3 text-body">
                <input type="checkbox" className="accent-[rgb(var(--primary))]" checked={value.includes(p.key)} onChange={() => toggle(p.key)} />{p.name}
              </label>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

type Busy = { title: string; start: number; end: number; people: string[]; roomId: number | null; id: number };

export function FindTime({ d: draft, rooms, people, meetings, now, onPick }: { d: Draft; rooms: Room[]; people: Map<string, Person>; meetings: Meeting[]; now: number; onPick: (s: number, e: number, roomId?: number | null) => void }) {
  const base = Math.max(startOfDay(draft.start), startOfDay(now));
  const [from, setFrom] = useState(isoDay(base));
  const [to, setTo] = useState(isoDay(addDays(base, 6)));
  const [lengthMin, setLengthMin] = useState(Math.round((draft.end - draft.start) / MIN));
  const [open, setOpen] = useState<number | null>(null);
  const who = [draft.organizer, ...draft.attendees.filter((a) => a !== draft.organizer)];
  const busy: Busy[] = meetings.filter((m) => m.id !== draft.id && m.status !== "ended").map((m) => ({ id: m.id, title: m.title, start: ms(m.start), end: ms(m.end), people: peopleOf(m), roomId: m.roomId }));
  const durationMs = lengthMin * MIN;
  const days: number[] = [];
  for (let t = withTime(from, "00:00"); t <= withTime(to, "00:00") && days.length < 31; t = addDays(t, 1)) days.push(t);
  const freeRoomsAt = (s: number) => rooms.filter((r) => r.active && r.seats >= who.length && !busy.some((b) => b.roomId === r.id && b.start < s + durationMs + r.buffer_min * MIN && s - r.buffer_min * MIN < b.end) && !r.closures.some((c) => s < withTime(c.to, "00:00") + DAY && withTime(c.from, "00:00") < s + durationMs));
  const result = days.map((day) => {
    const slots: { t: number; rooms: Room[] }[] = [];
    for (let t = atHour(day, 8); t + durationMs <= atHour(day, 21); t += 30 * MIN) {
      if (t < now) continue;
      if (!who.every((k) => !busy.some((b) => b.people.includes(k) && b.start < t + durationMs && t < b.end))) continue;
      const freeRooms = freeRoomsAt(t);
      if (freeRooms.length || draft.roomId === null) slots.push({ t, rooms: freeRooms });
    }
    return { day, slots };
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2.5">
        <label className={FIELD_LABEL}>From<DateField aria-label="From" fullWidth min={isoDay(Date.now())} value={from} onChange={(pickedDay) => { if (pickedDay) setFrom(pickedDay); }} /></label>
        <label className={FIELD_LABEL}>To<DateField aria-label="To" fullWidth min={from} value={to} onChange={(pickedDay) => { if (pickedDay) setTo(pickedDay); }} /></label>
        <label className={cn(FIELD_LABEL, "col-span-2 items-start")}>Length<select className={cn(FIELD_BOX, "field-select")} value={lengthMin} onChange={(event) => setLengthMin(Number(event.target.value))}>{[30, 45, 60, 90, 120, 180].map((v) => <option key={v} value={v}>{v < 60 ? `${v} min` : `${v / 60} h`}</option>)}</select></label>
      </div>
      <div className="text-body text-ink-secondary">{who.length} {who.length === 1 ? "person" : "people"} · times when everyone is free{draft.roomId === null ? "" : ` and a room with ${who.length}+ seats is open`}.</div>
      {result.map(({ day, slots }) => (
        <div key={day}>
          <div className="mb-1.5 text-label font-semibold uppercase tracking-wide text-ink-muted">{fmtDay(day)}{slots.length ? "" : " · no common time"}</div>
          {slots.length ? (
            <div className="flex flex-wrap gap-1.5">
              {slots.slice(0, open === day ? 99 : 6).map((s) => (
                <button key={s.t} type="button" title={s.rooms.map((r) => r.name).join(", ")} className={cn(chip(s.t === draft.start), "whitespace-nowrap")}
                  onClick={() => onPick(s.t, s.t + durationMs, (s.rooms.find((r) => r.id === draft.roomId) ?? s.rooms.at(0))?.id ?? null)}>
                  {fmtRange(s.t, s.t + durationMs)}<span className="font-normal text-ink-muted">{s.rooms.length ? `${s.rooms.length} ${s.rooms.length === 1 ? "room" : "rooms"}` : "no room"}</span>
                </button>
              ))}
              {slots.length > 6 && open !== day && <button type="button" className="tap h-8 px-1 text-meta font-semibold text-primary" onClick={() => setOpen(day)}>{slots.length - 6} more</button>}
            </div>
          ) : <div className="text-meta text-ink-muted">Someone is busy all day, or no room fits.</div>}
        </div>
      ))}
      <div className="mt-1.5 border-t border-border pt-3">
        <div className="text-body font-semibold text-ink">Who is busy on {fmtDay(draft.start)}</div>
        <div className={FIELD_HINT}>The outlined box is this meeting. Grey blocks are busy. Tap a room's column to book that room at that time. Scroll sideways for more rooms.</div>
      </div>
      <DayColumns d={draft} rooms={rooms} people={people} busy={busy} who={who} onPick={onPick} />
    </div>
  );
}

function DayColumns({ d: draft, rooms, people, busy, who, onPick }: { d: Draft; rooms: Room[]; people: Map<string, Person>; busy: Busy[]; who: string[]; onPick: (s: number, e: number, roomId?: number | null) => void }) {
  const day = startOfDay(draft.start);
  const rowHeightPx = 34;
  const durationMs = draft.end - draft.start;
  const cols = [
    ...who.map((k) => ({ key: k, label: personName(k, people), sub: people.get(k)?.department ?? "", room: null as Room | null, items: busy.filter((b) => b.people.includes(k) && startOfDay(b.start) === day) })),
    ...rooms.filter((r) => r.active).map((r) => ({ key: `r${r.id}`, label: r.name, sub: `${r.seats} seats${r.seats < who.length ? " (small)" : ""}`, room: r as Room | null, items: busy.filter((b) => b.roomId === r.id && startOfDay(b.start) === day) })),
  ];
  const top = (t: number) => ((minutesOfDay(t) - 8 * 60) / 60) * rowHeightPx;
  return (
    <div className="overflow-x-auto">
      <div style={{ minWidth: cols.length * 70 + 44 }}>
        <div className="grid border-b border-border text-label text-ink-secondary" style={{ gridTemplateColumns: `44px repeat(${cols.length}, minmax(64px, 1fr))` }}>
          <span className="sticky left-0 z-10 bg-surface" />{cols.map((c) =><span key={c.key} className={cn("px-0.5 py-1 text-center", c.room && "bg-surface-2")}><b style={{ color: c.room?.color }} className={c.room ? "" : "text-ink"}>{c.label}</b><br />{c.sub}</span>)}
        </div>
        <div className="relative grid" style={{ gridTemplateColumns: `44px repeat(${cols.length}, minmax(64px, 1fr))`, height: 13 * rowHeightPx, backgroundImage: `repeating-linear-gradient(to bottom, rgb(var(--border) / 0.6) 0, rgb(var(--border) / 0.6) 1px, transparent 1px, transparent ${rowHeightPx}px)` }}>
          <div className="sticky left-0 z-10 bg-surface pr-1.5 text-right text-micro text-ink-muted">{Array.from({ length: 13 }, (_, i) => <div key={i} style={{ height: rowHeightPx, transform: "translateY(-6px)" }}>{i ? `${(8 + i) % 12 || 12}${8 + i < 12 ? "a" : "p"}` : ""}</div>)}</div>
          {cols.map((c) => (
            <div key={c.key} className={cn("relative border-l border-border/60", c.room && "cursor-pointer")}
              onClick={(event) => { if (!c.room) return; const r = event.currentTarget.getBoundingClientRect(); const s = atHour(day, 0) + snapMinutes(8 * 60 + ((event.clientY - r.top) / rowHeightPx) * 60, 30) * MIN; onPick(s, s + durationMs, c.room.id); }}>
              {c.items.map((b) => <div key={b.id} className="absolute inset-x-0.5 overflow-hidden rounded border border-border bg-surface-2 px-1 text-micro text-ink-secondary" style={{ top: top(b.start), height: ((b.end - b.start) / HOUR) * rowHeightPx - 2 }}>{b.title}</div>)}
              {(!c.room || c.room.id === draft.roomId) && <div className="pointer-events-none absolute inset-x-0.5 rounded border-2 border-primary bg-primary/10" style={{ top: top(draft.start), height: (durationMs / HOUR) * rowHeightPx }} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MeetingEditor(props: {
  draft: Draft; isNew: boolean; me: string; rooms: Room[]; people: Person[]; peopleMap: Map<string, Person>; meetings: Meeting[]; now: number;
  busyRoomsFor: (draft: Draft) => Set<number>; saving: boolean; pendingFiles: File[]; onFiles: (f: File[]) => void;
  canMakeMeet: boolean;
  onClose: () => void; onSave: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(props.draft);
  const [isChangingOrganiser, setIsChangingOrganiser] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const savedMeetUrl = props.draft.videoType === "meet" ? props.draft.videoUrl : "";
  const isMeetMadeOnSave = draft.videoType === "meet" && props.canMakeMeet && !draft.videoUrl;
  const [tab, setTab] = useState<"people" | "find">("people");
  const [isShowingMoreOptions, setIsShowingMoreOptions] = useState(false);
  const extraRowsHidden = isShowingMoreOptions ? "" : "max-sm:hidden";
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (x: Partial<Draft>) => setDraft((v) => ({ ...v, ...x }));
  const day = isoDay(draft.start);
  const addFiles = (list: FileList | File[]) => {
    const ok = [...list].filter((f) => f.size <= 25 * 1024 * 1024);
    props.onFiles([...props.pendingFiles, ...ok].slice(0, 10));
  };
  return (
    <Veil onClose={props.onClose} label="Meeting" wide>
      <form onSubmit={(event) => { event.preventDefault(); props.onSave(draft); }}>
        <div className="flex items-center gap-2 border-b border-border py-1.5 pl-4 pr-1.5">
          <h2 className="m-0 min-w-0 flex-1 text-title font-semibold text-ink">{props.isNew ? "New meeting" : "Edit meeting"}</h2>
          <button type="button" aria-label="Close" className="tap inline-flex h-8 w-8 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={props.onClose}><X size={18} /></button>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)]">
          <div className="flex min-w-0 flex-col gap-3 p-4">
            <label className={FIELD_LABEL}><span className={LABEL_ROW}><Pencil size={14} className="text-ink-muted" aria-hidden="true" />Title</span>
              <input autoFocus required className={FIELD_CONTROL} placeholder="Weekly IT sync" value={draft.title} onChange={(event) => set({ title: event.target.value })} />
            </label>
            <label className={FIELD_LABEL}><span className={LABEL_ROW}><Calendar size={14} className="text-ink-muted" aria-hidden="true" />Date</span>
              <DateField fullWidth min={isoDay(Date.now())} value={day} onChange={(pickedDay) => { if (!pickedDay) return; set({ start: withTime(pickedDay, hhmm(draft.start)), end: withTime(pickedDay, hhmm(draft.end)) }); }} />
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className={FIELD_LABEL}>Starts
                <input type="time" step={900} className={FIELD_CONTROL} value={hhmm(draft.start)} onChange={(event) => { const newStart = withTime(day, event.target.value); set({ start: newStart, end: newStart + (draft.end - draft.start) }); }} />
              </label>
              <label className={FIELD_LABEL}>Ends
                <input type="time" step={900} className={FIELD_CONTROL} value={hhmm(draft.end)} onChange={(event) => { const en = withTime(day, event.target.value); if (en > draft.start) set({ end: en }); }} />
              </label>
            </div>
            {draft.start < props.now && <span role="status" className="text-meta font-medium text-warning-text">This start time has already passed.</span>}
            {props.isNew && (
              <div className="grid grid-cols-2 gap-2.5">
                <label className={FIELD_LABEL}><span className={LABEL_ROW}><Repeat size={14} className="text-ink-muted" aria-hidden="true" />Repeat</span>
                  <select className={FIELD_SELECT} value={draft.repeat} onChange={(event) => set({ repeat: event.target.value as Draft["repeat"], repeatUntil: draft.repeatUntil ?? isoDay(addDays(draft.start, 56)) })}>
                    {REPEAT_OPTIONS(draft.start).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </label>
                {draft.repeat !== "none" && <label className={FIELD_LABEL}>Until<DateField fullWidth min={day} value={draft.repeatUntil ?? ""} onChange={(untilDay) => set({ repeatUntil: untilDay || null })} /></label>}
              </div>
            )}
            {!props.isNew && draft.seriesId && <span className="self-start rounded-full bg-surface-2 px-2.5 py-1 text-meta font-semibold">Repeating</span>}
            <div className={FIELD_LABEL}><span className={LABEL_ROW}><MapPin size={14} className="text-ink-muted" aria-hidden="true" />Where</span>
              <RoomPicker rooms={props.rooms} d={draft} busyRooms={props.busyRoomsFor(draft)} onRoom={(id) => set({ roomId: id })} compact={false}
                onOnline={() => { if (draft.videoType === "none") set({ videoType: "meet", videoUrl: savedMeetUrl }); }} />
            </div>
            <div className={FIELD_LABEL}><span className={LABEL_ROW}><Video size={14} className="text-ink-muted" aria-hidden="true" />Video call</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {([["meet", "Google Meet"], ["link", "Paste a link"], ["none", "None"]] as const).map(([k, l]) => <button key={k} type="button" className={chip(draft.videoType === k)} onClick={() => set(k === "meet" && draft.videoType !== "meet" ? { videoType: k, videoUrl: savedMeetUrl } : { videoType: k })}>{l}</button>)}
                {isMeetMadeOnSave && <span className={FIELD_HINT}>Link made when you save</span>}
              </div>
              {draft.videoType !== "none" && !isMeetMadeOnSave && <input className={FIELD_CONTROL} aria-label="Video link" placeholder={draft.videoType === "meet" && !props.canMakeMeet ? "Meet is not connected here. Paste a Meet link" : "https://... (you can add it later)"} value={draft.videoUrl} onChange={(event) => set({ videoUrl: event.target.value })} />}
            </div>
            <div className={cn(FIELD_LABEL, extraRowsHidden)}>
              <span className={LABEL_ROW}><Bell size={14} className="text-ink-muted" aria-hidden="true" />Reminders</span>
              {draft.reminders.map((rm, i) => (
                <div key={i} className="flex flex-wrap items-center gap-1.5">
                  <select aria-label="Reminder time" className={cn(FIELD_BOX, "field-select")} value={rm.min} onChange={(event) => set({ reminders: draft.reminders.map((x, j) => (j === i ? { ...x, min: Number(event.target.value) } : x)) })}>
                    {REMINDER_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  {(["erp", "email"] as const).map((c) => (
                    <button key={c} type="button" className={chip(rm.ch.includes(c))} onClick={() => set({ reminders: draft.reminders.map((x, j) => (j === i ? { ...x, ch: x.ch.includes(c) ? x.ch.filter((y) => y !== c) : [...x.ch, c] } : x)) })}>{c === "erp" ? "ERP" : "Email"}</button>
                  ))}
                  <button type="button" aria-label="Remove reminder" className={ICON_BTN} onClick={() => set({ reminders: draft.reminders.filter((_, j) => j !== i) })}><X size={15} /></button>
                </div>
              ))}
              <button type="button" className="tap h-8 self-start text-meta font-semibold text-primary" onClick={() => set({ reminders: [...draft.reminders, { min: 1440, ch: ["erp", "email"] }] })}>+ Add reminder</button>
            </div>
            <label className={cn(FIELD_LABEL, extraRowsHidden)}><span className={LABEL_ROW}><StickyNote size={14} className="text-ink-muted" aria-hidden="true" />Notes</span>
              <textarea className={cn(CONTROL, "h-20 font-normal")} placeholder="Agenda, what to prepare" value={draft.notes} onChange={(event) => set({ notes: event.target.value })} />
            </label>
            <div className={cn("flex flex-col gap-2 rounded-lg border-[1.5px] border-dashed p-3 transition-colors", isDraggingFile ? "border-primary bg-primary-soft" : "border-transparent bg-surface-2", extraRowsHidden)}
              onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; if (!isDraggingFile) setIsDraggingFile(true); }}
              onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setIsDraggingFile(false); }}
              onDrop={(event) => { event.preventDefault(); setIsDraggingFile(false); addFiles(event.dataTransfer.files); }}>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className={cn(LABEL_ROW, "text-body font-medium text-ink")}><Paperclip size={14} className="text-ink-muted" aria-hidden="true" />Attachments</div>
                  <div className={cn(FIELD_HINT, isDraggingFile && "font-medium text-primary")}>{isDraggingFile ? "Drop to attach" : "Any file, up to 25 MB each. Drop them here."}</div>
                </div>
                <input ref={fileRef} type="file" multiple hidden onChange={(event) => { if (event.target.files) addFiles(event.target.files); event.target.value = ""; }} />
                <button type="button" className={BTN} onClick={() => fileRef.current?.click()}><Paperclip size={15} />Attach</button>
              </div>
              {props.pendingFiles.length > 0 && <div className="flex flex-wrap gap-1.5">{props.pendingFiles.map((f, i) => <span key={i} className="inline-flex h-7 items-center gap-1 rounded-full bg-primary-soft pl-2.5 pr-1 text-meta text-primary-ink">{f.name}<button type="button" aria-label={`Remove ${f.name}`} className="tap inline-flex items-center justify-center rounded-full p-0.5" onClick={() => props.onFiles(props.pendingFiles.filter((_, j) => j !== i))}><X size={13} /></button></span>)}</div>}
            </div>
          </div>
          <div className="flex min-w-0 flex-col border-t border-border lg:border-l lg:border-t-0">
            <div className="flex gap-1 border-b border-border px-3">
              {(["people", "find"] as const).map((k) => <button key={k} type="button" onClick={() => setTab(k)} className={cn("h-10 border-b-2 px-3.5 text-body", tab === k ? "border-primary font-semibold text-primary" : "border-transparent text-ink-secondary")}>{k === "people" ? `People · ${1 + draft.attendees.filter((a) => a !== draft.organizer).length}` : "Find a time"}</button>)}
            </div>
            <div className="p-4 lg:min-h-80 lg:flex-1 lg:overflow-auto lg:[contain:size]">
              {tab === "people" ? (
                <>
                  {props.isNew && (
                    <div className="mb-2.5 flex flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-x-3 text-meta text-ink-muted">
                        Booking for someone else?
                        <button type="button" className="tap font-semibold text-primary" onClick={() => setIsChangingOrganiser((isChanging) => !isChanging)}>{isChangingOrganiser ? "Cancel" : "Change organiser"}</button>
                        {draft.organizer !== props.me && <button type="button" className="tap font-semibold text-primary" onClick={() => { set({ organizer: props.me, attendees: draft.attendees.filter((a) => a !== props.me) }); setIsChangingOrganiser(false); }}>Book as me</button>}
                      </div>
                      {isChangingOrganiser && <PersonSearch people={props.people} exclude={[draft.organizer]} placeholder="Pick or search who you are booking for" isDropdown onPick={(personKey) => { set({ organizer: personKey, attendees: draft.attendees.filter((a) => a !== personKey) }); setIsChangingOrganiser(false); }} />}
                    </div>
                  )}
                  <div className="mb-2.5 flex flex-wrap gap-1.5">
                    <span className="inline-flex h-7 items-center rounded-full bg-primary-soft px-2.5 text-meta text-primary-ink">{personName(draft.organizer, props.peopleMap)} (organiser)</span>
                    {draft.attendees.filter((a) => a !== draft.organizer).map((k) => <span key={k} className="inline-flex h-7 items-center gap-1 rounded-full bg-primary-soft pl-2.5 pr-1 text-meta text-primary-ink">{personName(k, props.peopleMap)}<button type="button" aria-label={`Remove ${personName(k, props.peopleMap)}`} className="tap inline-flex items-center justify-center rounded-full p-0.5" onClick={() => set({ attendees: draft.attendees.filter((x) => x !== k) })}><X size={13} /></button></span>)}
                  </div>
                  <PeoplePicker people={props.people} value={draft.attendees} exclude={draft.organizer} onChange={(v) => set({ attendees: v })} />
                  <GuestEmails value={draft.guestEmails} onChange={(v) => set({ guestEmails: v })} />
                </>
              ) : (
                <FindTime d={draft} rooms={props.rooms} people={props.peopleMap} meetings={props.meetings} now={props.now} onPick={(s, e, rid) => set({ start: s, end: e, ...(rid !== undefined ? { roomId: rid } : {}) })} />
              )}
            </div>
          </div>
        </div>
        <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-border bg-surface px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <button type="button" className={cn(BTN, "max-sm:h-10 sm:hidden")} onClick={() => setIsShowingMoreOptions((isShowing) => !isShowing)}>{isShowingMoreOptions ? "Fewer options" : "More options"}</button>
          <span className="flex-1" />
          <button type="button" className={cn(BTN, "max-sm:h-10")} onClick={props.onClose}>Cancel</button>
          <button className={cn(PRI, "max-sm:h-10")} disabled={props.saving}>{props.saving ? "Saving..." : props.isNew ? "Create meeting" : "Save changes"}</button>
        </div>
      </form>
    </Veil>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// They get the invitation, changes, reminder and Meet link by email; they do not see the ERP.
function GuestEmails({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [emailText, setEmailText] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const add = () => {
    const enteredEmails = emailText.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const wrong = enteredEmails.find((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x));
    if (wrong) { setEmailError(`${wrong} is not an email address.`); return; }
    onChange([...new Set([...value, ...enteredEmails])]);
    setEmailText("");
    setEmailError(null);
  };
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <div className="text-body font-medium text-ink">Outside guests</div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((email) => (
            <span key={email} className={chip(true)}>{email}<button type="button" aria-label={`Remove ${email}`} className="ml-1" onClick={() => onChange(value.filter((x) => x !== email))}><X size={13} /></button></span>
          ))}
        </div>
      )}
      <div className="flex gap-1.5">
        <input className={FIELD_CONTROL} type="email" placeholder="name@gmail.com" aria-label="Outside guest email" value={emailText} onChange={(event) => setEmailText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
        <button type="button" className={chip(false)} onClick={add} disabled={!emailText.trim()}>Add</button>
      </div>
      {emailError ? <div className="text-meta text-warning-text">{emailError}</div> : <div className="text-meta text-ink-muted">They get the invite, changes and link by email.</div>}
    </div>
  );
}
