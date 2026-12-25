import assert from "node:assert/strict";
import test from "node:test";
import { coversToday, freeRoomsNow } from "../../frontend/src/pages/meetings/free-now.ts";

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const room = { id: 1, name: "Room A", active: true, open_days: [1, 2, 3, 4, 5], open_from: 9, open_to: 18, buffer_min: 15, closures: [] };
const booked = { roomId: 1, status: "confirmed", start: new Date(at(23, 11)).toISOString(), end: new Date(at(23, 12)).toISOString() };
const freeAt = (now, meetings = []) => freeRoomsNow([room], meetings, now).length === 1;

test("free now needs a loaded range that covers today", () => {
  const now = at(23, 10);
  assert.equal(coversToday(null, now), false);
  assert.equal(coversToday({ from: at(30, 0), to: at(31, 0) }, now), false);
  assert.equal(coversToday({ from: at(23, 0), to: at(24, 0) }, now), true);
  assert.equal(coversToday({ from: at(21, 0), to: at(28, 0) }, now), true);
});

test("a room is free only on its opening days and hours", () => {
  assert.equal(freeAt(at(23, 10)), true);
  assert.equal(freeAt(at(23, 8, 59)), false);
  assert.equal(freeAt(at(23, 18)), false);
  assert.equal(freeAt(at(26, 10)), false);
});

test("a booking holds the room, with the gap before and after", () => {
  assert.equal(freeAt(at(23, 11, 30), [booked]), false);
  assert.equal(freeAt(at(23, 10, 50), [booked]), false);
  assert.equal(freeAt(at(23, 12, 10), [booked]), false);
  assert.equal(freeAt(at(23, 12, 15), [booked]), true);
  assert.equal(freeAt(at(23, 10, 30), [booked]), true);
});

test("a closed date is not free", () => {
  const closed = { ...room, closures: [{ from: "2026-12-23", to: "2026-12-23", reason: "" }] };
  assert.equal(freeRoomsNow([closed], [], at(23, 10)).length, 0);
});
