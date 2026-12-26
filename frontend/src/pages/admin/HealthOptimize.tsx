import { useEffect, useState } from "react";
import { api, type HealthOptimizeEntry } from "../../api/client";

export function HealthOptimize() {
  const [entries, setEntries] = useState<HealthOptimizeEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ entries: HealthOptimizeEntry[] }>("/health/optimize")
      .then((optimizeResponse) => setEntries(optimizeResponse.entries))
      .catch((error: Error) => setError(error.message));
  }, []);

  return (
    <section className="card mt-4 p-4" aria-label="Needs optimizing">
      <h2 className="section-title">Needs optimizing</h2>
      {error && (
        <p role="alert" className="mt-2 text-body text-loz-red-ink">
          Could not load the list: {error}
        </p>
      )}
      {!entries && !error && <p className="mt-2 text-body text-ink-subtle">Loading...</p>}
      {entries?.length === 0 && <p className="mt-2 text-body text-ink-subtle">Nothing is flagged for optimizing</p>}
      {entries && entries.length > 0 && (
        <ul className="mt-1 divide-y divide-line">
          {entries.map((entry) => (
            <li key={`${entry.kind}:${entry.system}:${entry.line}:${entry.evidence}`} className="break-words py-2">
              <div className="text-body text-ink">
                <span className="font-semibold">{entry.system}</span>: {entry.line}
              </div>
              <div className="text-xs text-ink-subtle">{entry.evidence}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
