import { type ReactNode } from "react";
import { Link } from "react-router-dom";
import { SLA_HOURS } from "../../../lib/labels";
import { duration, pct, slaUsed, type OpenTicket } from "./report-math";

export function SlaPill() {
  return <span className="rounded-full bg-loz-red px-2 py-[3px] text-micro font-bold uppercase leading-none tracking-wider text-loz-red-ink">Past SLA</span>;
}

export function SlaLeft({ t }: { t: OpenTicket }) {
  const left = SLA_HOURS[t.priority] - slaUsed(t);
  const paused = t.status === "waiting_reporter";
  const cls = left < 0 ? "font-semibold text-loz-red-ink" : left < SLA_HOURS[t.priority] / 4 ? "font-semibold text-loz-orange-ink" : "text-ink-subtlest";
  return (
    <div className={`mt-0.5 text-label ${cls}`}>
      {left < 0 ? `Past SLA by ${duration(-left)}` : `SLA: ${duration(left)} left`}
      {paused && <span className="font-normal text-ink-subtlest"> · paused</span>}
    </div>
  );
}

export function SlaTile({ now, before }: { now: number | null; before: number | null }) {
  const note = before === null ? undefined : { text: `Before: ${before}%`, good: now === null ? undefined : now >= before };
  return <Tile label="Met SLA" value={pct(now)} note={note} tone={now !== null && now < 80 ? "bad" : undefined} />;
}

export function Section({ title, note, action, flush, children }: { title: string; note?: string; action?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    // min-w-0: inside a grid, a wide table would otherwise stretch the card past the screen.
    <section className={`card min-w-0 p-4 md:p-5 ${flush ? "" : "mt-4"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="section-title">{title}</h2>
          {note && <p className="mt-0.5 text-meta text-ink-subtlest">{note}</p>}
        </div>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Segmented({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="inline-flex flex-wrap rounded-[9px] border border-line bg-surface p-1 shadow-stone">
      {options.map((option) => (
        <button
          key={option.value}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`tap rounded px-3 py-1 text-label font-semibold uppercase tracking-wider ${
            option.value === value ? "bg-primary text-primary-on shadow-sm" : "text-ink-subtle hover:bg-primary-soft hover:text-primary"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const TONE = { warn: "text-loz-orange-ink", bad: "text-loz-red-ink" };

export function Tile({
  label,
  value,
  note,
  to,
  tone,
  goodWhenUp,
}: {
  label: string;
  value: number | string;
  note?: { text: string; good?: boolean } | string;
  to?: string;
  tone?: keyof typeof TONE;
  goodWhenUp?: boolean;
}) {
  const noteDetail = typeof note === "string" ? { text: note } : note;
  const good = noteDetail?.good === undefined ? undefined : goodWhenUp ? !noteDetail.good : noteDetail.good;
  const body = (
    <>
      <div className="text-meta leading-tight text-ink-subtle">{label}</div>
      <div className={`mt-1 text-display font-extrabold tabular-nums ${value && tone ? TONE[tone] : "text-ink"}`}>{value}</div>
      {noteDetail && <div className={`text-label leading-snug ${good === undefined ? "text-ink-subtle" : good ? "text-loz-green-ink" : "text-loz-red-ink"}`}>{noteDetail.text}</div>}
    </>
  );
  return to ? (
    <Link to={to} className="card block px-4 py-3 transition-colors hover:border-primary">
      {body}
    </Link>
  ) : (
    <div className="card px-4 py-3">{body}</div>
  );
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div data-all-facts className="-mx-4 overflow-x-auto px-4 md:-mx-5 md:px-5">
      <table className="w-full whitespace-nowrap text-body tabular-nums">{children}</table>
    </div>
  );
}

export function Th({ children, left, sticky, highlight }: { children: ReactNode; left?: boolean; sticky?: boolean; highlight?: boolean }) {
  return (
    <th
      className={`px-2 py-1.5 font-semibold ${left ? "text-left" : "text-right"} ${sticky ? "sticky left-0 z-[1] bg-surface pl-0 pr-3" : ""} ${
        highlight ? "text-ink" : ""
      }`}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  left,
  sticky,
  strong,
  tone,
  highlight,
}: {
  children: ReactNode;
  left?: boolean;
  sticky?: boolean;
  strong?: boolean;
  tone?: keyof typeof TONE;
  highlight?: boolean;
}) {
  const zero = children === 0;
  return (
    <td
      className={`px-2 py-1.5 ${left ? "text-left" : "text-right"} ${sticky ? `sticky left-0 z-[1] pl-0 pr-3 ${highlight ? "bg-primary-soft" : "bg-surface"}` : ""} ${
        zero ? "text-ink-disabled" : tone ? TONE[tone] : "text-ink"
      } ${strong ? "font-semibold" : ""}`}
    >
      {children}
    </td>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="py-6 text-center text-body text-ink-subtlest">{children}</div>;
}
