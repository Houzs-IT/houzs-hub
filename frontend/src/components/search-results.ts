import type { Perm, SystemRow, TicketRow } from "../api/client";
import { PAGE_NAMES } from "./layout/page-label";

export const SEARCH_KINDS = ["Tickets", "Pages", "Systems", "People", "Meetings"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export interface FoundMeeting {
  id: number;
  title: string;
  start: string;
}

export type SearchHit =
  | { kind: "Tickets"; key: string; title: string; ticket: TicketRow }
  | { kind: "Pages" | "Systems" | "People" | "Meetings"; key: string; title: string; detail: string; path: string }
  | { kind: "Actions"; key: string; title: string };

export interface HitGroup {
  heading: SearchHit["kind"];
  hits: SearchHit[];
}

const IT: Perm[] = ["it"];
const FINANCE: Perm[] = ["accounts_view", "accounts_edit", "billing_view", "billing_edit"];
const HEALTH: Perm[] = ["health_view", "health_edit"];

// The same conditions as the sidebar links; the server checks each permission itself.
const PAGES: { path: string; needsAny?: Perm[]; alsoNeeds?: Perm }[] = [
  { path: "/queue", needsAny: IT },
  { path: "/tickets", needsAny: IT },
  { path: "/board", needsAny: IT },
  { path: "/reports", needsAny: IT },
  { path: "/notifications", needsAny: IT, alsoNeeds: "notifications" },
  { path: "/meetings" },
  { path: "/billing", needsAny: FINANCE },
  { path: "/users", needsAny: ["users", "roles"] },
  { path: "/roles", needsAny: ["roles"] },
  { path: "/integrations", needsAny: ["integrations"] },
  { path: "/health", needsAny: HEALTH },
  { path: "/group-report", needsAny: ["roles"] },
  { path: "/ai-connector" },
  { path: "/account" },
];

const MAX_NAMED_HITS = 5;
const MAX_PAGES = 6;
const PAGES_BEFORE_TYPING = 3;

const meetingDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", weekday: "short", day: "numeric", month: "short" });
const meetingDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

interface SearchSources {
  query: string;
  kind: SearchKind | "All";
  perms: Perm[];
  tickets: TicketRow[];
  systems: SystemRow[];
  reporters: string[];
  meetings: FoundMeeting[];
  canCreateTicket: boolean;
}

export function buildHitGroups({ query, kind, perms, tickets, systems, reporters, meetings, canCreateTicket }: SearchSources): HitGroup[] {
  const needle = query.toLowerCase();
  const matches = (text: string): boolean => text.toLowerCase().includes(needle);
  const canOpen = (page: (typeof PAGES)[number]): boolean => (!page.needsAny || page.needsAny.some((perm) => perms.includes(perm))) && (!page.alsoNeeds || perms.includes(page.alsoNeeds));

  const groups: HitGroup[] = [
    { heading: "Tickets", hits: tickets.map((ticket) => ({ kind: "Tickets", key: ticket.code, title: ticket.title, ticket })) },
    {
      heading: "Pages",
      hits: PAGES.filter((page) => canOpen(page) && matches(PAGE_NAMES[page.path] ?? ""))
        .slice(0, query || kind === "Pages" ? MAX_PAGES : PAGES_BEFORE_TYPING)
        .map((page) => ({ kind: "Pages", key: page.path, title: PAGE_NAMES[page.path] ?? page.path, detail: "Page", path: page.path })),
    },
  ];
  // Names only show once something is typed, or when their own filter is picked.
  if (query || kind !== "All") {
    if (perms.includes("it")) {
      groups.push(
        {
          heading: "Systems",
          hits: systems.filter((system) => matches(system.name) || matches(system.code)).map((system) => ({ kind: "Systems", key: system.code, title: system.name, detail: "Open its tickets", path: `/tickets?system=${encodeURIComponent(system.code)}` })),
        },
        {
          heading: "People",
          hits: reporters
            .filter(matches)
            .slice(0, MAX_NAMED_HITS)
            .map((reporter) => ({ kind: "People", key: reporter, title: reporter, detail: "See their tickets", path: `/tickets?status=all&reporter=${encodeURIComponent(reporter)}` })),
        },
      );
    }
    groups.push({
      heading: "Meetings",
      hits: meetings
        .filter((meeting) => matches(meeting.title))
        .slice(0, MAX_NAMED_HITS)
        .map((meeting) => ({
          kind: "Meetings",
          key: String(meeting.id),
          title: meeting.title,
          detail: `Meeting · ${meetingDay.format(new Date(meeting.start))}`,
          path: `/meetings?view=day&date=${meetingDate.format(new Date(meeting.start))}`,
        })),
    });
  }
  const shown = groups.filter((group) => group.hits.length > 0 && (kind === "All" || kind === group.heading));
  if (kind === "All" && canCreateTicket) shown.push({ heading: "Actions", hits: [{ kind: "Actions", key: "new-ticket", title: query ? `New ticket “${query}”` : "New ticket" }] });
  return shown;
}
