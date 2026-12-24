import { CalendarDays, FileText, Plus, Search, Server } from "lucide-react";
import * as m from "motion/react-m";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, type TicketRow } from "../api/client";
import { TAB_LINE_TRANSITION } from "../lib/motion-presets";
import { api as meetingsApi } from "../pages/meetings/kit";
import { Avatar, TypeIcon } from "./Bits";
import { useHub } from "./hub-context";
import { SEARCH_KINDS, buildSearchResults, findMatchStart, type FoundMeeting, type SearchHit, type SearchKind } from "./search-results";
import { StatusMark } from "./TicketMarks";

const TYPING_PAUSE_MS = 200;
const RECENT_TICKETS = 3;
const FOUND_TICKETS = 5;
const KEY_HINTS = [
  ["↑↓", "Navigate"],
  ["↵", "Open"],
  ["Tab", "Switch filter"],
  ["Esc", "Close"],
] as const;

interface SearchPaletteProps {
  canCreateTicket: boolean;
  onOpenTicket: (code: string) => void;
  onNewTicket: (title: string) => void;
  onClose: () => void;
}

interface TicketSearch {
  query: string;
  tickets: TicketRow[];
  total: number;
  error: string | null;
}

function useTicketSearch(query: string, isEnabled: boolean): TicketSearch | null {
  const [search, setSearch] = useState<TicketSearch | null>(null);
  useEffect(() => {
    if (!isEnabled) return;
    let isStale = false;
    const params = query
      ? new URLSearchParams({ q: query, status: "all", sort: "relevance", snippets: "1", page_size: String(FOUND_TICKETS) })
      : new URLSearchParams({ status: "active", sort: "updated", page_size: String(RECENT_TICKETS) });
    const typingPause = setTimeout(
      () => {
        api<{ tickets: TicketRow[]; total: number }>(`/tickets?${params}`)
          .then(({ tickets, total }) => !isStale && setSearch({ query, tickets, total, error: null }))
          .catch((searchError: Error) => !isStale && setSearch({ query, tickets: [], total: 0, error: searchError.message }));
      },
      query ? TYPING_PAUSE_MS : 0,
    );
    return () => {
      isStale = true;
      clearTimeout(typingPause);
    };
  }, [query, isEnabled]);
  // Results of an earlier query never show under a newer one, so Enter cannot open the wrong ticket.
  return search?.query === query ? search : null;
}

function Highlighted({ text, query }: { text: string; query: string }): JSX.Element {
  const start = findMatchStart(text, query);
  if (start < 0) return <>{text}</>;
  const end = start + query.length;
  return (
    <>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-loz-yellow font-semibold text-loz-yellow-ink">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function HitIcon({ hit }: { hit: SearchHit }): JSX.Element {
  switch (hit.kind) {
    case "Tickets":
      return <TypeIcon type={hit.ticket.type} size={18} />;
    case "Pages":
      return <FileText className="h-4 w-4 shrink-0" />;
    case "Systems":
      return <Server className="h-4 w-4 shrink-0" />;
    case "People":
      return <Avatar name={hit.title} size={24} />;
    case "Meetings":
      return <CalendarDays className="h-4 w-4 shrink-0" />;
    case "Actions":
      return <Plus className="h-4 w-4 shrink-0" />;
  }
}

export default function SearchPalette({ canCreateTicket, onOpenTicket, onNewTicket, onClose }: SearchPaletteProps): JSX.Element {
  const { me, systems } = useHub();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [searchText, setSearchText] = useState("");
  const [kind, setKind] = useState<SearchKind | "All">("All");
  const [activeIndex, setActiveIndex] = useState(0);
  const [reporters, setReporters] = useState<string[]>([]);
  const [meetings, setMeetings] = useState<FoundMeeting[]>([]);
  const perms = useMemo(() => me.perms ?? [], [me.perms]);
  const canSeeTickets = perms.includes("it");
  const query = searchText.trim();
  const ticketSearch = useTicketSearch(query, canSeeTickets);

  useEffect(() => {
    if (!dialogRef.current?.open) dialogRef.current?.showModal();
  }, []);
  useEffect(() => {
    if (canSeeTickets) {
      api<{ reporters: string[] }>("/tickets/reporters")
        .then((response) => setReporters(response.reporters))
        .catch(() => setReporters([]));
    }
    meetingsApi
      .get<{ meetings: FoundMeeting[] }>("/api/meetings/mine")
      .then((response) => setMeetings(response.meetings))
      .catch(() => setMeetings([]));
  }, [canSeeTickets]);
  useEffect(() => setActiveIndex(0), [query, kind]);

  const { groups, counts } = buildSearchResults({ query, kind, perms, tickets: ticketSearch?.tickets ?? [], ticketTotal: ticketSearch?.total ?? 0, systems, reporters, meetings, canCreateTicket });
  const hits = groups.flatMap((group) => group.hits);
  const activeHit = hits[Math.min(activeIndex, hits.length - 1)];
  const optionId = (hit: SearchHit): string => `search-${hit.kind}-${hit.key.replace(/\W+/g, "-")}`;
  const isTicketKind = kind === "All" || kind === "Tickets";
  const isSearching = canSeeTickets && isTicketKind && !ticketSearch;
  const activeId = activeHit && optionId(activeHit);

  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const tabs = ["All", ...SEARCH_KINDS.filter((candidate) => canSeeTickets || candidate === "Pages" || candidate === "Meetings")] as const;
  const isCounting = canSeeTickets && !ticketSearch;

  useEffect(() => {
    document.getElementById(`search-tab-${kind}`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [kind]);

  function openHit(hit: SearchHit): void {
    dialogRef.current?.close();
    if (hit.kind === "Tickets") onOpenTicket(hit.ticket.code);
    else if (hit.kind === "Actions") onNewTicket(query);
    else navigate(hit.path);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (hits.length) setActiveIndex((activeIndex + (event.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length);
    }
    if (event.key === "Tab") {
      event.preventDefault();
      setKind(tabs[(tabs.indexOf(kind) + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length] ?? "All");
    }
    if (event.key === "Enter" && activeHit && !isSearching) {
      event.preventDefault();
      openHit(activeHit);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="Search"
      onClose={onClose}
      onClick={(event) => event.target === event.currentTarget && dialogRef.current?.close()}
      className="ticket-tones mx-auto mb-auto mt-2 w-[620px] max-w-[calc(100vw-16px)] overflow-hidden rounded-xl bg-overlay p-0 text-ink shadow-overlay backdrop:bg-black/50 animate-[dialog-in_200ms_cubic-bezier(0.2,0,0,1)] backdrop:animate-[backdrop-in_200ms_ease-out] motion-reduce:animate-none motion-reduce:backdrop:animate-none sm:mt-11 sm:max-w-[calc(100vw-32px)]"
    >
      <div className="flex max-h-[calc(100dvh-16px)] flex-col sm:max-h-[calc(100dvh-88px)]">
        <div className="flex shrink-0 items-center gap-2.5 border-b border-line px-3.5">
          <Search aria-hidden className="h-4 w-4 shrink-0" />
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls="search-results"
            aria-activedescendant={activeId}
            aria-autocomplete="list"
            aria-label="Search tickets, pages, people"
            aria-describedby="search-keys"
            placeholder="Search tickets, pages, people"
            autoComplete="off"
            maxLength={100}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            onKeyDown={handleKeyDown}
            className="h-[50px] min-w-0 flex-1 bg-transparent text-title-lg text-ink outline-none placeholder:text-ink-subtlest"
          />
          <button type="button" className="tap shrink-0 rounded text-meta font-semibold text-ink-subtlest" aria-label="Close search" onClick={() => dialogRef.current?.close()}>
            <kbd className="rounded border border-line bg-surface-2 px-1.5 font-sans">Esc</kbd>
          </button>
        </div>
        <div role="group" aria-label="Search in" className="flex shrink-0 gap-5 overflow-x-auto border-b border-line px-3.5 [scrollbar-width:none]">
          {tabs.map((candidate) => (
            <button
              id={`search-tab-${candidate}`}
              key={candidate}
              type="button"
              aria-pressed={kind === candidate}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setKind(candidate)}
              className={`tap relative flex min-h-9 shrink-0 items-center justify-center gap-1.5 text-body font-semibold focus-visible:-outline-offset-2 ${kind === candidate ? "text-ink" : "text-ink-subtle hover:text-ink"}`}
            >
              {candidate}
              {query && (
                <span className="min-w-[1ch] text-meta font-normal tabular-nums text-ink-subtlest">{isCounting && (candidate === "All" || candidate === "Tickets") ? "" : counts[candidate]}</span>
              )}
              {kind === candidate && <m.span aria-hidden layoutId="search-tab-line" layoutDependency={kind} transition={TAB_LINE_TRANSITION} className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
            </button>
          ))}
        </div>
        <div id="search-results" role="listbox" aria-label="Results" className="h-[440px] min-h-0 shrink overflow-y-auto overscroll-contain px-1.5 pb-2 pt-1">
          {isSearching && <p className="px-2 py-3 text-body text-ink-subtle">{query ? "Searching tickets..." : "Loading..."}</p>}
          {isTicketKind && ticketSearch?.error && (
            <p role="alert" className="px-2 py-3 text-body text-loz-red-ink">
              Could not search tickets: {ticketSearch.error}
            </p>
          )}
          {!isSearching && !hits.some((hit) => hit.kind !== "Actions") && !ticketSearch?.error && (
            <p className="px-2 py-3 text-body text-ink-subtle">{query ? `Nothing found for “${query}”.` : "Nothing to show here yet."}</p>
          )}
          {groups.map((group) => (
            <div key={group.heading} role="group" aria-label={group.heading}>
              <h3 className="mx-2 mb-0.5 mt-2 text-meta font-bold text-ink-subtlest">{group.heading}</h3>
              {group.hits.map((hit) => (
                <HitRow key={hit.key} id={optionId(hit)} hit={hit} query={query} isActive={hit === activeHit} systemName={hit.kind === "Tickets" ? systems.find((system) => system.code === hit.ticket.system_code)?.name : undefined} onOpen={() => openHit(hit)} />
              ))}
            </div>
          ))}
        </div>
        <div id="search-keys" className="hidden shrink-0 gap-4 border-t border-line px-3.5 py-2 text-meta text-ink-subtlest sm:flex">
          {KEY_HINTS.map(([keys, action]) => (
            <span key={action} className="flex items-center gap-1.5">
              <kbd className="rounded border border-line bg-surface-2 px-1.5 font-sans">{keys}</kbd>
              {action}
            </span>
          ))}
        </div>
      </div>
    </dialog>
  );
}

interface HitRowProps {
  id: string;
  hit: SearchHit;
  query: string;
  isActive: boolean;
  systemName?: string;
  onOpen: () => void;
}

function matchReason({ code, title, legacy_code: legacyCode, reporter_name: reporterName, snippet }: TicketRow, query: string): string {
  const matches = (text: string | null): boolean => Boolean(text?.toLowerCase().includes(query.toLowerCase()));
  if (query && snippet) return snippet;
  if (!query || matches(code) || matches(title)) return "";
  if (legacyCode && matches(legacyCode)) return legacyCode;
  return matches(reporterName) ? `Reported by ${reporterName}` : "";
}

function TicketHitText({ ticket, query, systemName }: { ticket: TicketRow; query: string; systemName?: string }): JSX.Element {
  const reason = matchReason(ticket, query);
  const code = (
    <span className="font-docno font-semibold text-accent">
      <Highlighted text={ticket.code} query={query} />
    </span>
  );
  return (
    <>
      <span className="flex min-w-0 items-baseline gap-2 text-body-lg font-medium">
        <span className="shrink-0 text-meta max-sm:hidden">{code}</span>
        <span className="truncate">
          <Highlighted text={ticket.title} query={query} />
        </span>
      </span>
      <span className="block truncate text-meta text-ink-subtlest">
        <span className="sm:hidden">{code} · </span>
        {systemName}
        {reason && (
          <span className="text-ink-subtle max-sm:block max-sm:truncate">
            <span className="max-sm:hidden"> · </span>
            <Highlighted text={reason} query={query} />
          </span>
        )}
      </span>
    </>
  );
}

function HitRow({ id, hit, query, isActive, systemName, onOpen }: HitRowProps): JSX.Element {
  return (
    <button
      id={id}
      type="button"
      role="option"
      aria-selected={isActive}
      tabIndex={-1}
      onClick={onOpen}
      className={`relative flex min-h-12 w-full items-center gap-3 rounded-lg py-2 pl-3 pr-2 text-left ${isActive ? "bg-ink/[0.07]" : "hover:bg-ink/[0.04]"}`}
    >
      {isActive && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" />}
      <HitIcon hit={hit} />
      <span className="min-w-0 flex-1">
        {hit.kind === "Tickets" ? (
          <TicketHitText ticket={hit.ticket} query={query} systemName={systemName} />
        ) : (
          <>
            <span className="block truncate text-body-lg font-medium">{hit.kind === "Actions" ? hit.title : <Highlighted text={hit.title} query={query} />}</span>
            {hit.kind !== "Actions" && <span className="block truncate text-meta text-ink-subtlest">{hit.detail}</span>}
          </>
        )}
      </span>
      {hit.kind === "Tickets" && <StatusMark status={hit.ticket.status} />}
    </button>
  );
}
