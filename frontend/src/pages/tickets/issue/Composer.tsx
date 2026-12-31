import { ChevronDown, Paperclip } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useCallback, useRef, useState } from "react";
import { api, type Status } from "../../../api/client";
import { mergePickedFiles, takePastedFiles } from "../../../lib/attachments";
import { useHeldWork } from "../../../lib/use-new-version";
import { addWorkProbe } from "../../../lib/version-update";
import { STATUSES, STATUS_DOT_STYLE, STATUS_LABEL, STATUS_STYLE } from "../../../lib/labels";
import { useOutside } from "../../../components/FilterButton";
import PendingFile from "../../../components/PendingFile";
import { ChoiceMenu, type MenuChoice } from "./ChoiceMenu";

type Visibility = "public" | "internal";

const VISIBILITY_LABEL: Record<Visibility, string> = { public: "Reply to reporter", internal: "Internal note" };

// Stepping to the next ticket unmounts the reply box, so unsent text is kept per ticket until it is sent.
const unsentReplies = new Map<string, string>();
// A reload would empty it, also while another page is open.
addWorkProbe(() => unsentReplies.size > 0);

interface SendStatusProps {
  status: Status;
  thenStatus: Status | null;
  onPick: (status: Status | null) => void;
}

function SendStatus({ status, thenStatus, onPick }: SendStatusProps): JSX.Element {
  const [isOpen, setIsOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const ref = useOutside<HTMLDivElement>(isOpen, close);
  const shownStatus = thenStatus ?? status;
  const prefix = thenStatus ? "Move to" : "Keep";
  const choices: MenuChoice<Status | null>[] = [null, ...STATUSES.filter((candidate) => candidate !== status)].map((candidate) => ({
    value: candidate,
    label: candidate ? STATUS_LABEL[candidate] : `Keep ${STATUS_LABEL[status]}`,
    mark: <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_STYLE[candidate ?? status]}`} />,
  }));

  return (
    <div ref={ref} className="relative ml-auto min-w-0">
      <button
        ref={toggleRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-label={`Also change status: ${prefix} ${STATUS_LABEL[shownStatus]}`}
        title="Also change status"
        onClick={() => setIsOpen(!isOpen)}
        className={`btn tap max-w-full border px-3 ${thenStatus ? `border-transparent ${STATUS_STYLE[thenStatus]} hover:brightness-95` : "border-line bg-surface text-ink-subtle hover:border-line-strong"}`}
      >
        <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT_STYLE[shownStatus]}`} />
        <span className="truncate">
          <span className="max-sm:hidden">{prefix} </span>
          {STATUS_LABEL[shownStatus]}
        </span>
        <ChevronDown aria-hidden className="h-4 w-4 shrink-0" />
      </button>
      <AnimatePresence>
        {isOpen && (
          <ChoiceMenu
            label="Also change status"
            heading="Also change status"
            choices={choices}
            value={thenStatus}
            className="bottom-full right-0 mb-1.5"
            onClose={close}
            onPick={(picked) => {
              setIsOpen(false);
              toggleRef.current?.focus();
              onPick(picked);
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

export function Composer({ code, status, onDone }: { code: string; status: Status; onDone: () => void }): JSX.Element {
  const [visibility, setVisibility] = useState<Visibility>("public");
  const [body, setBody] = useState(unsentReplies.get(code) ?? "");
  const [thenStatus, setThenStatus] = useState<Status | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isInternal = visibility === "internal";
  useHeldWork(files.length > 0 || thenStatus !== null);

  function write(text: string): void {
    setBody(text);
    if (text) unsentReplies.set(code, text);
    else unsentReplies.delete(code);
  }

  function addFiles(picked: File[]): void {
    if (!picked.length) return;
    const { files: merged, error: limitError } = mergePickedFiles(files, picked);
    setFiles(merged);
    setError(limitError);
  }

  async function send(): Promise<void> {
    const formData = new FormData();
    formData.set("body", body);
    formData.set("visibility", visibility);
    if (thenStatus) formData.set("status", thenStatus);
    files.forEach((file) => formData.append("files", file));
    setIsSending(true);
    try {
      await api(`/tickets/${code}/comments`, { method: "POST", body: formData });
      write("");
      setFiles([]);
      setThenStatus(null);
      setError(null);
      onDone();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : String(sendError));
    } finally {
      setIsSending(false);
    }
  }

  return (
    <div>
      <div role="group" aria-label="Who sees this" className="mb-1.5 flex gap-1">
        {(["public", "internal"] as const).map((candidate) => (
          <button
            key={candidate}
            type="button"
            aria-pressed={visibility === candidate}
            onClick={() => setVisibility(candidate)}
            className={`tap min-h-8 rounded-md px-2.5 text-body font-semibold ${visibility === candidate ? "bg-primary-soft text-primary" : "text-ink-subtle hover:bg-surface-2"}`}
          >
            {VISIBILITY_LABEL[candidate]}
          </button>
        ))}
      </div>
      {/* Unsent text and picked files are declared above, so the boxes themselves do not count. */}
      <textarea
        data-kept=""
        rows={1}
        aria-label={VISIBILITY_LABEL[visibility]}
        placeholder={isInternal ? "Only developers can see internal notes" : "The reporter will see this"}
        value={body}
        onChange={(event) => write(event.target.value)}
        onPaste={(event) => addFiles(takePastedFiles(event))}
        className={`block max-h-60 min-h-11 w-full resize-none rounded-md border px-3 py-2.5 text-body-lg text-ink outline-none [field-sizing:content] placeholder:text-ink-subtlest focus:border-primary focus:ring-2 focus:ring-primary/20 ${
          isInternal ? "border-note-line bg-note" : "border-line-strong bg-surface"
        }`}
      />
      {files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {files.map((file, index) => (
            <PendingFile key={index} file={file} onRemove={() => setFiles(files.filter((_, otherIndex) => otherIndex !== index))} />
          ))}
        </div>
      )}
      {error && (
        <div role="alert" className="mt-1.5 text-meta text-loz-red-ink">
          {error}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          data-kept=""
          multiple
          className="hidden"
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }}
        />
        <button type="button" className="btn-subtle tap shrink-0 px-2.5" title="Attach files" aria-label="Attach files" onClick={() => fileRef.current?.click()}>
          <Paperclip className="h-4 w-4" />
        </button>
        <SendStatus status={status} thenStatus={thenStatus} onPick={setThenStatus} />
        <button type="button" className="btn-primary shrink-0 px-4" disabled={isSending || (!body.trim() && !files.length)} onClick={send}>
          {isSending ? "Sending..." : isInternal ? "Add note" : "Send"}
        </button>
      </div>
    </div>
  );
}
