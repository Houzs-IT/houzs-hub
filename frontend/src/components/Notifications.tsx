import { Bell, Check, CheckCircle2, Inbox, MessageSquare } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, json, type Notification, type NotificationsResponse, type Status } from "../api/client";
import { fmtAgo } from "../lib/format";
import { STATUS_LABEL } from "../lib/labels";
import { MENU_MOTION } from "../lib/motion-presets";
import { useOutside } from "./FilterButton";
import { useHub } from "./hub-context";

// Neutral and petrol only: the lozenge colours belong to ticket status (DESIGN.md).
const KIND_STYLE = {
  created: { Icon: Inbox, label: "New ticket", color: "bg-primary-soft text-primary-ink" },
  comment: { Icon: MessageSquare, label: "Comment", color: "bg-surface-dim text-ink-subtle" },
  status: { Icon: CheckCircle2, label: "Closed", color: "bg-surface-dim text-ink-subtle" },
};

// The "status" kind covers Done (resolved) as well as Closed, so the label follows the actual status.
export function kindStyle(notification: Notification) {
  const style = KIND_STYLE[notification.kind];
  return notification.kind === "status" ? { ...style, label: STATUS_LABEL[notification.to_value as Status] ?? style.label } : style;
}

export function describeNotification(notification: Notification) {
  if (notification.kind === "created") return `Submitted by ${notification.author_name}`;
  if (notification.kind === "status") {
    return `${notification.author_name} marked it ${STATUS_LABEL[notification.to_value as Status] ?? notification.to_value}`;
  }
  const note = notification.visibility === "internal" ? " (internal note)" : "";
  return `${notification.author_name}${note}: ${notification.body ?? ""}`;
}

export function NotificationIcon({ notification }: { notification: Notification }) {
  const { Icon, color } = kindStyle(notification);
  return (
    <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${color}`}>
      <Icon className="h-4 w-4" />
    </span>
  );
}

export function markRead(id?: number) {
  return api("/notifications/read", json("POST", id ? { id } : {}));
}

export function MarkReadButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="btn-subtle tap shrink-0 self-center px-2" title="Mark as read" aria-label="Mark as read">
      <Check className="h-4 w-4" />
    </button>
  );
}

export function NotificationBell() {
  const { stats, version, refresh } = useHub();
  const [isOpen, setIsOpen] = useState(false);
  const [latest, setLatest] = useState<NotificationsResponse | null>(null);
  const close = useCallback(() => setIsOpen(false), []);
  const ref = useOutside<HTMLDivElement>(isOpen, close);
  const unread = stats.unread_notifications;

  function markAndRefresh(id?: number) {
    markRead(id)
      .then(() => refresh())
      .catch(() => {});
  }

  function openNotification(notification: Notification) {
    close();
    if (!notification.is_read) markAndRefresh(notification.id);
  }

  useEffect(() => {
    if (isOpen) api<NotificationsResponse>("/notifications?page_size=5").then(setLatest).catch(() => {});
  }, [isOpen, version]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setIsOpen((open) => !open)}
        className="relative grid h-10 w-10 place-items-center rounded-md text-ink-subtle transition-colors hover:bg-hover hover:text-ink"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={isOpen}
      >
        <Bell className="h-[18px] w-[18px]" />
        {unread > 0 && (
          <span className="absolute left-1/2 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-loz-red-ink px-1 text-micro font-bold leading-none text-surface">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>

      <AnimatePresence>
      {isOpen && (
        <m.div {...MENU_MOTION} className="absolute right-0 top-full origin-top-right z-50 mt-1 w-[min(340px,calc(100vw-32px))] rounded-[10px] border border-transparent bg-overlay text-ink shadow-overlay">
          <div className="flex min-h-10 items-center justify-between border-b border-line px-4 py-1">
            <span className="text-body font-bold">Notifications</span>
            {unread > 0 && (
              <button type="button" onClick={() => markAndRefresh()} className="btn-subtle px-2 text-xs font-semibold text-primary">
                Mark all as read
              </button>
            )}
          </div>
          <div className="max-h-[60vh] overflow-y-auto overscroll-contain">
            {latest?.notifications.map((notification) => (
              <div key={notification.id} className="flex items-center pr-2 hover:bg-hover">
                <Link
                  to={`/tickets/${notification.ticket_code}`}
                  onClick={() => openNotification(notification)}
                  className="flex min-w-0 flex-1 gap-3 py-2.5 pl-4 pr-2"
                >
                  <NotificationIcon notification={notification} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-docno font-semibold text-accent">{notification.ticket_code}</span>
                      <span className="text-ink-subtle">{fmtAgo(notification.created_at)}</span>
                      {!notification.is_read && <span className="h-2 w-2 rounded-full bg-primary" aria-label="Unread" />}
                    </div>
                    <div className="truncate text-body text-ink">{notification.ticket_title}</div>
                    <div className="truncate text-xs text-ink-subtle">{describeNotification(notification)}</div>
                  </div>
                </Link>
                {!notification.is_read && <MarkReadButton onClick={() => markAndRefresh(notification.id)} />}
              </div>
            ))}
            {latest && latest.notifications.length === 0 && <div className="px-4 py-8 text-center text-sm text-ink-subtle">Nothing yet</div>}
            {!latest && <div className="px-4 py-8 text-center text-sm text-ink-subtle">Loading...</div>}
          </div>
          <Link to="/notifications" onClick={close} className="block border-t border-line px-4 py-2.5 text-center text-body font-semibold text-primary hover:bg-hover">
            View all activity history
          </Link>
        </m.div>
      )}
      </AnimatePresence>
    </div>
  );
}
