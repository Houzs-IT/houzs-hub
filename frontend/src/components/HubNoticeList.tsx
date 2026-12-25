import { Info } from "lucide-react";
import { Link } from "react-router-dom";
import { fmtAgo } from "../lib/format";
import { markHubRead, type HubNotice } from "./use-hub-notices";

export default function HubNoticeList({ notices, onOpen }: { notices: HubNotice[]; onOpen?: () => void }) {
  return (
    <>
      {notices.map((notice) => (
        <Link
          key={notice.id}
          to={notice.link}
          onClick={() => {
            onOpen?.();
            if (!notice.isRead) markHubRead(notice.id).catch(() => {});
          }}
          className="flex gap-3 border-b border-line-subtle px-4 py-2.5 last:border-0 hover:bg-hover"
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary-soft text-primary-ink">
            <Info className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-body text-ink ${notice.isRead ? "" : "font-bold"}`}>{notice.text}</span>
            <span className="flex items-center gap-2 text-xs text-ink-subtle">
              {fmtAgo(notice.at)}
              {!notice.isRead && <span className="h-2 w-2 rounded-full bg-primary" aria-label="Unread" />}
            </span>
          </span>
        </Link>
      ))}
    </>
  );
}
