import { FileText, Play } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { attachmentUrl, type Attachment } from "../../../api/client";
import { fmtSize } from "../../../lib/format";
import ImageLightbox from "../../../components/ImageLightbox";
import VideoLightbox, { isVideoFile } from "../../../components/VideoLightbox";

export function Attachments({ items }: { items: Attachment[] }) {
  const [viewing, setViewing] = useState<Attachment | null>(null);
  if (!items.length) return null;

  function openInPage(event: MouseEvent<HTMLAnchorElement>, attachment: Attachment): void {
    // Ctrl/Cmd/Shift-click (and middle-click, which never fires onClick) still open the file in a new tab.
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    setViewing(attachment);
  }

  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {viewing &&
        (isVideoFile(viewing.mime, viewing.filename) ? (
          <VideoLightbox src={attachmentUrl(viewing.id)} title={viewing.filename} onClose={() => setViewing(null)} />
        ) : (
          <ImageLightbox src={attachmentUrl(viewing.id)} alt={viewing.filename} onClose={() => setViewing(null)} />
        ))}
      {items.map((attachment) =>
        attachment.mime.startsWith("image/") ? (
          <a
            key={attachment.id}
            href={attachmentUrl(attachment.id)}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => openInPage(event, attachment)}
            className="group block w-40 overflow-hidden rounded border border-line"
          >
            <img src={attachmentUrl(attachment.id)} alt={attachment.filename} className="h-24 w-full object-cover group-hover:opacity-90" />
            <div className="truncate border-t border-line px-2 py-1 text-xs text-ink-subtle">{attachment.filename}</div>
          </a>
        ) : isVideoFile(attachment.mime, attachment.filename) ? (
          <a
            key={attachment.id}
            href={attachmentUrl(attachment.id)}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => openInPage(event, attachment)}
            aria-label={`Play ${attachment.filename}`}
            className="group flex w-40 flex-col justify-between rounded border border-line p-2 text-xs hover:bg-hover"
          >
            <span className="grid h-6 w-6 place-items-center rounded-full bg-ink/80 text-surface group-hover:bg-ink">
              <Play className="h-3 w-3 translate-x-px fill-current" />
            </span>
            <span className="mt-2 truncate text-ink">{attachment.filename}</span>
            <span className="text-ink-subtlest">{fmtSize(attachment.size)}</span>
          </a>
        ) : (
          <a
            key={attachment.id}
            href={attachmentUrl(attachment.id)}
            target="_blank"
            rel="noreferrer"
            className="flex w-40 flex-col justify-between rounded border border-line p-2 text-xs hover:bg-hover"
          >
            <FileText className="h-6 w-6 text-ink-subtle" />
            <span className="mt-2 truncate text-ink">{attachment.filename}</span>
            <span className="text-ink-subtlest">{fmtSize(attachment.size)}</span>
          </a>
        ),
      )}
    </div>
  );
}
