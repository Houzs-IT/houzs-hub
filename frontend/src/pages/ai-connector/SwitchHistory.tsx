import { useEffect, useState } from "react";
import { Button, Empty, Section, TD, TH, cn, hub, when } from "./connector-kit";
import type { SwitchChange } from "./connector-kit";

type HistoryPage = { page: number; pageSize: number; total: number; changes: SwitchChange[] };

const onOff = (enabled: boolean) => (enabled ? "On" : "Off");

// Who turned which AI action switch on or off, newest first (the switch rows of the Audit trail).
export default function SwitchHistory() {
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState<HistoryPage | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const abortController = new AbortController();
    hub
      .get<HistoryPage>(`/admin/switch-history?page=${page}`, { signal: abortController.signal })
      .then(setHistory)
      .catch((error: unknown) => {
        if (!abortController.signal.aborted) setErr(error instanceof Error ? error.message : String(error));
      });
    return () => abortController.abort();
  }, [page]);

  const pageCount = history ? Math.max(1, Math.ceil(history.total / history.pageSize)) : 1;
  return (
    <Section title="Change history" sub="Every AI action switch change, newest first: who, when, which switch, before and after.">
      {err && <p className="px-4 py-3 text-sm text-err sm:px-5">{err}</p>}
      {!err && !history && <Empty>Loading…</Empty>}
      {history && history.changes.length === 0 && <Empty>No switch has been changed yet.</Empty>}
      {history && history.changes.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px]">
            <thead className="border-b border-line">
              <tr>
                <th className={TH}>When</th>
                <th className={TH}>Who</th>
                <th className={TH}>Switch</th>
                <th className={TH}>Change</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {history.changes.map((change) => (
                <tr key={change.id}>
                  <td className={cn(TD, "whitespace-nowrap text-ink-subtle")}>{when(change.at)}</td>
                  <td className={TD}>{change.by}</td>
                  <td className={TD}>
                    {change.name}
                    {change.note && <span className="block text-xs text-ink-subtle">{change.note}</span>}
                  </td>
                  <td className={cn(TD, "whitespace-nowrap")}>
                    {onOff(change.before)} → <span className={change.after ? "font-semibold text-ink" : "text-ink-subtle"}>{onOff(change.after)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {history && pageCount > 1 && (
        <div className="flex items-center justify-end gap-2 px-4 py-3 sm:px-5">
          <span className="text-xs text-ink-subtle">
            Page {history.page} of {pageCount}
          </span>
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Newer
          </Button>
          <Button variant="secondary" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
            Older
          </Button>
        </div>
      )}
    </Section>
  );
}
