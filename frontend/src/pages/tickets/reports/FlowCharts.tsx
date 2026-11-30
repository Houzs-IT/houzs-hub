import { useState } from "react";
import { Link } from "react-router-dom";
import { type Report } from "../../../api/client";
import { Avatar, PriorityIcon, SystemTag, TypeIcon } from "../../../components/Bits";
import { AGES, BAR, shortMonth, longMonth, longDay, sum, axisTicks, type Mine } from "./report-math";
import { Empty } from "./ReportKit";

export function FlowChart({ r, mine }: { r: Report; mine: Mine }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const at = (rows: Report["flow_opened"], k: string) => sum(mine(rows).filter((x) => x.k === k).map((x) => x.n));
  // Days / months still ahead have no open count yet.
  const series = r.keys.map((k) => ({
    key: k,
    submitted: at(r.flow_opened, k),
    done: at(r.flow_done, k),
    backlog: k > r.today ? null : at(r.backlog, k),
  }));
  const ticks = axisTicks(Math.max(0, ...series.flatMap((point) => [point.submitted, point.done, point.backlog ?? 0])));
  const top = ticks.at(-1)!;
  const todayAt = r.keys.indexOf(r.today);
  const label = r.daily ? longDay : longMonth;
  const line = series
    .map((point, i) => (point.backlog === null ? null : `${((i + 0.5) / series.length) * 100},${100 - (point.backlog / top) * 100}`))
    .filter(Boolean)
    .join(" ");
  const legend = [
    { label: "Submitted", color: BAR.submitted },
    { label: "Done", color: BAR.done },
  ];

  return (
    <section className="card mt-4 p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="section-title">Submitted vs done, per {r.daily ? "day" : "month"}</h2>
        <div className="flex flex-wrap items-center gap-4 text-[12px] text-ink-subtle">
          {legend.map((l) => (
            <span key={l.label} className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: l.color }} />
              {l.label}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded" style={{ background: BAR.backlog }} />
            Still open
          </span>
        </div>
      </div>

      <div className="mt-4 flex">
        <div className="relative w-7 shrink-0 text-right text-[11px] tabular-nums text-ink-subtlest" style={{ height: 220 }}>
          {ticks.map((v) => (
            <span key={v} className="absolute right-1.5" style={{ bottom: `${(v / top) * 100}%`, transform: "translateY(50%)" }}>
              {v}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative" style={{ height: 220 }}>
            {ticks.map((v) => (
              <div
                key={v}
                className={`absolute inset-x-0 border-t ${v === 0 ? "border-line-strong" : "border-line-subtle"}`}
                style={{ bottom: `${(v / top) * 100}%` }}
              />
            ))}
            <div className="absolute inset-0 flex">
              {series.map((point, i) => (
                <div
                  key={point.key}
                  tabIndex={0}
                  aria-label={`${label(point.key)}: ${point.submitted} submitted, ${point.done} done${point.backlog === null ? "" : `, ${point.backlog} still open`}`}
                  onMouseEnter={() => setHovered(i)}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => setHovered(i)}
                  onBlur={() => setHovered(null)}
                  onClick={() => setHovered(i)}
                  className={`relative flex flex-1 items-end justify-center gap-[2px] rounded-sm outline-none ${hovered === i ? "bg-surface-2" : ""}`}
                >
                  {(["submitted", "done"] as const).map((k) => (
                    <div key={k} className="w-full max-w-[14px] rounded-t-[4px]" style={{ height: `${(point[k] / top) * 100}%`, background: BAR[k] }} />
                  ))}
                  {hovered === i && (
                    <div
                      className={`pointer-events-none absolute bottom-full z-10 mb-1 w-max rounded-md border border-line bg-overlay px-2.5 py-1.5 text-[12px] shadow-overlay ${
                        i < series.length / 2 ? "left-0" : "right-0"
                      }`}
                    >
                      <div className="font-semibold text-ink">{label(point.key)}</div>
                      {[
                        ["Submitted", point.submitted],
                        ["Done", point.done],
                        ...(point.backlog === null ? [] : [["Still open at the end", point.backlog]]),
                      ].map(([statLabel, statValue]) => (
                        <div key={statLabel} className="flex items-center text-ink-subtle">
                          {statLabel}
                          <span className="ml-auto pl-3 font-semibold tabular-nums text-ink">{statValue}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
              <polyline points={line} fill="none" stroke={BAR.backlog} strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="flex pt-1.5">
            {series.map((point, i) => (
              <div key={point.key} className="flex-1 text-center text-[10.5px] leading-tight text-ink-subtlest">
                {r.daily ? (
                  // Every day fits on desktop; on a phone only 1, 5, 10, ... and today, minus any that would touch today's.
                  <span
                    className={`${i === todayAt || ((i === 0 || (i + 1) % 5 === 0) && Math.abs(i - todayAt) > 1) ? "" : "hidden sm:inline"} ${
                      i === todayAt ? "font-bold text-ink" : todayAt >= 0 && i > todayAt ? "opacity-50" : ""
                    }`}
                  >
                    {i + 1}
                  </span>
                ) : (
                  <>
                    {shortMonth(point.key)}
                    {(i === 0 || point.key.endsWith("-01")) && <div>{point.key.slice(0, 4)}</div>}
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

const AGE_COLOR = ["var(--age-0)", "var(--age-7)", "var(--age-14)", "var(--age-30)"];

export function AgeBars({ rows }: { rows: { code: string; name: string; total: number; byAge: number[] }[] }) {
  const max = Math.max(1, ...rows.map((x) => x.total));
  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-subtle">
        {AGES.map((g, i) => (
          <span key={g.key} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: AGE_COLOR[i] }} />
            Open {g.label}
          </span>
        ))}
      </div>
      <div className="mt-2 space-y-1.5">
        {rows
          .filter((x) => x.total)
          .map((systemRow) => (
            <div key={systemRow.code} className="flex items-center gap-2 text-[12px]">
              <div className="w-24 shrink-0 truncate text-ink-subtle sm:w-32">{systemRow.name}</div>
              <div className="flex h-4 min-w-0 flex-1 overflow-hidden rounded-sm">
                <div className="flex h-full" style={{ width: `${(systemRow.total / max) * 100}%` }}>
                  {systemRow.byAge.map((ticketCount, i) =>
                    ticketCount ? <div key={i} title={`${AGES[i].label}: ${ticketCount}`} style={{ width: `${(ticketCount / systemRow.total) * 100}%`, background: AGE_COLOR[i] }} /> : null,
                  )}
                </div>
              </div>
              <div className="w-8 shrink-0 text-right font-semibold tabular-nums text-ink">{systemRow.total}</div>
            </div>
          ))}
      </div>
    </div>
  );
}

export function DonePerDay({ r, name, rows }: { r: Report; name: string; rows: Report["done"] }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const series = r.keys.map((k) => ({ key: k, list: rows.filter((x) => x.k === k) }));
  const ticks = axisTicks(Math.max(0, ...series.map((dayBucket) => dayBucket.list.length)));
  const top = ticks.at(-1)!;
  const todayAt = r.keys.indexOf(r.today);
  const label = r.daily ? longDay : longMonth;
  const unit = r.daily ? "day" : "month";
  const elapsed = todayAt >= 0 ? todayAt + 1 : r.keys.length;
  const best = series.reduce<(typeof series)[number] | null>((busiest, dayBucket) => (dayBucket.list.length > (busiest?.list.length ?? 0) ? dayBucket : busiest), null);
  const pickedList = series.find((dayBucket) => dayBucket.key === picked)?.list ?? [];

  return (
    <div className="mt-4 border-t border-line-subtle pt-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-2 self-center text-[14px] font-bold text-ink">
          <Avatar name={name} size={24} />
          {name}: done per {unit}
        </h3>
        <span className="text-[12px] text-ink-subtle">
          <b className="tabular-nums text-ink">{rows.length}</b> done · <b className="tabular-nums text-ink">{(rows.length / elapsed).toFixed(1)}</b> a {unit} on
          average
          {best && (
            <>
              {" "}
              · most on {label(best.key)} (<b className="tabular-nums text-ink">{best.list.length}</b>)
            </>
          )}
        </span>
        {!r.daily && <span className="text-[12px] text-ink-subtlest">Pick This month or Last month to see it per day.</span>}
      </div>
      {rows.length === 0 ? (
        <Empty>Nothing finished in this period.</Empty>
      ) : (
        <>
          <div className="mt-3 flex">
            <div className="relative w-7 shrink-0 text-right text-[11px] tabular-nums text-ink-subtlest" style={{ height: 140 }}>
              {ticks.map((v) => (
                <span key={v} className="absolute right-1.5" style={{ bottom: `${(v / top) * 100}%`, transform: "translateY(50%)" }}>
                  {v}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <div className="relative" style={{ height: 140 }}>
                {ticks.map((v) => (
                  <div
                    key={v}
                    className={`absolute inset-x-0 border-t ${v === 0 ? "border-line-strong" : "border-line-subtle"}`}
                    style={{ bottom: `${(v / top) * 100}%` }}
                  />
                ))}
                <div className="absolute inset-0 flex">
                  {series.map((dayBucket, i) => {
                    const doneCount = dayBucket.list.length;
                    const barHeight = `${(doneCount / top) * 100}%`;
                    return (
                      <button
                        type="button"
                        key={dayBucket.key}
                        aria-label={`${label(dayBucket.key)}: ${doneCount} done`}
                        aria-pressed={picked === dayBucket.key}
                        disabled={!doneCount}
                        onMouseEnter={() => setHovered(i)}
                        onMouseLeave={() => setHovered(null)}
                        onFocus={() => setHovered(i)}
                        onBlur={() => setHovered(null)}
                        onClick={() => setPicked(picked === dayBucket.key ? null : dayBucket.key)}
                        className={`relative flex flex-1 items-end justify-center rounded-sm outline-none ${doneCount ? "cursor-pointer" : "cursor-default"} ${
                          picked === dayBucket.key ? "bg-primary-soft" : hovered === i && doneCount ? "bg-surface-2" : ""
                        }`}
                      >
                        {doneCount > 0 && <div className="w-full max-w-[18px] rounded-t-[4px]" style={{ height: barHeight, background: BAR.done }} />}
                        {doneCount > 0 && (
                          <span
                            className="pointer-events-none absolute text-[10px] font-semibold tabular-nums text-ink-subtle max-sm:hidden"
                            style={{ bottom: `calc(${barHeight} + 2px)` }}
                          >
                            {doneCount}
                          </span>
                        )}
                        {hovered === i && doneCount > 0 && (
                          <div
                            className={`pointer-events-none absolute bottom-full z-10 mb-1 w-max rounded-md border border-line bg-overlay px-2.5 py-1.5 text-left text-[12px] shadow-overlay ${
                              i < series.length / 2 ? "left-0" : "right-0"
                            }`}
                          >
                            <div className="font-semibold text-ink">{label(dayBucket.key)}</div>
                            <div className="text-ink-subtle">{doneCount} done · click to list them</div>
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex pt-1.5">
                {series.map((dayBucket, i) => (
                  <div key={dayBucket.key} className="flex-1 text-center text-[10.5px] leading-tight text-ink-subtlest">
                    {r.daily ? (
                      <span
                        className={`${i === todayAt || ((i === 0 || (i + 1) % 5 === 0) && Math.abs(i - todayAt) > 1) ? "" : "hidden sm:inline"} ${
                          i === todayAt ? "font-bold text-ink" : todayAt >= 0 && i > todayAt ? "opacity-50" : ""
                        }`}
                      >
                        {i + 1}
                      </span>
                    ) : (
                      shortMonth(dayBucket.key)
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
          {picked && (
            <div className="mt-3 rounded-lg bg-surface-2 p-2">
              <div className="mb-2 flex items-center px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-subtle">
                Done on {label(picked)}
                <span className="ml-auto tabular-nums">{pickedList.length}</span>
              </div>
              <div className="space-y-1.5">
                {pickedList.map((ticket) => (
                  <Link
                    key={ticket.code}
                    to={`/tickets/${encodeURIComponent(ticket.code)}`}
                    className="flex items-center gap-2 rounded-md border border-line-subtle bg-surface px-2.5 py-2 transition-colors hover:border-primary"
                  >
                    <TypeIcon type={ticket.type} size={14} />
                    <span className="shrink-0 font-docno text-[11.5px] font-semibold text-ink-subtle">{ticket.code}</span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">{ticket.title}</span>
                    <SystemTag code={ticket.sys} />
                    <PriorityIcon priority={ticket.priority} />
                  </Link>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
