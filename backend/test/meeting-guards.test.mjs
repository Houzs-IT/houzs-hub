import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const readSource = (path) => fs.readFileSync(new URL(path, import.meta.url), "utf8");
const bodyOf = (source, start) => {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `${start} is missing`);
  const rest = source.slice(from);
  return rest.slice(0, rest.search(/\r?\n\}\)?;?\r?\n/));
};

test("the guest daily limit locks email before phone, then counts", () => {
  const limit = bodyOf(readSource("../src/services/meetings/guest-booking.ts"), "async function hasReachedDailyLimit(");
  const emailLock = limit.indexOf("hub-meeting-guest:");
  const phoneLock = limit.indexOf("hub-meeting-guest-phone:");
  const count = limit.indexOf("count(*)");
  assert.ok(emailLock >= 0 && phoneLock > emailLock, "email is locked first so two bookings cannot deadlock");
  assert.ok(count > phoneLock, "the count runs after both locks");
  assert.match(limit, /guestBookingsPerDay/, "the limit comes from MEETING_LIMITS");
});

test("both guest paths check the daily limit inside their transaction, before the insert", () => {
  const guestBooking = readSource("../src/services/meetings/guest-booking.ts");
  for (const [start, insertCall] of [["async function bookGuestRoom(", "insertRoomBooking(tx,"], ["async function bookGuestSlot(", "INSERT INTO meetings"]]) {
    const book = bodyOf(guestBooking, start);
    const transaction = book.indexOf("db.transaction(");
    const check = book.indexOf("hasReachedDailyLimit(tx, guest)");
    const insert = book.indexOf(insertCall);
    assert.ok(transaction >= 0 && check > transaction, `${start} checks the limit inside the transaction`);
    assert.ok(insert > check, `${start} inserts only after the limit check`);
  }
});

test("a link that tells nobody does not ping its maker on booking, reminder or guest cancel", () => {
  const guestBooking = readSource("../src/services/meetings/guest-booking.ts");
  assert.match(bodyOf(guestBooking, "async function insertRoomBooking("), /if \(isAnyoneTold\) await notify\(/);
  assert.match(bodyOf(guestBooking, "async function bookGuestRoom("), /hosts: isAnyoneTold \? hosts : \[\]/, "no host notice email");
  assert.match(bodyOf(readSource("../src/services/meetings/meeting-mail.ts"), "export async function sendDueReminders("), /cardinality\(l\.host_keys\) = 0/, "no reminder");
  const cancel = bodyOf(readSource("../src/services/meetings/cancel-meeting.ts"), "export async function cancelMeeting(");
  assert.equal(cancel.match(/isLinkTellingSomeone\(/g)?.length, 2, "no cancel notice or email");
});

test("create and edit refuse an online meeting with no join link", () => {
  const bookings = readSource("../src/routes/sys/meetings/bookings.ts");
  const guard = bodyOf(bookings, "function missingJoinLinkError(");
  assert.match(guard, /draft\.roomId !== null \|\| draft\.videoUrl/, "a room or a link is enough");
  for (const route of ['router.post("/meetings", ', 'router.patch("/meetings/:id{[0-9]+}", ']) {
    const handler = bodyOf(bookings, route);
    const fill = handler.indexOf("fillMeetLink(");
    const check = handler.indexOf("missingJoinLinkError(meetingDraft, meet.meetError)");
    const save = Math.max(handler.indexOf("createMeetings("), handler.indexOf("updateMeeting("));
    assert.ok(fill >= 0 && check > fill, `${route} checks after Meet had its chance to make a link`);
    assert.ok(save > check, `${route} checks before saving`);
  }
});

test("a guest link shows and accepts only the companies of the ERP that made it", () => {
  const page = bodyOf(readSource("../src/routes/sys/meetings/public.ts"), 'router.get("/public/links/:code", ');
  assert.match(page, /FROM meeting_people WHERE active AND system_code = \$\{link\.created_in\}/, "the company list is the link's own ERP only");
  const known = bodyOf(readSource("../src/services/meetings/guest-booking.ts"), "async function isKnownStaffCompany(");
  assert.match(known, /FROM meeting_people WHERE active AND system_code = \$\{systemCode\}/, "a staff link checks the company against the same ERP");
  assert.match(readSource("../src/services/meetings/guest-booking.ts"), /isKnownStaffCompany\(db, link\.created_in, guest\.company\)/);
});

test("a guest room booking locks and checks the hosts, so it cannot double book them", () => {
  const insert = bodyOf(readSource("../src/services/meetings/guest-booking.ts"), "async function insertRoomBooking(");
  const roomLock = insert.indexOf("lockRoom(tx, roomId)");
  const hostLock = insert.indexOf("lockPeople(tx, hosts)");
  const check = insert.indexOf("conflictsIn(busy, rooms, { id: null, start, end, roomId, people: hosts }, now)");
  const busyHost = insert.indexOf("conflict.people.length");
  const save = insert.indexOf("INSERT INTO meetings");
  assert.ok(roomLock >= 0 && hostLock > roomLock, "hosts are locked after the room, as save-meeting does");
  assert.ok(check > hostLock, "the conflict check sees the hosts' meetings, after the locks");
  assert.ok(busyHost > check && save > busyHost, "a busy host is refused before the insert");
});

test("a guest slot booking locks the hosts before it picks a free one", () => {
  const book = bodyOf(readSource("../src/services/meetings/guest-booking.ts"), "async function bookGuestSlot(");
  const roomLock = book.indexOf("lockRoom(tx, lockedRoomId)");
  const hostLock = book.indexOf("lockPeople(tx, link.host_keys)");
  const pick = book.indexOf("guestSlots(tx, link");
  assert.ok(roomLock >= 0 && hostLock > roomLock && pick > hostLock, "rooms, then hosts, are locked before the free host is picked");
});

test("an opened meeting file keeps its type only for png, jpeg and pdf; HTML and SVG download", () => {
  const types = readSource("../../frontend/src/pages/meetings/viewable-type.ts");
  for (const type of ["image/png", "image/jpeg", "application/pdf"]) assert.match(types, new RegExp(`"${type.replace("/", "\\/")}"`));
  for (const type of ["text/html", "image/svg+xml", "application/octet-stream"]) assert.doesNotMatch(types, new RegExp(`"${type.replace("/", "\\/")}"`));
});
