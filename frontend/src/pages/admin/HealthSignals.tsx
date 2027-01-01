import { fmtDateTime } from "../../lib/format";
import type { SignalStatus, SystemSignals } from "../../api/client";

const SIGNALS = [
  ["speed", "Speed"],
  ["load", "Load"],
  ["errors", "Errors"],
  ["capacity", "Capacity"],
] as const;

const CHIPS: Record<SignalStatus, { pill: string; label: string }> = {
  ok: { pill: "bg-loz-green text-loz-green-ink", label: "OK" },
  warning: { pill: "bg-loz-orange text-loz-orange-ink", label: "Warning" },
  critical: { pill: "bg-loz-red text-loz-red-ink", label: "Problem" },
  not_watched: { pill: "border border-dashed border-line-strong text-ink-subtlest", label: "not watched" },
  not_measured: { pill: "bg-loz-grey text-loz-grey-ink", label: "not measured" },
};

// A system sends every 5 minutes; three missed reports in a row is worth saying.
export const STALE_MS = 15 * 60_000;

export function SignalChips({ entry }: { entry: SystemSignals }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {SIGNALS.map(([signal, name]) => {
        const chip = CHIPS[entry.signals[signal]];
        return (
          <li key={signal} className={`pill ${chip.pill}`} title={`${name}: ${chip.label}`} aria-label={`${name}: ${chip.label}`}>
            {name}
          </li>
        );
      })}
    </ul>
  );
}

// What staff really waited for, under the lights it explains.
export function SignalNotes({ entry }: { entry: SystemSignals }) {
  const notes = SIGNALS.flatMap(([signal]) => entry.notes?.[signal] ?? []);
  return notes.length ? <p className="w-full text-xs text-ink-subtle">{notes.join(". ")}.</p> : null;
}

export function HealthSignals({ systems, onPick }: { systems: SystemSignals[]; onPick: (code: string) => void }) {
  return (
    <section className="card mt-4 p-4" aria-label="Four golden signals">
      <h2 className="section-title">Four golden signals</h2>
      <p className="mt-1 text-xs text-ink-subtle">
        From each system's own report and from how long staff waited in their browsers: green is OK, orange a warning, red a problem, a dashed one is not watched, and a grey one is not measured: the report stopped, or the system could not read that figure.
      </p>
      <ul className="mt-1 divide-y divide-line">
        {systems.map((entry) => (
          <li key={entry.code} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1">
            <button type="button" className="tap min-h-10 text-left text-body font-semibold text-ink md:w-48" onClick={() => onPick(entry.code)}>
              {entry.system}
            </button>
            <SignalChips entry={entry} />
            {(!entry.receivedAt || Date.now() - Date.parse(entry.receivedAt) > STALE_MS) && (
              <span className="text-xs text-ink-subtle">{entry.receivedAt ? `Not measured since ${fmtDateTime(entry.receivedAt)}: it stopped sending its report` : "No report yet"}</span>
            )}
            <SignalNotes entry={entry} />
          </li>
        ))}
      </ul>
    </section>
  );
}
