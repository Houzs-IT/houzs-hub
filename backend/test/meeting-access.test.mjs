// Content of a room meeting is only for its attendees, though room bookings themselves are visible to all.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  forViewer,
  inMeeting,
  mayChangeMeeting,
  mayReadMeetingContent,
  maySeeMeeting,
  personLockKeys,
} from "../src/services/meetings/index.ts";

const roomHr = { organizer: "HOOKKA:hr1", booked_by: "HOOKKA:hr1", room_id: 3, people: ["HOOKKA:staff9"] };
const online = { organizer: "HOUZS:a", booked_by: "HOUZS:b", room_id: null, people: ["HOUZS:c"] };

test("a room booking stays visible to everyone (the room calendar)", () => {
  assert.equal(maySeeMeeting(roomHr, "CONTS:someone"), true);
  assert.equal(maySeeMeeting(online, "CONTS:someone"), false);
  assert.equal(maySeeMeeting(online, "HOUZS:c"), true);
});

test("B1: files, notes and history only for the people in the meeting", () => {
  for (const who of ["HOOKKA:hr1", "HOOKKA:staff9"]) assert.equal(mayReadMeetingContent(roomHr, who), true, who);
  assert.equal(mayReadMeetingContent({ ...roomHr, booked_by: "HOOKKA:pa" }, "HOOKKA:pa"), true, "the booker");
  for (const who of ["CONTS:someone", "HOOKKA:other", "HOUZS:a"]) assert.equal(mayReadMeetingContent(roomHr, who), false, `${who} sees the slot, not the files`);
  assert.equal(mayReadMeetingContent, inMeeting, "the same rule the page uses for adding files");
});

test("B1: someone outside sees the slot and who booked it, nothing else", () => {
  const pub = {
    id: 1, title: "Disciplinary hearing", notes: "Confidential: see attached warning letter", roomId: 3, start: "s", end: "e", organizer: "HOOKKA:hr1",
    attendees: ["HOOKKA:staff9"], video: { type: "meet", url: "https://meet.zztest.example/x" }, guest: { name: "ZZTEST Guest", phone: "1" }, guestEmails: ["g@zztest.example"], reminders: [{ min: 15 }], linkId: 4,
  };
  assert.equal(forViewer(pub, true).notes, pub.notes);
  const out = forViewer(pub, false);
  assert.equal(out.notes, null);
  assert.doesNotMatch(JSON.stringify(out), /Disciplinary|warning|staff9|meet\.zztest|ZZTEST Guest|g@zztest/);
  assert.deepEqual([out.id, out.roomId, out.start, out.end, out.organizer], [1, 3, "s", "e", "HOOKKA:hr1"], "the slot itself is unchanged");
  assert.equal(pub.notes, "Confidential: see attached warning letter", "the original is not mutated");
});

test("only the organiser or booker may change", () => {
  assert.equal(mayChangeMeeting(online, "HOUZS:a"), true);
  assert.equal(mayChangeMeeting(online, "HOUZS:b"), true);
  assert.equal(mayChangeMeeting(online, "HOUZS:c"), false);
});

test("B2: person locks are deduped and in one fixed order", () => {
  assert.deepEqual(personLockKeys(["b", "a", "b", ""]), ["hub-meeting-person:a", "hub-meeting-person:b"]);
  assert.deepEqual(personLockKeys(["a", "b"]), personLockKeys(["b", "a"]), "same order whoever books first");
});

test("the routes use these rules (source pins)", () => {
  const src = fs.readFileSync(new URL("../src/routes/sys/meetings/bookings.ts", import.meta.url), "utf8");
  const dl = src.slice(src.indexOf('router.get("/meetings/:id{[0-9]+}/files/:fid{[0-9]+}"'));
  assert.match(dl.slice(0, dl.indexOf("\n});")), /inMeetingSql\(key\)/, "the file download needs a person in the meeting");
  assert.doesNotMatch(dl.slice(0, dl.indexOf("\n});")), /visibleTo\(key\)/, "not merely someone who can see the room booking");
  const detail = src.slice(src.indexOf('router.get("/meetings/:id{[0-9]+}", '));
  assert.match(detail.slice(0, detail.indexOf("\n});")), /mayReadMeetingContent\(meeting, actor\)/, "the detail hides files, notes and history from outsiders");
  const saving = fs.readFileSync(new URL("../src/services/meetings/save-meeting.ts", import.meta.url), "utf8");
  const create = saving.slice(saving.indexOf("export async function createMeetings("));
  assert.match(create.slice(0, create.indexOf("\n}\n")), /lockRoom\(tx, draft\.roomId\);\s*await lockPeople\(tx, people\);/, "a new booking locks its room, then its people");
  const update = saving.slice(saving.indexOf("export async function updateMeeting("));
  assert.match(update.slice(0, update.indexOf("\n}\n")), /await lockPeople\(tx, people\);/, "a change locks its people");
});
