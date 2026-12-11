import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useSearchParams } from "react-router-dom";
import { AnimatePresence, useDragControls } from "motion/react";
import * as motion from "motion/react-m";
import { ChevronDown, ChevronLeft, ChevronRight, Link2, PanelLeft, Search, SlidersHorizontal, X } from "lucide-react";
import { BACKDROP_TRANSITION, PANEL_TRANSITION, isDismissDrag } from "../../lib/motion-presets";
import { api } from "./kit";
import { TabStrip } from "./kit";
import { useRefreshMeetingsUnread } from "./kit";
import { openLoadedTab } from "./kit";
import { cn, useMediaQuery } from "./kit";
import {
  DAY, MONTH_NAMES, addDays, atHour, draftBody, draftFrom, emptyDraft, fmtDay, fmtDayLong, isMeetingsTab, isoDay, isView, VIEWS, VIEW_LABELS, monthGrid, ms, nextStart, peopleOf, readConflict, startOfDay, startOfWeek,
  companyColor, meetingColor, type Bootstrap, type CalView, type ColorBy, type ConflictReply, type Draft, type GuestLink, type Meeting, type MeetingsTab, type Notice, type Room, bestRoom } from "./meetings";
import { countLabel, ListView, MiniMonth, MonthView, RoomsTimeline, TimeGrid } from "./MeetingsCalendar";
import { BTN, ConflictDialog, MeetingDetail, MeetingEditor, PersonSearch, PRI, QuickBook, ScopeQuestion, type MeetingFile } from "./MeetingsDialogs";
import { EmailPage, LinkDialog, LinksPage, LogPage, MyMeetings, RoomDialog, RoomsPage, roomForm, type LinkForm, type RoomForm } from "./MeetingsAdmin";

// The hub decides every rule (conflicts, gaps, closed dates, longest booking); this page draws its answer, incl. the 409 dialog.
// Polling, not WebSockets: the calendar re-reads every minute.

const POLL_MS = 60_000;
const LOG_NEEDS_MANAGE = "You need Manage meeting rooms to see the change log.";
const COLOR_KEY = "meetings.colorBy";
const PANEL_KEY = "meetings.panel";
const TOAST_MS = 8000;
// Two problems joined in one toast need more reading time.
const LONG_TOAST_CHARS = 120;
const LONG_TOAST_MS = 14000;
const fresh = <T,>(path: string) => api.get<T>(path, { signal: new AbortController().signal });
type GuestLinksReply = { links: GuestLink[]; nextCursor: number | null };
const message = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Please try again.");

function rangeFor(view: CalView, anchor: number, isPhone: boolean): [number, number] {
  if (view === "day" || view === "rooms") return [startOfDay(anchor), startOfDay(anchor) + DAY];
  if (view === "week" && isPhone) return [startOfDay(anchor), startOfDay(anchor) + 3 * DAY];
  if (view === "week" || view === "workweek") return [startOfWeek(anchor), startOfWeek(anchor) + (view === "workweek" ? 5 : 7) * DAY];
  if (view === "list") return [startOfDay(anchor) - 7 * DAY, startOfDay(anchor) + 49 * DAY];
  const { first, cellCount } = monthGrid(anchor);
  return [first, first + cellCount * DAY];
}

export function Meetings({ erpName = "Houzs ERP", embedded = false }: { erpName?: string; embedded?: boolean }) {
  const [params, setParams] = useSearchParams();
  const refreshUnread = useRefreshMeetingsUnread();
  const tab: MeetingsTab = isMeetingsTab(params.get("tab")) ? (params.get("tab") as MeetingsTab) : "calendar";
  const isPhone = useMediaQuery("(max-width: 639px)");
  const narrow = typeof window !== "undefined" && window.innerWidth < 768;
  const view: CalView = isView(params.get("view")) ? (params.get("view") as CalView) : narrow ? "day" : "week";
  const dateParam = params.get("date");
  const anchor = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? new Date(`${dateParam}T00:00:00`).getTime() : startOfDay(Date.now());
  const patch = useCallback((changes: Record<string, string | null>) => {
    setParams((prev) => {
      const nextParams = new URLSearchParams(prev);
      for (const [key, value] of Object.entries(changes)) { if (value === null) nextParams.delete(key); else nextParams.set(key, value); }
      return nextParams;
    }, { replace: true });
  }, [setParams]);
  const setAnchor = (timestamp: number) => patch({ date: isoDay(timestamp) });

  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [calError, setCalError] = useState<string | null>(null);
  const [hasLoadedCalendar, setHasLoadedCalendar] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [tick, setTick] = useState(0);
  const [colorBy, setColorBy] = useState<ColorBy>(() => { try { return (localStorage.getItem(COLOR_KEY) ?? "room") as ColorBy; } catch { return "room"; } });
  const [roomFilter, setRoomFilter] = useState<Record<number, boolean>>({});
  const [onlyMine, setOnlyMine] = useState(false);
  const [overlay, setOverlay] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [detail, setDetail] = useState<{ m: Meeting; x: number; y: number; history: { at: string; who: string; text: string }[] | null; files: MeetingFile[] } | null>(null);
  const [quick, setQuick] = useState<Draft | null>(null);
  const [editor, setEditor] = useState<{ draft: Draft; isNew: boolean } | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [conflict, setConflict] = useState<{ reply: ConflictReply; draft: Draft; isNew: boolean } | null>(null);
  const [scopeAsk, setScopeAsk] = useState<{ act: "save" | "cancel"; draft: Draft; m: Meeting } | null>(null);
  const [mine, setMine] = useState<{ meetings: Meeting[]; notifications: Notice[] } | null>(null);
  const [mineError, setMineError] = useState<string | null>(null);
  const [links, setLinks] = useState<GuestLink[] | null>(null);
  const [linksNextCursor, setLinksNextCursor] = useState<number | null>(null);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [isLoadingMoreLinks, setIsLoadingMoreLinks] = useState(false);
  const [log, setLog] = useState<{ at: string; who: string; text: string }[] | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [roomEdit, setRoomEdit] = useState<{ form: RoomForm; future: number } | null>(null);
  const [linkEdit, setLinkEdit] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  const isFilterSheetShown = isFiltersOpen && !isDesktop;
  const filterSheetDrag = useDragControls();
  const [isPanelOpen, setIsPanelOpen] = useState(() => { try { const saved = localStorage.getItem(PANEL_KEY); if (saved) return saved === "open"; } catch { /* no stored choice */ } return typeof window !== "undefined" && window.innerWidth >= 1280; });

  const flash = useCallback((text: string) => setToast(text), []);
  const showError = useCallback((error: unknown) => setToast(message(error)), []);
  useEffect(() => { if (!toast) return; const timeoutId = setTimeout(() => setToast(null), toast.length > LONG_TOAST_CHARS ? LONG_TOAST_MS : TOAST_MS); return () => clearTimeout(timeoutId); }, [toast]);
  useEffect(() => { try { localStorage.setItem(COLOR_KEY, colorBy); } catch { /* a private window keeps the default */ } }, [colorBy]);
  useEffect(() => { try { localStorage.setItem(PANEL_KEY, isPanelOpen ? "open" : "closed"); } catch { /* a private window keeps the default */ } }, [isPanelOpen]);
  useEffect(() => {
    if (!isFilterSheetShown) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setIsFiltersOpen(false); };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isFilterSheetShown]);
  useEffect(() => {
    if (!datePickerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setDatePickerOpen(false); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [datePickerOpen]);
  useEffect(() => { const intervalId = setInterval(() => { setNow(Date.now()); setTick((n) => n + 1); }, POLL_MS); return () => clearInterval(intervalId); }, []);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    fresh<Bootstrap>("/api/meetings/bootstrap").then((b) => { if (live) { setBoot(b); setBootError(null); } }).catch((error) => live && setBootError(message(error)));
    return () => { live = false; };
  }, [tick]);

  const [from, to] = rangeFor(view, anchor, isPhone);
  useEffect(() => {
    let live = true;
    const qs = `from=${encodeURIComponent(new Date(from).toISOString())}&to=${encodeURIComponent(new Date(to).toISOString())}`;
    fresh<{ meetings: Meeting[] }>(`/api/meetings/calendar?${qs}`).then((calendarReply) => { if (live) { setMeetings(calendarReply.meetings); setCalError(null); setHasLoadedCalendar(true); } }).catch((error) => live && setCalError(message(error)));
    return () => { live = false; };
  }, [from, to, tick]);

  useEffect(() => {
    if (tab !== "mine") return;
    let live = true;
    fresh<{ meetings: Meeting[]; notifications: Notice[] }>("/api/meetings/mine")
      .then((r) => { if (!live) return; setMine(r); setMineError(null); if (r.notifications.some((n) => !n.read)) api.post("/api/meetings/notifications/read").then(refreshUnread).catch((error) => console.warn("[meetings] could not mark notifications read", error)); })
      .catch((error) => live && setMineError(message(error)));
    return () => { live = false; };
  }, [tab, tick, refreshUnread]);
  useEffect(() => {
    if (tab !== "links") return;
    let live = true;
    fresh<GuestLinksReply>("/api/meetings/links")
      .then((linksReply) => {
        if (!live) return;
        const oldestFreshId = linksReply.links.at(-1)?.id ?? 0;
        setLinks((current) => {
          const olderPages = linksReply.nextCursor === null ? [] : (current ?? []).filter((link) => link.id < oldestFreshId);
          if (olderPages.length === 0) setLinksNextCursor(linksReply.nextCursor);
          return [...linksReply.links, ...olderPages];
        });
        setLinksError(null);
      })
      .catch((error) => live && setLinksError(message(error)));
    return () => { live = false; };
  }, [tab, tick]);
  const loadMoreLinks = async () => {
    if (linksNextCursor === null || isLoadingMoreLinks) return;
    setIsLoadingMoreLinks(true);
    try {
      const nextPage = await fresh<GuestLinksReply>(`/api/meetings/links?cursor=${linksNextCursor}`);
      setLinks((current) => [...(current ?? []), ...nextPage.links]);
      setLinksNextCursor(nextPage.nextCursor);
    } catch (error) { showError(error); } finally { setIsLoadingMoreLinks(false); }
  };
  const hasBooted = boot !== null;
  const canManageRooms = !!boot?.canManage;
  useEffect(() => {
    if (tab !== "log" || !hasBooted) return;
    if (!canManageRooms) { setLogError(LOG_NEEDS_MANAGE); return; }
    let live = true;
    fresh<{ log: { at: string; who: string; text: string }[] }>("/api/meetings/log").then((logReply) => { if (live) { setLog(logReply.log); setLogError(null); } }).catch((error) => live && setLogError(message(error)));
    return () => { live = false; };
  }, [tab, tick, hasBooted, canManageRooms]);

  const me = boot?.me ?? "";
  const rooms: Room[] = boot?.rooms ?? [];
  const people = useMemo(() => new Map((boot?.people ?? []).map((p) => [p.key, p])), [boot]);
  const companies = useMemo(() => [...new Set((boot?.people ?? []).map((p) => p.company).filter(Boolean))].sort(), [boot]);
  const colorOf = useCallback((m: Meeting) => meetingColor(m, colorBy, me, rooms, people, companies), [colorBy, me, rooms, people, companies]);
  const canChange = useCallback((m: Meeting) => m.organizer === me || m.bookedBy === me, [me]);
  const hasActiveFilters = onlyMine || overlay.length > 0 || Object.values(roomFilter).includes(false);
  const shown = meetings.filter((m) => {
    if (m.roomId && roomFilter[m.roomId] === false) return false;
    if (onlyMine && !peopleOf(m).includes(me) && !overlay.some((o) => peopleOf(m).includes(o))) return false;
    if (query) {
      const hay = `${m.title} ${peopleOf(m).map((k) => people.get(k)?.name ?? k).join(" ")} ${rooms.find((r) => r.id === m.roomId)?.name ?? ""} ${m.guest?.name ?? ""}`.toLowerCase();
      if (!hay.includes(query.toLowerCase())) return false;
    }
    return true;
  });
  const busyRoomsFor = (d: Draft) => new Set(meetings.filter((m) => m.id !== d.id && m.roomId && m.status !== "ended" && ms(m.start) < d.end && d.start < ms(m.end)).map((m) => m.roomId as number));
  const freeRoomFor = (slotStart: number, slotEnd: number) =>
    bestRoom(rooms, 1, new Set(meetings.filter((m) => m.roomId && m.status !== "ended" && ms(m.start) < slotEnd && slotStart < ms(m.end)).map((m) => m.roomId as number)))?.id ?? null;

  const uploadFiles = async (meetingId: number) => {
    if (!pendingFiles.length) return;
    const form = new FormData();
    for (const file of pendingFiles) form.append("files", file, file.name);
    await api.postForm(`/api/meetings/meetings/${meetingId}/files`, form);
    setPendingFiles([]);
  };

  const save = async (draft: Draft, isNew: boolean, scope: "one" | "following" = "one") => {
    setSaving(true);
    try {
      if (isNew) {
        const result = await api.post<{ ids: number[]; created: number; skipped: number; meetError: string | null }>("/api/meetings/meetings", draftBody(draft));
        const uploadError = result.ids[0] ? await uploadFiles(result.ids[0]).then(() => null, (error: unknown) => message(error)) : null;
        const problems = [
          uploadError && `Meeting booked, but attachments failed to upload: ${uploadError}`,
          result.meetError && `Meeting booked, but couldn't create the Google Meet link: ${result.meetError} Open the meeting to paste one.`,
        ].filter(Boolean);
        if (problems.length) flash(problems.join(" "));
        else flash(result.created > 1 || result.skipped ? `Booked ${countLabel(result.created, "meeting")}${result.skipped ? ` (${result.skipped} skipped due to a room or attendee conflict)` : ""}` : `Booked "${draft.title || "(No title)"}"`);
      } else {
        const result = await api.patch<{ changed: number; skipped: number; meetError: string | null }>(`/api/meetings/meetings/${draft.id}`, { ...draftBody(draft), scope });
        const uploadError = draft.id ? await uploadFiles(draft.id).then(() => null, (error: unknown) => message(error)) : null;
        const problems = [
          uploadError && `Meeting saved, but attachments failed to upload: ${uploadError}`,
          result.meetError && `Meeting saved, but couldn't create the Google Meet link: ${result.meetError} Paste one instead.`,
        ].filter(Boolean);
        if (problems.length) flash(problems.join(" "));
        else flash(result.skipped ? `Saved ${result.changed}; ${result.skipped} later meetings kept their time because someone was busy` : `Saved ${draft.title}`);
      }
      setQuick(null);
      setEditor(null);
      setConflict(null);
      reload();
    } catch (error) {
      const conflictReply = readConflict(error);
      if (conflictReply) setConflict({ reply: conflictReply, draft, isNew });
      else showError(error);
    } finally {
      setSaving(false);
    }
  };

  const act = async (m: Meeting, what: "start" | "end" | "cancel", scope: "one" | "following" = "one") => {
    setSaving(true);
    try {
      await api.post(`/api/meetings/meetings/${m.id}/${what}`, what === "cancel" ? { scope } : {});
      flash(what === "start" ? `Started ${m.title}` : what === "end" ? `Ended ${m.title}. The room is free from now.` : `Cancelled ${m.title}. Everyone in it was told.`);
      setDetail(null);
      reload();
    } catch (error) {
      showError(error);
    } finally {
      setSaving(false);
    }
  };

  const openMeeting = async (m: Meeting, x: number, y: number) => {
    setDetail({ m, x, y, history: null, files: [] });
    try {
      const r = await fresh<{ meeting: Meeting; history: { at: string; who: string; text: string }[]; files: MeetingFile[] }>(`/api/meetings/meetings/${m.id}`);
      setDetail((cur) => (cur && cur.m.id === m.id ? { ...cur, m: r.meeting, history: r.history, files: r.files } : cur));
    } catch { /* the popover still shows what the calendar had */ }
  };

  const newDraft = (startTime?: number, endTime?: number, roomId?: number | null) => {
    const start = startTime ?? nextStart(Date.now(), anchor);
    const end = endTime ?? start + 3_600_000;
    return emptyDraft(me, start, end, roomId !== undefined ? roomId : freeRoomFor(start, end));
  };

  const saveRoom = async (formValues: RoomForm) => {
    setSaving(true);
    setDialogError(null);
    try {
      const body = { name: formValues.name, location: formValues.location, address: formValues.address, floor: formValues.floor, seats: formValues.seats, equipment: formValues.equipment, days: formValues.days, openFrom: formValues.openFrom, openTo: formValues.openTo, color: formValues.color, bufferMin: formValues.bufferMin, maxHours: formValues.maxHours, advanceDays: formValues.advanceDays, active: formValues.active, closures: formValues.closures };
      if (formValues.id) await api.patch(`/api/meetings/rooms/${formValues.id}`, body); else await api.post("/api/meetings/rooms", body);
      flash(`Saved room ${formValues.name}`);
      setRoomEdit(null);
      reload();
    } catch (error) { setDialogError(message(error)); } finally { setSaving(false); }
  };
  const saveLink = async (linkForm: LinkForm) => {
    setSaving(true);
    setDialogError(null);
    try {
      await api.post("/api/meetings/links", linkForm);
      flash("Link created. Copy it from the list below.");
      setLinkEdit(false);
      reload();
    } catch (error) { setDialogError(message(error)); } finally { setSaving(false); }
  };

  const unread = boot?.unread ?? 0;
  const tabs = [
    { value: "calendar" as const, label: "Calendar" },
    { value: "mine" as const, label: unread ? `My meetings · ${unread}` : "My meetings" },
    { value: "rooms" as const, label: `Rooms · ${rooms.filter((r) => r.active).length}` },
    { value: "links" as const, label: "Guest links" },
    { value: "email" as const, label: "Email and WhatsApp", show: !!boot?.canManage },
    { value: "log" as const, label: "Change log", show: !!boot?.canManage },
  ];
  const step = (dir: number) => {
    if (view === "month") { const date = new Date(anchor); date.setMonth(date.getMonth() + dir, 1); setAnchor(date.getTime()); }
    else setAnchor(addDays(anchor, dir * (view === "week" ? (isPhone ? 3 : 7) : view === "workweek" || view === "list" ? 7 : 1)));
  };
  const titleMonth = MONTH_NAMES[new Date(view === "week" || view === "workweek" ? startOfWeek(anchor) + 3 * DAY : anchor).getMonth()];
  const isDayTitle = view === "day" || view === "rooms";
  const title = isDayTitle ? (isPhone ? fmtDay(anchor) : fmtDayLong(anchor)) : `${isPhone ? titleMonth.slice(0, 3) : titleMonth} ${new Date(anchor).getFullYear()}`;
  const days = view === "day" ? [startOfDay(anchor)]
    : view === "week" && isPhone ? Array.from({ length: 3 }, (_, i) => addDays(startOfDay(anchor), i))
    : Array.from({ length: view === "workweek" ? 5 : 7 }, (_, i) => addDays(startOfWeek(anchor), i));
  const cal = { meetings: shown, rooms, people, colorOf, now, onOpen: (m: Meeting, x: number, y: number) => void openMeeting(m, x, y) };

  if (bootError && !boot) {
    return <div className="p-6"><h1 className="mb-2 text-display-sm font-bold">Meetings</h1><p className="text-err">{bootError}</p><button type="button" className={cn(BTN, "mt-3")} onClick={reload}>Try again</button></div>;
  }

  const filterSections = (
    <>
      <div>
        <div className="mb-1 text-label font-semibold uppercase tracking-wide text-ink-muted">Rooms</div>
        {rooms.filter((r) => r.active).map((r) => (
          <label key={r.id} className="flex min-h-10 cursor-pointer lg:min-h-[30px] items-center gap-2.5 text-body">
            <input type="checkbox" checked={roomFilter[r.id] !== false} onChange={(event) => setRoomFilter({ ...roomFilter, [r.id]: event.target.checked })} style={{ accentColor: r.color }} />
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: r.color }} />{r.name} · {r.seats}
          </label>
        ))}
        {rooms.length === 0 && <p className="text-meta text-ink-muted">No rooms yet.</p>}
      </div>
      <div>
        <div className="mb-1.5 text-label font-semibold uppercase tracking-wide text-ink-muted">Colour by</div>
        <div className="flex overflow-hidden rounded-full border border-border">
          {([["room", "Room"], ["company", "Company"], ["me", "Me"]] as const).map(([k, l]) => <button key={k} type="button" onClick={() => setColorBy(k)} className={cn("h-10 flex-1 text-meta lg:h-8", colorBy === k ? "bg-primary-soft font-semibold text-primary-ink" : "bg-surface")}>{l}</button>)}
        </div>
        {colorBy === "me" && <div className="mt-1.5 flex flex-col gap-0.5 text-meta"><span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-primary" />I organise</span><span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-[#039be5]" />I'm invited</span><span><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-[#9aa0a6]" />Others (room taken)</span></div>}
        {colorBy === "company" && <div className="mt-1.5 flex flex-col gap-0.5 text-meta">{companies.map((c) => <span key={c}><span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: companyColor(c, companies) }} />{c}</span>)}</div>}
      </div>
      <div>
        <div className="mb-1 text-label font-semibold uppercase tracking-wide text-ink-muted">Show</div>
        <label className="flex min-h-10 cursor-pointer lg:min-h-[30px] items-center gap-2.5 text-body"><input type="checkbox" checked={onlyMine} onChange={(event) => setOnlyMine(event.target.checked)} />Only my meetings</label>
        {overlay.map((o) => <label key={o} className="flex min-h-10 cursor-pointer lg:min-h-[30px] items-center gap-2.5 text-body"><input type="checkbox" checked onChange={() => setOverlay(overlay.filter((x) => x !== o))} />{people.get(o)?.name ?? o}'s meetings</label>)}
        <PersonSearch people={boot?.people ?? []} exclude={[me, ...overlay]} placeholder="Add a colleague's calendar" onPick={(k) => { setOverlay([...overlay, k]); setOnlyMine(true); }} />
      </div>
      <button type="button" className={cn(BTN, "justify-center max-lg:h-11")} onClick={() => { setIsFiltersOpen(false); patch({ tab: "links" }); }}><Link2 size={15} />Make a guest booking link</button>
    </>
  );

  return (
    <div className={cn("flex flex-col lg:min-h-0", !embedded && "lg:h-[calc(100dvh-64px)]")} style={{ "--meet-mine": "rgb(var(--primary))", ...(embedded && { height: "100%" }) } as CSSProperties}>
      <div className={cn("px-4 sm:px-6", embedded ? "pt-1" : "pt-4")}>
        {!embedded && <h1 className="text-display-sm font-bold text-ink">Meetings</h1>}
        {!embedded && <p className="mb-2 hidden text-body text-ink-secondary sm:block">Meeting rooms shared by every company. Book anyone from any company; they see it in their own ERP.</p>}
        <TabStrip value={tab} onChange={(v) => patch({ tab: v === "calendar" ? null : v })} options={tabs} className="mb-0" />
      </div>
      {tab === "calendar" && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="relative flex items-center gap-1.5 border-b border-border bg-surface px-3 py-2 sm:px-4">
            <button type="button" aria-label={isPanelOpen ? "Hide panel" : "Show panel"} aria-pressed={isPanelOpen} className="hidden h-9 w-9 flex-none items-center justify-center rounded-lg border border-border text-ink-secondary hover:bg-surface-2 lg:inline-flex" onClick={() => setIsPanelOpen(!isPanelOpen)}><PanelLeft size={16} /></button>
            {!isPanelOpen && <button type="button" onClick={() => setEditor({ draft: newDraft(), isNew: true })} className={cn(PRI, "hidden lg:inline-flex")}>+ Book a meeting room</button>}
            <button type="button" className={cn(BTN, "hidden sm:inline-flex sm:h-9")} onClick={() => setAnchor(startOfDay(Date.now()))}>Today</button>
            <button type="button" aria-label="Previous" className="inline-flex min-h-11 min-w-11 flex-none items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => step(-1)}><ChevronLeft size={18} /></button>
            <button type="button" aria-label="Next" className="inline-flex min-h-11 min-w-11 flex-none items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => step(1)}><ChevronRight size={18} /></button>
            <button type="button" aria-haspopup="dialog" aria-expanded={datePickerOpen} aria-label="Pick a date" className="ml-1 flex h-11 min-w-0 flex-1 items-center gap-1 sm:flex-none rounded-lg px-1 text-title-lg font-medium text-ink hover:bg-surface-2 sm:h-9 sm:text-heading" onClick={() => setDatePickerOpen(!datePickerOpen)}>
              <span className="min-w-0 truncate">{title}</span><ChevronDown size={14} className="flex-none" />
            </button>
            {datePickerOpen && (
              <>
                <div className="fixed inset-0 z-[39]" onClick={() => setDatePickerOpen(false)} />
                <div className="absolute left-2 top-full z-40 mt-1 w-[280px] rounded-2xl border border-border bg-surface p-3 shadow-xl">
                  <MiniMonth anchor={anchor} week={view === "week" || view === "workweek"} onPick={(day) => { setAnchor(day); setDatePickerOpen(false); }} />
                  <button type="button" className={cn(BTN, "mt-2 h-11 w-full justify-center sm:hidden")} onClick={() => { setAnchor(startOfDay(Date.now())); setDatePickerOpen(false); }}>Today</button>
                </div>
              </>
            )}
            <div className="ml-auto flex flex-none items-center gap-2">
              <label className="relative hidden xl:block"><Search size={15} className="absolute left-3 top-2.5 text-ink-muted" />
                <input aria-label="Search meetings" placeholder="Search meetings" className="h-9 w-44 rounded-full border border-border bg-surface-2 pl-8 pr-3 text-body xl:w-56" value={query} onChange={(event) => { setQuery(event.target.value); if (event.target.value) patch({ view: "list" }); }} />
              </label>
              <button type="button" aria-label="Filters" aria-expanded={isFilterSheetShown} className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2 lg:hidden" onClick={() => setIsFiltersOpen(true)}>
                <SlidersHorizontal size={18} />
                {hasActiveFilters && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-primary" aria-hidden="true" />}
              </button>
              <button type="button" aria-label="Search meetings" className="hidden min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2 sm:inline-flex sm:min-h-9 sm:min-w-9 xl:hidden" onClick={() => setIsSearchOpen(true)}><Search size={18} /></button>
              <select aria-label="View" value={view} onChange={(event) => patch({ view: event.target.value })} className="h-11 w-[5.5rem] rounded-full border border-border bg-primary-soft pl-3 pr-1 text-body font-semibold text-primary-ink sm:hidden">
                {VIEWS.filter((v) => v !== "workweek").map((v) => <option key={v} value={v}>{VIEW_LABELS[v]}</option>)}
              </select>
              <div className="hidden overflow-hidden rounded-full border border-border sm:flex" role="group" aria-label="View">
                {VIEWS.map((v) => (
                  <button key={v} type="button" onClick={() => patch({ view: v })} className={cn("h-9 px-3 text-body font-medium", view === v ? "bg-primary-soft font-semibold text-primary-ink" : "bg-surface text-ink")}>{VIEW_LABELS[v]}</button>
                ))}
              </div>
            </div>
          </div>
          {isSearchOpen && (
            <div className="flex items-center gap-1.5 border-b border-border bg-surface px-3 py-2 xl:hidden">
              <input autoFocus aria-label="Search meetings" placeholder="Search meetings" className="h-11 min-w-0 flex-1 rounded-full border border-border bg-surface-2 px-4 text-title-lg" value={query} onChange={(event) => { setQuery(event.target.value); if (event.target.value) patch({ view: "list" }); }} />
              <button type="button" aria-label="Close search" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => { setQuery(""); setIsSearchOpen(false); }}><X size={18} /></button>
            </div>
          )}
          {calError && <div className="bg-err-bg px-4 py-2 text-body text-err">The calendar could not be loaded: {calError}</div>}
          {!hasLoadedCalendar && !calError && <div className="px-4 py-1.5 text-meta text-ink-muted" role="status">Loading meetings...</div>}
          <div className="flex min-h-0 flex-1">
            <aside className={cn("hidden w-[248px] flex-none flex-col gap-3.5 overflow-auto [scrollbar-width:thin] border-r border-border bg-surface p-3.5", isPanelOpen && "lg:flex")}>
              <button type="button" onClick={() => setEditor({ draft: newDraft(), isNew: true })} className={cn(PRI, "w-full shrink-0 justify-center")}>+ Book a meeting room
              </button>
              <MiniMonth anchor={anchor} week={view === "week" || view === "workweek"} onPick={setAnchor} />
              {filterSections}
              <p className="text-meta leading-[17px] text-ink-muted">Click empty time to quick book, or drag across it. Drag a meeting to move it, drag its bottom edge to change the length.</p>
            </aside>
            <AnimatePresence>
              {isFilterSheetShown && (
                <motion.div key="filters-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={BACKDROP_TRANSITION}
                  className="fixed inset-0 z-40 bg-black/40" onClick={() => setIsFiltersOpen(false)} />
              )}
            </AnimatePresence>
            <motion.aside aria-label="Calendar filters" initial={false}
              animate={isFilterSheetShown ? { y: 0, display: "flex" } : { y: "100%", transitionEnd: { display: "none" } }}
              transition={PANEL_TRANSITION}
              drag={isFilterSheetShown ? "y" : false} dragListener={false} dragControls={filterSheetDrag}
              dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 1 }} dragMomentum={false}
              onDragEnd={(_event, drag) => isDismissDrag(drag.offset.y, drag.velocity.y) && setIsFiltersOpen(false)}
              className="fixed inset-x-0 bottom-0 z-50 hidden max-h-[85dvh] flex-col gap-3.5 overflow-auto overscroll-contain rounded-t-2xl bg-surface p-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl lg:!hidden">
              <div className="-mx-4 flex touch-none flex-col px-4" onPointerDown={(event) => filterSheetDrag.start(event)}>
                <span className="mx-auto mb-1 h-1 w-10 rounded-full bg-border" aria-hidden="true" />
                <div className="flex items-center justify-between">
                  <h2 className="text-title-lg font-semibold text-ink">Filters</h2>
                  <button type="button" aria-label="Close filters" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => setIsFiltersOpen(false)}><X size={20} /></button>
                </div>
              </div>
              <input aria-label="Search meetings" placeholder="Search meetings" className="h-11 w-full flex-none rounded-full border border-border bg-surface-2 px-4 text-title-lg sm:hidden" value={query} onChange={(event) => { setQuery(event.target.value); if (event.target.value) patch({ view: "list" }); }} />
              {filterSections}
            </motion.aside>
            <section className="flex min-w-0 flex-1 flex-col bg-surface" aria-label="Calendar">
              {(view === "day" || view === "week" || view === "workweek") && (
                <TimeGrid {...cal} days={days} me={me} canChange={canChange}
                  onCreate={(s, e) => setQuick(newDraft(s, e))}
                  onMove={(m, s, e) => void save({ ...draftFrom(m), start: s, end: e }, false)} />
              )}
              {view === "month" && <MonthView {...cal} me={me} anchor={anchor} compact={isPhone} onDay={(d) => { setAnchor(d); patch({ view: "day" }); }} onCreate={(d) => setEditor({ draft: newDraft(atHour(d, 10), atHour(d, 11)), isNew: true })} />}
              {view === "rooms" && <RoomsTimeline {...cal} day={startOfDay(anchor)} compact={isPhone} onCreate={(s, e, rid) => setQuick(newDraft(s, e, rid))} />}
              {view === "list" && <ListView {...cal} query={query} me={me} />}
            </section>
          </div>
          <button type="button" onClick={() => setEditor({ draft: newDraft(), isNew: true })} className={cn(PRI, "fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] right-4 z-30 h-12 shadow-lg lg:hidden")}>+ Book a meeting room</button>
        </div>
      )}
      {tab !== "calendar" && (
        <div className="flex-1 overflow-auto px-4 pb-10 pt-4 sm:px-6">
          {tab === "mine" && <MyMeetings meetings={mine?.meetings ?? null} notices={mine?.notifications ?? []} rooms={rooms} people={people} me={me} now={now} error={mineError}
            onOpen={(m) => { patch({ tab: null, view: "week", date: new Date(ms(m.start)).toISOString().slice(0, 10) }); void openMeeting(m, window.innerWidth / 2, 200); }} />}
          {tab === "rooms" && <RoomsPage rooms={rooms} meetings={meetings} now={now} canManage={!!boot?.canManage}
            onAdd={() => { setDialogError(null); setRoomEdit({ form: roomForm(null, rooms.length), future: 0 }); }}
            onEdit={(r) => { setDialogError(null); setRoomEdit({ form: roomForm(r, rooms.length), future: meetings.filter((m) => m.roomId === r.id && ms(m.start) > now).length }); }}
            onBook={(r) => { patch({ tab: null, view: "rooms" }); setEditor({ draft: newDraft(undefined, undefined, r.id), isNew: true }); }} />}
          {tab === "links" && <LinksPage links={links} error={linksError} hasMore={linksNextCursor !== null} isLoadingMore={isLoadingMoreLinks} onRetry={reload} onLoadMore={() => void loadMoreLinks()} rooms={rooms} people={people} origin={window.location.origin} flash={flash}
            onCreate={() => { setDialogError(null); setLinkEdit(true); }}
            onToggle={async (l) => { try { await api.patch(`/api/meetings/links/${l.id}`, { active: !l.active }); reload(); } catch (e) { showError(e); } }} />}
          {tab === "email" && <EmailPage erpName={erpName} />}
          {tab === "log" && <LogPage log={log} people={people} error={logError} />}
        </div>
      )}

      {detail && (
        <MeetingDetail m={detail.m} rooms={rooms} people={people} me={me} x={detail.x} y={detail.y} color={colorOf(detail.m)} history={detail.history} files={detail.files}
          canChange={canChange(detail.m)} busy={saving} onClose={() => setDetail(null)}
          onFile={(f) => { openLoadedTab(() => api.fetchBlobUrl(`/api/meetings/meetings/${detail.m.id}/files/${f.id}`, f.mime_type), 60_000).catch((error) => showError(error)); }}
          onEdit={() => { setPendingFiles([]); setEditor({ draft: draftFrom(detail.m), isNew: false }); setDetail(null); }}
          onCancel={() => (detail.m.seriesId ? setScopeAsk({ act: "cancel", draft: draftFrom(detail.m), m: detail.m }) : void act(detail.m, "cancel"))}
          onStart={() => void act(detail.m, "start")} onEnd={() => void act(detail.m, "end")} />
      )}
      {quick && <QuickBook draft={quick} rooms={rooms} people={boot?.people ?? []} busyRooms={busyRoomsFor(quick)} saving={saving} onClose={() => setQuick(null)} onMore={(d) => { setQuick(null); setPendingFiles([]); setEditor({ draft: d, isNew: true }); }} onSave={(d) => void save(d, true)} />}
      {editor && (
        <MeetingEditor draft={editor.draft} isNew={editor.isNew} me={me} rooms={rooms} people={boot?.people ?? []} peopleMap={people} meetings={meetings} now={now}
          canMakeMeet={Boolean(boot?.meetConnected)}
          busyRoomsFor={busyRoomsFor} saving={saving} pendingFiles={pendingFiles} onFiles={setPendingFiles} onClose={() => setEditor(null)}
          onSave={(d) => {
            const orig = meetings.find((m) => m.id === d.id);
            if (!editor.isNew && d.seriesId && orig) setScopeAsk({ act: "save", draft: d, m: orig });
            else void save(d, editor.isNew);
          }} />
      )}
      {conflict && <ConflictDialog reply={conflict.reply} draft={conflict.draft} rooms={rooms} people={people} onClose={() => setConflict(null)} onApply={(d) => void save(d, conflict.isNew)} />}
      {scopeAsk && (
        <ScopeQuestion title={scopeAsk.m.title} act={scopeAsk.act} onClose={() => setScopeAsk(null)}
          onPick={(scope) => { const a = scopeAsk; setScopeAsk(null); if (a.act === "cancel") void act(a.m, "cancel", scope); else void save(a.draft, false, scope); }} />
      )}
      {roomEdit && <RoomDialog initial={roomEdit.form} locations={[...new Set(rooms.map((r) => r.location).filter(Boolean))]} futureBookings={roomEdit.future} saving={saving} error={dialogError} onClose={() => setRoomEdit(null)} onSave={(f) => void saveRoom(f)} />}
      {linkEdit && <LinkDialog rooms={rooms} people={boot?.people ?? []} me={me} saving={saving} error={dialogError} onClose={() => setLinkEdit(false)} onSave={(l) => void saveLink(l)} />}
      {toast && <div role="status" className="fixed bottom-5 left-1/2 z-[60] max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-lg bg-[#2b2f2d] px-4 py-2.5 text-body text-white shadow-lg">{toast}</div>}
    </div>
  );
}
