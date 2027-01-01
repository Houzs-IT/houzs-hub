import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { fmtDateTime } from "../../lib/format";
import { nameCode, type HistoryEntry } from "./maintenance-api";
import { sayTime } from "./maintenance-times";

type Page = { entries: HistoryEntry[]; before: string | null };
const ACTIONS: Record<string, string> = {
  closed: "Closed",
  cancelled: "Stopped before it started",
  reopened: "Opened again",
  opened_after: "Opened after the system it waited for",
  emergency_reopened: "Opened with the emergency code",
  emergency_code: "Made a new emergency code",
  tester_code: "Made a new tester code",
};

// version goes up after each change on the page, so the newest line is there at once.
export function MaintenanceHistory({ version }: { version: number }) {
  const [history, setHistory] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Page>("/maintenance/history").then(setHistory).catch((failure: Error) => setError(failure.message));
  }, [version]);
  const loadOlder = () => {
    if (!history?.before) return;
    api<Page>(`/maintenance/history?before=${encodeURIComponent(history.before)}`)
      .then((older) => setHistory({ entries: [...history.entries, ...older.entries], before: older.before }))
      .catch((failure: Error) => setError(failure.message));
  };
  return (
    <section className="card mt-6 p-4" aria-label="History">
      <h2 className="text-body-lg font-semibold text-ink">History</h2>
      {error && <p role="alert" className="mt-2 text-meta text-loz-red-ink">{error}</p>}
      {history && !history.entries.length && <p className="mt-2 text-body text-ink-subtle">Nobody has used the switch yet.</p>}
      <ul className="mt-1 divide-y divide-line">
        {history?.entries.map((entry, i) => (
          <li key={`${entry.at}-${i}`} className="py-2.5 text-body">
            <div className="text-ink">
              <b>{ACTIONS[entry.action] ?? entry.action}</b>
              {entry.codes.length > 0 && `: ${entry.codes.map(nameCode).join(", ")}`}
            </div>
            <div className="text-meta text-ink-subtle">
              {fmtDateTime(entry.at)}, {entry.by}
              {entry.startsAt && `. From ${sayTime(entry.startsAt, Date.parse(entry.at))}, planned to ${sayTime(entry.expectedEndAt, Date.parse(entry.at))}`}
              {entry.note && `. Note: ${entry.note}`}
            </div>
          </li>
        ))}
      </ul>
      {history?.before && <button className="btn-default mt-2 min-h-10" onClick={loadOlder}>Show older</button>}
    </section>
  );
}
