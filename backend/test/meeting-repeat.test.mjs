import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidTime, seriesStarts, localIso } from "../src/services/meetings/index.ts";


const at10amMalaysia = (isoDay) => Date.parse(`${isoDay}T10:00:00+08:00`);

test("a monthly repeat on the 8th lands on the 8th of each month at the same time", () => {
  const starts = seriesStarts(at10amMalaysia("2026-12-08"), "monthly", "2027-03-31");
  assert.deepEqual(starts.map(localIso), ["2026-12-08", "2027-01-08", "2027-02-08", "2027-03-08"]);
  assert.ok(starts.every((start) => start === at10amMalaysia(localIso(start))));
});

test("a monthly repeat on the 31st skips months without a 31st", () => {
  const starts = seriesStarts(at10amMalaysia("2027-01-31"), "monthly", "2027-05-31");
  assert.deepEqual(starts.map(localIso), ["2027-01-31", "2027-03-31", "2027-05-31"]);
});

test("weekly repeats still step 7 days", () => {
  const starts = seriesStarts(at10amMalaysia("2026-12-08"), "weekly", "2026-12-22");
  assert.deepEqual(starts.map(localIso), ["2026-12-08", "2026-12-15", "2026-12-22"]);
});

test("a meeting time must say its time zone", () => {
  assert.equal(isValidTime("2026-12-08T02:00:00.000Z"), true);
  assert.equal(isValidTime("2026-12-08T10:00:00+08:00"), true);
  assert.equal(isValidTime(Date.parse("2026-12-08T02:00:00Z")), true);
  assert.equal(isValidTime("2026-12-08T10:00"), false);
  assert.equal(isValidTime("2026-12-08"), false);
  assert.equal(isValidTime("soon"), false);
});
