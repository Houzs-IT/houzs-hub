import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client";
import { SystemTag } from "../../components/Bits";
import { fmtAgo, fmtDateTime } from "../../lib/format";
import { usePoll } from "../../lib/use-poll";

type SystemRow = {
  code: string;
  name: string;
  active: number;
  hasKey: boolean;
  isHub: boolean;
  lastCallAt: string | null;
  lastSendError: string | null;
  lastSendErrorAt: string | null;
};

function Status({ s }: { s: SystemRow }) {
  if (!s.active) return <span className="pill bg-loz-grey text-loz-grey-ink">Off</span>;
  if (s.isHub) return <span className="pill bg-primary-soft text-primary-ink">Built in</span>;
  if (!s.hasKey) return <span className="pill bg-loz-red text-loz-red-ink">No key</span>;
  if (s.lastSendErrorAt) return <span className="pill bg-loz-red text-loz-red-ink">Send failed</span>;
  if (!s.lastCallAt) return <span className="pill bg-surface-dim text-ink-subtle">Never called</span>;
  return <span className="pill bg-primary-soft text-primary-ink">Connected</span>;
}

function Hint({ s }: { s: SystemRow }) {
  if (!s.active) return <>Switched off; its key is refused.</>;
  if (s.isHub) return <>This hub. Staff sign in here, so it needs no key.</>;
  if (!s.hasKey) {
    return (
      <>
        To give this system a key, IT runs this in the project folder:
        <code className="mt-1 block select-all break-all rounded-md border border-line bg-surface-2 px-2 py-1 font-docno text-meta text-ink">
          npm --prefix backend run key:issue -- {s.code}
        </code>
      </>
    );
  }
  if (s.lastSendErrorAt) {
    return (
      <>
        Last ticket send failed {fmtAgo(s.lastSendErrorAt)}:
        <span className="mt-1 block break-words text-loz-red-ink">{s.lastSendError}</span>
      </>
    );
  }
  if (!s.lastCallAt) return <>Key issued, but the system has not used it yet.</>;
  return <>Connected to the hub.</>;
}

export default function IntegrationsPage() {
  const [systems, setSystems] = useState<SystemRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<{ systems: SystemRow[] }>("/admin/systems")
      .then((systemsResponse) => {
        setSystems(systemsResponse.systems);
        setError(null);
      })
      .catch((error: Error) => setError(error.message));
  }, []);
  useEffect(load, [load]);
  usePoll(load, 60_000);

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="eyebrow">Houzs Hub · Admin</div>
      <h1 className="mt-1 text-display font-extrabold tracking-tight text-ink">Integrations</h1>
      <p className="mt-1 max-w-2xl text-body text-ink-subtle">
        Whether each system is linked to the hub, based on the last time it reached the hub with a working key. Refreshes every minute.
      </p>

      {error && (
        <div role="alert" className="mt-4 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          {error}
        </div>
      )}

      {!systems && !error && <div className="py-16 text-center text-sm text-ink-subtle">Loading...</div>}
      {systems?.length === 0 && <div className="py-16 text-center text-sm text-ink-subtle">No systems are set up yet.</div>}

      <div className="mt-4 grid gap-3 md:grid-cols-2 2xl:grid-cols-4">
        {systems?.map((system) => (
          <section key={system.code} className="card p-4" aria-label={system.name}>
            <div className="flex items-center gap-2.5">
              <SystemTag code={system.code} />
              <span className="min-w-0 flex-1 truncate font-semibold text-ink">{system.name}</span>
              <Status s={system} />
            </div>
            {!system.isHub && (
              <div className="mt-2 text-xs text-ink-subtle">
                Last call{" "}
                {system.lastCallAt ? (
                  <time dateTime={system.lastCallAt} title={fmtDateTime(system.lastCallAt)}>
                    {fmtAgo(system.lastCallAt)}
                  </time>
                ) : (
                  "never"
                )}
              </div>
            )}
            <div className="mt-3 border-t border-line-subtle pt-3 text-meta text-ink-subtle">
              <Hint s={system} />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
