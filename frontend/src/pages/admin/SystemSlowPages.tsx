import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { DetailTable } from "./DetailTable";
import { FoldedSection } from "./FoldedSection";
import { describePage, formatSeconds, formatShare, type SlowPagesSummary } from "./slow-pages";

const SHOWN = 5;
const SLOW_MS = 3000;

type SystemSlowPagesProps = { code: string; isOld: boolean; isOpen: boolean | undefined; onToggle: (isOpen: boolean) => void; onShowAll: () => void };

export function SystemSlowPages({ code, isOld, isOpen, onToggle, onShowAll }: SystemSlowPagesProps) {
  const [loaded, setLoaded] = useState<{ code: string; summary: SlowPagesSummary | null; readAt: string | null } | null>(null);
  useEffect(() => {
    let isStale = false;
    api<SlowPagesSummary>(`/page-speed?${new URLSearchParams({ days: "7", system: code })}`)
      .then((summary) => !isStale && setLoaded({ code, summary, readAt: new Date().toISOString() }))
      .catch(() => !isStale && setLoaded({ code, summary: null, readAt: null }));
    return () => {
      isStale = true;
    };
  }, [code]);
  if (loaded?.code !== code) return null;
  const { summary } = loaded;
  const slowPages = summary?.pages.filter((page) => page.averageMs > SLOW_MS).slice(0, SHOWN) ?? [];
  const words = !summary ? "Could not be read. Refresh the page to try again." : !summary.total ? "No timings in the last 7 days." : summary.slowTotal ? `${summary.slowTotal} of ${summary.total} pages take over 3 seconds on average, last 7 days.` : "No page takes over 3 seconds on average, last 7 days.";
  const status = !summary?.total ? "not_measured" : summary.slowTotal ? "warning" : "ok";
  const isShown = isOpen ?? (status === "warning" && !isOld);
  return (
    <FoldedSection title="Slow pages" section={{ status, summary: words, read_at: loaded.readAt, total: summary?.slowTotal ?? 0, rows: slowPages }} isOld={isOld} isOpen={isShown} onToggle={() => onToggle(!isShown)} actions={<button type="button" className="btn-default min-h-10 px-3" onClick={onShowAll}>Show all</button>}>
      <DetailTable
        headings={["Page", "Device", "Average", "Slowest", "Over 3 s", "Staff"]}
        rows={slowPages.map((page) => ({
          key: `${page.device}${page.page}`,
          cells: [<span key="page" className="font-semibold">{describePage(page.page)}</span>, page.device === "phone" ? "Phone" : "Desktop", formatSeconds(page.averageMs), formatSeconds(page.worstMs), formatShare(page.slow, page.opened), `${page.slowStaff} of ${page.staff}`],
        }))}
      />
    </FoldedSection>
  );
}
