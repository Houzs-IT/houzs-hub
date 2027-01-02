import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useHeldWork } from "../../lib/use-new-version";
import { ProveField, proofOf } from "./ProveField";

type Props = { title: string; submitLabel: string; cancelLabel?: string; isDanger?: boolean; asksForCode: boolean; onSend: (proof: object) => Promise<void>; onClose: () => void; children: ReactNode };

// Every press on the switch goes through this: what it does, who you are, and one button.
export function SwitchDialog({ title, submitLabel, cancelLabel = "Cancel", isDanger, asksForCode, onSend, onClose, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [proof, setProof] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useHeldWork(true);
  useEffect(() => dialog.current?.showModal(), []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSend(proofOf(asksForCode, proof));
      dialog.current?.close();
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialog} onClose={onClose} aria-label={title} className="card w-[560px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40">
      <form onSubmit={handleSubmit} className="[&_.input]:min-h-11">
        <h2 className="border-b border-line px-5 py-3 text-title font-bold">{title}</h2>
        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-5 py-4 text-body">
          {children}
          <ProveField asksForCode={asksForCode} value={proof} onChange={setProof} />
        </div>
        {error && (
          <div role="alert" className="mx-5 mb-3 rounded bg-loz-red px-3 py-2 text-body text-loz-red-ink">
            {error}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">
          <button type="button" className="btn-default min-h-11" onClick={() => dialog.current?.close()}>
            {cancelLabel}
          </button>
          <button className={isDanger ? "btn min-h-11 border border-loz-red-ink bg-loz-red-ink text-surface hover:opacity-90" : "btn-primary min-h-11"} disabled={busy}>
            {busy ? "One moment..." : submitLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}
