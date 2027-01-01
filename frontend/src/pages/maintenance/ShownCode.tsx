import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useHeldWork } from "../../lib/use-new-version";

// A code the hub shows once and keeps only as a fingerprint, so it stays on top until somebody says it is saved.
export function ShownCode({ title, advice, code, onDone }: { title: string; advice: string; code: string; onDone: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [isCopied, setIsCopied] = useState(false);
  useHeldWork(true);
  useEffect(() => dialog.current?.showModal(), []);
  const copyCode = () =>
    navigator.clipboard.writeText(code).then(
      () => setIsCopied(true),
      () => setIsCopied(false),
    );
  return (
    <dialog ref={dialog} onCancel={(event) => event.preventDefault()} onClose={onDone} aria-label={title} className="card w-[520px] max-w-[calc(100vw-32px)] p-5 text-body text-ink backdrop:bg-black/40">
      <h2 className="text-title font-bold">{title}</h2>
      <p className="mt-2">{advice}</p>
      <p className="mt-4 select-all break-all rounded-md bg-surface-2 px-3 py-3 text-center font-docno text-title font-semibold">{code}</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn-default min-h-11" onClick={copyCode}>
          {isCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {isCopied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="btn-primary min-h-11" onClick={() => dialog.current?.close()}>
          I have saved it
        </button>
      </div>
    </dialog>
  );
}
