import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { fmtDateTime } from "../../lib/format";

type Change = { field: string; before: unknown; after: unknown };
type Entry = {
  id: number;
  at: string;
  action: string;
  who: { name: string; kind: string; userId: number | null; system: string | null; onBehalfOf: Record<string, string> | null };
  via: string;
  changes: Change[];
  note: string | null;
  ip: string | null;
};
type Trail = { entity: string; id: string; total: number; page: number; page_size: number; entries: Entry[] };

const ENTITIES = [
  ["ticket", "Ticket"],
  ["user", "User"],
  ["role", "Role"],
  ["health_transfer", "Transfer marked as dealt with (HC:name)"],
  ["meeting", "Meeting"],
  ["account", "Account"],
  ["card", "Card"],
  ["charge", "Charge"],
  ["statement_line", "Statement line"],
  ["invoice", "Invoice"],
  ["project_ref", "Project ID"],
  ["workspace", "Workspace"],
  ["health_target", "Health check"],
  ["maintenance", "Maintenance (system code)"],
  ["request", "Other change (by path)"],
] as const;

const formatChangeValue = (value: unknown) => (value === null || value === undefined || value === "" ? "-" : typeof value === "object" ? JSON.stringify(value) : String(value));

function describeActor(actor: Entry["who"]) {
  const person = actor.onBehalfOf;
  if (person) {
    const details = [person.email, person.company, person.department].filter(Boolean).join(", ");
    return `${person.name ?? `User ${person.id}`} (${actor.system} user ${person.id}${details ? `, ${details}` : ""}) via ${actor.system}'s API key`;
  }
  if (actor.kind === "staff") return `${actor.name}${actor.userId ? ` (user ${actor.userId})` : ""}`;
  return actor.name;
}

export default function AuditTrailPage() {
  const [params, setParams] = useSearchParams();
  const entity = params.get("entity") ?? "ticket";
  const id = params.get("id") ?? "";
  const page = Math.max(1, Number(params.get("page")) || 1);
  const [draftEntity, setDraftEntity] = useState(entity);
  const [draftId, setDraftId] = useState(id);
  const [trail, setTrail] = useState<Trail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    if (!id) return;
    setIsLoading(true);
    setError(null);
    api<Trail>(`/audit?${new URLSearchParams({ entity, id, page: String(page) })}`)
      .then(setTrail)
      .catch((loadError: Error) => {
        setTrail(null);
        setError(loadError.message);
      })
      .finally(() => setIsLoading(false));
  }, [entity, id, page]);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    if (draftId.trim()) setParams({ entity: draftEntity, id: draftId.trim() });
  };
  const lastPage = trail ? Math.max(1, Math.ceil(trail.total / trail.page_size)) : 1;

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="eyebrow">Houzs Hub · Admin</div>
      <h1 className="mt-1 text-display font-extrabold tracking-tight text-ink">Audit trail</h1>
      <p className="mt-1 max-w-2xl text-body text-ink-subtle">
        You see only records you may open. Passwords and card numbers are never kept.
      </p>

      <form onSubmit={handleSearch} className="mt-4 flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-meta text-ink-subtle">
          Record
          <select className="input mt-1 min-h-10" value={draftEntity} onChange={(e) => setDraftEntity(e.target.value)}>
            {ENTITIES.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 flex-col text-meta text-ink-subtle sm:max-w-xs">
          Number or id
          <input className="input mt-1 min-h-10" value={draftId} placeholder="HC-0042" onChange={(e) => setDraftId(e.target.value)} />
        </label>
        <button type="submit" className="btn-primary min-h-10">
          Show
        </button>
      </form>

      {error && (
        <div role="alert" className="mt-4 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
          {error}
        </div>
      )}
      {isLoading && <div className="py-10 text-center text-sm text-ink-subtle">Loading...</div>}

      {trail && !isLoading && (
        <div className="card mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-body">
            <thead className="text-meta text-ink-subtle">
              <tr className="border-b border-line">
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Who</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Changed</th>
              </tr>
            </thead>
            <tbody>
              {trail.entries.map((entry) => (
                <tr key={entry.id} className="border-b border-line-subtle align-top">
                  <td className="whitespace-nowrap px-3 py-2">{fmtDateTime(entry.at)}</td>
                  <td className="px-3 py-2">
                    {describeActor(entry.who)}
                    <div className="text-meta text-ink-subtle">
                      {entry.via === "ai_connector" || entry.via === "mcp" ? "AI Connector" : entry.via}
                      {entry.ip ? ` · ${entry.ip}` : ""}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    {entry.action}
                    {entry.note && <div className="text-meta text-ink-subtle">{entry.note}</div>}
                  </td>
                  <td className="px-3 py-2">
                    {entry.changes.length === 0 && <span className="text-ink-subtle">-</span>}
                    {entry.changes.map((change) => (
                      <div key={change.field} className="break-words">
                        <span className="font-semibold">{change.field}</span>: {formatChangeValue(change.before)} {"->"} {formatChangeValue(change.after)}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {lastPage > 1 && (
            <div className="flex items-center justify-end gap-2 px-3 py-2 text-meta">
              <button className="btn-default min-h-10" disabled={page <= 1} onClick={() => setParams({ entity, id, page: String(page - 1) })}>
                Newer
              </button>
              <span>
                Page {page} of {lastPage}
              </span>
              <button className="btn-default min-h-10" disabled={page >= lastPage} onClick={() => setParams({ entity, id, page: String(page + 1) })}>
                Older
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
