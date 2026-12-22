// Never run against production: needs `wrangler dev --port 8799` and the throwaway Postgres from the README.
const [HC, HK, IT_LOGIN, IT_PASSWORD] = process.argv.slice(2);
const PORT = process.env.HUB_PORT ?? "8799";
const BASE = `http://127.0.0.1:${PORT}/api/v1/sys/meetings`;
let fails = 0;
const check = (condition, message) => { console.log(`${condition ? "PASS" : "FAIL"} ${message}`); if (!condition) fails++; };
const call = async (key, who, method, path, body, extra = {}) => {
  const requestHeaders = { Authorization: `Bearer ${key}`, "X-Reporter-Id": who.id, "Content-Type": "application/json", ...extra };
  if (who.name) Object.assign(requestHeaders, { "X-Person-Name": who.name, "X-Person-Email": who.email ?? "", "X-Person-Company": who.company ?? "", "X-Person-Department": who.dept ?? "" });
  const response = await fetch(BASE + path, { method, headers: requestHeaders, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await response.json(); } catch {}
  return { status: response.status, j };
};
const lim = { id: "1", name: "Lim", email: "lim@example.com", company: "Houzs Century", dept: "Management" };
const hana = { id: "2", name: "Hana", email: "hana@example.com", company: "Houzs Century", dept: "Operation" };
const ivy = { id: "77", name: "Ivy", email: "ivy@example.com", company: "Hookka", dept: "Purchasing" };
const roomManagerHeaders = { "X-Can-Manage-Rooms": "1" };

const malaysiaNow = new Date(Date.now() + 8 * 3600e3); let daysUntilTuesday = (9 - malaysiaNow.getUTCDay()) % 7 || 7;
const day = new Date(Date.UTC(malaysiaNow.getUTCFullYear(), malaysiaNow.getUTCMonth(), malaysiaNow.getUTCDate() + daysUntilTuesday)).toISOString().slice(0, 10);
const T = (hour, minute = 0) => `${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+08:00`;

let response = await call(HC, { id: "system" }, "PUT", "/directory", { people: [
  { id: "1", name: "Lim", email: "lim@example.com", company: "Houzs Century", department: "Management" },
  { id: "2", name: "Hana", email: "hana@example.com", company: "Houzs Century", department: "Operation" },
  { id: "3", name: "Dexon", email: "", company: "Houzs Century", department: "Operation" } ] });
check(response.status === 200 && response.j.received === 3, `directory push (${response.status} ${JSON.stringify(response.j)})`);
response = await call(HK, { id: "system" }, "PUT", "/directory", { people: [{ id: "77", name: "Ivy", email: "IVY@example.com", company: "Hookka", department: "Purchasing" }] });
check(response.status === 200, "directory push from Hookka");

response = await call(HC, hana, "POST", "/rooms", { name: "Boardroom", seats: 12 });
check(response.status === 403, "room add refused without Manage meeting rooms");
response = await call(HC, lim, "POST", "/rooms", { name: "Boardroom", location: "Head office", floor: "Level 2", seats: 12, equipment: ["TV", "Video call"], days: [1,2,3,4,5,6], openFrom: 9, openTo: 18, bufferMin: 15, maxHours: 4, advanceDays: 90 }, roomManagerHeaders);
check(response.status === 201, `room added (${response.status})`); const boardroom = response.j.id;
response = await call(HC, lim, "POST", "/rooms", { name: "Room 1", location: "Head office", seats: 6, closures: [{ from: day, to: day, reason: "repaint" }] }, roomManagerHeaders);
const room1 = response.j.id;

response = await call(HC, lim, "GET", "/bootstrap");
check(response.status === 200 && response.j.rooms.length === 2 && response.j.people.some((p) => p.key === "ivy@example.com") && response.j.people.some((p) => p.key === "HC:3"), `bootstrap: rooms + directory across systems (${response.j?.people?.length} people)`);

response = await call(HC, lim, "POST", "/meetings", { title: "Weekly sales review", start: T(10), end: T(11), roomId: boardroom, attendees: ["hana@example.com", "ivy@example.com"] });
check(response.status === 201 && response.j.created === 1, `booked meeting (${response.status} ${JSON.stringify(response.j)})`); const weeklyReviewMeetingId = response.j.ids?.[0];

response = await call(HK, ivy, "POST", "/meetings", { title: "Supplier call", start: T(10, 30), end: T(11, 30), attendees: [] });
check(response.status === 409 && response.j.conflict.people.length === 1 && response.j.conflict.people[0].key === "ivy@example.com", `person busy blocked from another ERP (${response.status})`);

response = await call(HC, hana, "POST", "/meetings", { title: "Ops", start: T(11, 5), end: T(11, 45), roomId: boardroom, attendees: [] });
check(response.status === 409 && response.j.conflict.room, `15-minute gap after a booking is enforced (${response.status})`);

response = await call(HC, hana, "POST", "/meetings", { title: "Ops", start: T(12), end: T(13), roomId: room1, attendees: [] });
check(response.status === 409 && response.j.conflict.rules.some((x) => x.includes("closed")), `closed date blocks (${JSON.stringify(response.j?.conflict?.rules)})`);

response = await call(HC, hana, "POST", "/meetings", { title: "Long", start: T(12), end: T(17, 30), roomId: boardroom, attendees: [] });
check(response.status === 409 && response.j.conflict.rules.some((x) => x.includes("at most 4 hours")), "max hours rule");

response = await call(HC, hana, "POST", "/meetings", { title: "Clash", start: T(10, 15), end: T(10, 45), roomId: boardroom, attendees: [] });
check(response.status === 409 && response.j.suggestTime, `room taken gives a suggested time (${response.j?.suggestTime})`);

response = await call(HK, ivy, "GET", "/mine");
check(response.status === 200 && response.j.meetings.some((m) => m.id === weeklyReviewMeetingId) && response.j.notifications.some((n) => n.text.includes("Lim invited you")), "Ivy (Hookka) sees the invite and the notification");

response = await call(HC, hana, "PATCH", `/meetings/${weeklyReviewMeetingId}`, { start: T(14), end: T(15) });
check(response.status === 403, "only the organiser can move it");
response = await call(HC, lim, "PATCH", `/meetings/${weeklyReviewMeetingId}`, { start: T(14), end: T(15) });
check(response.status === 200 && response.j.changed === 1, `organiser moved it (${response.status} ${JSON.stringify(response.j)})`);
response = await call(HC, lim, "GET", `/meetings/${weeklyReviewMeetingId}`);
check(response.j.history.length >= 2 && response.j.history.some((h) => h.text.startsWith("moved it")), "history recorded");

response = await call(HC, lim, "POST", "/meetings", { title: "Stand-up", start: T(9), end: T(9, 30), roomId: boardroom, attendees: ["hana@example.com"], repeat: "daily", repeatUntil: day.slice(0, 8) + String(Number(day.slice(8)) + 3).padStart(2, "0") });
check(response.status === 201 && response.j.created >= 3, `repeat series (${JSON.stringify(response.j)})`);

response = await call(HC, lim, "POST", "/links", { name: "Showroom visits", rooms: [boardroom], length: 60, days: [0,1,2,3,4,5,6], from: 10, to: 17, hosts: ["lim@example.com"], until: null });
check(response.status === 201, "guest link created with no end date"); const code = response.j.code;
response = await call(HC, { id: "guest" }, "GET", "/calendar?from=" + encodeURIComponent(T(0)) + "&to=" + encodeURIComponent(T(23)));
check(response.status === 403, "guest cannot read the calendar");
response = await call(HC, { id: "guest" }, "GET", `/public/links/${code}/slots?day=${day}`);
check(response.status === 200 && response.j.slots.length > 0 && !response.j.slots.some((s) => s.start === new Date(T(14)).toISOString()), `guest slots skip taken times (${response.j?.slots?.length})`);
const slot = response.j.slots[0];
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code}/book`, { start: slot.start, name: "Mr Lee", phone: "+60 12-345 6789", email: "lee@example.com" });
check(response.status === 201 && response.j.token, `guest booked (${response.status})`); const token = response.j.token;
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code}/book`, { start: slot.start, name: "Other", phone: "1", email: "x@example.com" });
check(response.status === 409, "same slot cannot be taken twice");
response = await call(HC, { id: "guest" }, "GET", `/public/bookings/${token}`);
check(response.status === 200 && response.j.booking.room === "Boardroom", "guest sees own booking");
response = await call(HC, { id: "guest" }, "POST", `/public/bookings/${token}/cancel`);
check(response.status === 200, "guest cancelled");

response = await call(HC, lim, "POST", "/links", { name: "Visitors", rooms: [boardroom, room1], length: 120, days: [0,1,2,3,4,5,6], from: 8, to: 20, hosts: [], until: null, audience: "anyone" });
check(response.status === 201, `link with no hosts accepted (${response.status} ${JSON.stringify(response.j)})`); const code2 = response.j.code;
response = await call(HC, { id: "guest" }, "GET", `/public/links/${code2}`);
check(response.status === 200 && response.j.link.rooms.length === 2 && response.j.link.maxMinutes === 120 && response.j.link.audience === "anyone" && response.j.companies.some((x) => x.name === "Hookka" && x.departments.includes("Purchasing")), "guest gets the rooms, the longest booking and our company / department names");
check(!JSON.stringify(response.j).includes("lim@example.com") && !JSON.stringify(response.j).includes("Lim"), "no person's name or email reaches the guest");
const dayB = new Date(Date.parse(day) + 86400e3).toISOString().slice(0, 10); // room1 is open that day (closed on `day`)
const TB = (hour, minute = 0) => `${dayB}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+08:00`;
response = await call(HC, { id: "guest" }, "GET", `/public/links/${code2}/day?day=${day}`);
const boardroomDay = response.j?.rooms?.find((x) => x.id === boardroom), room1Day = response.j?.rooms?.find((x) => x.id === room1);
check(response.status === 200 && response.j.open && boardroomDay.busy.length > 0 && !JSON.stringify(response.j).includes("Weekly") && room1Day.closed === "repaint", `day view: busy times without titles, closed room marked (${JSON.stringify(room1Day)})`);
const guestDetails = { name: "Ms Tan", phone: "+60 11-222 3333", email: "tan@abc.example", company: "ABC Trading", department: "", title: "Supplier intro", people: 4 };
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code2}/book`, { ...guestDetails, roomId: room1, start: TB(10), end: TB(11, 30) });
check(response.status === 201 && response.j.token && response.j.booking.room.name === "Room 1", `guest picked room and range (${response.status} ${JSON.stringify(response.j)})`); const token2 = response.j.token;
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code2}/book`, { ...guestDetails, email: "other@abc.example", phone: "9", roomId: room1, start: TB(11), end: TB(12) });
check(response.status === 409 && /taken/.test(response.j.error), `overlap refused with a sentence (${response.j?.error})`);
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code2}/book`, { ...guestDetails, email: "b@abc.example", phone: "8", roomId: room1, start: TB(13), end: TB(15, 30) });
check(response.status === 400 && /at most 2 hours/.test(response.j.error), `longer than the link allows is refused (${response.j?.error})`);
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code2}/book`, { ...guestDetails, email: "c@abc.example", phone: "7", people: 9, roomId: room1, start: TB(13), end: TB(14) });
check(response.status === 400 && /seats 6/.test(response.j.error), `too many people for the room is refused (${response.j?.error})`);
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code2}/book`, { ...guestDetails, email: "d@abc.example", phone: "6", title: "", roomId: room1, start: TB(13), end: TB(14) });
check(response.status === 400 && /title/.test(response.j.error), "a title is required");
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code2}/book`, { ...guestDetails, email: "e@abc.example", phone: "5", roomId: room1, start: TB(7), end: TB(8) });
check(response.status === 400 && /open 8:00 to 20:00/.test(response.j.error), `outside the link's hours is refused (${response.j?.error})`);
response = await call(HC, { id: "guest" }, "GET", `/public/bookings/${token2}`);
check(response.status === 200 && response.j.booking.title === "Supplier intro" && response.j.booking.people === 4, "guest sees their own booking with title and people");
response = await call(HC, lim, "GET", `/calendar?from=${encodeURIComponent(TB(0))}&to=${encodeURIComponent(TB(23))}`);
check(response.j.meetings.some((m) => m.title === "Supplier intro" && m.guest?.company === "ABC Trading"), "staff see the guest booking with the company on the calendar");
response = await call(HC, lim, "POST", "/links", { name: "Staff without ERP", rooms: [room1], length: 60, days: [0,1,2,3,4,5,6], from: 8, to: 20, hosts: ["lim@example.com"], until: null, audience: "staff" });
const code3 = response.j.code;
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code3}/book`, { ...guestDetails, email: "f@abc.example", phone: "4", roomId: room1, start: TB(12), end: TB(13) });
check(response.status === 400 && /for our staff/.test(response.j.error), "staff-only link refuses an outside company");
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code3}/book`, { ...guestDetails, email: "g@abc.example", phone: "3", company: "Hookka", department: "Purchasing", roomId: room1, start: TB(12), end: TB(13) });
check(response.status === 201, `staff-only link takes one of our companies (${response.status} ${JSON.stringify(response.j)})`);
response = await call(HC, lim, "GET", "/mine");
check(response.j.notifications.some((n) => n.text.includes("booked Room 1 through the link Staff without ERP")), "the link's host is told");
response = await call(HC, lim, "POST", "/links", { until: null });
check(response.status === 201, `link with nothing preset accepted (${response.status} ${JSON.stringify(response.j)})`); const code4 = response.j.code;
response = await call(HC, { id: "guest" }, "GET", `/public/links/${code4}`);
check(response.status === 200 && response.j.link.rooms.length === 2 && response.j.link.name.startsWith("Booking link") && response.j.link.rooms.find((x) => x.id === boardroom)?.openFrom === 9, "it offers every room with its own opening hours, and gets a default name");
response = await call(HC, { id: "guest" }, "GET", `/public/links/${code4}/day?day=${dayB}`);
const bdB = response.j.rooms.find((x) => x.id === boardroom);
check(bdB.from === 9 * 60 && bdB.to === 18 * 60 && bdB.closed === null, `day view gives the room's own window (${bdB.from}-${bdB.to})`);
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code4}/book`, { ...guestDetails, email: "h@abc.example", phone: "2", roomId: boardroom, start: TB(18), end: TB(19) });
check(response.status === 400 && /open 9:00 to 18:00/.test(response.j.error), `a guest cannot book outside the room's hours (${response.j?.error})`);
response = await call(HC, { id: "guest" }, "POST", `/public/links/${code4}/book`, { ...guestDetails, email: "i@abc.example", phone: "1", roomId: boardroom, start: TB(15), end: TB(16) });
check(response.status === 201, `and can inside them (${response.status} ${JSON.stringify(response.j)})`);

response = await call(HC, lim, "POST", `/meetings/${weeklyReviewMeetingId}/end`);
check(response.status === 200, "organiser ended it (future meeting ends at once)");
response = await call(HC, lim, "GET", "/calendar?from=" + encodeURIComponent(T(0)) + "&to=" + encodeURIComponent(T(23)));
check(response.status === 200 && response.j.meetings.find((m) => m.id === weeklyReviewMeetingId)?.status === "ended", "calendar shows it ended");
response = await call(HC, lim, "GET", "/log", undefined, roomManagerHeaders);
check(response.status === 200 && response.j.log.length >= 3, "change log");

const both = await Promise.all([
  call(HC, hana, "POST", "/meetings", { title: "Race A", start: T(16), end: T(17), roomId: room1, attendees: [] }),
  call(HC, lim, "POST", "/meetings", { title: "Race B", start: T(16), end: T(17), roomId: room1, attendees: [] }),
]);
// room1 is closed that day, so use the next day instead for the race.
const day2 = new Date(Date.parse(day) + 86400e3).toISOString().slice(0, 10);
const T2 = (hour) => `${day2}T${String(hour).padStart(2, "0")}:00:00+08:00`;
const race = await Promise.all([
  call(HC, hana, "POST", "/meetings", { title: "Race A", start: T2(16), end: T2(17), roomId: room1, attendees: [] }),
  call(HC, { ...lim }, "POST", "/meetings", { title: "Race B", start: T2(16), end: T2(17), roomId: room1, attendees: [] }),
]);
check(race.filter((x) => x.status === 201).length === 1 && race.filter((x) => x.status === 409).length === 1, `simultaneous saves: one wins (${race.map((x) => x.status)})`);

const day3 = new Date(Date.parse(day) + 2 * 86400e3).toISOString().slice(0, 10);
const T3 = (hour) => `${day3}T${String(hour).padStart(2, "0")}:00:00+08:00`;
response = await call(HC, lim, "POST", "/meetings", { title: "Private pay talk", start: T3(19), end: T3(20), attendees: ["ivy@example.com"] });
check(response.status === 201, `online meeting booked (${response.status} ${JSON.stringify(response.j).slice(0, 300)})`); const onlineMeetingId = response.j?.ids?.[0];
response = await call(HC, lim, "POST", "/meetings", { title: "Room talk", start: T3(14), end: T3(15), roomId: boardroom, attendees: [] });
const roomMeetingId = response.j?.ids?.[0];
const calendarTitles = async (key, who) => (await call(key, who, "GET", `/calendar?from=${encodeURIComponent(T3(0))}&to=${encodeURIComponent(T3(23))}`)).j?.meetings?.map((m) => m.title) ?? [];
check((await calendarTitles(HC, lim)).includes("Private pay talk"), "the organiser sees the online meeting");
check((await calendarTitles(HK, ivy)).includes("Private pay talk"), "an invited person in another ERP sees it");
const hanaSees = await calendarTitles(HC, hana);
check(!hanaSees.includes("Private pay talk") && hanaSees.includes("Room talk"), `others do not see it, but do see room bookings (${hanaSees})`);
check((await call(HC, hana, "GET", `/meetings/${onlineMeetingId}`)).status === 404, "others cannot open it by id");
check((await call(HK, ivy, "GET", `/meetings/${onlineMeetingId}`)).status === 200, "an invited person can open it");
check((await call(HC, hana, "GET", `/meetings/${roomMeetingId}`)).status === 200, "a room booking opens for anyone");
response = await call(HC, hana, "POST", "/meetings", { title: "Hana and Ivy", start: T3(19), end: T3(20), attendees: ["ivy@example.com"] });
check(response.status === 409, `a private meeting still makes its people busy (${response.status})`);

// Google Meet links need GOOGLE_* pointed at a stand-in (see README); without a key the window says to paste one.
response = await call(HC, lim, "GET", "/bootstrap");
if (response.j?.meetConnected) {
  response = await call(HC, lim, "POST", "/meet-link");
  check(response.status === 200 && /^https:\/\/meet\.google\.com\//.test(response.j?.url ?? ""), `Create Meet link returns a Meet URL (${response.status} ${response.j?.url ?? response.j?.error})`);
  const again = await call(HC, lim, "POST", "/meet-link");
  check(again.j?.url && again.j.url !== response.j?.url, "each click gives a new link");
} else {
  response = await call(HC, lim, "POST", "/meet-link");
  check(response.status === 409, `without a Google key the window is told to paste a link (${response.status})`);
}

response = await call(HC, hana, "POST", "/links", { name: "No hosts", hosts: [], until: null, audience: "anyone" });
const codeN = response.j?.code;
const dayN = new Date(Date.parse(day) + 3 * 86400e3).toISOString().slice(0, 10);
response = await call(HC, { id: "guest" }, "POST", `/public/links/${codeN}/book`, { name: "Mr Ong", phone: "+60 13-111 2222", email: "ong@xyz.example", company: "XYZ", department: "", title: "Visit", people: 2, roomId: boardroom, start: `${dayN}T10:00:00+08:00`, end: `${dayN}T11:00:00+08:00` });
const guestBookingId = response.j?.booking?.id;
check(response.status === 201, `guest books on a host-less link (${response.status} ${response.j?.error ?? ""})`);
response = await call(HC, hana, "GET", "/mine");
check(response.j?.notifications?.some((n) => /booked .* through the link No hosts/.test(n.text)), "the link maker is told");
response = await call(HC, hana, "POST", `/meetings/${guestBookingId}/cancel`, {});
check(response.status === 200, `the link maker can cancel the guest booking (${response.status} ${response.j?.error ?? ""})`);

{
  const dayF = new Date(Date.parse(day) + 9 * 86400e3).toISOString().slice(0, 10);
  response = await call(HC, lim, "POST", "/meetings", { title: "File check", start: `${dayF}T10:00:00+08:00`, end: `${dayF}T11:00:00+08:00`, roomId: boardroom, attendees: ["hana@example.com"] });
  const fileMeetingId = response.j?.ids?.[0];
  const form = new FormData();
  form.append("files", new Blob(["agenda line 1\nagenda line 2"], { type: "text/plain" }), "agenda.txt");
  const upload = await fetch(`${BASE}/meetings/${fileMeetingId}/files`, { method: "POST", headers: { Authorization: `Bearer ${HC}`, "X-Reporter-Id": lim.id, "X-Person-Name": lim.name, "X-Person-Email": lim.email }, body: form });
  const uploadJson = await upload.json().catch(() => ({}));
  check(upload.status === 201 && uploadJson.files?.[0]?.file_name === "agenda.txt", `a file is attached (${upload.status} ${JSON.stringify(uploadJson).slice(0, 120)})`);
  response = await call(HC, hana, "GET", `/meetings/${fileMeetingId}`);
  const agendaFile = response.j?.files?.find((x) => x.file_name === "agenda.txt");
  check(Boolean(agendaFile), "the meeting lists the file");
  // Every ERP sends the X-Person-* headers on every call (the person key is their email); so does this check.
  const download = await fetch(`${BASE}/meetings/${fileMeetingId}/files/${agendaFile?.id}`, { headers: { Authorization: `Bearer ${HC}`, "X-Reporter-Id": hana.id, "X-Person-Name": hana.name, "X-Person-Email": hana.email } });
  check(download.status === 200 && (await download.text()) === "agenda line 1\nagenda line 2" && /attachment/.test(download.headers.get("content-disposition") ?? ""), `the file downloads unchanged (${download.status})`);
  response = await call(HK, ivy, "GET", `/meetings/${fileMeetingId}`);
  check(response.status === 200 && response.j?.files?.length === 0 && response.j?.history?.length === 0 && response.j?.meeting?.notes === null, `outside the meeting: the room slot, no files / history / notes (${response.status})`);
  const dlOut = await fetch(`${BASE}/meetings/${fileMeetingId}/files/${agendaFile?.id}`, { headers: { Authorization: `Bearer ${HK}`, "X-Reporter-Id": ivy.id, "X-Person-Name": ivy.name, "X-Person-Email": ivy.email } });
  check(dlOut.status === 404, `outside the meeting: the file does not download (${dlOut.status})`);
  const oversizeForm = new FormData();
  oversizeForm.append("files", new Blob([new Uint8Array(26 * 1024 * 1024)]), "too-oversizeForm.bin");
  const oversizeUpload = await fetch(`${BASE}/meetings/${fileMeetingId}/files`, { method: "POST", headers: { Authorization: `Bearer ${HC}`, "X-Reporter-Id": lim.id, "X-Person-Name": lim.name, "X-Person-Email": lim.email }, body: oversizeForm });
  check(oversizeUpload.status === 413, `a file over 25 MB is refused (${oversizeUpload.status})`);
}

{
  const claim = async (key, who) => (await call(key, who, "POST", "/mail/claim", {})).j?.mail ?? [];
  const report = async (key, who, results) => (await call(key, who, "POST", "/mail/results", { results })).j;
  await claim(HC, lim);
  await claim(HK, ivy);
  const dayM = new Date(Date.parse(day) + 4 * 86400e3).toISOString().slice(0, 10);
  response = await call(HC, lim, "POST", "/meetings", { title: "Mail check", start: `${dayM}T16:00:00+08:00`, end: `${dayM}T17:00:00+08:00`, attendees: ["hana@example.com"], reminders: [{ min: 15, ch: ["erp", "email"] }] });
  const mid = response.j?.ids?.[0];
  response = await call(HK, ivy, "POST", "/meetings", { title: "Hookka mail", start: `${dayM}T09:00:00+08:00`, end: `${dayM}T09:30:00+08:00`, attendees: ["lim@example.com"] });
  let box = await claim(HC, lim);
  const invitation = box.find((m) => m.subject.startsWith("Invitation: Mail check") && m.to.includes("hana@example.com"));
  check(Boolean(invitation) && /<table/.test(invitation.html) && invitation.from === "Houzs Meetings <hello@houzscentury.com>" && invitation.text.length > 0, `Houzs ERP collects the invitation, formatted, from hello@ (${box.map((m) => `${m.subject} <${m.from}>`).join(" | ")})`);
  check(!box.some((m) => m.subject.startsWith("Invitation: Hookka mail")), "Houzs ERP does not get the Hookka meeting's email");
  check(!box.some((m) => m.subject.startsWith("Invitation: Mail check") && m.to.includes("lim@example.com")), "the organiser is not invited by email");
  check(!/not read/i.test(invitation?.html ?? ""), "the email no longer says the mailbox is not read");
  check((await claim(HC, lim)).length === 0, "a claimed email is not handed out twice");
  const hkBox = await claim(HK, ivy);
  const hookkaInvitation = hkBox.find((m) => m.subject.startsWith("Invitation: Hookka mail"));
  check(hookkaInvitation && hookkaInvitation.from === "Hookka Meetings <hello@hookka.com>" && /Hookka Meetings/.test(hookkaInvitation.html), `Hookka ERP collects its own meeting's email, from hello@hookka.com (${hookkaInvitation?.from})`);
  let reportResult = await report(HK, ivy, [{ id: invitation.id, error: null }]);
  check(reportResult?.updated === 0, "an ERP cannot report on another ERP's email");
  reportResult = await report(HC, lim, [{ id: invitation.id, error: null }]);
  check(reportResult?.updated === 1, `Houzs ERP reports it sent (${JSON.stringify(reportResult)})`);
  reportResult = await report(HK, ivy, [{ id: hookkaInvitation.id, error: "Mail provider returned 403" }]);
  const hkMid = hkBox.length ? (await call(HK, ivy, "GET", "/mine")).j.meetings.find((m) => m.title === "Hookka mail")?.id : null;
  response = await call(HK, ivy, "GET", `/meetings/${hkMid}`);
  const emailStatus = response.j?.meeting?.emails?.find((e) => e.kind === "invite");
  check(emailStatus && !emailStatus.sentAt && emailStatus.error === "Mail provider returned 403", `a failed send shows its reason in the detail (${JSON.stringify(emailStatus)})`);
  const again = await claim(HK, ivy);
  check(again.some((m) => m.id === hookkaInvitation.id), "a failed email is offered again for another try");
  await report(HK, ivy, again.map((m) => ({ id: m.id, error: null })));
  response = await call(HC, lim, "GET", `/meetings/${mid}`);
  check(response.j?.meeting?.emails?.some((e) => e.kind === "invite" && e.sentAt), "the organiser sees it as sent");
  response = await call(HC, lim, "PATCH", `/meetings/${mid}`, { guestEmails: ["Guest@Outside.example"] });
  box = await claim(HC, lim);
  check(box.some((m) => m.subject.startsWith("Invitation: Mail check") && m.to.includes("guest@outside.example")), "an outside guest added by email is invited");
  response = await call(HC, lim, "PATCH", `/meetings/${mid}`, { start: `${dayM}T17:00:00+08:00`, end: `${dayM}T18:00:00+08:00` });
  box = await claim(HC, lim);
  check(box.some((m) => m.subject.startsWith("Moved: Mail check") && m.to.includes("hana@example.com")), "moving it emails the people in it");
  check(box.some((m) => m.subject.startsWith("Moved: Mail check") && m.to.includes("guest@outside.example")), "and the outside guest");
  response = await call(HC, lim, "POST", `/meetings/${mid}/cancel`, {});
  box = await claim(HC, lim);
  check(box.some((m) => m.subject.startsWith("Cancelled: Mail check") && m.to.includes("hana@example.com")), "cancelling it emails the people in it");
  const guestCall = await call(HC, { id: "guest" }, "POST", "/mail/claim", {});
  check(guestCall.status === 200, `a guest booking request may collect its system's emails (${guestCall.status})`);
  const soon = Date.now() + 10 * 60_000;
  const iso = (t) => new Date(t).toISOString();
  response = await call(HC, lim, "POST", "/meetings", { title: "Reminder check", start: iso(soon), end: iso(soon + 30 * 60_000), attendees: ["hana@example.com"], reminders: [{ min: 15, ch: ["erp", "email"] }], videoType: "meet", videoUrl: "https://meet.google.com/abc-defg-hij" });
  check(response.status === 201, `meeting starting soon booked (${response.status} ${response.j?.error ?? ""})`);
// The 5-minute cron cannot fire under local wrangler: run scripts/meetings-reminders-local.mts right after.
}

// HRIS has no mail of its own, so Houzs ERP collects and sends its meeting emails; runs when HR_KEY is set.
if (process.env.HR_KEY) {
  const HR = process.env.HR_KEY;
  const hr = { id: "5", name: "Hana HR", email: "hana@example.com", company: "Houzs Century", dept: "HR" };
  await call(HC, lim, "POST", "/mail/claim", {});
  const dayH = new Date(Date.parse(day) + 9 * 86400e3).toISOString().slice(0, 10);
  response = await call(HR, hr, "POST", "/meetings", { title: "HR interview", start: `${dayH}T13:00:00+08:00`, end: `${dayH}T14:00:00+08:00`, attendees: ["lim@example.com"] });
  check(response.status === 201, `HRIS books a meeting (${response.status} ${response.j?.error ?? ""})`);
  const hrOwn = (await call(HR, hr, "POST", "/mail/claim", {})).j?.mail ?? [];
  check(hrOwn.length === 0, "HRIS itself is handed no emails to send");
  const viaHc = (await call(HC, lim, "POST", "/mail/claim", {})).j?.mail ?? [];
  const invitation = viaHc.find((m) => m.subject.startsWith("Invitation: HR interview"));
  check(invitation && invitation.from === "Houzs Meetings <hello@houzscentury.com>" && invitation.to.includes("lim@example.com"), `Houzs ERP sends the HRIS meeting's invitation from hello@houzscentury.com (${invitation?.from})`);
  response = await call(HC, lim, "GET", "/bootstrap");
  check(response.j?.people?.some((p) => p.key === "hana@example.com"), "the HR person joins the shared directory under their email");
}

// IT Support's own users: the session vouches for the person; headers from the browser are ignored.
if (IT_LOGIN) {
  const ROOT = `http://127.0.0.1:${PORT}/api/v1`;
  const login = await fetch(`${ROOT}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login: IT_LOGIN, password: IT_PASSWORD }) });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0];
  check(login.status === 200 && cookie.startsWith("hub_session="), `IT Support login (${login.status})`);
  const itCall = async (method, path, body, extra = {}) => {
    const response = await fetch(`${ROOT}/meetings${path}`, { method, headers: { Cookie: cookie, "Content-Type": "application/json", ...extra }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await response.json(); } catch {}
    return { status: response.status, j };
  };
  let itResponse = await fetch(`${ROOT}/meetings/bootstrap`);
  check(itResponse.status === 401, "no session, no meetings");
  itResponse = await itCall("GET", "/bootstrap", undefined, { "X-Reporter-Id": "1", "X-Person-Email": "lim@example.com", "X-Person-Company": "Hookka", "X-Can-Manage-Rooms": "1" });
  const itKey = IT_LOGIN.includes("@") ? IT_LOGIN.toLowerCase() : null;
  check(itResponse.status === 200 && itResponse.j.rooms.length === 2 && itResponse.j.canManage === false && (!itKey || itResponse.j.me === itKey), `IT bootstrap as the session's user, spoofed headers ignored (me=${itResponse.j?.me}, canManage=${itResponse.j?.canManage})`);
  const itPerson = itResponse.j.people.find((p) => p.key === itResponse.j.me);
  check(itPerson?.company === "Houzs IT" && itPerson?.department === "IT", `IT users are in the directory as Houzs IT / IT (${JSON.stringify(itPerson)})`);
  itResponse = await call(HC, lim, "GET", "/bootstrap");
  check(itResponse.j.people.some((p) => p.key === itPerson?.key), "an ERP sees the IT user and can invite them");
  itResponse = await itCall("POST", "/rooms", { name: "IT room", seats: 4 });
  check(itResponse.status === 403, "IT user without Manage meeting rooms cannot add a room");
  itResponse = await itCall("PUT", "/directory", { people: [] });
  check(itResponse.status === 404, "the staff-list route is not open to a browser");
  const day3 = new Date(Date.parse(day) + 2 * 86400e3).toISOString().slice(0, 10);
  const T3 = (h, m = 0) => `${day3}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+08:00`;
  itResponse = await call(HC, lim, "POST", "/meetings", { title: "With IT", start: T3(10), end: T3(11), roomId: boardroom, attendees: [itPerson.key] });
  check(itResponse.status === 201, `ERP books with the IT user invited (${itResponse.status})`);
  itResponse = await itCall("GET", "/mine");
  check(itResponse.status === 200 && itResponse.j.meetings.some((m) => m.title === "With IT") && itResponse.j.notifications.some((n) => !n.read), "the IT user sees the invite and an unread notice");
  itResponse = await itCall("GET", "/unread");
  check(itResponse.status === 200 && itResponse.j.unread >= 1, `unread count for the IT sidebar (${itResponse.j?.unread})`);
  itResponse = await itCall("POST", "/meetings", { title: "IT clash", start: T3(10), end: T3(11), attendees: [] });
  check(itResponse.status === 409 && itResponse.j.conflict.people.some((p) => p.key === itPerson.key), `IT user busy is blocked from IT Support too (${itResponse.status})`);
  itResponse = await itCall("POST", "/meetings", { title: "IT stand-up", start: T3(14), end: T3(14, 30), roomId: room1, attendees: ["lim@example.com"] });
  check(itResponse.status === 201, `IT user books a room and invites an ERP person (${itResponse.status} ${JSON.stringify(itResponse.j)})`);
  itResponse = await call(HC, lim, "GET", "/mine");
  check(itResponse.j.meetings.some((m) => m.title === "IT stand-up"), "the ERP person sees the IT Support booking");
  itResponse = await itCall("POST", "/links", { name: "IT visits", rooms: [boardroom], length: 60, days: [0, 1, 2, 3, 4, 5, 6], from: 10, to: 17, hosts: [itPerson.key], until: null });
  check(itResponse.status === 201, `IT user makes a guest link (${itResponse.status})`);
  const itCode = itResponse.j.code;
  const publicCall = async (method, path, body) => {
    const response = await fetch(`${ROOT}/public/meetings${path}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    let j = null; try { j = await response.json(); } catch {}
    return { status: response.status, j };
  };
  itResponse = await publicCall("GET", `/links/${itCode}/slots?day=${day3}`);
  check(itResponse.status === 200 && itResponse.j.slots.length > 0 && !itResponse.j.slots.some((s) => s.start === new Date(T3(10)).toISOString()), `IT guest slots skip the host's busy time (${itResponse.j?.slots?.length})`);
  itResponse = await publicCall("GET", "/bootstrap");
  check(itResponse.status === 404, "the public route reaches only links and bookings");
}

console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
