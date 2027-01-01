import { test } from "node:test";
import assert from "node:assert/strict";
import { findClockHours, sayLength, sayTime } from "../../frontend/src/pages/maintenance/maintenance-times.ts";

// Malaysian time, which is 8 hours ahead.
const at = (day, time) => Date.parse(`2027-01-${day}T${time}:00+08:00`);

test("a closing that runs into clocking in or out says so", () => {
  assert.equal(findClockHours(at("04", "07:00"), at("04", "07:29")), null);
  assert.equal(findClockHours(at("04", "07:00"), at("04", "07:45")), "07:30 to 09:30");
  assert.equal(findClockHours(at("04", "09:29"), at("04", "10:00")), "07:30 to 09:30");
  assert.equal(findClockHours(at("04", "09:30"), at("04", "17:00")), null);
  assert.equal(findClockHours(at("04", "18:59"), at("04", "23:00")), "17:00 to 19:00");
  assert.equal(findClockHours(at("04", "08:00"), at("04", "17:30")), "07:30 to 09:30 and 17:00 to 19:00");
  assert.equal(findClockHours(at("04", "22:00"), at("05", "08:00")), "07:30 to 09:30", "over midnight");
});

test("times are Malaysian, with the day only when it is another one", () => {
  const nowMs = at("04", "10:00");
  assert.equal(sayTime("2027-01-04T02:05:00.000Z", nowMs), "10:05");
  assert.equal(sayTime("2027-01-05T02:05:00.000Z", nowMs), "5 Jan, 10:05");
  assert.equal(sayTime(null, nowMs), "-");
  assert.equal(sayLength(20_000), "1 min");
  assert.equal(sayLength(35 * 60_000), "35 min");
  assert.equal(sayLength(150 * 60_000), "2.5 hours");
});
