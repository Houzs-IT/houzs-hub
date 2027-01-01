import { useRef, useState } from "react";
import { api, json } from "../../api/client";
import { fmtAgo, fmtDateTime } from "../../lib/format";
import { DetailTable } from "./DetailTable";
import { countHidden, sayRequest, STATUS_LOOKS, type CloseRequest, type Section, type TransferItem, type TransferRow } from "./health-details";

type TransferTableProps = {
  system: { code: string; name: string };
  transfers: Section<TransferRow>;
  items: Section<TransferItem> | undefined;
  requests: CloseRequest[];
  canEdit: boolean;
  isOld: boolean;
  onAsked: () => void;
};

const HEADINGS = ["Transfer", "Status", "Not sent", "Waiting", "Last arrived", "Handled by"];

export function TransferTable({ system, transfers, items: itemSection, requests, canEdit, isOld, onAsked }: TransferTableProps) {
  const items = itemSection?.rows ?? [];
  const unreadWhy = itemSection?.status === "not_measured" ? itemSection.summary : null;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [asking, setAsking] = useState<TransferRow | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // The list the person is reading, not one that arrives while the question is open.
  const readAt = useRef("");

  const handleAsk = (transfer: TransferRow) => {
    readAt.current = transfers.read_at ?? "";
    setError(null);
    setAsking(transfer);
    dialog.current?.showModal();
  };
  const handleConfirm = async () => {
    if (!asking) return;
    setIsBusy(true);
    setError(null);
    try {
      await api("/health/details/close-transfer", json("POST", { system: system.code, transfer: asking.key, through: readAt.current }));
      dialog.current?.close();
      onAsked();
    } catch (closeError) {
      setError((closeError as Error).message);
    } finally {
      setIsBusy(false);
    }
  };
  const hiddenCount = asking ? countHidden(asking, items) : 0;

  return (
    <>
      <DetailTable
        headings={HEADINGS}
        rows={transfers.rows.map((transfer) => {
          const request = requests.find((candidate) => candidate.transfer === transfer.key);
          const isOpen = openKey === transfer.key;
          const ownItems = items.filter((candidate) => candidate.transfer === transfer.key);
          const looks = STATUS_LOOKS[transfer.status];
          const canAsk = canEdit && !isOld && transfer.can_close && Boolean(transfer.open) && request?.state !== "asked";
          return {
            key: transfer.key,
            cells: [
              <span key="name">
                <button type="button" className="text-left font-semibold max-md:min-h-10 underline-offset-2 hover:underline" aria-expanded={isOpen} onClick={() => setOpenKey(isOpen ? null : transfer.key)}>
                  {transfer.label}
                </button>
                {transfer.note && <span className="block text-meta text-ink-subtle">{transfer.note}</span>}
              </span>,
              isOld ? "-" : <span key="status" className={`pill ${looks.pill}`}>{looks.label}</span>,
              transfer.open ?? "-",
              transfer.waiting ? `${transfer.waiting}${transfer.oldest_waiting_min ? `, oldest ${transfer.oldest_waiting_min} min` : ""}` : transfer.waiting ?? "-",
              transfer.last_good_at ? <span key="last" title={fmtDateTime(transfer.last_good_at)}>{fmtAgo(transfer.last_good_at)}</span> : "-",
              transfer.handled_by || "-",
            ],
            below:
              isOpen || canAsk || request ? (
                <div className="space-y-2">
                  {isOpen && <ItemList items={ownItems} transfer={transfer} unreadWhy={unreadWhy} />}
                  {request && <p role="status" className="text-meta text-ink">{sayRequest(request, system.name)}</p>}
                  {canAsk && <button type="button" className="btn-default min-h-10 px-3" onClick={() => handleAsk(transfer)}>Mark as dealt with</button>}
                </div>
              ) : undefined,
          };
        })}
      />
      <dialog ref={dialog} onClose={() => setAsking(null)} className="w-[min(480px,calc(100vw-32px))] rounded-[10px] border border-line bg-surface p-5 text-ink backdrop:bg-black/40" aria-label="Mark as dealt with">
        {asking && (
          <>
            <h2 className="text-title font-bold">{asking.label}: mark as dealt with?</h2>
            <p className="mt-2 text-body">
              This closes all {asking.open}{hiddenCount > 0 ? `, ${hiddenCount} of them not shown` : ""}. They will not be sent again, and {system.name} stops warning about them.
            </p>
            <p className="mt-2 text-body text-ink-subtle">Anything that failed after {fmtDateTime(readAt.current)} stays open. {system.name} confirms within about 5 minutes, and keeps your name with it.</p>
            {error && <p role="alert" className="mt-3 rounded bg-loz-red px-3 py-2 text-body text-loz-red-ink">{error}</p>}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button type="button" className="btn-default min-h-10" onClick={() => dialog.current?.close()}>Cancel</button>
              <button type="button" className="btn-primary min-h-10" disabled={isBusy} onClick={handleConfirm}>{isBusy ? "Asking..." : `Mark all ${asking.open} as dealt with`}</button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}

function ItemList({ items, transfer, unreadWhy }: { items: TransferItem[]; transfer: TransferRow; unreadWhy: string | null }) {
  const hiddenCount = countHidden(transfer, items);
  if (!items.length) {
    const words = transfer.open === null ? "This transfer could not be read." : !transfer.open ? "Nothing is stuck here." : unreadWhy ? `The list is missing. ${unreadWhy}.` : "Only the number is sent for this transfer, not the list.";
    return <p className="text-body text-ink-subtle">{words}</p>;
  }
  return (
    <>
      <ul className="divide-y divide-line">
        {items.map((row, index) => (
          <li key={`${row.what}${index}`} className="py-2 text-body">
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className="min-w-0 break-words font-medium text-ink">{row.what}</span>
              <span className="text-meta text-ink-subtle">{row.status}</span>
              <span className="ml-auto text-xs text-ink-subtle">{fmtDateTime(row.at)}</span>
            </div>
            {row.reason && <div className="break-words text-meta text-ink-subtle">{row.reason}</div>}
          </li>
        ))}
      </ul>
      {hiddenCount > 0 && <p className="text-xs text-ink-subtle">Showing the newest {items.length} of {transfer.open}.</p>}
    </>
  );
}
