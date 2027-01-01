import { useEffect, useState } from "react";
import { api, type HealthOptimizeEntry } from "../../api/client";
import { fmtDate } from "../../lib/format";

function OptimizeEntries({ entries }: { entries: HealthOptimizeEntry[] }) {
  if (!entries.length) return null;
  return (
    <ul className="mt-1 divide-y divide-line">
      {entries.map((entry) => (
        <li key={`${entry.kind}:${entry.system}:${entry.line}:${entry.evidence}`} className="break-words py-2">
          <div className="text-body text-ink">
            <span className="font-semibold">{entry.system}</span>: {entry.line}
          </div>
          <div className="text-xs text-ink-subtle">
            {entry.quietSince ? `Quiet since ${fmtDate(entry.quietSince)}. ` : ""}
            {entry.evidence}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function HealthOptimize() {
  const [entries, setEntries] = useState<HealthOptimizeEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ entries: HealthOptimizeEntry[] }>("/health/optimize")
      .then((optimizeResponse) => setEntries(optimizeResponse.entries))
      .catch((error: Error) => setError(error.message));
  }, []);

  const active = (entries ?? []).filter((entry) => !entry.quietSince);
  const quiet = (entries ?? []).filter((entry) => entry.quietSince);

  return (
    <section className="card mt-4 p-4" aria-label="Needs optimizing">
      <h2 className="section-title">Needs optimizing</h2>
      {error && (
        <p role="alert" className="mt-2 text-body text-loz-red-ink">
          Could not load the list: {error}
        </p>
      )}
      {!entries && !error && <p className="mt-2 text-body text-ink-subtle">Loading...</p>}
      {entries && active.length === 0 && <p className="mt-2 text-body text-ink-subtle">Nothing is flagged for optimizing</p>}
      <OptimizeEntries entries={active} />
      {quiet.length > 0 && (
        <>
          <h3 className="mt-4 text-body font-semibold text-ink">Was a problem, quiet now</h3>
          <p className="text-xs text-ink-subtle">Not seen for a day or more. It leaves this page after about a week, and goes back up if it returns.</p>
          <OptimizeEntries entries={quiet} />
        </>
      )}
    </section>
  );
}
