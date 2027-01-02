import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { nameCode, type HistoryEntry } from "./maintenance-api";
import { sayMoment, saySpan, sayTime } from "./maintenance-times";

type Page = { entries: HistoryEntry[]; before: string | null };
const ACTIONS: Record<string, string> = {
  planned: "Planned",
  plan_changed: "Changed the plan",
  plan_cancelled: "Cancelled the plan",
  plan_held_back: "Plan held back by the emergency code",
  plan_skipped: "Plan did not start",
  plan_begun: "Plan began",
  warned_again: "Warned staff again before closing",
  plan_started_early: "Started the plan early",
  closed: "Closed",
  cancelled: "Stopped before it started",
  reopened: "Opened again",
  opened_after: "Opened after the system it waited for",
  opened_itself: "Opened by itself",
  could_not_open: "Did not open by itself",
  end_changed: "Changed the end",
  will_open_itself: "Will open by itself",
  will_wait: "Stays closed until somebody opens it",
  messages_in: "Waiting messages",
  emergency_reopened: "Opened with the emergency code",
  emergency_code: "Made a new emergency code",
  tester_code: "Made a new tester code",
};

// version is another one after each change, so the newest line is there at once.
export function MaintenanceHistory({ version }: { version: string }) {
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
              {sayMoment(entry.at)}, {entry.by}
              {entry.startsAt && entry.expectedEndAt && `. ${saySpan(entry.startsAt, entry.expectedEndAt)}`}
              {!entry.startsAt && entry.expectedEndAt && `. New end: ${sayTime(entry.expectedEndAt, Date.parse(entry.at))}`}
              {entry.why && `. ${entry.why.replace(/^./, (letter) => letter.toUpperCase()).replace(/\.$/, "")}`}
              {entry.note && `. Note: ${entry.note}`}
            </div>
          </li>
        ))}
      </ul>
      {history?.before && <button className="btn-default mt-2 min-h-11" onClick={loadOlder}>Show older</button>}
    </section>
  );
}
