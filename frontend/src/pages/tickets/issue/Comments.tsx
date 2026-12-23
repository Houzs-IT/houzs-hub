import { useRef, useState } from "react";
import { api, json, type TicketEvent } from "../../../api/client";
import { useHub } from "../../../components/hub-context";

export function CommentActions({ code, e: ticketEvent, onEdit, onDone }: { code: string; e: TicketEvent; onEdit: () => void; onDone: () => void }) {
  const { me } = useHub();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmDelete = useRef<HTMLDialogElement>(null);
  const isMine = ticketEvent.userId === me.id;
  if (!isMine && !me.perms?.includes("delete_tickets")) return null;
  const what = ticketEvent.visibility === "internal" ? "internal note" : "reply";

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await api(`/tickets/${code}/comments/${ticketEvent.id}`, { method: "DELETE" });
      confirmDelete.current?.close();
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <span className="ml-auto flex items-center text-xs">
      {isMine && (
        <button className="tap px-2 font-medium text-ink-subtle hover:text-ink hover:underline" onClick={onEdit}>
          Edit
        </button>
      )}
      <button
        className="tap px-2 font-medium text-ink-subtle hover:text-loz-red-ink hover:underline"
        onClick={() => {
          setError(null);
          confirmDelete.current?.showModal();
        }}
      >
        Delete
      </button>
      <dialog ref={confirmDelete} className="card w-[400px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40">
        <div className="border-b border-line px-5 py-3 text-title font-bold">Delete {what}</div>
        <p className="px-5 py-4 text-sm leading-6 text-ink-subtle">
          Delete this {what} by <span className="font-semibold text-ink">{ticketEvent.authorName}</span>
          {ticketEvent.attachments.length ? " and its files" : ""}? This action cannot be undone.
        </p>
        {error && (
          <p className="px-5 pb-3 text-sm text-loz-red-ink" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 px-5 pb-4">
          <button className="btn-default" autoFocus onClick={() => confirmDelete.current?.close()}>
            Cancel
          </button>
          <button className="btn border border-loz-red-ink bg-loz-red-ink text-surface hover:opacity-90" disabled={busy} onClick={remove}>
            {busy ? "Deleting..." : "Delete"}
          </button>
        </div>
      </dialog>
    </span>
  );
}

export function CommentEditor({ code, e: ticketEvent, onClose, onDone }: { code: string; e: TicketEvent; onClose: () => void; onDone: () => void }) {
  const [body, setBody] = useState(ticketEvent.body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    try {
      await api(`/tickets/${code}/comments/${ticketEvent.id}`, json("PATCH", { body }));
      onClose();
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="mt-1">
      <textarea
        autoFocus
        value={body}
        onChange={(event) => setBody(event.target.value)}
        aria-label="Edit comment"
        className="block h-28 w-full resize-y rounded border-2 border-primary bg-surface px-3 py-2 text-sm outline-none"
      />
      {error && <div className="mt-1 text-xs text-loz-red-ink">{error}</div>}
      <div className="mt-2 flex gap-2">
        <button className="btn-primary" disabled={busy || body.trim() === (ticketEvent.body ?? "")} onClick={save}>
          Save
        </button>
        <button className="btn-subtle" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
