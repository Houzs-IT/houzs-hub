import { useState } from "react";
import { DetailTable } from "./DetailTable";
import { listCallViews, type SlowCallRow } from "./health-details";
import { formatSeconds } from "./slow-pages";

const sayMs = (ms: number | null) => (ms === null ? "-" : formatSeconds(ms));

export function SlowCallsTable({ rows }: { rows: SlowCallRow[] }) {
  const views = listCallViews(rows);
  const [chosen, setChosen] = useState<string | null>(null);
  const view = views.find((candidate) => candidate.key === chosen) ?? views[0];
  const isTimed = view.rows.some((row) => row.slow_ms !== null);
  return (
    <>
      <div className="px-4 pb-3">
        <select className="input min-h-10 w-full max-w-sm" aria-label="Which list" value={view.key} onChange={(event) => setChosen(event.target.value)}>
          {views.map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.label}</option>)}
        </select>
      </div>
      <DetailTable
        headings={isTimed ? ["Call", "Times", "Usual", "Slow, 1 in 20", "Slow, 1 in 100", "Worst", "Over 3 s", "In all", "Database"] : ["Who was called", "Times", "Failed", "Usual", "Worst"]}
        rows={view.rows.map((row, index) => {
          const name = (
            <span key="name">
              <span className="block break-all font-semibold">{row.name}</span>
              {row.company && <span className="block text-meta text-ink-subtle">{row.company}</span>}
            </span>
          );
          const database = row.database_ms === null ? "-" : `${sayMs(row.database_ms)}, ${row.database_trips || "-"} trips`;
          return {
            key: `${row.name}${row.company}${index}`,
            cells: isTimed
              ? [name, row.count ?? "-", sayMs(row.usual_ms), sayMs(row.slow_ms), sayMs(row.very_slow_ms), sayMs(row.worst_ms), row.slow_share || "-", row.total_s === null ? "-" : `${row.total_s.toLocaleString("en-MY")} s`, database]
              : [name, row.count ?? "-", row.failed ?? "-", sayMs(row.usual_ms), sayMs(row.worst_ms)],
          };
        })}
      />
    </>
  );
}
