import { useEffect, useState } from "react";
import { api, type HealthDayRow } from "../../api/client";
import { fmtDate } from "../../lib/format";

type Days = { from: string; to: string; rows: HealthDayRow[] };

// At this many minutes down a day turns from amber to red.
const RED_MINUTES = 15;

function listDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let time = Date.parse(from); time <= Date.parse(to); time += 86_400_000) days.push(new Date(time).toISOString().slice(0, 10));
  return days;
}

// A system with several checked addresses shows its worst one, as the morning summary does.
function groupBySystem(rows: HealthDayRow[]) {
  const systems = new Map<string, { name: string; rowsByDay: Map<string, HealthDayRow[]> }>();
  for (const row of rows) {
    const key = row.systemCode ?? `target:${row.targetId}`;
    const system = systems.get(key) ?? { name: row.systemName ?? row.name, rowsByDay: new Map<string, HealthDayRow[]>() };
    system.rowsByDay.set(row.day, [...(system.rowsByDay.get(row.day) ?? []), row]);
    systems.set(key, system);
  }
  return [...systems.entries()].sort(([, first], [, second]) => first.name.localeCompare(second.name));
}

function describeDay(day: string, rows: HealthDayRow[] | undefined) {
  if (!rows) return { colour: "bg-line", text: `${fmtDate(day)}: no results` };
  const downMinutes = Math.max(...rows.map((row) => row.downMinutes));
  const averages = rows.flatMap((row) => (row.avgMs === null ? [] : [row.avgMs]));
  const stuckMinutes = Math.max(...rows.map((row) => row.dbStuckMinutes ?? 0));
  const badMinutes = Math.max(downMinutes, stuckMinutes);
  const events = rows.flatMap((row) => row.events ?? []);
  const isHubFault = events.some((event) => event.kind === "hub_fault");
  const hasStopped = events.some((event) => event.kind === "stopped");
  const colour = isHubFault ? "bg-line" : hasStopped ? "bg-loz-red-ink" : !badMinutes ? "bg-loz-green-ink" : badMinutes < RED_MINUTES ? "bg-amber-400" : "bg-loz-red-ink";
  const facts = [
    downMinutes ? `down about ${downMinutes} min` : "no downtime",
    ...(stuckMinutes ? [`database connection stuck about ${stuckMinutes} min`] : []),
    averages.length ? `slowest average ${Math.max(...averages)} ms` : "never answered",
    `serious problems: ${Math.max(...rows.map((row) => row.criticals))}`,
    `warnings: ${Math.max(...rows.map((row) => row.warnings))}`,
    ...new Set(events.map((event) => event.words)),
  ];
  return { colour, text: `${fmtDate(day)}: ${facts.join(", ")}` };
}

// system: one system on its own page, or null for all of them.
export function HealthDays({ system: onlySystem }: { system: string | null }) {
  const [history, setHistory] = useState<Days | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ system: string; day: string } | null>(null);

  useEffect(() => {
    api<Days>("/health/days")
      .then(setHistory)
      .catch((error: Error) => setError(error.message));
  }, []);

  const days = history ? listDays(history.from, history.to) : [];
  const systems = groupBySystem((history?.rows ?? []).filter((row) => !onlySystem || row.systemCode === onlySystem));

  return (
    <section className="card mt-4 p-4" aria-label="Past 30 days">
      <h2 className="section-title">Past 30 days</h2>
      {error && (
        <p role="alert" className="mt-2 text-body text-loz-red-ink">
          Could not load the past days: {error}
        </p>
      )}
      {!history && !error && <p className="mt-2 text-body text-ink-subtle">Loading...</p>}
      {history && systems.length === 0 && <p className="mt-2 text-body text-ink-subtle">No past days yet. Each morning adds the day before.</p>}
      {systems.length > 0 && (
        <>
          <p className="mt-1 text-xs text-ink-subtle">Green: no downtime. Amber: under {RED_MINUTES} minutes down or with a stuck database. Red: {RED_MINUTES} minutes or more, or pages that stopped opening for several people. Grey: no results, or a fault in the checking itself. Tap a day for its numbers.</p>
          {systems.map(([key, system]) => (
            <div key={key} className="mt-3">
              <div className="truncate text-meta font-semibold text-ink">{system.name}</div>
              <div className="flex gap-px">
                {days.map((day) => {
                  const { colour, text } = describeDay(day, system.rowsByDay.get(day));
                  const isPicked = picked?.system === key && picked.day === day;
                  return (
                    <button key={day} type="button" className="flex h-10 min-w-0 max-w-4 flex-1 items-center" title={text} aria-label={`${system.name}, ${text}`} aria-pressed={isPicked} onClick={() => setPicked({ system: key, day })}>
                      <span className={`w-full rounded-[2px] ${colour} ${isPicked ? "h-7" : "h-4"}`} />
                    </button>
                  );
                })}
              </div>
              {picked?.system === key && <p className="text-xs text-ink-subtle">{describeDay(picked.day, system.rowsByDay.get(picked.day)).text}</p>}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
