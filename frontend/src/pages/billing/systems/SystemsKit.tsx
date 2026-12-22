import { type ReactNode } from "react";
import { money } from "../../../lib/format";

export function Fixed({ usd, myr }: { usd: number; myr: number }) {
  if (!usd && !myr) return <>-</>;
  return (
    <>
      {usd > 0 && money(usd)}
      {myr > 0 && <div className={usd > 0 ? "text-label text-ink-subtle" : ""}>{usd > 0 ? "+ " : ""}{money(myr, "MYR")}</div>}
    </>
  );
}

export function Change({ now, before }: { now: number; before: number }) {
  if (!before || !now) return <span className="text-ink-subtlest">-</span>;
  const changePercent = Math.round((now / before - 1) * 1000) / 10;
  return <span className={changePercent > 0 ? "text-loz-red-ink" : "text-loz-green-ink"}>{`${changePercent > 0 ? "+" : ""}${changePercent}%`}</span>;
}

export function Tile({ label, value, note }: { label: string; value: ReactNode; note: string }) {
  return (
    <div className="card p-4">
      <span className="section-title">{label}</span>
      <div className="mt-2 text-display-sm font-extrabold tabular-nums text-ink">{value}</div>
      <div className="text-xs text-ink-subtle">{note}</div>
    </div>
  );
}
