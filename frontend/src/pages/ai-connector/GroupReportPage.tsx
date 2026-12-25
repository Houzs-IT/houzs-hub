import { useCallback, useEffect, useState } from "react";
import { FileBarChart, Link2, RefreshCw, Unlink } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { goToSignIn } from "../../api/client";
import { NO_ANSWER_TO_READ, NO_ANSWER_TO_WRITE, sayError } from "../../lib/error-words";
import { fetchNoted } from "../../lib/load-failures";

type SystemState = { key: string; name: string; mcpUrl: string; companies: string[]; connected: boolean; connectedBy: string | null; connectedAt: string | null; lastUsedAt: string | null; lastError: string | null; offNote?: string | null };
type Report = { id: number; month: string; kind: string; builtAt: string; builtBy: string | null; systems: { key: string; name: string; status: string }[]; emailedTo: string | null; emailedAt: string | null; note: string | null };
type State = { configured: boolean; schedule: string; systems: SystemState[]; reports: Report[] };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchNoted(`/api/v1/group-report${path}`, { credentials: "same-origin", ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } }).catch(() => {
    throw new Error(!init?.method || init.method === "GET" ? NO_ANSWER_TO_READ : NO_ANSWER_TO_WRITE);
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (response.status === 401) return goToSignIn<T>(payload.code);
  if (!response.ok) throw new Error(sayError(response.status, payload.error));
  return payload as T;
}

const when = (iso: string | null) => {
  if (!iso) return "-";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString("en-MY", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};
const monthName = (ym: string) => {
  const [year, month] = ym.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-MY", { month: "long", year: "numeric", timeZone: "UTC" });
};
const lastMonth = () => {
  const date = new Date(Date.now() + 8 * 3600_000);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
};
const thisMonth = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7);

const ERRORS: Record<string, string> = {
  expired: "The connection took too long or was already used. Click Connect again.",
  denied: "The connection was cancelled on the other system.",
  token: "The other system did not hand over the sign-in. Click Connect again.",
  no_code: "The other system sent no sign-in code. Click Connect again.",
  missing_state: "The return link was incomplete. Click Connect again.",
  not_configured: "The group report is not configured on the hub yet.",
};

const STATUS: Record<string, { label: string; cls: string }> = {
  connected: { label: "OK", cls: "bg-loz-green text-loz-green-ink" },
  partial: { label: "Partly", cls: "bg-loz-yellow text-loz-yellow-ink" },
  error: { label: "Failed", cls: "bg-loz-red text-loz-red-ink" },
  not_connected: { label: "Not connected", cls: "bg-loz-grey text-loz-grey-ink" },
};

export default function GroupReportPage() {
  const [groupState, setGroupState] = useState<State | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [month, setMonth] = useState(lastMonth());
  const [open, setOpen] = useState<number | null>(null);
  const [params, setParams] = useSearchParams();

  const load = useCallback(async () => {
    try {
      setGroupState(await call<State>(""));
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    const connected = params.get("connected");
    const error = params.get("error");
    if (connected || error) {
      if (connected) setNote(`Connected ${connected}.`);
      if (error) setErr(ERRORS[error] ?? "The connection did not complete.");
      setParams({}, { replace: true });
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setErr(null);
    setNote(null);
    try {
      await fn();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy("");
    }
  };

  const connect = (system: SystemState) =>
    act(`connect:${system.key}`, async () => {
      const result = await call<{ url: string }>(`/connect/${system.key}`, { method: "POST", body: "{}" });
      location.assign(result.url);
    });
  const disconnect = (system: SystemState) =>
    act(`disconnect:${system.key}`, async () => {
      if (!confirm(`Disconnect ${system.name} from the group report?`)) return;
      const result = await call<{ note: string }>(`/disconnect/${system.key}`, { method: "POST", body: "{}" });
      setNote(result.note);
      await load();
    });
  const build = () =>
    act("build", async () => {
      const result = await call<{ id: number }>("/build", { method: "POST", body: JSON.stringify({ month }) });
      await load();
      setOpen(result.id);
    });

  const anyConnected = !!groupState?.systems.some((s) => s.connected);

  return (
    // Layout's <main> is overflow-hidden, so the page scrolls inside itself (h-full overflow-auto).
    // relative: keeps the absolute sr-only label inside instead of stretching the document.
    <div className="relative h-full overflow-auto">
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-primary-on" aria-hidden="true">
            <FileBarChart size={20} />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-ink">Group report</h1>
            <p className="text-sm text-ink-subtle">One monthly report across the companies, from each system's own company report, with your own access in each system.</p>
          </div>
        </div>
        <button type="button" className="btn-default" onClick={() => void load()}>
          <RefreshCw size={14} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {err && (
        <div role="alert" className="rounded-lg border border-err/40 bg-err-bg p-3 text-sm text-err">
          {err}
        </div>
      )}
      {note && (
        <div role="status" className="rounded-lg border border-line bg-surface-dim p-3 text-sm text-ink">
          {note}
        </div>
      )}
      {!groupState && !err && <p className="text-sm text-ink-subtle">Loading…</p>}

      {groupState && !groupState.configured && (
        <div role="status" className="rounded-lg border border-line bg-warning-bg p-3 text-sm text-warning-text">
          Not set up yet. Ask IT to set GROUP_REPORT_KEY, then systems can be connected.
        </div>
      )}

      {groupState && (
        <section className="card overflow-hidden">
          <div className="border-b border-line px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold text-ink">Systems</h2>
            <p className="text-body text-ink-subtle">Connect each once: you sign in to that system and click Allow there. It uses your permissions in that system.</p>
          </div>
          <ul className="divide-y divide-line">
            {groupState.systems.map((system) => (
              <li key={system.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{system.name}</span>
                    <span className={`pill ${system.connected ? (system.lastError ? STATUS.error.cls : STATUS.connected.cls) : STATUS.not_connected.cls}`}>{system.connected ? (system.lastError ? "Needs attention" : "Connected") : "Not connected"}</span>
                  </div>
                  <div className="text-xs text-ink-subtle">{system.companies.join(", ")}</div>
                  {system.connected && (
                    <div className="text-xs text-ink-subtle">
                      by {system.connectedBy ?? "-"} · {when(system.connectedAt)} · last used {when(system.lastUsedAt)}
                    </div>
                  )}
                  {system.offNote && <div className="text-xs text-ink-subtle">{system.offNote}</div>}
                  {system.lastError && <div className="text-xs text-err">{system.lastError}</div>}
                </div>
                {!system.offNote && (
                  <div className="flex gap-2">
                    {system.connected && (
                      <button type="button" className="btn-default" disabled={!!busy} onClick={() => void disconnect(system)}>
                        <Unlink size={14} aria-hidden="true" />
                        Disconnect
                      </button>
                    )}
                    <button type="button" className={system.connected ? "btn-default" : "btn-primary"} disabled={!!busy || !groupState.configured} onClick={() => void connect(system)}>
                      <Link2 size={14} aria-hidden="true" />
                      {busy === `connect:${system.key}` ? "Opening…" : system.connected ? "Reconnect" : `Connect ${system.name}`}
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {groupState && (
        <section className="card overflow-hidden">
          <div className="border-b border-line px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold text-ink">Build a report</h2>
            <p className="text-body text-ink-subtle">
              {groupState.schedule}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 px-4 py-3 sm:px-5">
            <label className="flex items-center gap-2 text-sm">
              <span className="text-ink-subtle">Month</span>
              <input type="month" className="input" value={month} max={thisMonth()} min="2020-01" onChange={(event) => setMonth(event.target.value)} />
            </label>
            <button type="button" className="btn-primary" disabled={!!busy || !groupState.configured || !anyConnected || !month} onClick={() => void build()}>
              {busy === "build" ? "Building… (up to a minute)" : "Build report now"}
            </button>
            {!anyConnected && groupState.configured && <span className="text-body text-ink-subtle">Connect at least one system first.</span>}
          </div>
        </section>
      )}

      {groupState && (
        <section className="card overflow-hidden">
          <div className="border-b border-line px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold text-ink">Past reports</h2>
          </div>
          {groupState.reports.length === 0 ? (
            <p className="px-4 py-3 text-sm text-ink-subtle sm:px-5">No reports yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {groupState.reports.map((report) => (
                <li key={report.id} className="px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-ink">
                        {monthName(report.month)} <span className="text-xs font-normal text-ink-subtle">· {report.kind === "scheduled" ? "monthly, automatic" : `built by ${report.builtBy ?? "-"}`} · {when(report.builtAt)}</span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {report.systems.map((x) => (
                          <span key={x.key} className={`pill ${(STATUS[x.status] ?? STATUS.error).cls}`}>
                            {x.name}: {(STATUS[x.status] ?? STATUS.error).label}
                          </span>
                        ))}
                      </div>
                      {(report.emailedTo || report.note) && <div className="mt-1 text-xs text-ink-subtle">{report.emailedTo ? `Emailed to ${report.emailedTo} · ${when(report.emailedAt)}` : report.note}</div>}
                    </div>
                    <div className="flex gap-2">
                      <button type="button" className="btn-default" onClick={() => setOpen(open === report.id ? null : report.id)}>
                        {open === report.id ? "Hide" : "View"}
                      </button>
                      <a className="btn-default" href={`/api/v1/group-report/reports/${report.id}`} target="_blank" rel="noopener">
                        Open in a tab
                      </a>
                    </div>
                  </div>
                  {open === report.id && <iframe title={`Group report ${report.month}`} src={`/api/v1/group-report/reports/${report.id}`} sandbox="allow-popups allow-popups-to-escape-sandbox" className="mt-3 h-[640px] w-full rounded-md border border-line bg-white" />}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
    </div>
  );
}
