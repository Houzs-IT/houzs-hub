// Booking by the names people use: one match becomes the room and the person, several or none are asked back. The real app
// on a real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeMeeting } from "./support/mcp-drill-specs.mjs";

const DATE = `${new Date().getUTCFullYear() + 1}-03-10`;
const at = (clock) => `${DATE}T${clock}:00+08:00`;

describe("meeting tools take names", () => {
  let hub;
  const roomIds = {};
  before(async () => {
    hub = await startLiveHub();
    for (const [name, active] of [["ZZTEST Big Room", true], ["ZZTEST Small Room", true], ["ZZTEST 大会议室", true], ["ZZTEST Attic", false]]) {
      const [{ id }] = await hub.sql`INSERT INTO meeting_rooms (name, seats, open_days, open_from, open_to, active) VALUES (${name}, 6, ${[0, 1, 2, 3, 4, 5, 6]}, 8, 20, ${active}) RETURNING id`;
      roomIds[name] = id;
    }
  });
  after(async () => {
    await hub?.stop();
  });
  const book = (extra, clock = ["09:00", "10:00"]) => hub.callTool("admin", "propose_meeting_booking", { title: "ZZTEST by name", start: at(clock[0]), end: at(clock[1]), ...extra });

  test("a booking by names is the booking those ids would make", async () => {
    const card = await book({ room: "big room", attendees: ["Ben Lim", "dan", "me"] });
    assert.equal(card.ok, true, card.text);
    assert.match(card.value.summary, /Room: \(none\) → ZZTEST Big Room/);
    assert.match(card.value.summary, /ZZTEST Ben Lim/);
    assert.equal((await hub.confirm("admin", card.value.confirmationId)).ok, true);
    const [meeting] = await hub.sql`SELECT id, room_id FROM meetings WHERE title = 'ZZTEST by name'`;
    assert.equal(meeting.room_id, roomIds["ZZTEST Big Room"]);
    const invited = (await hub.sql`SELECT person_key FROM meeting_attendees WHERE meeting_id = ${meeting.id}`).map((row) => row.person_key).sort();
    assert.deepEqual(invited, ["IT:902", "IT:905"], "the organiser is on the meeting already");
  });

  test("a name that fits several is asked back with who is who, and nothing is prepared", async () => {
    const [{ count: before }] = await hub.sql`SELECT count(*)::int FROM mcp_pending_actions`;
    const twoRooms = await book({ room: "room" });
    assert.match(twoRooms.text, /fits 2 meeting rooms: "ZZTEST Big Room" \(.*id \d+\); "ZZTEST Small Room"/);
    const twoPeople = await book({ room: "big room", attendees: ["Ben"] });
    assert.match(twoPeople.text, /fits 2 people .*Ben Lim" \(.*IT:905\).*Ben Ong" \(.*IT:906\)/);
    assert.match((await book({ room: "big room", attendees: ["Nobody Here"] })).text, /No people in the meetings directory called "Nobody Here"/);
    assert.match((await book({ room: "big", roomId: 1 })).text, /either room or roomId/);
    assert.match((await book({ room: "attic" })).text, /No meeting rooms called "attic"/, "a closed room is not offered");
    const [{ count: later }] = await hub.sql`SELECT count(*)::int FROM mcp_pending_actions`;
    assert.equal(later, before);
  });

  test("what the question gave back works: the key and the id", async () => {
    const card = await book({ room: String(roomIds["ZZTEST Small Room"]), attendees: ["IT:906"] });
    assert.equal(card.ok, true, card.text);
    assert.match(card.value.summary, /ZZTEST Small Room/);
    assert.match(card.value.summary, /ZZTEST Ben Ong/);
    for (const extra of [{ room: `id ${roomIds["ZZTEST Small Room"]}` }, { room: "small room", roomId: null }, { room: "small room", roomId: "" }]) {
      const again = await book(extra);
      assert.match(again.value?.summary ?? again.text, /→ ZZTEST Small Room/, JSON.stringify(extra));
    }
  });

  test("a room called a number wins over another room's id, and a short name never hides a namesake", async () => {
    const number = String(roomIds["ZZTEST Small Room"]);
    const [{ id }] = await hub.sql`INSERT INTO meeting_rooms (name, seats, open_days, open_from, open_to, active) VALUES (${number}, 6, ${[0, 1, 2, 3, 4, 5, 6]}, 8, 20, true) RETURNING id`;
    await hub.sql`INSERT INTO meeting_people (system_code, external_id, person_key, name, active) VALUES ('HC', 'zz1', 'HC:zz1', 'Dan', true)`;
    const card = await book({ room: number });
    assert.match(card.value?.summary ?? card.text, new RegExp(`Room: \\(none\\) → ${number}\\b`));
    assert.match((await book({ room: "big room", attendees: ["Dan"] })).text, /"Dan" fits 2 people/);
    await hub.sql`DELETE FROM meeting_rooms WHERE id = ${id}`;
    await hub.sql`DELETE FROM meeting_people WHERE person_key = 'HC:zz1'`;
  });

  test("a change by names, a Chinese room name, and none for no room", async () => {
    const meeting = await makeMeeting(hub.sql, { start: at("14:00"), end: at("15:00") });
    const moved = await hub.callTool("admin", "propose_meeting_change", { id: meeting.id, room: "大会议室" });
    assert.match(moved.value?.summary ?? moved.text, /→ "ZZTEST 大会议室"/);
    assert.equal((await hub.confirm("admin", moved.value.confirmationId)).ok, true);
    const out = await hub.callTool("admin", "propose_meeting_change", { id: meeting.id, room: "none" });
    assert.match(out.value?.summary ?? out.text, /Room: "ZZTEST 大会议室" → no room/);
  });
});
