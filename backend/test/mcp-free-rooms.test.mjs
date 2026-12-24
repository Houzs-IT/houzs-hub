// "Which meeting room is free?" must agree with what the hub would let the person book. The real app on a real Postgres,
// through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { describeRoomDay } from "../src/services/meetings/room-day.ts";

const DATE = new Date(Date.now() + 8 * 3_600_000 + 7 * 86_400_000).toISOString().slice(0, 10);
const at = (clock) => `${DATE}T${clock}:00+08:00`;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

test("today starts from now, on the next quarter of an hour", () => {
  const room = { id: 1, name: "ZZTEST", location: "", floor: "", seats: 4, equipment: [], open_days: EVERY_DAY, open_from: 9, open_to: 18, buffer_min: 0, max_hours: 0, advance_days: 0, active: true, closures: [] };
  const freeFrom = (clock) => describeRoomDay(room, [], DATE, Date.parse(at(clock))).freeTimes.map((free) => new Date(free.start).getTime());
  assert.deepEqual(freeFrom("13:05"), [Date.parse(at("13:15"))]);
  assert.deepEqual(freeFrom("07:00"), [Date.parse(at("09:00"))]);
  assert.deepEqual(freeFrom("18:01"), []);
});

describe("free rooms through the connector", () => {
  let hub;
  const ids = {};
  const addRoom = async (name, extra = {}) => {
    const { seats = 6, days = EVERY_DAY, buffer = 0, advance = 0, active = true, maxHours = 0 } = extra;
    const [row] = await hub.sql`INSERT INTO meeting_rooms (name, location, floor, seats, open_days, open_from, open_to, buffer_min, advance_days, active, max_hours)
      VALUES (${`ZZTEST ${name}`}, 'ZZTEST HQ', '2', ${seats}, ${days}, 9, 18, ${buffer}, ${advance}, ${active}, ${maxHours}) RETURNING id`;
    ids[name] = row.id;
  };
  const book = (name, from, to, status = "scheduled") => hub.sql`INSERT INTO meetings (title, starts_at, ends_at, room_id, organizer, booked_by, status, created_in)
    VALUES ('ZZTEST private title', ${at(from)}, ${at(to)}, ${ids[name]}, 'IT:902', 'IT:902', ${status}, 'IT')`;
  before(async () => {
    hub = await startLiveHub();
    await addRoom("Boardroom", { seats: 12, buffer: 15 });
    await addRoom("Small", { seats: 3 });
    await addRoom("Closed");
    await addRoom("Far", { advance: 2 });
    await addRoom("Off", { active: false });
    await addRoom("Short", { maxHours: 1 });
    await hub.sql`INSERT INTO meeting_room_closures (room_id, from_date, to_date, reason) VALUES (${ids.Closed}, ${DATE}, ${DATE}, 'ZZTEST painting')`;
    await book("Boardroom", "10:00", "11:00");
    await book("Boardroom", "14:00", "15:30");
    await book("Boardroom", "16:00", "17:00", "cancelled");
  });
  after(async () => {
    await hub?.stop();
  });
  const ask = async (args = {}, person = "none") => {
    const reply = await hub.callTool(person, "free_rooms", { date: DATE, ...args });
    assert.equal(reply.ok, true, reply.text);
    return reply.value;
  };
  const roomIn = (list, name) => list.find((room) => room.room === `ZZTEST ${name}`);

  test("a day: free times by room, with its gap between bookings, and why a room is out", async () => {
    const day = await ask();
    assert.deepEqual(roomIn(day.free, "Boardroom").freeTimes, ["09:00-09:45", "11:15-13:45", "15:45-18:00"]);
    assert.deepEqual(roomIn(day.free, "Small").freeTimes, ["09:00-18:00"]);
    assert.match(roomIn(day.notFree, "Closed").reason, /closed .*ZZTEST painting/);
    assert.match(roomIn(day.notFree, "Far").reason, /at most 2 days ahead/);
    assert.equal(roomIn([...day.free, ...day.notFree], "Off"), undefined);
  });

  test("nobody's meeting is told: no title, no organiser", async () => {
    for (const args of [{}, { from: "10:00", to: "11:00" }]) assert.doesNotMatch(JSON.stringify(await ask(args)), /private title|IT:902|Dan/);
  });

  test("one exact time agrees with what the booking screen allows", async () => {
    for (const [from, to] of [["09:00", "09:45"], ["09:00", "09:50"], ["11:05", "12:00"], ["11:15", "12:15"], ["12:00", "13:30"], ["16:00", "17:00"]]) {
      const { free } = await ask({ from, to });
      for (const name of ["Boardroom", "Small", "Closed", "Far", "Short"]) {
        const reply = await hub.byHand("admin", "POST", "/api/v1/meetings/meetings", { title: "ZZTEST try", start: at(from), end: at(to), roomId: ids[name], attendees: [] });
        assert.equal(Boolean(roomIn(free, name)), reply.status === 201, `${name} ${from}-${to}: ${JSON.stringify(reply.body)}`);
        if (reply.status === 201) await hub.sql`DELETE FROM meetings WHERE title = 'ZZTEST try'`;
      }
    }
  });

  test("seats, and a time outside opening hours", async () => {
    const big = await ask({ seats: 10, from: "12:00", to: "13:00" });
    assert.deepEqual(big.free.map((room) => room.room), ["ZZTEST Boardroom"]);
    assert.match((await ask({ seats: 400 })).note, /No room has that many seats/);
    assert.match(roomIn((await ask({ from: "19:00", to: "20:00" })).free, "Small").note, /Outside the room's opening hours/);
    assert.equal((await ask({ from: "9:00", to: "9:30" })).time, "09:00-09:30");
  });

  test("a time or date that cannot be read is refused", async () => {
    for (const wrong of [{ from: "14:00" }, { from: "3pm", to: "4pm" }, { from: "15:00", to: "14:00" }, { from: "25:00", to: "26:00" }, { date: "esok" }, { date: "2027-02-31" }, { seats: "many" }]) {
      assert.equal((await hub.callTool("none", "free_rooms", { date: DATE, ...wrong })).ok, false, JSON.stringify(wrong));
    }
    assert.equal((await hub.byHand("it", "GET", `/api/v1/meetings/rooms/free?date=${DATE}&start=${DATE}T10:00&end=${DATE}T11:00`)).status, 400);
  });

  test("meetings_today names the rooms", async () => {
    const { value } = await hub.callTool("none", "meetings_today", { date: DATE });
    assert.deepEqual(value.roomBookingsByRoom, { "ZZTEST Boardroom": 2 });
    assert.equal(value.rooms[0].room, "ZZTEST Boardroom");
  });
});
