import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, type HubNotification, type Notification, type NotificationsResponse } from "../../api/client";
import { useHub } from "../../components/hub-context";
import { markHubRead, useHubNotices } from "../../components/use-hub-notices";
import { MarkReadButton, NotificationIcon, describeNotification, kindStyle, markRead } from "../../components/Notifications";
import { fmtAgo, fmtDateTime } from "../../lib/format";
import { useFilters } from "../../lib/use-filters";

const TABS = [
  { key: "all", label: "All" },
  { key: "tickets", label: "Tickets" },
  { key: "comments", label: "Comments" },
  { key: "closed", label: "Done / Closed" },
  { key: "hub", label: "From the hub" },
];

type FeedRow = Notification | HubNotification;

const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

function dayLabel(iso: string) {
  const day = dayKey.format(new Date(iso));
  if (day === dayKey.format(new Date())) return "Today";
  if (day === dayKey.format(new Date(Date.now() - 86400_000))) return "Yesterday";
  return "Earlier";
}

export default function NotificationsPage() {
  const { me, version, refresh } = useHub();
  // Ticket activity for the IT desk; hub notices are for everyone. Both come as one list, so the tabs only help the desk.
  const hasTickets = !!me.perms?.includes("it");
  const hub = useHubNotices();
  const filters = useFilters();
  const tab = filters.get("filter") ?? "all";
  const isUnreadOnly = filters.get("unread") === "1";
  const page = Number(filters.get("page") ?? 1);
  const [notificationsPage, setNotificationsPage] = useState<NotificationsResponse<FeedRow> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    const query = new URLSearchParams({ page: String(page) });
    if (tab !== "all") query.set("filter", tab);
    if (isUnreadOnly) query.set("unread", "1");
    api<NotificationsResponse<FeedRow>>(`/notices/feed?${query}`)
      .then((response) => {
        setNotificationsPage(response);
        setError(null);
      })
      .catch((error: Error) => setError(error.message));
  }, [page, tab, isUnreadOnly]);
  // hub.unread moves when a hub notice arrives or is read, which no ticket event announces.
  useEffect(load, [load, version, hub.unread]);

  function markAll() {
    if (hasTickets) markAndRefresh();
    markHubRead().then(load).catch((error: Error) => setError(error.message));
  }

  function markAndRefresh(id?: number) {
    markRead(id)
      .then(() => refresh())
      .catch((error: Error) => setError(error.message));
  }

  function markOne(notification: FeedRow) {
    if (notification.kind === "hub") markHubRead(notification.id).then(load).catch((error: Error) => setError(error.message));
    else markAndRefresh(notification.id);
  }
  const pages = notificationsPage ? Math.max(1, Math.ceil(notificationsPage.total / notificationsPage.page_size)) : 1;
  const groups: { label: string; items: FeedRow[] }[] = [];
  for (const notification of notificationsPage?.notifications ?? []) {
    const label = dayLabel(notification.created_at);
    if (groups.at(-1)?.label !== label) groups.push({ label, items: [] });
    groups.at(-1)!.items.push(notification);
  }

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="mx-auto max-w-3xl">
        <div className="eyebrow">Houzs Hub · Activity</div>
        <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
          <h1 className="text-display font-extrabold tracking-tight text-ink">
            Notifications {notificationsPage && <span className="text-title font-semibold text-ink-subtle">({notificationsPage.total_capped ? "1000+" : notificationsPage.total})</span>}
          </h1>
          <button className="btn-default" onClick={markAll}>
            Mark all as read
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {hasTickets &&
            TABS.map((item) => (
              <button
                key={item.key}
                onClick={() => filters.set({ filter: item.key === "all" ? null : item.key })}
                aria-pressed={tab === item.key}
                className={`tap h-9 rounded-md px-3 text-body font-semibold ${tab === item.key ? "bg-primary text-primary-on" : "text-ink-subtle hover:bg-hover"}`}
              >
                {item.label}
              </button>
            ))}
          <button
            onClick={() => filters.set({ unread: isUnreadOnly ? null : "1" })}
            aria-pressed={isUnreadOnly}
            className={`tap ml-auto h-9 rounded-full border px-3 text-body font-semibold ${
              isUnreadOnly ? "border-primary bg-primary-soft text-primary" : "border-line text-ink-subtle hover:bg-hover"
            }`}
          >
            Unread only
          </button>
        </div>

        {error && (
          <div role="alert" className="mt-4 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">
            {error}
          </div>
        )}

        {groups.map((group) => (
          <section key={group.label} className="mt-6">
            <div className="section-title mb-2">{group.label}</div>
            <div className="card divide-y divide-line-subtle">
              {group.items.map((notification) => {
                const isUnread = !notification.is_read;
                const { label, color } = kindStyle(notification);
                return (
                  <div
                    key={`${notification.kind}-${notification.id}`}
                    className={`flex items-center border-l-4 pr-2 hover:bg-surface-2 ${isUnread ? "border-l-primary" : "border-l-transparent"}`}
                  >
                    <Link
                      to={notification.kind === "hub" ? notification.link : `/tickets/${notification.ticket_code}`}
                      onClick={() => isUnread && markOne(notification)}
                      className="flex min-w-0 flex-1 gap-3 p-4"
                    >
                      {isUnread && <span className="sr-only">Unread:</span>}
                      <NotificationIcon notification={notification} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className={`rounded px-1.5 py-0.5 text-micro font-bold uppercase ${color}`}>{label}</span>
                          {notification.ticket_code && <span className="font-docno font-semibold text-accent">{notification.ticket_code}</span>}
                          <span className="text-ink-subtle" title={fmtDateTime(notification.created_at)}>
                            {fmtAgo(notification.created_at)}
                          </span>
                        </div>
                        <div className={`mt-1 text-sm text-ink ${notification.kind === "hub" ? "" : "truncate"} ${isUnread ? "font-bold" : "font-medium"}`}>
                          {notification.ticket_title}
                        </div>
                        <div className={`mt-0.5 text-body text-ink-subtle ${notification.kind === "hub" ? "" : "line-clamp-2"}`}>{describeNotification(notification)}</div>
                      </div>
                      <ExternalLink className="h-4 w-4 shrink-0 self-center text-ink-subtle" aria-hidden />
                    </Link>
                    {isUnread && <MarkReadButton onClick={() => markOne(notification)} />}
                  </div>
                );
              })}
            </div>
          </section>
        ))}

        {notificationsPage && notificationsPage.notifications.length === 0 && (
          <div className="py-16 text-center text-sm text-ink-subtle">{isUnreadOnly ? "No unread notifications" : "No notifications yet"}</div>
        )}
        {!notificationsPage && !error && <div className="py-16 text-center text-sm text-ink-subtle">Loading...</div>}

        {pages > 1 && (
          <div className="flex items-center justify-end gap-1 py-4 text-sm text-ink-subtle">
            <button className="btn-subtle px-2" disabled={page <= 1} onClick={() => filters.set({ page: String(page - 1) })} aria-label="Previous page">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-2">
              {page} / {pages}
            </span>
            <button className="btn-subtle px-2" disabled={page >= pages} onClick={() => filters.set({ page: String(page + 1) })} aria-label="Next page">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
