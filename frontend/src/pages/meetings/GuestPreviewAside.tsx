import type { ReactElement } from "react";
import { CARD, STEP } from "./guest-booking-styles";
import type { PreviewGroup } from "./guest-booking";

export function GuestPreviewAside({ filledCount, groups }: { filledCount: number; groups: PreviewGroup[] }): ReactElement {
  return (
    <aside className={`${CARD} sticky top-4 hidden lg:flex`} aria-label="Preview">
      <div><div className={STEP}>Preview</div><div className="text-heading-lg font-bold">Your booking</div></div>
      <div className="flex flex-col gap-1.5">
        <div className="text-body text-ink-muted">{filledCount} of 9 filled</div>
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-primary transition-[width]" style={{ width: `${(filledCount / 9) * 100}%` }} /></div>
      </div>
      {groups.map(([group, rows]) => (
        <div key={group} className="flex flex-col gap-1 border-t border-border/60 pt-3">
          <b>{group}</b>
          {rows.map(([k, v]) => <div key={k} className="grid grid-cols-[96px_minmax(0,1fr)] gap-2 text-body-lg"><span className="text-ink-muted">{k}</span><span className={v ? "break-words" : "text-ink-muted"}>{v || "Not filled yet"}</span></div>)}
        </div>
      ))}
    </aside>
  );
}
