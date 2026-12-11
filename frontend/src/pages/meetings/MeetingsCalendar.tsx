import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "./kit";
import {
  DAY, DAY_NAMES, GRID_FROM, GRID_TO, HOUR, MIN, MONTH_NAMES, WEEK_DAY_NAMES, addDays, atHour, fmtDay, fmtDayHeading, fmtRange, fmtTime,
  layoutDay, minutesOfDay, monthGrid, ms, peopleOf, personName, snapMinutes, startOfDay, startOfWeek,
  type Meeting, type Person, type Room,
} from "./meetings";

const HH = 56; // pixels per hour in the time grid

export type CalProps = {
  meetings: Meeting[];
  rooms: Room[];
  people: Map<string, Person>;
  colorOf: (m: Meeting) => string;
  now: number;
  onOpen: (m: Meeting, x: number, y: number) => void;
};

export function MiniMonth({ anchor, onPick, week }: { anchor: number; onPick: (dayStart: number) => void; week: boolean }) {
  const [month, setMonth] = useState(() => new Date(new Date(anchor).getFullYear(), new Date(anchor).getMonth(), 1).getTime());
  useEffect(() => setMonth(new Date(new Date(anchor).getFullYear(), new Date(anchor).getMonth(), 1).getTime()), [anchor]);
  const first = startOfWeek(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const today = startOfDay(Date.now());
  const weekStart = startOfWeek(anchor);
  const shownMonth = new Date(month);
  const step = (monthDelta: number) => { const shifted = new Date(month); shifted.setMonth(shifted.getMonth() + monthDelta); setMonth(shifted.getTime()); };
  return (
    <div>
      <div className="flex items-center justify-between px-1 pb-1">
        <span className="text-body font-medium text-ink">{MONTH_NAMES[shownMonth.getMonth()]} {shownMonth.getFullYear()}</span>
        <span className="flex">
          <button type="button" aria-label="Previous month" className="tap inline-flex items-center justify-center rounded-full p-1 text-ink-secondary hover:bg-surface-2" onClick={() => step(-1)}><ChevronLeft size={16} /></button>
          <button type="button" aria-label="Next month" className="tap inline-flex items-center justify-center rounded-full p-1 text-ink-secondary hover:bg-surface-2" onClick={() => step(1)}><ChevronRight size={16} /></button>
        </span>
      </div>
      <div className="grid grid-cols-7 justify-items-center gap-0.5 text-label">
        {WEEK_DAY_NAMES.map((dayName) => dayName[0]).map((dayInitial, i) => <span key={i} className="flex h-7 w-7 items-center justify-center text-ink-muted">{dayInitial}</span>)}
        {cells.map((cellDay) => {
          const inWeek = week && cellDay >= weekStart && cellDay < weekStart + 7 * DAY;
          return (
            <button key={cellDay} type="button" aria-label={fmtDay(cellDay)} onClick={() => onPick(cellDay)}
              className={cn(
                "flex h-7 w-7 items-center justify-center rounded-full",
                cellDay === today ? "bg-primary-soft font-semibold text-primary-ink ring-1 ring-inset ring-primary" : inWeek ? "bg-primary-soft text-ink" : "hover:bg-surface-2",
                new Date(cellDay).getMonth() !== shownMonth.getMonth() && cellDay !== today && "text-ink-muted",
              )}>
              {new Date(cellDay).getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type Drag = { type: "new"; di: number; a: number; b: number } | { type: "move"; id: number; s: number; e: number } | null;

export function TimeGrid(props: CalProps & {
  days: number[];
  me: string;
  canChange: (m: Meeting) => boolean;
  onCreate: (start: number, end: number) => void;
  onMove: (m: Meeting, start: number, end: number) => void;
}) {
  const { days, meetings, rooms, now } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const cols = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag>(null);
  const [hoverSlot, setHoverSlot] = useState<{ di: number; minute: number } | null>(null);
  const today = startOfDay(now);
  const earliestMeetingMinute = meetings.reduce((earliest, meeting) => (days.includes(startOfDay(ms(meeting.start))) ? Math.min(earliest, minutesOfDay(ms(meeting.start))) : earliest), Infinity);
  useEffect(() => {
    const targetHour = Math.min(Math.floor(earliestMeetingMinute / 60), days.includes(today) ? new Date().getHours() - 1 : Infinity);
    const scrollHour = Math.max(GRID_FROM, Number.isFinite(targetHour) ? targetHour : 8);
    if (scroller.current) scroller.current.scrollTop = (scrollHour - GRID_FROM) * HH;
  }, [days[0], days.length, earliestMeetingMinute]);
  const yToMin = (el: HTMLElement, y: number) => snapMinutes(GRID_FROM * 60 + ((y - el.getBoundingClientRect().top) / HH) * 60);
  const slotMinuteAt = (el: HTMLElement, y: number) => {
    const rawMinute = GRID_FROM * 60 + ((y - el.getBoundingClientRect().top) / HH) * 60;
    return Math.min(Math.max(GRID_FROM * 60, Math.floor(rawMinute / 30) * 30), GRID_TO * 60 - 60);
  };
  const quickBookSlot = (di: number, minute: number) => {
    const slotStart = atHour(days[di], 0) + minute * MIN;
    const start = meetings.reduce((latest, meeting) => (ms(meeting.start) <= slotStart && ms(meeting.end) > latest ? ms(meeting.end) : latest), slotStart);
    const end = meetings.reduce((earliest, meeting) => { const meetingStart = ms(meeting.start); return meetingStart > start && meetingStart < earliest ? meetingStart : earliest; }, start + HOUR);
    return { start, end };
  };
  const isPastSlot = (di: number, minute: number) => atHour(days[di], 0) + (minute + 30) * MIN <= now;
  const trackHover = (event: RPointerEvent<HTMLDivElement>, di: number) => {
    const minute = slotMinuteAt(event.currentTarget, event.clientY);
    if (event.pointerType !== "mouse" || drag || event.target !== event.currentTarget || isPastSlot(di, minute)) { if (hoverSlot) setHoverSlot(null); return; }
    if (hoverSlot?.di !== di || hoverSlot.minute !== minute) setHoverSlot({ di, minute });
  };
  const colAt = (x: number) => cols.current.findIndex((c) => { if (!c) return false; const r = c.getBoundingClientRect(); return x >= r.left && x < r.right; });

  const begin = (event: RPointerEvent<HTMLDivElement>, di: number) => {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    if (isPastSlot(di, slotMinuteAt(event.currentTarget, event.clientY))) return;
    const col = event.currentTarget;
    if (event.pointerType === "touch") {
      // On a phone a drag scrolls the page; a tap books an hour.
      const y0 = event.clientY;
      const m1 = slotMinuteAt(col, event.clientY);
      const up = (ev: PointerEvent) => {
        window.removeEventListener("pointerup", up);
        if (Math.abs(ev.clientY - y0) < 10) { const slot = quickBookSlot(di, m1); props.onCreate(slot.start, slot.end); }
      };
      window.addEventListener("pointerup", up);
      return;
    }
    event.preventDefault();
    setHoverSlot(null);
    const y0 = event.clientY;
    const cur = { type: "new" as const, di, a: yToMin(col, event.clientY), b: yToMin(col, event.clientY) + 30 };
    let didDrag = false;
    const mv = (ev: PointerEvent) => {
      if (!didDrag && Math.abs(ev.clientY - y0) < 5) return;
      didDrag = true;
      cur.b = Math.max(cur.a + 15, yToMin(col, ev.clientY));
      setDrag({ ...cur });
    };
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (!didDrag) { const slot = quickBookSlot(di, slotMinuteAt(col, y0)); props.onCreate(slot.start, slot.end); return; }
      const s = atHour(days[cur.di], 0) + Math.min(cur.a, cur.b) * MIN;
      let en = atHour(days[cur.di], 0) + Math.max(cur.a, cur.b) * MIN;
      if (en - s < 30 * MIN) en = s + HOUR;
      props.onCreate(s, en);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };

  const grab = (event: RPointerEvent<HTMLElement>, m: Meeting, mode: "move" | "resize") => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const x0 = event.clientX;
    const y0 = event.clientY;
    const movable = props.canChange(m) && !m.guest && m.status !== "ended";
    if (event.pointerType === "touch" || !movable) {
      const up = (ev: PointerEvent) => {
        window.removeEventListener("pointerup", up);
        if (Math.abs(ev.clientY - y0) + Math.abs(ev.clientX - x0) < 8) props.onOpen(m, ev.clientX, ev.clientY);
      };
      window.addEventListener("pointerup", up);
      return;
    }
    event.preventDefault();
    const s0 = ms(m.start);
    const e0 = ms(m.end);
    const di0 = days.findIndex((day) => day === startOfDay(s0));
    const cur = { s: s0, e: e0 };
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientY - y0) + Math.abs(ev.clientX - x0) < 5) return;
      moved = true;
      const dmin = snapMinutes(((ev.clientY - y0) / HH) * 60);
      if (mode === "move") {
        const ci = colAt(ev.clientX);
        const dd = ci >= 0 && di0 >= 0 ? ci - di0 : 0;
        cur.s = addDays(s0, dd) + dmin * MIN;
        cur.e = addDays(e0, dd) + dmin * MIN;
      } else cur.e = Math.max(s0 + 15 * MIN, e0 + dmin * MIN);
      setDrag({ type: "move", id: m.id, s: cur.s, e: cur.e });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      if (!moved) { props.onOpen(m, ev.clientX, ev.clientY); return; }
      if (cur.s !== s0 || cur.e !== e0) props.onMove(m, cur.s, cur.e);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };

  const top = (t: number) => ((minutesOfDay(t) - GRID_FROM * 60) / 60) * HH;
  const isNowOnGrid = new Date(now).getHours() >= GRID_FROM && new Date(now).getHours() < GRID_TO;
  const template = `60px repeat(${days.length}, minmax(0, 1fr))`;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid border-b border-border pr-2" style={{ gridTemplateColumns: template }}>
        <div className="self-center text-center text-micro text-ink-muted">GMT+8</div>
        {days.map((day) => (
          <div key={day} className="flex items-center justify-center gap-1.5 py-3 text-body">
            <span className={day === today ? "text-primary" : "text-ink-muted"}>{DAY_NAMES[new Date(day).getDay()]}</span>
            <span className={cn("rounded-md px-1.5 py-0.5 font-semibold tabular-nums", day === today ? "bg-primary text-primary-on" : day < today ? "text-ink-muted" : "text-ink")}>{new Date(day).getDate()}</span>
          </div>
        ))}
      </div>
      <div ref={scroller} className="relative max-h-[70dvh] flex-1 overflow-auto lg:max-h-none">
        <div className="relative grid" style={{ gridTemplateColumns: template, height: (GRID_TO - GRID_FROM) * HH, backgroundImage: `repeating-linear-gradient(to bottom, rgb(var(--border) / 0.6) 0, rgb(var(--border) / 0.6) 1px, transparent 1px, transparent ${HH}px)` }}>
          <div className="bg-surface pr-3 text-right text-meta text-ink-muted">
            {Array.from({ length: GRID_TO - GRID_FROM }, (_, i) => GRID_FROM + i).map((hourOfDay) => (
              <div key={hourOfDay} style={{ height: HH, transform: "translateY(-8px)" }}>{hourOfDay === GRID_FROM ? "" : `${hourOfDay % 12 || 12} ${hourOfDay < 12 ? "am" : "pm"}`}</div>
            ))}
          </div>
          {days.map((day, di) => {
            const evs = meetings.filter((m) => startOfDay(ms(m.start)) === day && !(drag?.type === "move" && drag.id === m.id)).map((m) => ({ m, start: ms(m.start), end: ms(m.end) }));
            const laid = layoutDay(evs);
            const dow = new Date(day).getDay();
            return (
              <div key={day} ref={(el) => { cols.current[di] = el; }} onPointerDown={(event) => begin(event, di)}
                onPointerMove={(event) => trackHover(event, di)} onPointerLeave={() => setHoverSlot(null)}
                className={cn("relative border-l border-border/60", day < today ? "cursor-default bg-surface-dim/70" : "cursor-pointer", day >= today && (dow === 0 || dow === 6) && "bg-surface-2/40")} style={{ touchAction: "pan-y" }}>
                {day === today && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 bg-surface-dim/70" style={{ height: Math.max(0, top(now)) }} />}
                {hoverSlot?.di === di && !drag && (() => {
                  const slot = quickBookSlot(di, hoverSlot.minute);
                  const isFullHour = slot.end - slot.start >= HOUR;
                  return (
                    <div aria-hidden="true" className={cn("pointer-events-none absolute left-1 right-1 rounded-md border border-dashed border-primary/60 bg-primary-soft/70 overflow-hidden px-2 text-meta leading-4 text-primary-ink", isFullHour ? "py-1" : "py-0.5")}
                      style={{ top: top(slot.start) + 2, height: ((slot.end - slot.start) / HOUR) * HH - 4 }}>
                      <b className="block truncate font-semibold">+ {fmtTime(slot.start)}</b>
                      {isFullHour && <span className="block truncate">Quick book</span>}
                    </div>
                  );
                })()}
                {laid.map(({ item, lane, lanes: n0, cluster }) => {
                  const n = Math.min(n0, 4);
                  const m = item.m;
                  if (n0 > 4 && lane > 3) return null;
                  if (n0 > 4 && lane === 3) {
                    const extra = laid.filter((x) => x.cluster === cluster && x.lane >= 3).length;
                    return (
                      <button key={m.id} type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => props.onOpen(m, event.clientX, event.clientY)}
                        className="absolute h-[22px] rounded-md bg-surface-2 text-center text-label font-semibold text-ink" style={{ top: top(item.start) + 2, left: "calc(75% + 2px)", width: "calc(25% - 6px)" }}>+{extra}</button>
                    );
                  }
                  const blockHeightPx = Math.max(18, ((item.end - item.start) / HOUR) * HH);
                  const room = rooms.find((r) => r.id === m.roomId);
                  const org = props.people.get(m.organizer);
                  return (
                    <div key={m.id} role="button" tabIndex={0} aria-label={`${m.title}, ${fmtRange(item.start, item.end)}`}
                      onPointerDown={(event) => grab(event, m, "move")}
                      onKeyDown={(event) => { if (event.key === "Enter") { const r = event.currentTarget.getBoundingClientRect(); props.onOpen(m, r.right, r.top); } }}
                      className={cn("absolute cursor-pointer select-none overflow-hidden rounded-md px-2 py-1.5 text-meta leading-4 text-white", blockHeightPx < 34 && "py-0.5", m.status === "ended" && "opacity-55", m.status === "live" && "ring-2 ring-synced ring-offset-1")}
                      style={{ top: top(item.start) + 2, height: blockHeightPx - 4, left: `calc(${(lane / n) * 100}% + 4px)`, width: `calc(${100 / n}% - 8px)`, background: props.colorOf(m), touchAction: "pan-y" }}>
                      <b className="block truncate text-meta font-medium">{m.status === "live" ? "Live · " : ""}{m.title || "(No title)"}</b>
                      {blockHeightPx > 34 && <span className="flex flex-wrap gap-x-1 opacity-80"><span className="whitespace-nowrap">{fmtTime(item.start)} -</span><span className="whitespace-nowrap">{fmtTime(item.end)}</span></span>}
                      {blockHeightPx > 46 && room && <span className="block truncate">{room.name}</span>}
                      {blockHeightPx > 62 && <span className="block truncate opacity-90">{m.guest ? `Guest · host ${personName(m.organizer, props.people)}` : [org?.company, org?.department].filter(Boolean).join(" · ")}</span>}
                      {!m.guest && m.status !== "ended" && props.canChange(m) && (
                        <div className="absolute inset-x-0 bottom-0 h-[7px] cursor-ns-resize" onPointerDown={(event) => grab(event, m, "resize")} />
                      )}
                    </div>
                  );
                })}
                {drag?.type === "new" && drag.di === di && (
                  <div className="pointer-events-none absolute left-1 right-1 rounded-md bg-primary px-1.5 py-0.5 text-label text-primary-on opacity-85"
                    style={{ top: ((Math.min(drag.a, drag.b) - GRID_FROM * 60) / 60) * HH, height: (Math.abs(drag.b - drag.a) / 60) * HH }}>
                    <b className="block">(No title)</b>{fmtRange(atHour(day, 0) + Math.min(drag.a, drag.b) * MIN, atHour(day, 0) + Math.max(drag.a, drag.b) * MIN)}
                  </div>
                )}
                {drag?.type === "move" && startOfDay(drag.s) === day && (
                  <div className="pointer-events-none absolute left-1 right-1 rounded-md bg-primary px-1.5 py-0.5 text-label text-primary-on opacity-85" style={{ top: top(drag.s), height: ((drag.e - drag.s) / HOUR) * HH }}>
                    <b className="block truncate">{meetings.find((x) => x.id === drag.id)?.title}</b>{fmtRange(drag.s, drag.e)}
                  </div>
                )}
                {day === today && isNowOnGrid && (
                  <div className="pointer-events-none absolute -left-px right-0 z-[3] h-0.5 bg-[#ea4335]" style={{ top: top(now) }} />
                )}
              </div>
            );
          })}
          {days.includes(today) && isNowOnGrid && (
            <span aria-hidden="true" className="pointer-events-none absolute left-[60px] z-[3] h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#ea4335]" style={{ top: top(now) + 1 }} />
          )}
        </div>
      </div>
      <p className="m-0 hidden border-t border-border bg-surface-2 px-4 py-3 text-body text-ink-muted md:block">Click the grid to quick book an hour, or drag to block out time. Drag a meeting to move it, or its bottom edge to resize.</p>
    </div>
  );
}


export const countLabel = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const durationLabel = (durationMs: number) => {
  const minutes = Math.max(1, Math.round(durationMs / MIN));
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
};
const hourLabel = (hour: number) => `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}`;
const minuteOfShownDay = (timestamp: number, day: number) => (startOfDay(timestamp) > day ? 24 * 60 : minutesOfDay(timestamp));
const dayPercent = (timestamp: number, day: number, fromHour: number, rangeMinutes: number) => ((minuteOfShownDay(timestamp, day) - fromHour * 60) / rangeMinutes) * 100;

type ListRowProps = Pick<CalProps, "rooms" | "people" | "colorOf" | "now" | "onOpen"> & { meeting: Meeting; me?: string; isNext?: boolean };

function ListRow({ meeting, rooms, people, colorOf, now, onOpen, me = "", isNext = false }: ListRowProps) {
  const meetingRoom = rooms.find((room) => room.id === meeting.roomId);
  const startTime = ms(meeting.start);
  const endTime = ms(meeting.end);
  const isOrganiser = meeting.organizer === me || meeting.bookedBy === me;
  const isLive = meeting.status === "live";
  const isEnded = meeting.status === "ended";
  const attendeeCount = peopleOf(meeting).length;
  const detailLine = [
    isOrganiser ? "You organise" : meeting.guest ? `${meeting.guest.name} · Guest` : personName(meeting.organizer, people),
    !isOrganiser && peopleOf(meeting).includes(me) && "Invited",
    attendeeCount > 1 && countLabel(attendeeCount, "person").replace("persons", "people"),
    isEnded && "Ended",
  ].filter(Boolean).join(" · ");
  const timing = isLive ? `Now, ${durationLabel(endTime - now)} left` : isNext ? `Next, in ${durationLabel(startTime - now)}` : null;
  const roomPlate = (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-border px-2 py-0.5 font-docno text-meta text-ink-secondary">
      {meetingRoom && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: meetingRoom.color }} />}
      {meetingRoom?.name ?? "Online"}
    </span>
  );
  return (
    <button type="button" onClick={(event) => onOpen(meeting, event.clientX, event.clientY)}
      className={cn("grid min-h-11 w-full grid-cols-[3px_minmax(0,1fr)] gap-x-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2 md:grid-cols-[72px_3px_minmax(0,1fr)_auto]", isLive && "bg-surface-2")}>
      <span className="hidden text-body leading-snug tabular-nums md:block">
        <span className="block">{fmtTime(startTime)}</span><span className="block text-ink-secondary">{fmtTime(endTime)}</span>
      </span>
      <span className={cn("rounded-full", isEnded && "opacity-60")} style={{ background: colorOf(meeting) }} />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body tabular-nums text-ink-secondary md:hidden">{fmtRange(startTime, endTime)}</span>
        <span className={cn("leading-snug", isEnded ? "font-normal text-ink-secondary" : "font-medium text-ink")}>{meeting.title}</span>
        <span className="text-body text-ink-secondary">{detailLine}</span>
        {timing && <span className={cn("inline-flex items-center gap-1.5 text-meta", isLive ? "text-err" : "text-ink-secondary")}>{isLive && <span className="h-1.5 w-1.5 rounded-full bg-err" />}{timing}</span>}
        <span className="mt-1 md:hidden">{roomPlate}</span>
      </span>
      <span className="hidden self-start md:block">{roomPlate}</span>
    </button>
  );
}

function MonthAgenda({ day, dayMeetings, ...rowProps }: Omit<ListRowProps, "meeting"> & { day: number; dayMeetings: Meeting[] }) {
  return (
    <div className="px-4 pt-4">
      <h3 className="pb-1 text-body font-semibold text-ink">{fmtDayHeading(day, rowProps.now)}</h3>
      {dayMeetings.length === 0 ? <p className="py-3 text-ink-muted">No meetings</p> : dayMeetings.map((meeting) => <ListRow key={meeting.id} meeting={meeting} {...rowProps} />)}
    </div>
  );
}

function CompactMonth(props: CalProps & { anchor: number; cells: number[]; me?: string }) {
  const [pick, setPick] = useState<{ anchor: number; day: number } | null>(null);
  const anchorMonth = new Date(props.anchor).getMonth();
  const today = startOfDay(props.now);
  const selectedDay = pick && pick.anchor === props.anchor ? pick.day : startOfDay(props.anchor);
  const meetingsOn = (day: number) => props.meetings.filter((meeting) => startOfDay(ms(meeting.start)) === day).sort((x, y) => ms(x.start) - ms(y.start));
  return (
    <div className="min-h-0 flex-1 overflow-auto pb-24">
      <div className="grid grid-cols-7 border-b border-border">{WEEK_DAY_NAMES.map((dayName) => <div key={dayName} className="py-1.5 text-center text-label font-medium text-ink-muted">{dayName.toUpperCase()}</div>)}</div>
      <div className="grid grid-cols-7">
        {props.cells.map((cellDay) => (
          <button key={cellDay} type="button" aria-label={fmtDay(cellDay)} aria-pressed={cellDay === selectedDay} onClick={() => setPick({ anchor: props.anchor, day: cellDay })}
            className="flex min-h-11 flex-col items-center justify-center gap-0.5">
            <span className={cn("flex h-7 w-7 items-center justify-center rounded-full text-body",
              cellDay === selectedDay ? "bg-primary font-semibold text-primary-on" : cellDay === today ? "font-semibold text-primary" : new Date(cellDay).getMonth() !== anchorMonth ? "text-ink-muted" : "text-ink")}>{new Date(cellDay).getDate()}</span>
            <span className="flex h-1 gap-0.5">{meetingsOn(cellDay).slice(0, 3).map((meeting) => <span key={meeting.id} className="h-1 w-1 rounded-full" style={{ background: props.colorOf(meeting) }} />)}</span>
          </button>
        ))}
      </div>
      <MonthAgenda day={selectedDay} dayMeetings={meetingsOn(selectedDay)} rooms={props.rooms} people={props.people} colorOf={props.colorOf} now={props.now} onOpen={props.onOpen} me={props.me} />
    </div>
  );
}

export function MonthView(props: CalProps & { anchor: number; onDay: (d: number) => void; onCreate: (d: number) => void; compact: boolean; me?: string }) {
  const anchorDate = new Date(props.anchor);
  const { first, cellCount } = monthGrid(props.anchor);
  const cells = Array.from({ length: cellCount }, (_, i) => addDays(first, i));
  const today = startOfDay(props.now);
  if (props.compact) return <CompactMonth {...props} cells={cells} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b border-border">{WEEK_DAY_NAMES.map((dayName) => <div key={dayName} className="py-1.5 text-center text-label font-medium text-ink-muted">{dayName.toUpperCase()}</div>)}</div>
      <div className="grid flex-1 auto-rows-[minmax(96px,1fr)] grid-cols-7 overflow-auto">
        {cells.map((cellDay) => {
          const evs = props.meetings.filter((meeting) => startOfDay(ms(meeting.start)) === cellDay).sort((x, y) => ms(x.start) - ms(y.start));
          const other = new Date(cellDay).getMonth() !== anchorDate.getMonth();
          return (
            <div key={cellDay} className={cn("flex min-w-0 flex-col gap-0.5 border-l border-t border-border/60 p-0.5", cellDay < today ? "cursor-default bg-surface-dim/70" : "cursor-pointer")} onClick={(event) => { if (event.target === event.currentTarget && cellDay >= today) props.onCreate(cellDay); }}>
              <button type="button" aria-label={fmtDay(cellDay)} onClick={() => props.onDay(cellDay)}
                className={cn("mx-auto h-6 w-6 rounded-full text-meta font-medium", cellDay === today ? "bg-primary text-primary-on" : other || cellDay < today ? "text-ink-muted" : "text-ink")}>{new Date(cellDay).getDate()}</button>
              {evs.slice(0, 3).map((meeting) => (
                <button key={meeting.id} type="button" onClick={(event) => props.onOpen(meeting, event.clientX, event.clientY)}
                  className={cn("truncate rounded px-1.5 text-left text-label leading-[18px] text-ink hover:bg-surface-2", meeting.status === "ended" && "opacity-55")}>
                  <span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: props.colorOf(meeting) }} />{fmtTime(ms(meeting.start))} {meeting.title}
                </button>
              ))}
              {evs.length > 3 && <button type="button" className="px-1.5 text-left text-label font-semibold text-ink" onClick={() => props.onDay(cellDay)}>{evs.length - 3} more</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function roomHourRange(activeRooms: Room[], shownMeetings: Meeting[], day: number): { fromHour: number; toHour: number } {
  let fromHour = activeRooms.length ? Math.floor(Math.min(...activeRooms.map((room) => room.open_from))) : GRID_FROM;
  let toHour = activeRooms.length ? Math.ceil(Math.max(...activeRooms.map((room) => room.open_to))) : GRID_TO;
  for (const meeting of shownMeetings) {
    fromHour = Math.min(fromHour, Math.floor(minuteOfShownDay(ms(meeting.start), day) / 60));
    toHour = Math.max(toHour, Math.ceil(minuteOfShownDay(ms(meeting.end), day) / 60));
  }
  return { fromHour, toHour: Math.max(toHour, fromHour + 1) };
}

function roomStatus(bookings: Meeting[], day: number, now: number): { label: string; tone: string } {
  if (startOfDay(now) !== day) return { label: countLabel(bookings.length, "booking"), tone: "bg-surface-2 text-ink-secondary" };
  const inUse = bookings.find((meeting) => ms(meeting.start) <= now && ms(meeting.end) > now);
  if (inUse) return { label: `In use until ${fmtTime(ms(inUse.end))}`, tone: "bg-err-bg text-err" };
  const next = bookings.find((meeting) => ms(meeting.start) > now);
  return { label: next ? `Free until ${fmtTime(ms(next.start))}` : "Free rest of day", tone: "bg-synced-bg text-synced" };
}

function RoomCard({ room, bookings, day, fromHour, toHour, now, colorOf, onOpen }: Pick<CalProps, "now" | "colorOf" | "onOpen"> & { room: Room; bookings: Meeting[]; day: number; fromHour: number; toHour: number }) {
  const rangeMinutes = (toHour - fromHour) * 60;
  const percentOf = (timestamp: number) => dayPercent(timestamp, day, fromHour, rangeMinutes);
  const status = roomStatus(bookings, day, now);
  const nowPercent = percentOf(now);
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-border p-3">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: room.color }} />
        <span className="min-w-0 flex-1 truncate font-semibold text-ink">{room.name}</span>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-label font-medium", status.tone)}>{status.label}</span>
      </div>
      <div className="text-meta text-ink-secondary">{[room.floor, `${room.seats} seats`, room.equipment.join(", ")].filter(Boolean).join(" · ")}</div>
      <div className="relative h-6 overflow-hidden rounded bg-surface-2">
        {bookings.map((meeting) => (
          <button key={meeting.id} type="button" aria-label={`${meeting.title}, ${fmtRange(ms(meeting.start), ms(meeting.end))}`} onClick={(event) => onOpen(meeting, event.clientX, event.clientY)}
            className={cn("absolute inset-y-0 min-w-6 rounded", meeting.status === "ended" && "opacity-55")}
            style={{ left: `${percentOf(ms(meeting.start))}%`, width: `${percentOf(ms(meeting.end)) - percentOf(ms(meeting.start))}%`, background: colorOf(meeting) }} />
        ))}
        {startOfDay(now) === day && nowPercent >= 0 && nowPercent <= 100 && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#ea4335]" style={{ left: `${nowPercent}%` }} />}
      </div>
      <div className="flex justify-between text-label text-ink-muted">
        <span>{hourLabel(fromHour)}</span><span>{hourLabel(Math.round((fromHour + toHour) / 2))}</span><span>{hourLabel(toHour)}</span>
      </div>
    </div>
  );
}

export function RoomsTimeline(props: CalProps & { day: number; onCreate: (s: number, e: number, roomId: number) => void; compact: boolean }) {
  const [drag, setDrag] = useState<{ rid: number; a: number; b: number } | null>(null);
  const activeRooms = props.rooms.filter((room) => room.active);
  const bookingsOf = (room: Room) => props.meetings.filter((meeting) => meeting.roomId === room.id && startOfDay(ms(meeting.start)) === props.day).sort((x, y) => ms(x.start) - ms(y.start));
  const { fromHour, toHour } = roomHourRange(activeRooms, activeRooms.flatMap(bookingsOf), props.day);
  const hours = toHour - fromHour;
  const rangeMinutes = hours * 60;
  const noRoomsMessage = <p className="px-4 py-10 text-center text-ink-muted">No rooms yet. Someone with Manage meeting rooms adds them under Rooms.</p>;
  if (props.compact) {
    return (
      <div className="flex flex-col gap-3 p-3 pb-24">
        {activeRooms.map((room) => <RoomCard key={room.id} room={room} bookings={bookingsOf(room)} day={props.day} fromHour={fromHour} toHour={toHour} now={props.now} colorOf={props.colorOf} onOpen={props.onOpen} />)}
        {activeRooms.length === 0 && noRoomsMessage}
      </div>
    );
  }
  const xToMin = (el: HTMLElement, x: number) => { const rect = el.getBoundingClientRect(); return snapMinutes(fromHour * 60 + ((x - rect.left) / rect.width) * rangeMinutes); };
  const begin = (event: RPointerEvent<HTMLDivElement>, room: Room) => {
    if (event.target !== event.currentTarget) return;
    if (atHour(props.day, 0) + (xToMin(event.currentTarget, event.clientX) + 30) * MIN <= props.now) return;
    event.preventDefault();
    const el = event.currentTarget;
    const cur = { rid: room.id, a: xToMin(el, event.clientX), b: xToMin(el, event.clientX) + 30 };
    setDrag({ ...cur });
    const mv = (ev: PointerEvent) => { cur.b = Math.max(cur.a + 15, xToMin(el, ev.clientX)); setDrag({ ...cur }); };
    const up = () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      const s = atHour(props.day, 0) + cur.a * MIN;
      let en = atHour(props.day, 0) + cur.b * MIN;
      if (en - s < 30 * MIN) en = s + HOUR;
      props.onCreate(s, en, cur.rid);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };
  const pct = (t: number) => dayPercent(t, props.day, fromHour, rangeMinutes);
  const pastPercent = props.day > startOfDay(props.now) ? 0 : Math.min(100, Math.max(0, pct(props.now)));
  return (
    <div className="flex-1 overflow-auto">
      <div className="min-w-[760px]">
        <div className="grid grid-cols-[110px_1fr] bg-surface-2 text-label text-ink-muted sm:grid-cols-[190px_1fr]">
          <div className="px-3.5 py-2 font-semibold">ROOM</div>
          <div className="grid" style={{ gridTemplateColumns: `repeat(${hours}, 1fr)` }}>
            {Array.from({ length: hours }, (_, i) => fromHour + i).map((h) => <span key={h} className="border-l border-border/60 px-1 py-2">{hourLabel(h)}</span>)}
          </div>
        </div>
        {activeRooms.map((room) => (
          <div key={room.id} className="grid grid-cols-[110px_1fr] sm:grid-cols-[190px_1fr]">
            <div className="border-t border-border/60 px-3.5 py-3">
              <div className="flex items-center gap-2 font-semibold text-ink"><span className="h-2.5 w-2.5 rounded-full" style={{ background: room.color }} />{room.name}</div>
              <div className="mt-0.5 text-meta text-ink-muted">{[room.floor, `${room.seats} seats`].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="relative h-[84px] border-t border-border/60" onPointerDown={(event) => begin(event, room)}
              style={{ backgroundImage: `repeating-linear-gradient(to right, rgb(var(--border) / 0.6) 0, rgb(var(--border) / 0.6) 1px, transparent 1px, transparent ${100 / hours}%)` }}>
              {pastPercent > 0 && <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 bg-surface-dim/70" style={{ width: `${pastPercent}%` }} />}
              {bookingsOf(room).map((m) => {
                const org = props.people.get(m.organizer);
                return (
                  <button key={m.id} type="button" onClick={(event) => props.onOpen(m, event.clientX, event.clientY)}
                    className={cn("absolute bottom-2.5 top-2.5 overflow-hidden rounded-md px-2 py-1 text-left text-label leading-[15px] text-white", m.status === "ended" && "opacity-55")}
                    style={{ left: `${pct(ms(m.start))}%`, width: `calc(${pct(ms(m.end)) - pct(ms(m.start))}% - 3px)`, background: props.colorOf(m) }}>
                    <b className="block truncate">{m.title}</b>{fmtRange(ms(m.start), ms(m.end))}
                    <span className="block truncate">{m.guest ? "Guest booking" : [org?.company, org?.department].filter(Boolean).join(" · ")}</span>
                  </button>
                );
              })}
              {drag?.rid === room.id && (
                <div className="pointer-events-none absolute bottom-2.5 top-2.5 rounded-md bg-primary px-2 py-1 text-label text-primary-on opacity-85"
                  style={{ left: `${((drag.a - fromHour * 60) / rangeMinutes) * 100}%`, width: `${((drag.b - drag.a) / rangeMinutes) * 100}%` }}><b>(No title)</b></div>
              )}
              {startOfDay(props.now) === props.day && <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-[#ea4335]" style={{ left: `${pct(props.now)}%` }} />}
            </div>
          </div>
        ))}
        {activeRooms.length === 0 && noRoomsMessage}
      </div>
    </div>
  );
}

export function ListView(props: CalProps & { query: string; me: string }) {
  const items = [...props.meetings].filter((meeting) => props.query || ms(meeting.end) >= startOfDay(props.now)).sort((a, b) => ms(a.start) - ms(b.start));
  const today = startOfDay(props.now);
  const nextMeetingId = props.query ? undefined : items.find((meeting) => startOfDay(ms(meeting.start)) === today && ms(meeting.start) > props.now)?.id;
  const dayGroups: { day: number; dayMeetings: Meeting[] }[] = [];
  for (const meeting of items) {
    const day = startOfDay(ms(meeting.start));
    const lastGroup = dayGroups[dayGroups.length - 1];
    if (lastGroup?.day === day) lastGroup.dayMeetings.push(meeting);
    else dayGroups.push({ day, dayMeetings: [meeting] });
  }
  const railLabel = (day: number) => (day === today ? "Today" : day === addDays(today, 1) ? "Tmrw" : DAY_NAMES[new Date(day).getDay()]);
  return (
    <div className="flex-1 overflow-auto px-3 pb-24 pt-2 sm:px-6">
      <div className="max-w-[1100px]">
      {props.query && <p className="px-2 text-ink-secondary">{items.length} result{items.length === 1 ? "" : "s"} for "{props.query}"</p>}
      {items.length === 0 && <p className="px-2 py-8 text-ink-muted">Nothing found.</p>}
      {dayGroups.map(({ day, dayMeetings }, groupIndex) => (
        <section key={day} aria-label={fmtDayHeading(day, props.now)}
          className={cn("grid grid-cols-[36px_minmax(0,1fr)] gap-2 py-3 md:grid-cols-[56px_minmax(0,1fr)] md:gap-4 md:py-4", groupIndex > 0 && "border-t border-border")}>
          <div className="sticky top-2 self-start pt-2 text-center md:text-left">
            <div className={cn("text-display-sm font-medium leading-none tabular-nums md:text-display-lg", day === today ? "text-primary" : "text-ink")}>{new Date(day).getDate()}</div>
            <div className="mt-1 text-meta text-ink-secondary md:text-body">{railLabel(day)}</div>
          </div>
          <div className="min-w-0">
            {dayMeetings.map((meeting) => (
              <ListRow key={meeting.id} meeting={meeting} rooms={props.rooms} people={props.people} colorOf={props.colorOf} now={props.now} onOpen={props.onOpen} me={props.me} isNext={meeting.id === nextMeetingId} />
            ))}
          </div>
        </section>
      ))}
      </div>
    </div>
  );
}
