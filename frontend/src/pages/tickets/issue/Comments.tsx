import { Paperclip } from "lucide-react";
import { useRef, useState } from "react";
import { api, json, type Status, type TicketEvent } from "../../../api/client";
import { mergePickedFiles, takePastedFiles } from "../../../lib/attachments";
import { STATUSES, STATUS_LABEL } from "../../../lib/labels";
import { Avatar } from "../../../components/Bits";
import PendingFile from "../../../components/PendingFile";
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
        <div className="border-b border-line px-5 py-3 text-[15px] font-bold">Delete {what}</div>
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

export function Composer({ code, status, onDone }: { code: string; status: Status; onDone: () => void }) {
  const { me } = useHub();
  const [mode, setMode] = useState<"public" | "internal" | null>(null);
  const [body, setBody] = useState("");
  const [thenStatus, setThenStatus] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  function cancel() {
    if ((body.trim() || files.length) && !confirm("Discard what you wrote?")) return;
    reset();
  }

  function addFiles(picked: File[]) {
    if (!picked.length) return;
    const { files: merged, error: limitError } = mergePickedFiles(files, picked);
    setFiles(merged);
    setError(limitError);
  }

  function reset() {
    setMode(null);
    setBody("");
    setFiles([]);
    setThenStatus("");
    setError(null);
  }

  async function save() {
    const formData = new FormData();
    formData.set("body", body);
    formData.set("visibility", mode!);
    if (thenStatus) formData.set("status", thenStatus);
    files.forEach((file) => formData.append("files", file));
    setBusy(true);
    try {
      await api(`/tickets/${code}/comments`, { method: "POST", body: formData });
      reset();
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!mode) {
    return (
      <div className="flex gap-3">
        <Avatar name={me.name} size={32} />
        <div className="flex-1 rounded border border-line px-3 py-2 text-sm text-ink-subtlest">
          <button className="tap font-medium text-primary hover:underline" onClick={() => setMode("public")}>
            Reply to reporter
          </button>
          <span className="mx-2">or</span>
          <button className="tap font-medium text-primary hover:underline" onClick={() => setMode("internal")}>
            Add internal note
          </button>
        </div>
      </div>
    );
  }

  const internal = mode === "internal";
  return (
    <div className="flex gap-3">
      <Avatar name={me.name} size={32} />
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex gap-1">
          {(["public", "internal"] as const).map((visibilityMode) => (
            <button
              key={visibilityMode}
              onClick={() => setMode(visibilityMode)}
              className={`tap rounded px-2 py-1 text-xs font-semibold ${mode === visibilityMode ? "bg-primary-soft text-primary" : "text-ink-subtle hover:bg-hover"}`}
            >
              {visibilityMode === "public" ? "Reply to reporter" : "Add internal note"}
            </button>
          ))}
        </div>
        <div className={`rounded border-2 ${internal ? "border-note-line bg-note" : "border-primary bg-surface"}`}>
          <textarea
            autoFocus
            aria-label={internal ? "Internal note" : "Reply to reporter"}
            className="block h-28 w-full resize-y bg-transparent px-3 py-2 text-sm outline-none"
            placeholder={internal ? "Only developers can see internal notes" : "The reporter will see this in their system"}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onPaste={(event) => addFiles(takePastedFiles(event))}
          />
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2 px-3 pb-2">
              {files.map((file, i) => (
                <PendingFile key={i} file={file} onRemove={() => setFiles(files.filter((_, j) => j !== i))} />
              ))}
            </div>
          )}
        </div>
        {error && <div className="mt-1 text-xs text-loz-red-ink">{error}</div>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button className="btn-primary" disabled={busy || (!body.trim() && !files.length)} onClick={save}>
            {internal ? "Add note" : "Send to reporter"}
          </button>
          <button className="btn-subtle" onClick={cancel}>
            Cancel
          </button>
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <button className="btn-subtle px-2" title="Attach files" aria-label="Attach files" onClick={() => fileRef.current?.click()}>
            <Paperclip className="h-4 w-4" />
          </button>
          <label className="ml-auto flex items-center gap-1.5 text-xs text-ink-subtle">
            Then move to
            <select className="input h-8 py-0" value={thenStatus} onChange={(event) => setThenStatus(event.target.value)}>
              <option value="">(keep {STATUS_LABEL[status]})</option>
              {STATUSES.filter((candidateStatus) => candidateStatus !== status).map((candidateStatus) => (
                <option key={candidateStatus} value={candidateStatus}>
                  {STATUS_LABEL[candidateStatus]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
    </div>
  );
}
