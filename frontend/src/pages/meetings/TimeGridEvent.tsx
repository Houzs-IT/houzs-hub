import type { PointerEvent as RPointerEvent } from "react";
import { cn } from "./kit";
import { HOUR, fmtRange, fmtTime, personName, type Meeting, type Person, type Room } from "./meetings";
import { HH, timeToGridTop } from "./use-time-grid-drag";

type TimeGridEventProps = {
  meeting: Meeting;
  start: number;
  end: number;
  lane: number;
  laneCount: number;
  room: Room | undefined;
  people: Map<string, Person>;
  color: string;
  isResizable: boolean;
  onGrab: (event: RPointerEvent<HTMLElement>, meeting: Meeting, mode: "move" | "resize") => void;
  onOpen: (meeting: Meeting, x: number, y: number) => void;
};

export function TimeGridEvent({ meeting: m, start, end, lane, laneCount: n, room, people, color, isResizable, onGrab, onOpen }: TimeGridEventProps): JSX.Element {
  const blockHeightPx = Math.max(18, ((end - start) / HOUR) * HH);
  const org = people.get(m.organizer);
  return (
    <div role="button" tabIndex={0} aria-label={`${m.title}, ${fmtRange(start, end)}`}
      onPointerDown={(event) => onGrab(event, m, "move")}
      onKeyDown={(event) => { if (event.key === "Enter") { const r = event.currentTarget.getBoundingClientRect(); onOpen(m, r.right, r.top); } }}
      className={cn("absolute cursor-pointer select-none overflow-hidden rounded-md px-2 py-1.5 text-meta leading-4 text-white", blockHeightPx < 34 && "py-0.5", m.status === "ended" && "opacity-55", m.status === "live" && "ring-2 ring-synced ring-offset-1")}
      style={{ top: timeToGridTop(start) + 2, height: blockHeightPx - 4, left: `calc(${(lane / n) * 100}% + 4px)`, width: `calc(${100 / n}% - 8px)`, background: color, touchAction: "pan-y" }}>
      <b className="block truncate text-meta font-medium">{m.status === "live" ? "Live · " : ""}{m.title || "(No title)"}</b>
      {blockHeightPx > 34 && <span className="block truncate opacity-80">{fmtTime(start)}</span>}
      {blockHeightPx > 46 && room && <span className="block truncate">{room.name}</span>}
      {blockHeightPx > 62 && <span className="block truncate opacity-90">{m.guest ? `Guest · host ${personName(m.organizer, people)}` : [org?.company, org?.department].filter(Boolean).join(" · ")}</span>}
      {isResizable && (
        <div className="absolute inset-x-0 bottom-0 h-[7px] cursor-ns-resize" onPointerDown={(event) => onGrab(event, m, "resize")} />
      )}
    </div>
  );
}

type TimeGridOverflowChipProps = {
  meeting: Meeting;
  start: number;
  extraCount: number;
  onOpen: (meeting: Meeting, x: number, y: number) => void;
};

export function TimeGridOverflowChip({ meeting, start, extraCount, onOpen }: TimeGridOverflowChipProps): JSX.Element {
  return (
    <button type="button" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => onOpen(meeting, event.clientX, event.clientY)}
      className="absolute h-[22px] rounded-md bg-surface-2 text-center text-label font-semibold text-ink" style={{ top: timeToGridTop(start) + 2, left: "calc(75% + 2px)", width: "calc(25% - 6px)" }}>+{extraCount}</button>
  );
}
