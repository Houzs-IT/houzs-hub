import { useRef, useState, type MutableRefObject, type PointerEvent as RPointerEvent } from "react";
import { GRID_FROM, GRID_TO, HOUR, MIN, addDays, atHour, dragRangeToSlot, minutesOfDay, ms, snapMinutes, startOfDay, type Meeting } from "./meetings";

export const HH = 56; // pixels per hour in the time grid

export const timeToGridTop = (timestamp: number): number => ((minutesOfDay(timestamp) - GRID_FROM * 60) / 60) * HH;

export type TimeGridDrag = { type: "new"; di: number; a: number; b: number } | { type: "move"; id: number; s: number; e: number } | null;
export type HoverSlot = { di: number; minute: number } | null;

type UseTimeGridDragParams = {
  days: number[];
  now: number;
  canChange: (m: Meeting) => boolean;
  onCreate: (start: number, end: number) => void;
  onMove: (m: Meeting, start: number, end: number) => void;
  onOpen: (m: Meeting, x: number, y: number) => void;
};

type UseTimeGridDragResult = {
  drag: TimeGridDrag;
  hoverSlot: HoverSlot;
  columnRefs: MutableRefObject<(HTMLDivElement | null)[]>;
  clearHover: () => void;
  trackHover: (event: RPointerEvent<HTMLDivElement>, di: number) => void;
  begin: (event: RPointerEvent<HTMLDivElement>, di: number) => void;
  grab: (event: RPointerEvent<HTMLElement>, m: Meeting, mode: "move" | "resize") => void;
};

export function useTimeGridDrag({ days, now, canChange, onCreate, onMove, onOpen }: UseTimeGridDragParams): UseTimeGridDragResult {
  const columnRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDrag] = useState<TimeGridDrag>(null);
  const [hoverSlot, setHoverSlot] = useState<HoverSlot>(null);
  const yToMin = (el: HTMLElement, y: number) => snapMinutes(GRID_FROM * 60 + ((y - el.getBoundingClientRect().top) / HH) * 60);
  const slotMinuteAt = (el: HTMLElement, y: number) => {
    const rawMinute = GRID_FROM * 60 + ((y - el.getBoundingClientRect().top) / HH) * 60;
    return Math.min(Math.max(GRID_FROM * 60, Math.floor(rawMinute / 30) * 30), GRID_TO * 60 - 60);
  };
  const isPastSlot = (di: number, minute: number) => atHour(days[di], 0) + (minute + 30) * MIN <= now;
  const clearHover = () => setHoverSlot(null);
  const trackHover = (event: RPointerEvent<HTMLDivElement>, di: number) => {
    const minute = slotMinuteAt(event.currentTarget, event.clientY);
    if (event.pointerType !== "mouse" || drag || event.target !== event.currentTarget || isPastSlot(di, minute)) { if (hoverSlot) setHoverSlot(null); return; }
    if (hoverSlot?.di !== di || hoverSlot.minute !== minute) setHoverSlot({ di, minute });
  };
  const colAt = (x: number) => columnRefs.current.findIndex((c) => { if (!c) return false; const r = c.getBoundingClientRect(); return x >= r.left && x < r.right; });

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
        if (Math.abs(ev.clientY - y0) < 10) { const s = atHour(days[di], 0) + m1 * MIN; onCreate(s, s + HOUR); }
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
      if (!didDrag) { const slotStart = atHour(days[di], 0) + slotMinuteAt(col, y0) * MIN; onCreate(slotStart, slotStart + HOUR); return; }
      const slot = dragRangeToSlot(days[cur.di], cur.a, cur.b);
      onCreate(slot.start, slot.end);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };

  const grab = (event: RPointerEvent<HTMLElement>, m: Meeting, mode: "move" | "resize") => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const x0 = event.clientX;
    const y0 = event.clientY;
    const movable = canChange(m) && !m.guest && m.status !== "ended";
    if (event.pointerType === "touch" || !movable) {
      const up = (ev: PointerEvent) => {
        window.removeEventListener("pointerup", up);
        if (Math.abs(ev.clientY - y0) + Math.abs(ev.clientX - x0) < 8) onOpen(m, ev.clientX, ev.clientY);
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
      if (!moved) { onOpen(m, ev.clientX, ev.clientY); return; }
      if (cur.s !== s0 || cur.e !== e0) onMove(m, cur.s, cur.e);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
  };

  return { drag, hoverSlot, columnRefs, clearHover, trackHover, begin, grab };
}
