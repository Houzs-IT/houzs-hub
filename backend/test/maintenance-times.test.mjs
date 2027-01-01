import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppRoutes } from "./support/load-app.mjs";
import * as page from "../../frontend/src/pages/maintenance/maintenance-times.ts";

await loadAppRoutes();
const server = await import("../src/services/maintenance/bad-times.ts");
const words = await import("../src/services/maintenance/say-time.ts");

// Malaysian time, which is 8 hours ahead.
const at = (day, time) => Date.parse(`2027-01-${day}T${time}:00+08:00`);

test("the page warns of the same bad times that the server refuses", () => {
  const cases = [
    [["HK"], at("04", "07:00"), at("04", "07:29"), []],
    [["HK"], at("04", "07:00"), at("04", "07:45"), [/clock in/]],
    [["HK"], at("04", "09:30"), at("04", "17:00"), []],
    [["HC"], at("04", "09:30"), at("04", "10:10"), [/daily jobs/]],
    [["HC"], at("04", "22:00"), at("05", "01:00"), [/stock close/]],
    [["HK"], at("04", "22:00"), at("05", "01:00"), []],
    [["HC"], at("04", "22:00"), at("05", "08:00"), [/clock in/, /stock close/]],
    [["HC-TEST"], at("04", "22:00"), at("05", "08:00"), []],
  ];
  for (const [codes, startMs, endMs, expected] of cases) {
    const shown = page.findBadTimes(server.BAD_TIMES, codes, startMs, endMs);
    assert.deepEqual(shown, server.findBadTimes(codes, startMs, endMs));
    assert.equal(shown.length, expected.length, `${codes}: ${shown}`);
    expected.forEach((pattern, place) => assert.match(shown[place], pattern));
  }
  assert.deepEqual(page.findBadTimes(server.BAD_TIMES, ["HC"], Number.NaN, at("04", "10:00")), [], "a date that is still being typed");
});

test("times are said the same way on the page and in the mails", () => {
  const nowMs = at("04", "10:00");
  for (const say of [page.sayTime, words.sayTime]) {
    assert.equal(say("2027-01-04T14:05:00.000Z", nowMs), "10:05 pm");
    assert.equal(say("2027-01-09T14:00:00.000Z", nowMs), "Sat 9 Jan, 10:00 pm");
    assert.equal(say("2027-01-04T16:05:00.000Z", nowMs), "Tue 5 Jan, 12:05 am");
  }
  assert.equal(page.sayTime(null, nowMs), "-");
  assert.equal(page.saySpan("2027-01-09T14:00:00.000Z", "2027-01-09T17:00:00.000Z"), "Sat 9 Jan, 10:00 pm to 1:00 am");
  assert.equal(page.saySpan("2027-01-09T14:00:00.000Z", "2027-01-10T14:00:00.000Z"), "Sat 9 Jan, 10:00 pm to Sun 10 Jan, 10:00 pm");
  assert.equal(page.sayLength(20_000), "1 min");
  assert.equal(page.sayLength(35 * 60_000), "35 min");
  assert.equal(page.sayLength(150 * 60_000), "2.5 hours");
});

test("the date and time boxes hold Malaysian time", () => {
  const ms = at("05", "00:30");
  assert.deepEqual(page.splitTime(ms), { date: "2027-01-05", time: "00:30" });
  assert.equal(page.joinTime("2027-01-05", "00:30"), ms);
  assert.ok(Number.isNaN(page.joinTime("", "00:30")));
});

test("a line of the history says its year", () => {
  assert.equal(page.sayMoment("2027-01-04T14:05:00.000Z"), "Mon 4 Jan 2027, 10:05 pm");
});
