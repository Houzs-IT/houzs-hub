import { useEffect, useState } from "react";
import { api, type Report, type ReportAge, type ReportRange, type TicketType } from "../../../api/client";
import { useHub } from "../../../components/hub-context";
import { useFilters } from "../../../lib/use-filters";
import { useToday } from "../../../lib/use-today";
import { WAITING, DAY, longMonth, sum, pastSla, type Mine } from "./report-math";
import { FlowChart } from "./FlowCharts";
import { People, Team } from "./PeopleSections";
import { Oldest, Speed, Scorecard } from "./SlaSections";
import { PeriodSection, OpenBySystem, Modules, SubmittedTable } from "./SystemSections";
import { Section, Segmented, Tile } from "./ReportKit";

const RANGES: { value: ReportRange; label: string }[] = [
  { value: "this", label: "This month" },
  { value: "last", label: "Last month" },
  { value: 6, label: "6 months" },
  { value: 12, label: "12 months" },
];

export default function ReportsPage() {
  const { systems, version } = useHub();
  const today = useToday();
  const filters = useFilters();
  const system = filters.get("system");
  const rangeParam = filters.get("range");
  const range: ReportRange = RANGES.find((r) => String(r.value) === rangeParam)?.value ?? "this";
  const tableType: TicketType = filters.get("type") === "development" ? "development" : "bug";
  const [reportData, setReportData] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api<Report>(`/tickets/report?range=${range}`)
      .then((reportResponse) => {
        if (!live) return;
        setReportData(reportResponse);
        setError(null);
        setLoadedAt(new Date());
      })
      .catch((error: Error) => live && setError(error.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [range, version, today]);

  // The old range's numbers stay up until the new one lands.
  const report = reportData;
  const mine = <T extends { sys: string }>(rows: T[]) => rows.filter((x) => !system || x.sys === system);
  const periodLabel =
    range === "this" ? "this month so far" : range === "last" ? (report ? longMonth(report.keys[0]) : "last month") : `the last ${range} months`;
  const soFar = report ? Math.max(1, Math.ceil((Date.parse(report.end) - Date.parse(report.start)) / DAY)) : 1;
  const prevLabel = !report
    ? ""
    : range === "last"
      ? "the month before"
      : range === "this"
        ? soFar === 1
          ? "the day before"
          : `the ${soFar} days before`
        : `the ${range} months before`;

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="mx-auto max-w-6xl">
        <div className="eyebrow">Houzs Hub · Reports</div>
        <h1 className="mt-1 text-heading-lg font-extrabold tracking-tight text-ink sm:text-display">IT tickets report</h1>
        <details className="mt-1 text-label text-ink-subtle">
          <summary className="tap inline-flex cursor-pointer items-center font-semibold">How this is counted</summary>
          <p>Open tickets are counted as they stand right now. Everything else covers {periodLabel} (Malaysia time), compared with {prevLabel || "the period before"}.</p>
        </details>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <select data-kept="" className="input" aria-label="System" value={system ?? ""} onChange={(event) => filters.set({ system: event.target.value || null })}>
            <option value="">All systems</option>
            {systems.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </select>
          <Segmented
            options={RANGES.map((x) => ({ value: String(x.value), label: x.label }))}
            value={String(range)}
            onChange={(v) => filters.set({ range: v === "this" ? null : v })}
          />
          <span className="text-meta text-ink-subtlest" aria-live="polite">
            {loading ? "Loading…" : loadedAt ? `Updated ${loadedAt.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : ""}
          </span>
        </div>

        {error && <div className="mt-4 rounded-md bg-loz-red px-3 py-2 text-body text-loz-red-ink">{error}</div>}

        {!report && loading && <Skeleton />}

        {report && (
          <div className={`transition-opacity ${loading ? "opacity-60" : ""}`}>
            <JumpBar />
            <div id="now" className="scroll-mt-14">
              <NowSection r={report} mine={mine} system={system} />
              <PeriodSection r={report} mine={mine} prevLabel={prevLabel} />
            </div>
            <div id="trend" className="scroll-mt-14">
              <FlowChart r={report} mine={mine} />
            </div>
            <div id="team" className="scroll-mt-14">
              <Team r={report} mine={mine} prevLabel={prevLabel} />
            </div>
            <div id="systems" className="scroll-mt-14">
              <OpenBySystem r={report} systems={systems} system={system} />
              <Oldest r={report} mine={mine} />
            </div>
            <div id="speed" className="scroll-mt-14">
              <Speed r={report} mine={mine} prevLabel={prevLabel} />
              <Scorecard r={report} systems={systems} system={system} />
            </div>
            <div id="reporters" className="scroll-mt-14">
              <People r={report} mine={mine} />
              <Modules r={report} mine={mine} />
              <SubmittedTable r={report} systems={systems} system={system} tableType={tableType} onType={(t) => filters.set({ type: t === "bug" ? null : t })} />
            </div>
            <p className="mt-4 text-meta text-ink-subtlest">
              Times to done and first response leave out the tickets imported from the old Sheet: most of them carry no real done time.
              Done means Done or Closed; Rejected tickets leave the open count but are not counted as done.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function NowSection({ r, mine, system }: { r: Report; mine: Mine; system: string | null }) {
  const active = mine(r.active);
  const countActive = (matches: (x: Report["active"][number]) => boolean) => sum(active.filter(matches).map((x) => x.n));
  const ticketsLink = (extra: Record<string, string>) => `/tickets?${new URLSearchParams({ ...(system ? { system } : {}), ...extra })}`;
  const older = (from: ReportAge[]) => countActive((x) => from.includes(x.age));
  const overdue = mine(r.open_tickets).filter(pastSla).length;
  return (
    <Section title="Right now">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
        <Tile label="Open tickets" value={countActive(() => true)} to={ticketsLink({ status: "active" })} note={`${countActive((x) => x.type === "bug")} bug · ${countActive((x) => x.type === "development")} dev`} />
        <Tile label="Not picked up" value={countActive((x) => x.status === "open")} to={ticketsLink({ status: "open" })} note={`${countActive((x) => x.unassigned)} with no one assigned`} />
        <Tile label="Waiting on reporter / on hold" value={countActive((x) => WAITING.includes(x.status))} to={ticketsLink({ status: WAITING.join(",") })} note="Not in IT's hands" />
        <Tile label="Past SLA" value={overdue} tone="bad" note="Over target, not counting waiting on reporter" />
        <Tile label="Open over 7 days" value={older(["d7", "d14", "d30"])} tone="warn" to={ticketsLink({ status: "active", sort: "created", dir: "asc" })} />
        <Tile label="Open over 14 days" value={older(["d14", "d30"])} tone="warn" to={ticketsLink({ status: "active", sort: "created", dir: "asc" })} />
        <Tile label="Open over 30 days" value={older(["d30"])} tone="bad" to={ticketsLink({ status: "active", sort: "created", dir: "asc" })} />
      </div>
    </Section>
  );
}

const JUMPS = [
  ["now", "Now"],
  ["trend", "Trend"],
  ["team", "IT team"],
  ["systems", "Systems"],
  ["speed", "Speed"],
  ["reporters", "Reporters"],
] as const;

function JumpBar() {
  return (
    <nav aria-label="Report sections" className="sticky -top-6 z-10 -mx-4 mt-3 flex gap-1 overflow-x-auto phone-wrap bg-canvas/90 px-4 py-2 backdrop-blur md:-mx-8 md:px-8">
      {JUMPS.map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="tap shrink-0 rounded-full border border-line bg-surface px-3 py-1 text-meta font-semibold text-ink-subtle hover:border-primary hover:text-primary"
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

function Skeleton() {
  return (
    <div className="mt-4 animate-pulse space-y-4" aria-hidden>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="card h-[84px]" />
        ))}
      </div>
      <div className="card h-[280px]" />
      <div className="card h-[200px]" />
    </div>
  );
}
