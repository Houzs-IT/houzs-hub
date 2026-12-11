import type { ReactElement } from "react";
import { DAY_NAMES, fmtDay, ms } from "./meetings";
import { at, myDay } from "./guest-booking";

type Props = { days: string[]; chosen: string | null; nowMs: number; onPickDay: (dayKey: string) => void };

export function GuestDayPicker({ days, chosen, nowMs, onPickDay }: Props): ReactElement {
  if (days.length === 0) return <p className="text-ink-secondary">This link has no open days left. Ask the person who sent it for a new link.</p>;
  return (
    <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Day">
      {days.map((d, i) => {
        const on = d === chosen;
        return (
          <button key={d} type="button" aria-pressed={on} aria-label={fmtDay(ms(at(d, 720)))} onClick={() => onPickDay(d)}
            className={`flex h-[72px] w-[68px] shrink-0 flex-col items-center justify-center rounded-xl border text-meta ${on ? "border-primary bg-primary text-primary-on" : "border-border bg-surface text-ink-secondary"}`}>
            {i === 0 && d === myDay(nowMs) ? "Today" : DAY_NAMES[new Date(`${d}T12:00:00+08:00`).getUTCDay()]}
            <b className={`text-heading-lg ${on ? "text-primary-on" : "text-ink"}`}>{Number(d.slice(8))}</b>
          </button>
        );
      })}
    </div>
  );
}
