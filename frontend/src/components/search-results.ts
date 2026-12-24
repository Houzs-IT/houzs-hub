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

const HITS_PER_GROUP = 5;
const HITS_ON_OWN_TAB = 50;
const PAGES_BEFORE_TYPING = 3;

const meetingDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kuala_Lumpur", weekday: "short", day: "numeric", month: "short" });
const meetingDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" });

const NO_MATCH = 4;

function findWordStart(text: string, query: string): number {
  const escapedQuery = query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return text.search(new RegExp(`(?<![\\p{L}\\p{N}_])${escapedQuery}(?![\\p{L}\\p{N}_])`, "iu"));
}

export function findMatchStart(text: string, query: string): number {
  if (!query) return -1;
  const wordStart = findWordStart(text, query);
  return wordStart >= 0 ? wordStart : text.toLowerCase().indexOf(query.toLowerCase());
}

function rankMatch(text: string | null, needle: string): number {
  const lowerText = (text ?? "").trim().toLowerCase();
  if (lowerText === needle) return 0;
  if (lowerText.startsWith(needle)) return 1;
  if (findWordStart(lowerText, needle) >= 0) return 2;
  return lowerText.includes(needle) ? 3 : NO_MATCH;
}

interface SearchSources {
  query: string;
  kind: SearchKind | "All";
  perms: Perm[];
  tickets: TicketRow[];
  ticketTotal: number;
  systems: SystemRow[];
  reporters: string[];
  meetings: FoundMeeting[];
  canCreateTicket: boolean;
}

export interface SearchResults {
  groups: HitGroup[];
  counts: Record<SearchKind | "All", number>;
}

export function buildSearchResults({ query, kind, perms, tickets, ticketTotal, systems, reporters, meetings, canCreateTicket }: SearchSources): SearchResults {
  const needle = query.toLowerCase();
  const findBestRank = (...texts: (string | null)[]): number => Math.min(...texts.map((text) => rankMatch(text, needle)));
  const findBest = <T>(candidates: T[], textsOf: (candidate: T) => (string | null)[]): T[] =>
    candidates.filter((candidate) => findBestRank(...textsOf(candidate)) < NO_MATCH).sort((first, second) => findBestRank(...textsOf(first)) - findBestRank(...textsOf(second)));
  const canOpen = (page: (typeof PAGES)[number]): boolean => (!page.needsAny || page.needsAny.some((perm) => perms.includes(perm))) && (!page.alsoNeeds || perms.includes(page.alsoNeeds));

  const ticketHits: SearchHit[] = tickets.map((ticket) => ({ kind: "Tickets", key: ticket.code, title: ticket.title, ticket }));
  if (query && ticketTotal > tickets.length) {
    ticketHits.push({ kind: "Pages", key: "all-tickets", title: `See all ${ticketTotal} tickets`, detail: "Open them in List", path: `/tickets?status=all&q=${encodeURIComponent(query)}` });
  }
  const groups: HitGroup[] = [
    { heading: "Tickets", hits: ticketHits },
    {
      heading: "Pages",
      hits: findBest(PAGES.filter(canOpen), (page) => [PAGE_NAMES[page.path] ?? ""])
        .map((page) => ({ kind: "Pages", key: page.path, title: PAGE_NAMES[page.path] ?? page.path, detail: "Page", path: page.path })),
    },
  ];
  if (query || kind !== "All") {
    if (perms.includes("it")) {
      groups.push(
        {
          heading: "Systems",
          hits: findBest(systems, (system) => [system.name, system.code]).map((system) => ({ kind: "Systems", key: system.code, title: system.name, detail: "Open its tickets", path: `/tickets?system=${encodeURIComponent(system.code)}` })),
        },
        {
          heading: "People",
          hits: findBest(reporters, (reporter) => [reporter])
            .map((reporter) => ({ kind: "People", key: reporter, title: reporter, detail: "See their tickets", path: `/tickets?status=all&reporter=${encodeURIComponent(reporter)}` })),
        },
      );
    }
    groups.push({
      heading: "Meetings",
      hits: findBest(meetings, (meeting) => [meeting.title])
        .map((meeting) => ({
          kind: "Meetings",
          key: String(meeting.id),
          title: meeting.title,
          detail: `Meeting · ${meetingDay.format(new Date(meeting.start))}`,
          path: `/meetings?view=day&date=${meetingDate.format(new Date(meeting.start))}`,
        })),
    });
  }
  const countOf = (heading: SearchKind): number => (heading === "Tickets" ? ticketTotal : (groups.find((group) => group.heading === heading)?.hits.length ?? 0));
  const counts = { All: 0, Tickets: countOf("Tickets"), Pages: countOf("Pages"), Systems: countOf("Systems"), People: countOf("People"), Meetings: countOf("Meetings") };
  counts.All = SEARCH_KINDS.reduce((sum, heading) => sum + counts[heading], 0);

  const limitOf = (heading: HitGroup["heading"]): number => {
    if (heading === "Tickets" || kind === heading) return HITS_ON_OWN_TAB;
    return heading === "Pages" && !query ? PAGES_BEFORE_TYPING : HITS_PER_GROUP;
  };
  const hasExactHit = ({ hits: [topHit] }: HitGroup): boolean => {
    if (!query || !topHit) return false;
    if (topHit.kind === "Tickets") return findBestRank(topHit.ticket.code, topHit.ticket.legacy_code, topHit.title) === 0;
    return findBestRank(topHit.title, topHit.kind === "Systems" ? topHit.key : null) === 0;
  };
  const shown = groups
    .filter((group) => group.hits.length > 0 && (kind === "All" || kind === group.heading))
    .map((group) => ({ ...group, hits: group.hits.slice(0, limitOf(group.heading)) }))
    .sort((first, second) => Number(hasExactHit(second)) - Number(hasExactHit(first)));
  if (kind === "All" && canCreateTicket) shown.push({ heading: "Actions", hits: [{ kind: "Actions", key: "new-ticket", title: query ? `Create new ticket “${query}”` : "Create new ticket" }] });
  return { groups: shown, counts };
}
