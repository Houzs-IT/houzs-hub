import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { DAY_NAMES, floorLabel, fmtDay, fmtRange, ms } from "./meetings";

// Public booking page, no login: each room shows only its taken start and end times, never what the meeting is or who booked it.
// Times are Malaysia time (UTC+8).

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/public/meetings${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  let body: (T & { error?: string }) | null = null;
  try {
    body = (await response.json()) as T & { error?: string };
  } catch {
    // Not JSON (a gateway page): a failure, never an empty result.
  }
  if (!response.ok || !body) throw new Error(body?.error ?? "Something went wrong. Please try again.");
  return body;
}

type LinkRoom = { id: number; name: string; seats: number; location: string; floor: string; equipment: string[]; openDays?: number[]; openFrom?: number; openTo?: number; maxHours?: number };
type LinkInfo = { code: string; name: string; maxMinutes?: number; length: number; days: number[]; from: number; to: number; until: string | null; audience?: string; rooms?: LinkRoom[] };
type Company = { name: string; departments: string[] };
type DayInfo = { day: string; open: boolean; rooms: { id: number; closed: string | null; from?: number; to?: number; busy: { start: string; end: string }[] }[] };
type Booking = { code: string; title?: string; people?: number | null; start: string; end: string; cancelled?: boolean; room: string | { name: string; floor: string; location: string } | null; floor?: string | null; location?: string | null };

const MY = 8 * 3600_000;
const DAYMS = 86400_000;
const OTHER = "__other";
const myDay = (timestampMs: number) => new Date(timestampMs + MY).toISOString().slice(0, 10);
const myMin = (timestampMs: number) => Math.round(((timestampMs + MY) % DAYMS) / 60_000);
const at = (day: string, min: number) => `${day}T${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00+08:00`;
const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
const lenLabel = (min: number) => (min < 60 ? `${min} min` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`);

const CARD = "flex flex-col gap-3.5 rounded-2xl border border-border bg-surface p-4 sm:p-5";
const STEP = "text-meta font-semibold uppercase tracking-[0.12em] text-ink-muted";
const ROOM_ROW_GRID = "flex flex-col gap-1.5 px-2 sm:grid sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] sm:gap-3";
const FIELD = "flex min-w-0 flex-col gap-1.5 text-body text-ink-secondary";
const INPUT = "h-12 w-full min-w-0 rounded-xl border border-border bg-surface px-3.5 text-title text-ink placeholder:text-ink-muted focus:border-primary focus:outline-none disabled:bg-surface-2";

export function MeetingBook() {
  const parts = window.location.pathname.split("/");
  const code = decodeURIComponent(parts[2] ?? "");
  // Read once: booking writes ?b=<token> into the address, which must not refetch the page.
  const [token] = useState(() => new URLSearchParams(window.location.search).get("b"));
  const [link, setLink] = useState<LinkInfo | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState<Booking | null>(null);
  const [bookingForm, setBookingForm] = useState({ company: "", department: "", otherCompany: "", name: "", phone: "", email: "", title: "", people: 2 });
  const [day, setDay] = useState<string | null>(null);
  const [dayInfo, setDayInfo] = useState<DayInfo | null>(null);
  const [roomId, setRoomId] = useState<number | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [now] = useState(() => Date.now());

  useEffect(() => {
    if (token) {
      call<{ booking: Booking }>(`/bookings/${token}`).then((bookingResponse) => setBooking(bookingResponse.booking)).catch((error) => setError(error instanceof Error ? error.message : String(error)));
      return;
    }
    call<{ link: LinkInfo; companies?: Company[] }>(`/links/${encodeURIComponent(code)}`)
      .then((linkResponse) => { setLink(linkResponse.link); setCompanies(linkResponse.companies ?? []); })
      .catch((error) => setError(error instanceof Error ? error.message : String(error)));
  }, [code, token]);

  const rooms = link?.rooms ?? [];
  const linkMax = link ? link.maxMinutes ?? link.length : 60;
  const days = useMemo(() => {
    const out: string[] = [];
    if (!link) return out;
    for (let i = 0; out.length < 14 && i < 60; i++) {
      const dayKey = myDay(now + i * DAYMS);
      const weekday = new Date(`${dayKey}T12:00:00+08:00`).getUTCDay();
      if (link.until && dayKey > link.until) break;
      const roomOpen = !link.rooms?.length || link.rooms.some((r) => !r.openDays || r.openDays.includes(weekday));
      const lateToday = i === 0 && myMin(now) >= Math.min(link.to * 60, Math.max(...(link.rooms ?? []).map((r) => (r.openTo ?? 24) * 60), 0) || link.to * 60) - 15;
      if (link.days.includes(weekday) && roomOpen && !lateToday) out.push(dayKey);
    }
    return out;
  }, [link, now]);
  const chosen = day ?? days.at(0) ?? null;

  const loadDay = (dayKey: string) => {
    call<DayInfo>(`/links/${encodeURIComponent(code)}/day?day=${dayKey}`).then(setDayInfo).catch(() => setDayInfo({ day: dayKey, open: false, rooms: [] }));
  };
  useEffect(() => { if (link && chosen) loadDay(chosen); }, [link, chosen]); // eslint-disable-line react-hooks/exhaustive-deps -- loadDay reads only code

  const dayNow = dayInfo?.day === chosen ? dayInfo : null;
  const dayRoom = (rid: number) => dayNow?.rooms.find((r) => r.id === rid);
  const openWins = (dayNow?.rooms ?? []).filter((r) => !r.closed && r.from !== undefined && r.to !== undefined);
  const open = openWins.length ? Math.min(...openWins.map((r) => r.from ?? 0)) : link ? Math.max(link.from * 60, 8 * 60) : 0;
  const close = openWins.length ? Math.max(...openWins.map((r) => r.to ?? 1440)) : link ? Math.min(link.to * 60, 20 * 60) : 0;
  const earliest = chosen === myDay(now) ? Math.ceil((myMin(now) + 1) / 15) * 15 : 0;
  const winOf = (rid: number): [number, number] => [Math.max(dayRoom(rid)?.from ?? open, earliest), dayRoom(rid)?.to ?? close];
  const maxOf = (rid: number | null) => {
    const r = rooms.find((x) => x.id === rid);
    return r?.maxHours ? Math.min(linkMax, r.maxHours * 60) : linkMax;
  };
  const busyOf = (rid: number) => (dayRoom(rid)?.busy ?? []).map((b) => [myMin(ms(b.start)), myMin(ms(b.end)) || 1440] as const);
  const closedOf = (rid: number) => dayRoom(rid)?.closed ?? null;
  const room = rooms.find((r) => r.id === roomId) ?? null;
  const maxMin = maxOf(roomId);
  const outside = !!room && from !== null && to !== null && (from < winOf(room.id)[0] || to > winOf(room.id)[1]);

  const clash = (() => {
    if (!room || from === null || to === null) return null;
    const busy = busyOf(room.id);
    const hit = busy.find(([a, b]) => from < b && a < to);
    if (!hit) return null;
    const len = to - from;
    const end = winOf(room.id)[1];
    let slotStart = hit[1];
    while (slotStart + len <= end && busy.some(([a, b]) => slotStart < b && a < slotStart + len)) slotStart += 15;
    const other = rooms.find((r) => {
      if (r.id === room.id || (r.seats && r.seats < bookingForm.people) || closedOf(r.id)) return false;
      const [a0, b0] = winOf(r.id);
      return from >= a0 && to <= b0 && !busyOf(r.id).some(([a, b]) => from < b && a < to);
    });
    return { hit, next: slotStart + len <= end ? slotStart : null, other };
  })();

  const companyName = bookingForm.company === OTHER ? bookingForm.otherCompany.trim() : bookingForm.company;
  const ourCompany = !!bookingForm.company && bookingForm.company !== OTHER;
  const deps = companies.find((c) => c.name === bookingForm.company)?.departments ?? [];
  const missing: string[] = [];
  if (!companyName) missing.push("your company");
  if (ourCompany && deps.length && !bookingForm.department) missing.push("your department");
  if (!bookingForm.name.trim()) missing.push("your name");
  if (!bookingForm.phone.trim()) missing.push("phone");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(bookingForm.email.trim())) missing.push("a valid email");
  if (!room) missing.push("a room");
  if (from === null || to === null) missing.push("a time");
  if (!bookingForm.title.trim()) missing.push("a meeting title");
  if (room && room.seats && room.seats < bookingForm.people) missing.push(`a room for ${bookingForm.people} people`);
  if (room && closedOf(room.id)) missing.push("an open room");
  if (outside) missing.push(`a time inside ${room.name}'s hours (${hm(winOf(room.id)[0])}-${hm(winOf(room.id)[1])})`);
  if (from !== null && to !== null && to - from > maxMin) missing.push(`at most ${lenLabel(maxMin)}`);
  if (clash) missing.push("a free time");
  const ready = missing.length === 0;

  const firstFree = (rid: number, len: number): number | null => {
    const busy = busyOf(rid);
    const [a0, b0] = winOf(rid);
    let slotStart = Math.ceil(a0 / 30) * 30;
    while (slotStart + len <= b0 && busy.some(([a, b]) => slotStart < b && a < slotStart + len)) slotStart += 30;
    return slotStart + len <= b0 ? slotStart : null;
  };
  const pickRoom = (rid: number) => {
    setRoomId(rid);
    if (closedOf(rid)) return;
    const [a0, b0] = winOf(rid);
    // Keep the chosen time when it fits this room; otherwise start at its first free hour, so a tap is a usable choice.
    if (from !== null && to !== null && from >= a0 && to <= b0 && to - from <= maxOf(rid)) return;
    const slotStart = firstFree(rid, Math.min(60, maxOf(rid)));
    if (slotStart !== null) { setFrom(slotStart); setTo(slotStart + Math.min(60, maxOf(rid))); }
  };

  const drag = useRef<{ el: HTMLDivElement; start: number; rid: number } | null>(null);
  const minAt = (element: HTMLDivElement, clientX: number) => {
    const rect = element.getBoundingClientRect();
    const pointerMinute = open + ((clientX - rect.left) / rect.width) * (close - open);
    return Math.max(open, Math.min(close, Math.round(pointerMinute / 15) * 15));
  };
  const onDown = (rid: number, event: RPointerEvent<HTMLDivElement>) => {
    if (closedOf(rid)) return;
    const [a0, b0] = winOf(rid);
    if (b0 - a0 < 15) return;
    const startMinute = Math.max(a0, Math.min(minAt(event.currentTarget, event.clientX), b0 - 15));
    drag.current = { el: event.currentTarget, start: startMinute, rid };
    event.currentTarget.setPointerCapture(event.pointerId);
    setRoomId(rid);
    setFrom(startMinute);
    setTo(Math.min(b0, startMinute + Math.min(60, maxOf(rid))));
  };
  const onMove = (event: RPointerEvent<HTMLDivElement>) => {
    const dragState = drag.current;
    if (!dragState) return;
    const [a0, b0] = winOf(dragState.rid);
    const maxLength = maxOf(dragState.rid);
    const pointerMinute = minAt(dragState.el, event.clientX);
    let a = Math.max(a0, Math.min(dragState.start, pointerMinute));
    let b = Math.min(b0, Math.max(dragState.start + 15, pointerMinute));
    if (b - a > maxLength) { if (pointerMinute < dragState.start) a = b - maxLength; else b = a + maxLength; }
    setFrom(a);
    setTo(b);
  };
  const onUp = () => { drag.current = null; };

  const [lo, hi] = room ? winOf(room.id) : [Math.max(open, earliest), close];
  const fromOptions: number[] = [];
  for (let minute = Math.ceil(lo / 15) * 15; minute <= hi - 15; minute += 15) fromOptions.push(minute);
  const toOptions: number[] = [];
  if (from !== null) for (let minute = from + 15; minute <= Math.min(hi, from + maxMin); minute += 15) toOptions.push(minute);
  const pickedRoomBusy = room ? busyOf(room.id) : [];
  const isStartBooked = (minute: number) => pickedRoomBusy.some(([a, b]) => minute >= a && minute < b);
  const isEndBooked = (minute: number) => from !== null && pickedRoomBusy.some(([a, b]) => a < minute && from < b);

  const book = async () => {
    if (!ready || !room || from === null || to === null || !chosen) return;
    setSending(true);
    setFormError(null);
    try {
      const bookResponse = await call<{ token: string; booking: Booking }>(`/links/${encodeURIComponent(code)}/book`, {
        method: "POST",
        body: JSON.stringify({
          name: bookingForm.name.trim(), phone: bookingForm.phone.trim(), email: bookingForm.email.trim(), company: companyName, department: ourCompany ? bookingForm.department : "",
          title: bookingForm.title.trim(), people: bookingForm.people, roomId: room.id, start: at(chosen, from), end: at(chosen, to),
        }),
      });
      window.history.replaceState(null, "", `/book/${encodeURIComponent(code)}?b=${bookResponse.token}`);
      setBooking(bookResponse.booking);
      window.scrollTo({ top: 0 });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
      loadDay(chosen);
    } finally {
      setSending(false);
    }
  };

  const cancel = async () => {
    const bookingToken = new URLSearchParams(window.location.search).get("b");
    if (!bookingToken) return;
    setSending(true);
    try {
      await call(`/bookings/${bookingToken}/cancel`, { method: "POST" });
      setBooking((b) => (b ? { ...b, cancelled: true } : b));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const shell = (children: ReactNode, wide = false) => (
    <div className="min-h-[100dvh] bg-bg px-4 pb-28 lg:pb-12">
      <div className={`mx-auto flex w-full flex-col gap-4 pt-6 ${wide ? "max-w-[1120px]" : "max-w-[560px]"}`}>{children}</div>
    </div>
  );

  if (error) return shell(<div className={CARD}><h1 className="text-heading-lg font-bold">This booking link is not active</h1><p className="text-ink-secondary">{/not active/i.test(error) ? "" : `${error} `}Ask the person who sent it for a new link.</p></div>);

  if (booking) {
    const bookedRoom = typeof booking.room === "string" ? { name: booking.room, floor: booking.floor ?? "", location: booking.location ?? "" } : booking.room;
    return shell(
      <>
        <div className={CARD}>
          {booking.cancelled ? (
            <><h1 className="text-display-sm font-bold">Booking cancelled</h1><p className="text-ink-secondary">The room is free again. You can book a new time with the same link.</p></>
          ) : (
            <>
              <div className="rounded-xl bg-synced-bg px-3.5 py-2.5 font-semibold text-synced">Booked. You are confirmed.</div>
              <h1 className="text-display-sm font-bold">{booking.title || "Your booking"}</h1>
              <div>
                {[
                  ["When", `${fmtDay(ms(booking.start))}, ${fmtRange(ms(booking.start), ms(booking.end))}`],
                  ["Where", [bookedRoom?.name, floorLabel(bookedRoom?.floor ?? ""), bookedRoom?.location].filter(Boolean).join(", ")],
                  ...(booking.people ? [["People", String(booking.people)]] : []),
                  ["Booking no.", booking.code],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3 border-t border-border/60 py-2.5"><span className="text-ink-muted">{label}</span><b className="text-right">{value}</b></div>
                ))}
              </div>
            </>
          )}
        </div>
        {!booking.cancelled && <button type="button" disabled={sending} onClick={() => void cancel()} className="h-12 rounded-xl border border-border bg-surface font-medium text-err">Cancel this booking</button>}
        {formError && <p className="text-err">{formError}</p>}
        {!booking.cancelled && <p className="text-center text-body text-ink-muted">Keep this page's address to see or cancel your booking later. It is yours only. To change the time, cancel and book again.</p>}
      </>,
    );
  }

  if (!link) return shell(<p className="text-ink-muted">Loading...</p>);

  const h0 = Math.floor(open / 60);
  const h1 = Math.ceil(close / 60);
  const stepH = Math.max(1, Math.ceil((h1 - h0) / 4));
  const ticks: number[] = [];
  for (let h = h0; h < h1; h += stepH) ticks.push(h * 60);
  if (ticks.length && h1 * 60 - ticks[ticks.length - 1] < stepH * 30) ticks.pop();
  ticks.push(h1 * 60);
  const pct = (m: number) => `${((m - open) / (close - open)) * 100}%`;
  const preview: [string, [string, string][]][] = [
    ["Who", [["Company", companyName], ["Department", bookingForm.company === OTHER ? (bookingForm.otherCompany ? "Visitor" : "") : bookingForm.department], ["Name", bookingForm.name.trim()], ["Contact", [bookingForm.phone.trim(), bookingForm.email.trim()].filter(Boolean).join(" · ")]]],
    ["When", [["Room", room?.name ?? ""], ["Date", chosen && (room || from !== null) ? fmtDay(ms(at(chosen, 720))) : ""], ["Time", from !== null && to !== null ? `${hm(from)} - ${hm(to)}` : ""]]],
    ["Meeting", [["Title", bookingForm.title.trim()], ["People", `${bookingForm.people}`]]],
  ];
  const filled = [companyName, !!companyName && (bookingForm.company === OTHER || !deps.length || !!bookingForm.department), bookingForm.name.trim(), bookingForm.phone.trim(), bookingForm.email.trim(), room, from !== null && to !== null, bookingForm.title.trim(), true].filter(Boolean).length;
  const summary = ready && room && from !== null && to !== null && chosen ? `${room.name}, ${fmtDay(ms(at(chosen, 720)))}, ${hm(from)} - ${hm(to)}` : `Still needed: ${missing.join(", ")}`;

  return shell(
    <>
      <div>
        <h1 className="text-display-lg font-bold [text-wrap:balance]">Book a meeting room</h1>
        <p className="text-ink-secondary">{link.name}. Pick a day, a room and a time. You are confirmed straight away.</p>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <section className={CARD}>
            <div className={STEP}>1 · Who is booking</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={FIELD}>Company
                <select className={INPUT} value={bookingForm.company} onChange={(event) => setBookingForm({ ...bookingForm, company: event.target.value, department: "" })}>
                  <option value="">Choose your company</option>
                  {companies.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                  {link.audience !== "staff" && <option value={OTHER}>Another company (visitor)</option>}
                </select>
              </label>
              {bookingForm.company === OTHER ? (
                <label className={FIELD}>Your company name<input className={INPUT} autoComplete="organization" placeholder="e.g. ABC Trading Sdn Bhd" value={bookingForm.otherCompany} onChange={(event) => setBookingForm({ ...bookingForm, otherCompany: event.target.value })} /></label>
              ) : (
                <label className={FIELD}>Department
                  <select className={INPUT} disabled={!ourCompany || !deps.length} value={bookingForm.department} onChange={(event) => setBookingForm({ ...bookingForm, department: event.target.value })}>
                    <option value="">{ourCompany ? "Choose your department" : "Choose a company first"}</option>
                    {deps.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </label>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={FIELD}>Your name<input className={INPUT} autoComplete="name" value={bookingForm.name} onChange={(event) => setBookingForm({ ...bookingForm, name: event.target.value })} /></label>
              <label className={FIELD}>Phone<input className={INPUT} inputMode="tel" autoComplete="tel" placeholder="+60 12-345 6789" value={bookingForm.phone} onChange={(event) => setBookingForm({ ...bookingForm, phone: event.target.value })} /></label>
            </div>
            <label className={FIELD}>Email (we send the confirmation here)<input className={INPUT} type="email" autoComplete="email" placeholder="you@company.com" value={bookingForm.email} onChange={(event) => setBookingForm({ ...bookingForm, email: event.target.value })} /></label>
          </section>

          <section className={CARD}>
            <div className={STEP}>2 · Pick a room and time</div>
            {days.length === 0 ? <p className="text-ink-secondary">This link has no open days left. Ask the person who sent it for a new link.</p> : (
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Day">
                {days.map((d, i) => {
                  const on = d === chosen;
                  return (
                    <button key={d} type="button" aria-pressed={on} aria-label={fmtDay(ms(at(d, 720)))} onClick={() => { setDay(d); setFrom(null); setTo(null); setFormError(null); }}
                      className={`flex h-[72px] w-[68px] shrink-0 flex-col items-center justify-center rounded-xl border text-meta ${on ? "border-primary bg-primary text-primary-on" : "border-border bg-surface text-ink-secondary"}`}>
                      {i === 0 && d === myDay(now) ? "Today" : DAY_NAMES[new Date(`${d}T12:00:00+08:00`).getUTCDay()]}
                      <b className={`text-heading-lg ${on ? "text-primary-on" : "text-ink"}`}>{Number(d.slice(8))}</b>
                    </button>
                  );
                })}
              </div>
            )}
            {dayNow === null && chosen ? <p className="text-ink-muted">Loading the rooms...</p> : rooms.length === 0 ? <p className="text-ink-secondary">No rooms are open through this link.</p> : (
              <div className="flex flex-col gap-1 rounded-xl border border-border p-1.5">
                <div className={ROOM_ROW_GRID}>
                  <span />
                  <div className="flex justify-between font-mono text-label text-ink-muted" aria-hidden="true">{ticks.map((t) => <span key={t}>{hm(t)}</span>)}</div>
                </div>
                {rooms.map((r) => {
                  const busy = busyOf(r.id);
                  const closed = closedOf(r.id);
                  const small = !!r.seats && r.seats < bookingForm.people;
                  const [w0, w1] = winOf(r.id);
                  const freeMin = closed ? 0 : Math.max(0, w1 - w0 - busy.reduce((s, [a, b]) => s + Math.max(0, Math.min(b, w1) - Math.max(a, w0)), 0));
                  const on = roomId === r.id;
                  return (
                    <div key={r.id} role="button" tabIndex={0} aria-pressed={on} aria-label={`${r.name}${r.seats ? `, ${r.seats} seats` : ""}${closed ? ", closed" : `, ${lenLabel(freeMin)} free`}`} onClick={() => pickRoom(r.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); pickRoom(r.id); } }}
                      className={`${ROOM_ROW_GRID} group cursor-pointer rounded-lg py-1.5 outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-primary sm:items-center ${on ? "bg-primary-soft/60 ring-1 ring-inset ring-primary" : "hover:bg-primary-soft/60"} ${small || closed ? "opacity-60 hover:opacity-80" : ""}`}>
                      <div className="flex min-w-0 items-baseline justify-between gap-2 sm:block">
                        <div className="truncate text-body-lg font-semibold">{r.name}</div>
                        <div className="shrink-0 text-meta tabular-nums text-ink-secondary sm:truncate">
                          {[r.seats ? `${r.seats} seats` : "", closed ? "closed" : freeMin > 0 ? `${lenLabel(freeMin)} free` : "full"].filter(Boolean).join(" · ")}
                          {small && <b className="text-warning-text"> · too small</b>}
                        </div>
                      </div>
                      <div className="relative h-8 cursor-crosshair touch-none select-none overflow-hidden rounded-lg bg-synced/30 group-hover:outline group-hover:outline-2 group-hover:outline-offset-1 group-hover:outline-primary" onPointerDown={(event) => onDown(r.id, event)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
                        {w0 > open && <div className="absolute inset-y-0 left-0 bg-surface-2" style={{ width: pct(Math.min(close, w0)) }} title={w0 === earliest && earliest > (dayRoom(r.id)?.from ?? open) ? "Already past" : "Closed"} />}
                        {w1 < close && <div className="absolute inset-y-0 right-0 bg-surface-2" style={{ left: pct(Math.max(open, w1)) }} title="Closed" />}
                        {closed && <div className="absolute inset-0 bg-surface-2" />}
                        {busy.map(([a, b]) => (
                          <div key={`${a}-${b}`} className="absolute inset-y-0 bg-surface-2" style={{ left: pct(Math.max(open, a)), width: `calc(${pct(Math.min(close, b))} - ${pct(Math.max(open, a))})` }} title="Booked" />
                        ))}
                        {on && from !== null && to !== null && (
                          <div role="img" aria-label={`Your time ${hm(from)}-${hm(to)}`} className="absolute inset-y-[3px] rounded-md bg-primary" style={{ left: pct(from), width: `calc(${pct(to)} - ${pct(from)})` }} />
                        )}
                      </div>
                    </div>
                  );
                })}
                {room && (
                  <p className="mx-2 mt-1 border-t border-border pt-2 text-meta text-ink-secondary">
                    <b className="text-ink">{room.name}</b>
                    {[room.seats ? `${room.seats} seats` : "", [floorLabel(room.floor), room.location].filter(Boolean).join(", "), room.equipment.join(", "), closedOf(room.id) || `open ${hm(dayRoom(room.id)?.from ?? open)}-${hm(winOf(room.id)[1])}`].filter(Boolean).map((detail) => ` · ${detail}`).join("")}
                  </p>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label className={FIELD}>From
                <select className={INPUT} value={from ?? ""} onChange={(event) => { const chosenMinute = event.target.value === "" ? null : Number(event.target.value); setFrom(chosenMinute); if (chosenMinute !== null && (to === null || to <= chosenMinute || to - chosenMinute > maxMin)) setTo(Math.min(close, chosenMinute + Math.min(60, maxMin), ...pickedRoomBusy.map(([bookedStart]) => bookedStart).filter((bookedStart) => bookedStart > chosenMinute))); }}>
                  <option value="">Start</option>
                  {fromOptions.map((m) => <option key={m} value={m} disabled={isStartBooked(m)}>{hm(m)}{isStartBooked(m) ? " (booked)" : ""}</option>)}
                </select>
              </label>
              <label className={FIELD}>To
                <select className={INPUT} value={to ?? ""} disabled={from === null} onChange={(event) => setTo(event.target.value === "" ? null : Number(event.target.value))}>
                  <option value="">End</option>
                  {toOptions.map((m) => <option key={m} value={m} disabled={isEndBooked(m)}>{hm(m)} ({isEndBooked(m) ? "booked" : lenLabel(m - (from ?? 0))})</option>)}
                </select>
              </label>
            </div>
            {clash && room && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning-bg px-3.5 py-2.5 text-body-lg text-warning-text">
                <span>{room.name} is booked {hm(clash.hit[0])}-{hm(clash.hit[1])}.{clash.next !== null ? ` Free from ${hm(clash.next)}.` : ""}{clash.other ? ` ${clash.other.name} is free at your time.` : ""}</span>
                <span className="flex flex-wrap gap-1.5">
                  {clash.next !== null && <button type="button" className="rounded-full bg-primary px-3 py-1.5 text-body font-semibold text-primary-on" onClick={() => { const len = (to ?? 0) - (from ?? 0); setFrom(clash.next); setTo((clash.next ?? 0) + len); }}>Move to {hm(clash.next)}</button>}
                  {clash.other && <button type="button" className="rounded-full bg-primary px-3 py-1.5 text-body font-semibold text-primary-on" onClick={() => setRoomId(clash.other?.id ?? null)}>Use {clash.other.name}</button>}
                </span>
              </div>
            )}
            <p className="text-body text-ink-muted">Drag along a room's bar to choose the time, or use From and To. Green is free. Grey can't be booked.</p>
          </section>

          <section className={CARD}>
            <div className={STEP}>3 · Meeting</div>
            <label className={FIELD}>Meeting title<input className={INPUT} placeholder="e.g. Delivery schedule review" value={bookingForm.title} onChange={(event) => setBookingForm({ ...bookingForm, title: event.target.value })} /></label>
            <div className="flex items-center justify-between gap-3">
              <div><div className="text-ink">How many people</div><div className="text-body text-ink-muted">Including you and any visitors</div></div>
              <div className="flex h-12 items-center rounded-xl border border-border">
                <button type="button" aria-label="Fewer people" className="h-full w-12 text-heading-lg" onClick={() => setBookingForm({ ...bookingForm, people: Math.max(1, bookingForm.people - 1) })}>−</button>
                <output className="min-w-[40px] text-center text-heading font-semibold tabular-nums">{bookingForm.people}</output>
                <button type="button" aria-label="More people" className="h-full w-12 text-heading-lg" onClick={() => setBookingForm({ ...bookingForm, people: Math.min(200, bookingForm.people + 1) })}>+</button>
              </div>
            </div>
          </section>

          {formError && <p className="rounded-xl bg-warning-bg px-3.5 py-2.5 text-warning-text">{formError}</p>}
          <div className="hidden flex-col gap-2 lg:flex">
            <button type="button" disabled={!ready || sending} onClick={() => void book()} className="h-14 rounded-xl bg-primary text-title-lg font-bold text-primary-on disabled:opacity-50">{sending ? "Booking..." : "Book room"}</button>
            <p className="text-center text-body text-ink-muted">{summary}</p>
          </div>
        </div>

        <aside className={`${CARD} sticky top-4 hidden lg:flex`} aria-label="Preview">
          <div><div className={STEP}>Preview</div><div className="text-heading-lg font-bold">Your booking</div></div>
          <div className="flex flex-col gap-1.5">
            <div className="text-body text-ink-muted">{filled} of 9 filled</div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-primary transition-[width]" style={{ width: `${(filled / 9) * 100}%` }} /></div>
          </div>
          {preview.map(([group, rows]) => (
            <div key={group} className="flex flex-col gap-1 border-t border-border/60 pt-3">
              <b>{group}</b>
              {rows.map(([k, v]) => <div key={k} className="grid grid-cols-[96px_minmax(0,1fr)] gap-2 text-body-lg"><span className="text-ink-muted">{k}</span><span className={v ? "break-words" : "text-ink-muted"}>{v || "Not filled yet"}</span></div>)}
            </div>
          ))}
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-10 flex items-center gap-3 border-t border-border bg-surface px-4 pb-[calc(10px+env(safe-area-inset-bottom,0px))] pt-2.5 lg:hidden">
        <div className="min-w-0 flex-1 text-body text-ink-secondary"><b className="block truncate text-body-lg text-ink">{ready ? room?.name : "Not ready yet"}</b><span className="block truncate">{summary}</span></div>
        <button type="button" disabled={!ready || sending} onClick={() => void book()} className="h-12 shrink-0 rounded-xl bg-primary px-5 font-bold text-primary-on disabled:opacity-50">{sending ? "Booking..." : "Book"}</button>
      </div>
    </>,
    true,
  );
}
