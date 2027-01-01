import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, type HealthReportRow } from "../../api/client";
import { fmtAgo, fmtDateTime } from "../../lib/format";
import { usePoll } from "../../lib/use-poll";
import { buildXlsx, type Sheet } from "../billing/xlsx";
import { DetailTable } from "./DetailTable";
import { FoldedSection } from "./FoldedSection";
import { STALE_MS } from "./HealthSignals";
import { SlowCallsTable } from "./SlowCallsTable";
import { SystemSlowPages } from "./SystemSlowPages";
import { TransferTable } from "./TransferTable";
import { buildCallSheets, buildErrorSheets, buildTransferSheets, isWrong, listTroubles, STATUS_LOOKS, type DetailsAnswer, type DetailStatus, type OutsideFault, type SectionKey } from "./health-details";

const sayTime = (iso: string | null) => (iso ? <span title={fmtDateTime(iso)}>{fmtAgo(iso)}</span> : "-");

const sayPercent = (percent: number | null) => (percent === null ? "-" : `${percent}%`);

function saveWorkbook(sheets: Sheet[], name: string) {
  const url = URL.createObjectURL(buildXlsx(sheets));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name} ${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

type HealthDetailsProps = {
  system: { code: string; name: string };
  reportRow: HealthReportRow | null;
  canEdit: boolean;
  isClosed: boolean;
  outsideFault: OutsideFault;
  onShowSlowPages: () => void;
};

export function HealthDetails({ system, reportRow, canEdit, isClosed, outsideFault, onShowSlowPages }: HealthDetailsProps) {
  const [answer, setAnswer] = useState<DetailsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openChoices, setOpenChoices] = useState<Partial<Record<SectionKey | "slow", boolean>>>({});

  const load = useCallback(() => {
    api<DetailsAnswer>(`/health/details?${new URLSearchParams({ system: system.code })}`)
      .then((loadedAnswer) => {
        setAnswer(loadedAnswer);
        setError(null);
      })
      .catch((loadError: Error) => setError(loadError.message));
  }, [system.code]);
  useEffect(load, [load]);
  usePoll(load, 60_000);

  const sections = answer?.sections ?? {};
  const receivedAt = answer?.receivedAt ?? null;
  const isStale = receivedAt !== null && Date.now() - Date.parse(receivedAt) > STALE_MS;
  const isReportStale = reportRow !== null && Date.now() - Date.parse(reportRow.receivedAt) > STALE_MS;
  const isOld = isClosed || isStale;
  const isReportKnown = !isReportStale && (answer !== null || error !== null);
  const troubles = isClosed ? [] : listTroubles(isReportKnown ? reportRow?.report ?? null : null, isReportKnown && !isStale ? sections : {}, outsideFault);

  const handleSee = (section: SectionKey) => {
    setOpenChoices((choices) => ({ ...choices, [section]: true }));
    document.getElementById(`health-${section}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const pillOf = (status: DetailStatus) => (isOld ? "-" : <span className={`pill ${STATUS_LOOKS[status].pill}`}>{STATUS_LOOKS[status].label}</span>);
  const nameOf = (name: string) => <span className="font-semibold">{name}</span>;
  const excelButton = (sheets: Sheet[], name: string) => (
    <button type="button" className="btn-default min-h-10 px-3" onClick={() => saveWorkbook(sheets, `${system.name} ${name}`)}>
      Save as Excel
    </button>
  );
  const fold = (key: SectionKey, title: string, children: ReactNode, actions?: ReactNode) => {
    const section = sections[key];
    if (!section) return null;
    const isOpen = openChoices[key] ?? (isWrong(section.status) && !isOld);
    return (
      <div id={`health-${key}`} key={key} className="scroll-mt-4">
        <FoldedSection title={title} section={section} isOld={isOld} isOpen={isOpen} onToggle={() => setOpenChoices({ ...openChoices, [key]: !isOpen })} actions={actions}>
          {children}
        </FoldedSection>
      </div>
    );
  };
  const { transfers, errors, slow_server: slowCalls } = sections;

  return (
    <>
      {error && <div role="alert" className="rounded bg-loz-red px-3 py-2 text-body text-loz-red-ink">The details could not be loaded: {error}</div>}
      {isStale && !isClosed && (
        <div role="alert" className="rounded bg-loz-orange px-3 py-2 text-body text-loz-orange-ink">
          {system.name} stopped sending its details {fmtDateTime(receivedAt)}. The lists below are from then.
        </div>
      )}

      {troubles.length > 0 && (
        <section className="card overflow-hidden" aria-label="What is wrong now">
          <h2 className="px-4 pt-4 text-title font-bold text-ink">What is wrong now</h2>
          <ul className="mt-2 divide-y divide-line-subtle">
            {troubles.map((trouble) => (
              <li key={trouble.key} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-4 py-2.5">
                <span className={`pill mt-0.5 ${STATUS_LOOKS[trouble.status].pill}`}>{STATUS_LOOKS[trouble.status].label}</span>
                <span className="min-w-0 flex-1 basis-52 text-body">
                  <span className="block font-semibold text-ink">{trouble.what}</span>
                  <span className="block break-words text-ink-subtle">{trouble.why}</span>
                </span>
                <span className="ml-auto flex items-center gap-3">
                  {trouble.handledBy && <span className="text-meta font-semibold text-ink">For {trouble.handledBy}</span>}
                {trouble.section && (
                  <button type="button" className="btn-default min-h-10 px-3" aria-label={`See ${trouble.what}`} onClick={() => trouble.section && handleSee(trouble.section)}>See it</button>
                )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <SystemSlowPages code={system.code} isOld={isClosed} isOpen={openChoices.slow} onToggle={(isOpen) => setOpenChoices({ ...openChoices, slow: isOpen })} onShowAll={onShowSlowPages} />

      {slowCalls && fold("slow_server", "Slow and busy calls to the server", <SlowCallsTable rows={slowCalls.rows} />, excelButton(buildCallSheets(slowCalls), "calls"))}

      {errors && fold("errors", "Errors staff met", (
        <DetailTable
          headings={["Error", "Kind", "Times", "Staff", "Last seen"]}
          rows={errors.rows.map((row, index) => ({
            key: `${row.place}${index}`,
            cells: [<span key="error"><span className="block break-words font-semibold">{row.message}</span><span className="block break-all text-meta text-ink-subtle">{row.place}</span></span>, row.kind, row.count ?? "-", row.people ?? "-", sayTime(row.last_at)],
          }))}
        />
      ), excelButton(buildErrorSheets(errors), "errors"))}

      {fold("jobs", "Timed jobs", (
        <DetailTable headings={["Job", "Status", "Last run", "Last good run", "Note"]} rows={(sections.jobs?.rows ?? []).map((row) => ({ key: row.name, cells: [nameOf(row.name), pillOf(row.status), sayTime(row.last_at), sayTime(row.last_good_at), row.note || "-"] }))} />
      ))}

      {transfers && fold("transfers", "Transfers to other systems", (
        <TransferTable system={system} transfers={transfers} items={sections.transfer_items} requests={answer?.requests ?? []} canEdit={canEdit} isOld={isOld} onAsked={load} />
      ), excelButton(buildTransferSheets(transfers, sections.transfer_items), "transfers"))}

      {fold("database", "Database", (
        <DetailTable headings={["What", "Status", "Now", "Note", "Read"]} rows={(sections.database?.rows ?? []).map((row, index) => ({ key: `${row.name}${index}`, cells: [nameOf(row.name), pillOf(row.status), row.value || "-", row.note || "-", sayTime(row.read_at)] }))} />
      ))}

      {fold("memory_hours", "Database memory, hour by hour", (
        <DetailTable
          headings={["Hour", "Status", "Least free", "Overflow on disk", "Load", "Connections", "Note"]}
          rows={(sections.memory_hours?.rows ?? []).map((row, index) => ({
            key: `${row.from}${index}`,
            cells: [<span key="from" className="whitespace-nowrap font-semibold">{row.from ? fmtDateTime(row.from) : "-"}</span>, pillOf(row.status), sayPercent(row.free_percent), sayPercent(row.overflow_percent), row.load || "-", row.connections ?? "-", row.note || "-"],
          }))}
        />
      ))}

      {fold("backups", "Backup and daily checks", (
        <DetailTable headings={["Check", "Status", "Last run", "Note"]} rows={(sections.backups?.rows ?? []).map((row) => ({ key: row.name, cells: [nameOf(row.name), pillOf(row.status), sayTime(row.last_at), row.note || "-"] }))} />
      ))}

      {fold("services", "Outside services", (
        <DetailTable headings={["Service", "Status", "Answer", "Last used", "Note"]} rows={(sections.services?.rows ?? []).map((row) => ({ key: row.name, cells: [nameOf(row.name), pillOf(row.status), row.value || "-", sayTime(row.last_at), row.note || "-"] }))} />
      ))}

      {fold("sign_ins", "Failed sign-ins", (
        <DetailTable headings={["Who", "Kind", "Times in 24 hours", "Last try"]} rows={(sections.sign_ins?.rows ?? []).map((row, index) => ({ key: `${row.who}${index}`, cells: [nameOf(row.who), row.kind, row.count ?? "-", sayTime(row.last_at)] }))} />
      ))}
    </>
  );
}
