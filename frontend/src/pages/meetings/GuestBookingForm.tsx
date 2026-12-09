import { useState, type ReactElement } from "react";
import { GuestDayPicker } from "./GuestDayPicker";
import { GuestDetailsSection } from "./GuestDetailsSection";
import { GuestMeetingSection } from "./GuestMeetingSection";
import { GuestPreviewAside } from "./GuestPreviewAside";
import { GuestRoomRows } from "./GuestRoomRows";
import { GuestShell } from "./GuestShell";
import { GuestTimeFields } from "./GuestTimeFields";
import {
  EMPTY_BOOKING_FORM, buildBookingPayload, buildBookingSummary, buildPreviewGroups, countFilledSteps, departmentsFor, findClash, isOurCompany, missingFields,
  type Booking, type BookingForm, type Company, type LinkInfo,
} from "./guest-booking";
import { CARD, STEP } from "./guest-booking-styles";
import { useBookRoom } from "./use-guest-booking-actions";
import { useDayAvailability } from "./use-day-availability";
import { useRoomTimeSelection } from "./use-room-time-selection";

type Props = { code: string; link: LinkInfo; companies: Company[]; nowMs: number; onBooked: (booking: Booking) => void };

export function GuestBookingForm({ code, link, companies, nowMs, onBooked }: Props): ReactElement {
  const [bookingForm, setBookingForm] = useState<BookingForm>(EMPTY_BOOKING_FORM);
  const [day, setDay] = useState<string | null>(null);
  const rooms = link.rooms ?? [];
  const { days, chosen, isLoadingDay, availability, reloadDay } = useDayAvailability(code, link, day, nowMs);
  const selection = useRoomTimeSelection(rooms, link.maxMinutes ?? link.length, availability);
  const { room, roomId, from, to, maxMin, setFrom, setTo } = selection;
  const { isSending, formError, clearFormError, submitBooking } = useBookRoom(code, onBooked, reloadDay);

  const departments = departmentsFor(companies, bookingForm);
  const clash = findClash({ room, from, to, rooms, people: bookingForm.people, availability });
  const missing = missingFields({ form: bookingForm, departments, room, from, to, maxMinutes: maxMin, availability, hasClash: clash !== null });
  const isReady = missing.length === 0;
  const summary = buildBookingSummary({ isReady, room, from, to, chosen, missing });

  const handlePickDay = (dayKey: string): void => { setDay(dayKey); setFrom(null); setTo(null); clearFormError(); };
  const handleBook = (): void => {
    if (!isReady || !room || from === null || to === null || !chosen) return;
    void submitBooking(buildBookingPayload({ form: bookingForm, roomId: room.id, day: chosen, from, to }), chosen);
  };

  return (
    <GuestShell isWide>
      <div>
        <h1 className="text-display-lg font-bold [text-wrap:balance]">Book a meeting room</h1>
        <p className="text-ink-secondary">{link.name}. Pick a day, a room and a time. You are confirmed straight away.</p>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          <GuestDetailsSection bookingForm={bookingForm} onChange={setBookingForm} companies={companies} departments={departments} isOurCompany={isOurCompany(bookingForm)} audience={link.audience} />
          <section className={CARD}>
            <div className={STEP}>2 · Pick a room and time</div>
            <GuestDayPicker days={days} chosen={chosen} nowMs={nowMs} onPickDay={handlePickDay} />
            <GuestRoomRows rooms={rooms} room={room} roomId={roomId} from={from} to={to} people={bookingForm.people} isLoadingDay={isLoadingDay} availability={availability} onPickRoom={selection.pickRoom} onBarPointerDown={selection.handleBarPointerDown} onBarPointerMove={selection.handleBarPointerMove} onBarPointerEnd={selection.handleBarPointerEnd} />
            <GuestTimeFields room={room} from={from} to={to} maxMin={maxMin} clash={clash} availability={availability} onFromChange={setFrom} onToChange={setTo} onRoomChange={selection.setRoomId} />
          </section>
          <GuestMeetingSection bookingForm={bookingForm} onChange={setBookingForm} />
          {formError && <p className="rounded-xl bg-warning-bg px-3.5 py-2.5 text-warning-text">{formError}</p>}
          <div className="hidden flex-col gap-2 lg:flex">
            <button type="button" disabled={!isReady || isSending} onClick={handleBook} className="h-14 rounded-xl bg-primary text-title-lg font-bold text-primary-on disabled:opacity-50">{isSending ? "Booking..." : "Book room"}</button>
            <p className="text-center text-body text-ink-muted">{summary}</p>
          </div>
        </div>
        <GuestPreviewAside filledCount={countFilledSteps({ form: bookingForm, departments, room, from, to })} groups={buildPreviewGroups({ form: bookingForm, room, chosen, from, to })} />
      </div>
      <div className="fixed inset-x-0 bottom-0 z-10 flex items-center gap-3 border-t border-border bg-surface px-4 pb-[calc(10px+env(safe-area-inset-bottom,0px))] pt-2.5 lg:hidden">
        <div className="min-w-0 flex-1 text-body text-ink-secondary"><b className="block truncate text-body-lg text-ink">{isReady ? room?.name : "Not ready yet"}</b><span className="block truncate">{summary}</span></div>
        <button type="button" disabled={!isReady || isSending} onClick={handleBook} className="h-12 shrink-0 rounded-xl bg-primary px-5 font-bold text-primary-on disabled:opacity-50">{isSending ? "Booking..." : "Book"}</button>
      </div>
    </GuestShell>
  );
}
