# Meeting rooms

Meeting rooms, meetings, guest booking links and a shared staff directory all live **once, in the hub**. Every ERP shows them on its own Meetings page, but the data and the rules are here.

## Who calls what

| Caller | Endpoint | How the person is identified |
|---|---|---|
| An ERP's backend | `/api/v1/sys/meetings/*` (with its hub API key) | Headers sent by the ERP (below) |
| IT staff on the hub portal | `/api/v1/meetings/*` (`backend/src/routes/portal/meetings.ts`) | Their portal sign-in |
| A guest with a booking link | `/api/v1/public/meetings/*`, or through an ERP with `X-Reporter-Id: guest` | Nobody: only `/public/*` routes are allowed |

### Headers an ERP sends

The ERP vouches for the person who is using it:

| Header | Meaning |
|---|---|
| `X-Reporter-Id` | The person's user id in that ERP (`guest` for guest pages) |
| `X-Person-Name`, `X-Person-Email` | Their name and email |
| `X-Person-Company`, `X-Person-Department` | Their company and department |
| `X-Can-Manage-Rooms: 1` | They hold the ERP's "Manage meeting rooms" permission |

A person is the same person across every system: they are matched by email, or by `<system>:<id>` when there is no email.

`PUT /directory` takes the ERP's whole staff list, so people in other companies can be invited. Once a person is in the directory, only this list changes their email address or switches them back on. The headers above never do.

### IT Support's own Meetings page

IT staff book on the portal's **Meetings** page. The page code in `frontend/src/pages/meetings/` is the same as Houzs ERP's; `kit.tsx` holds the few app pieces it needs.

`/api/v1/meetings/*` runs the same routes as `/api/v1/sys/meetings/*`, but the person comes from the sign-in, not from headers:

- System `IT`, company `Houzs IT`, department `IT`.
- Room rights come from the **Manage meeting rooms** permission on the Roles page.
- Any person headers sent by the browser are ignored.
- Opening the page adds every active portal user to the directory, so the ERPs can invite them.
- A guest link made here opens at `/book/:code` on the portal.

## Booking rules

Every rule lives in `backend/src/services/meetings/index.ts`:

- A person or a room can't be double-booked.
- Each room has a gap it needs between meetings.
- Rooms have closed dates, opening days and opening hours.
- Each room has a longest allowed booking and a limit on how far ahead you can book.

### Two people booking the same slot at once

Saving a booking locks:

1. **The room's row** (`SELECT ... FOR UPDATE`), so two people taking the same room slot at the same moment get one booking and one refusal.
2. **Each person in the meeting** (`lockPeople`, one advisory lock per person, always taken in the same order), so two bookings that share a person can't both pass the clash check. This matters for online meetings, which have no room to lock.

### Who can see what

- **The time slot** of a room booking shows on everyone's room calendar, with who booked it. Someone outside the meeting sees the title as "Booked".
- **Everything else** (title, people, guest, video link, files, notes and history) is only for the people in the meeting: organiser, booker and attendees. A "can't book" reply follows the same rule: it says when someone is busy, not with what or in which meeting. "Find a time" asks `GET /busy`, which answers with busy times only (so someone who compares them with the room calendar can still work out who is probably in a booked slot; that is the price of finding a common time). The change history a room manager can open follows it too. The rule is `mayReadMeetingContent` / `inMeetingSql`, the same rule that decides who may add files.
- **Email addresses** in the staff directory go only to their owner. Colleagues are picked by name, and invitations use the stored address. The organiser sees which colleague an email went to by name.
- `backend/test/meeting-access.test.mjs` and `backend/test/meeting-privacy.test.mjs` pin these rules.
- On a phone, the calendar for today names the rooms that are free now: open that day and hour, not on a closed date, and no booking (with the gap the room needs) over this minute. The line shows only once the meetings of today have arrived.

## Guest booking links

The person with the link picks the day, the room and the time range.

| Call | Returns or takes |
|---|---|
| `GET /public/links/:code` | The link's rooms, and our company and department names |
| `GET /public/links/:code/day?day=` | Each room's taken times, with **no** titles or people |
| `POST /public/links/:code/book` | Takes `roomId`, `start`, `end`, `title`, `people`, company and department |

Link settings:

- `length_min` is the longest booking allowed.
- Hosts are only the people who get told about bookings. The list may be empty.
- `audience` is `anyone` or `staff`. With `staff`, the company must be one of ours.
- A link made with no rooms, days or hours (the portals' dialog sends none) offers **every** room, including rooms added later. Each room still keeps its own opening days and hours, and guests can't book outside them.

The older fixed-length `/slots` shape still works for pages not yet updated.

## Google Meet links

With the `GOOGLE_SERVICE_ACCOUNT_JSON` secret set, choosing Google Meet creates the link automatically, owned by `GOOGLE_MEET_OWNER` (`backend/wrangler.toml`). The host is usually not in the call, so the space is **open**: anyone with the link joins without knocking, outside guests included. Without the key, people paste a Meet link by hand. Invitations go out through each ERP's own Mail Center; the hub sends no meeting email. Code: `backend/src/services/meetings/google-meet.ts`.

## Testing the whole flow locally

Against the local Docker database (never the live one), issue two keys first, then run:

```bash
node backend/scripts/meetings-e2e.mjs <HC key> <HK key>
```

Add `<IT login> <IT password>` at the end to also check IT Support's own Meetings page.
