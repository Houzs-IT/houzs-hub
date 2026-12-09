import type { ReactElement } from "react";
import { CARD, FIELD, INPUT, STEP } from "./guest-booking-styles";
import type { BookingForm } from "./guest-booking";

export function GuestMeetingSection({ bookingForm, onChange }: { bookingForm: BookingForm; onChange: (next: BookingForm) => void }): ReactElement {
  return (
    <section className={CARD}>
      <div className={STEP}>3 · Meeting</div>
      <label className={FIELD}>Meeting title<input className={INPUT} placeholder="e.g. Delivery schedule review" value={bookingForm.title} onChange={(event) => onChange({ ...bookingForm, title: event.target.value })} /></label>
      <div className="flex items-center justify-between gap-3">
        <div><div className="text-ink">How many people</div><div className="text-body text-ink-muted">Including you and any visitors</div></div>
        <div className="flex h-12 items-center rounded-xl border border-border">
          <button type="button" aria-label="Fewer people" className="h-full w-12 text-heading-lg" onClick={() => onChange({ ...bookingForm, people: Math.max(1, bookingForm.people - 1) })}>−</button>
          <output className="min-w-[40px] text-center text-heading font-semibold tabular-nums">{bookingForm.people}</output>
          <button type="button" aria-label="More people" className="h-full w-12 text-heading-lg" onClick={() => onChange({ ...bookingForm, people: Math.min(200, bookingForm.people + 1) })}>+</button>
        </div>
      </div>
    </section>
  );
}
