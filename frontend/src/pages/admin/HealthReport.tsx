import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import type { HealthReport, HealthReportRow, HealthStatus } from "../../api/client";
import { toBlocks } from "./blocks";
import { isUnread, isWrong } from "./health-details";
import { fmtAgo, fmtDateTime } from "../../lib/format";

const STATUS: Record<HealthStatus, { pill: string; label: string; edge: string }> = {
  ok: { pill: "bg-loz-green text-loz-green-ink", label: "OK", edge: "border-l-loz-green-ink" },
  warning: { pill: "bg-loz-orange text-loz-orange-ink", label: "Warning", edge: "border-l-loz-orange-ink" },
  critical: { pill: "bg-loz-red text-loz-red-ink", label: "Problem", edge: "border-l-loz-red-ink" },
  off: { pill: "bg-loz-grey text-loz-grey-ink", label: "Off", edge: "border-l-line-strong" },
};
// A system sends every 5 minutes; three missed reports in a row is worth saying.
const STALE_MS = 15 * 60_000;

const LOOKS = {
  good: { box: "border-loz-green-ink/40 bg-loz-green text-loz-green-ink", dot: "bg-loz-green-ink" },
  warned: { box: "border-loz-orange-ink/40 bg-loz-orange text-loz-orange-ink", dot: "bg-loz-orange-ink" },
  bad: { box: "border-loz-red-ink/40 bg-loz-red text-loz-red-ink", dot: "bg-loz-red-ink" },
  unknown: { box: "border-line bg-loz-grey text-loz-grey-ink", dot: "bg-loz-grey-ink" },
};

const COUNT_LABELS: Record<string, string> = {
  users_active: "Active users",
  users_invited: "Invited, not signed in yet",
  users_disabled: "Switched off",
  users_locked: "Locked out now",
  audit_24h: "Changes, last 24h",
  audit_7d: "Changes, last 7 days",
  sensitive_24h: "Sensitive changes, 24h",
  last_event_at: "Last change",
};
const labelOf = (countKey: string) => COUNT_LABELS[countKey] ?? countKey.replace(/_/g, " ").replace(/^./, (firstChar) => firstChar.toUpperCase());
const valueOf = (countValue: number | string | null) =>
  countValue == null ? "-" : typeof countValue === "string" && /^\d{4}-\d{2}-\d{2}T/.test(countValue) ? fmtAgo(countValue) : typeof countValue === "number" ? countValue.toLocaleString("en-MY") : countValue;

export function HealthReportView(props: {
  name: string;
  report: HealthReportRow | null;
  history: { receivedAt: string; ok: number }[];
  pageUrl: string;
  isClosed: boolean;
  children: ReactNode;
}) {
  const { name, report: row, history, pageUrl, isClosed, children } = props;
  const openOwn = pageUrl && (
    <a href={pageUrl} target="_blank" rel="noopener noreferrer" className="btn-default h-8 px-3">
      Open {name}'s own page <ExternalLink className="h-3.5 w-3.5" />
    </a>
  );

  if (!row) {
    return (
      <div className="card mt-4 p-6 text-center">
        <p className="text-body-lg font-semibold text-ink">{name} has not sent a health report yet.</p>
        <p className="mx-auto mt-1 max-w-xl text-body text-ink-subtle">
          It needs a small change on its side: every 5 minutes it sends its health report to the hub with the hub key it already uses for
          IT support. Until then, the quick check on All systems still shows whether it is up.
        </p>
        {openOwn && <div className="mt-4 flex justify-center">{openOwn}</div>}
      </div>
    );
  }

  const healthReport: HealthReport = row.report;
  const stale = Date.now() - Date.parse(row.receivedAt) > STALE_MS;
  // Colours of a report that no longer comes say nothing about now.
  const isOld = stale || isClosed;
  const wrongCount = healthReport.checks.filter((check) => isWrong(check.status) && !isUnread(check)).length;
  const look = stale ? LOOKS.unknown : !healthReport.ok ? LOOKS.bad : wrongCount ? LOOKS.warned : LOOKS.good;
  const headlineWords = stale ? "Not known now" : !healthReport.ok ? "Something needs attention" : wrongCount ? `Working, but ${wrongCount === 1 ? "1 thing needs" : `${wrongCount} things need`} attention` : "All systems normal";
  const numericCount = (countKey: string) => (typeof healthReport.counts[countKey] === "number" ? (healthReport.counts[countKey] as number) : null);
  // Users and change history get their own cards, as on the systems' own pages; other counts stay listed.
  const users = numericCount("users_active");
  const history24 = numericCount("audit_24h");
  const cardCountKeys = new Set(users != null ? ["users_active", "users_invited", "users_disabled"] : []);
  if (history24 != null) ["audit_24h", "audit_7d", "sensitive_24h"].forEach((countKey) => cardCountKeys.add(countKey));
  const counts = Object.entries(healthReport.counts).filter(([countKey]) => !cardCountKeys.has(countKey));
  const headline = [
    healthReport.db?.ok && healthReport.db.latency_ms != null ? `DB ${healthReport.db.latency_ms} ms` : null,
    healthReport.storage?.bound && healthReport.storage.ok && healthReport.storage.latency_ms != null ? `Storage ${healthReport.storage.latency_ms} ms` : null,
    users != null ? `${users} active users` : null,
  ].filter(Boolean);
  const blocks = toBlocks(history, (historyRow) => historyRow.receivedAt, (historyRow) => (historyRow.ok ? 0 : 1));
  return (
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-body text-ink-subtle" title={fmtDateTime(row.receivedAt)}>
          Report received {fmtAgo(row.receivedAt)}
          {healthReport.published_at && ` · this version published ${fmtDateTime(healthReport.published_at)}`}
        </span>
        <span className="ml-auto">{openOwn}</span>
      </div>
      {isClosed ? (
        <div role="status" className="rounded-[10px] bg-loz-blue px-4 py-3 text-body-lg font-semibold text-loz-blue-ink">
          Under maintenance, last report at {fmtDateTime(row.receivedAt)}
        </div>
      ) : (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-[10px] border px-4 py-3 ${look.box}`}
        >
          <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${look.dot}`} aria-hidden />
          <div>
            <div className="text-body-lg font-semibold">{headlineWords}</div>
            {headline.length > 0 && <div className="text-meta opacity-90">{headline.join(" · ")}</div>}
          </div>
        </div>
      )}
      {stale && !isClosed && (
        <div role="alert" className="rounded bg-loz-orange px-3 py-2 text-body text-loz-orange-ink">
          No new report for {fmtAgo(row.receivedAt).replace(" ago", "")}. {name} may have stopped sending; what follows is its last report.
        </div>
      )}

      {children}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {healthReport.db && (
          <Tile
            isOld={isOld}
            label="Database answer time"
            value={healthReport.db.ok ? `${healthReport.db.latency_ms ?? "-"} ms` : "Down"}
            status={healthReport.db.ok ? ((healthReport.db.latency_ms ?? 0) > 1500 ? "warning" : "ok") : "critical"}
            summary={healthReport.db.ok ? "answered a test question" : healthReport.db.error ?? "did not answer"}
          />
        )}
        {healthReport.storage && (
          <Tile
            isOld={isOld}
            label="File storage"
            value={!healthReport.storage.bound ? "-" : healthReport.storage.ok ? `${healthReport.storage.latency_ms ?? "-"} ms` : "Down"}
            status={!healthReport.storage.bound ? "off" : healthReport.storage.ok ? "ok" : "critical"}
            summary={!healthReport.storage.bound ? "not connected" : healthReport.storage.ok ? "reachable" : "did not answer"}
          />
        )}
        {users != null && (
          <Tile
            isOld={isOld}
            label="Active users"
            value={String(users)}
            status="ok"
            summary={[numericCount("users_invited") != null ? `${numericCount("users_invited")} invited` : null, numericCount("users_disabled") != null ? `${numericCount("users_disabled")} disabled` : null].filter(Boolean).join(" · ") || "signed in at least once"}
          />
        )}
        {history24 != null && (
          <Tile
            isOld={isOld}
            label="History 24h"
            value={String(history24)}
            status="ok"
            summary={[numericCount("audit_7d") != null ? `${numericCount("audit_7d")} in 7d` : null, numericCount("sensitive_24h") != null ? `${numericCount("sensitive_24h")} sensitive today` : null].filter(Boolean).join(" · ") || "changes recorded"}
          />
        )}
        {healthReport.checks.map((check) => (
          <Tile isOld={isOld} key={check.key || check.label} label={check.label} value={check.value} status={check.status} summary={check.summary} detail={check.detail} />
        ))}
      </div>

      {counts.length > 0 && (
        <section className="card p-4" aria-label="Counts">
          <h2 className="section-title">Other figures</h2>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
            {counts.map(([countKey, countValue]) => (
              <div key={countKey}>
                <dt className="text-label text-ink-subtle">{labelOf(countKey)}</dt>
                <dd className="text-title-lg font-bold tabular-nums text-ink" title={typeof countValue === "string" ? countValue : undefined}>
                  {valueOf(countValue)}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <section className="card overflow-hidden" aria-label="Recent problems">
        <div className="flex items-center justify-between px-4 pt-4">
          <h2 className="section-title">Latest problems</h2>
          <span className="text-xs text-ink-subtle">{healthReport.problems.length} in the report</span>
        </div>
        {healthReport.problems.length === 0 ? (
          <p className="px-4 pb-4 pt-2 text-body text-ink-subtle">None recorded.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line-subtle">
            {healthReport.problems.map((problem, i) => (
              <li key={`${problem.at}${i}`} className="px-4 py-2.5 text-body">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium text-ink">{problem.what}</span>
                  {problem.where && <span className="text-ink-subtle">· {problem.where}</span>}
                  <span className="ml-auto text-xs text-ink-subtlest" title={fmtDateTime(problem.at)}>
                    {fmtAgo(problem.at)}
                  </span>
                </div>
                {problem.error && <div className="mt-0.5 break-words text-xs text-loz-red-ink">{problem.error}</div>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {history.length > 1 && (
        <section className="card p-4" aria-label="Reports in the last 24 hours">
          <h2 className="section-title">Reports, last 24 hours</h2>
          <div className="mt-2 flex h-5 items-end gap-px overflow-hidden" title="Each bar is 15 minutes, oldest on the left">
            {blocks.map((block) => (
              <div
                key={block.from}
                className={`min-w-0 flex-1 rounded-[1px] ${!block.worst ? "bg-line" : block.worst.ok ? "bg-loz-green-ink" : "bg-loz-red-ink"}`}
                style={{ height: block.worst ? "100%" : "30%" }}
                title={`${fmtDateTime(new Date(block.from).toISOString())}: ${!block.worst ? "no report" : block.worst.ok ? "all OK" : "needs attention"}`}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Tile({ label, value, status, summary, detail, isOld }: { label: string; value: string; status: HealthStatus; summary: string; detail?: string; isOld: boolean }) {
  const isGrey = isUnread({ status, value, summary }) || (status === "off" && value.toLowerCase() === "not measured");
  const looks = isOld || isGrey ? STATUS.off : STATUS[status];
  const word = isGrey ? "Not measured" : status === "off" && /not set up/i.test(`${value} ${summary}`) ? "Not set up" : looks.label;
  return (
    <div className={`card border-l-4 p-4 ${looks.edge}`}>
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <span className="section-title flex-1">{label}</span>
        {!isOld && <span className={`pill ${looks.pill}`}>{word}</span>}
      </div>
      <div className="mt-2 break-words text-display-sm font-extrabold tabular-nums text-ink" title={value}>
        {value}
      </div>
      <div className="text-xs text-ink-subtle">{summary}</div>
      {detail && <div className="mt-2 border-t border-line-subtle pt-2 text-meta text-ink-subtle">{detail}</div>}
    </div>
  );
}
