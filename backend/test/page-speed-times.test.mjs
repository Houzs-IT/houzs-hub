// When pages were slow, what they waited for, and the light it gives. A throwaway Postgres.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { getDb } = await import("../src/db/client.ts");
const { DAY_PARTS, partOfSlot } = await import("../src/services/day-parts.ts");
const { deleteOldPageSpeedTimes, readPageWaits, readRequestCounts, readSlowParts, savePageSpeedTimes } = await import("../src/services/page-speed-times.ts");
const { rateOpenings, rateRequests, readStaffSignals } = await import("../src/services/health/staff-waits.ts");
const { rateSignals, listSystemSignals } = await import("../src/services/health/signals.ts");
const db = getDb(hub.env);

// 10:15 and 14:40 in Malaysia.
const MORNING = Date.parse("2026-03-10T02:15:00Z");
const AFTERNOON = Date.parse("2026-03-10T06:40:00Z");
const opening = (changes = {}) => ({ page: "/orders", device: "desktop", opened: 4, totalMs: 9000, worstMs: 5000, slow: 1, stuck: 0, split: {}, ...changes });
const request = (changes = {}) => ({ page: "/orders", device: "desktop", path: "/api/orders", slow_n: 2, failed_n: 0, worst_ms: 5000, ...changes });
const counts = (changes = {}) => ({ requests: { n: 40, over_1500: 3, over_2000: 2, failed_n: 0, slow: [request()], ...changes } });

test("every half hour of the day belongs to one part, and the night runs over midnight", () => {
  const keys = Array.from({ length: 48 }, (_, slot) => partOfSlot(slot).key);
  assert.deepEqual([keys[0], keys[14], keys[15], keys[17], keys[18], keys[25], keys[26], keys[34], keys[35], keys[37], keys[38], keys[47]], ["night", "night", "start", "start", "morning", "morning", "afternoon", "afternoon", "end", "end", "night", "night"]);
  assert.equal(new Set(keys).size, DAY_PARTS.length);
});

test("requests that make no sense are dropped, numbers are capped, and a body without them is no error", () => {
  assert.equal(readRequestCounts({ rows: [] }), null);
  assert.equal(readRequestCounts(counts({ n: -1 })), null);
  assert.equal(readRequestCounts(counts({ n: 0 })), null);
  const read = readRequestCounts(counts({ n: 5, over_1500: 9, slow: [request(), request({ worst_ms: 999_999 }), request({ path: "no-slash" }), request({ device: "tablet" }), request({ slow_n: 0 }), null] }));
  assert.deepEqual(read, { asked: 5, over1500: 5, over2000: 2, failed: 0, rows: [{ page: "/orders", device: "desktop", path: "/api/orders", slow: 4, failed: 0, worstMs: 60_000 }] });
});

test("the waits are kept by part of the day and added up, with the pages and requests behind them", async () => {
  await savePageSpeedTimes(db, "ZZ", "7", [opening()], readRequestCounts(counts()), MORNING);
  await savePageSpeedTimes(db, "ZZ", "8", [opening({ slow: 3, worstMs: 9000 }), opening({ page: "/quick", slow: 0, worstMs: 200 })], readRequestCounts(counts({ slow: [request({ slow_n: 1, failed_n: 1, worst_ms: 8000 }), request({ path: "/api/badges", slow_n: 1 })] })), AFTERNOON);
  await savePageSpeedTimes(db, "ZZ", "8", [opening({ opened: 1, slow: 0, worstMs: 100 })], null, AFTERNOON);

  const filter = { days: 1, system: "ZZ", device: null };
  const parts = await readSlowParts(db, filter, AFTERNOON);
  assert.deepEqual(parts.map((part) => [part.key, part.opened, part.slow, part.pages]), [
    ["morning", 4, 1, [{ system: "ZZ", page: "/orders", device: "desktop", opened: 4, slow: 1, worstMs: 5000 }]],
    ["afternoon", 9, 3, [{ system: "ZZ", page: "/orders", device: "desktop", opened: 5, slow: 3, worstMs: 9000 }]],
  ]);
  const waits = await readPageWaits(db, { ...filter, device: "desktop" }, "/orders", AFTERNOON);
  assert.deepEqual(waits.requests, [{ path: "/api/orders", slow: 3, failed: 1, worstMs: 8000 }, { path: "/api/badges", slow: 1, failed: 0, worstMs: 5000 }]);
  assert.deepEqual(waits.parts.map((part) => [part.key, part.slow, part.worstMs]), [["morning", 1, 5000], ["afternoon", 3, 9000]]);
  assert.deepEqual(await readSlowParts(db, { days: 1, system: "", device: "phone" }, AFTERNOON), []);
});

test("Hookka's rule: 20 waits and more than 1 opening in 20, and over once the latest part of the day is quiet", () => {
  const speedOf = (openings) => rateOpenings(openings, 1)[0]?.status;
  assert.equal(speedOf([]), undefined);
  assert.equal(speedOf([{ slot: 20, opened: 100, slow: 19 }]), "ok");
  assert.equal(speedOf([{ slot: 20, opened: 400, slow: 20 }]), "ok");
  assert.equal(speedOf([{ slot: 20, opened: 399, slow: 20 }]), "warning");
  assert.equal(speedOf([{ slot: 20, opened: 100, slow: 50 }, { slot: 28, opened: 100, slow: 2 }]), "ok");
  assert.equal(speedOf([{ slot: 2, opened: 100, slow: 0 }, { slot: 20, opened: 100, slow: 50 }]), "warning");
});

test("server errors are judged by their share of all requests, and trouble that ended is over", () => {
  const hour = (hoursAgo, changes = {}) => ({ hoursAgo, asked: 1000, over1500: 0, over2000: 0, failed: 0, ...changes });
  const errorsOf = (hours) => rateRequests(hours, []).find((entry) => entry.signal === "errors")?.status;
  assert.equal(errorsOf([]), undefined);
  assert.equal(errorsOf([hour(0)]), "ok");
  assert.equal(errorsOf([hour(0, { failed: 2, asked: 30 })]), "ok", "two single errors are named, not lit");
  assert.equal(errorsOf([hour(0, { failed: 3, asked: 30 })]), "warning");
  assert.equal(errorsOf([hour(0, { failed: 11, asked: 5000 })]), "warning", "11 among 5000 is not red");
  assert.equal(errorsOf([hour(0, { failed: 20 })]), "warning", "2% is not over 2%");
  assert.equal(errorsOf([hour(0, { failed: 21 })]), "critical");
  assert.equal(errorsOf([hour(1, { failed: 21 }), hour(0, { asked: 5 })]), "critical", "the hour that just ended counts as now");
  assert.equal(errorsOf([hour(0, { failed: 9, asked: 100 })]), "warning", "red needs 10");
  assert.equal(errorsOf([hour(6, { failed: 40 }), hour(0)]), "ok");
  assert.equal(errorsOf([hour(6, { failed: 40 }), hour(0, { asked: 5 })]), "warning");
  assert.equal(errorsOf([hour(6, { failed: 9 }), hour(5, { failed: 9 }), hour(4, { failed: 9 }), hour(0)]), "warning");
  const speedOf = (hours) => rateRequests(hours, []).find((entry) => entry.signal === "speed")?.status;
  assert.equal(speedOf([hour(0, { over1500: 49 })]), "ok");
  assert.equal(speedOf([hour(0, { over1500: 50, over2000: 50 })]), "warning");
  assert.equal(speedOf([hour(9, { over1500: 900 }), hour(0)]), "ok");
});

test("the lights are lit from the browsers, and the 2990s pages count for the Houzs ERP they run in", async () => {
  await hub.sql`DELETE FROM page_speed_slots`;
  await hub.sql`DELETE FROM page_speed_totals`;
  await hub.sql`DELETE FROM page_speed_requests`;
  await savePageSpeedTimes(db, "2990", "7", [opening({ opened: 60, slow: 30 })], readRequestCounts(counts({ failed_n: 12 })), AFTERNOON);
  await savePageSpeedTimes(db, "HC", "7", [opening({ opened: 40, slow: 0 })], readRequestCounts(counts()), AFTERNOON);
  const staff = await readStaffSignals(db, AFTERNOON);
  assert.deepEqual([...staff.keys()], ["HC"]);
  const report = { systemCode: "HC", receivedAt: "2026-03-10T06:40:00Z", report: { checks: [] } };
  const [entry] = listSystemSignals([], [report], [{ code: "HC", name: "ZZTEST Alpha" }], [], staff, AFTERNOON);
  assert.deepEqual(entry.signals, { speed: "warning", load: "ok", errors: "critical", capacity: "not_watched" });
  assert.equal(entry.notes.speed[0], "Staff waited over 3 s on 30 of 100 pages opened today (30%)");
  // Yesterday's requests are still inside 24 hours just after midnight, its openings are not.
  const afterMidnight = await readStaffSignals(db, Date.parse("2026-03-10T17:00:00Z"));
  assert.deepEqual(afterMidnight.get("HC").map((signal) => signal.signal), ["speed", "load", "errors"]);
  assert.equal((await readStaffSignals(db, Date.parse("2026-03-11T17:00:00Z"))).size, 0);
});

test("a database of 6 GB warns in every system, whatever its own report says", () => {
  const size = (value, status = "ok") => rateSignals("CONTS", [{ key: "db_size", status, value }]).capacity;
  assert.deepEqual([size("0.4 GB"), size("5.9 GB"), size("6.0 GB"), size("402 MB"), size("-", "warning"), size("7.0 GB", "critical")], ["ok", "ok", "warning", "ok", "warning", "critical"]);
});

test("the endpoints keep the times of a send and hand them back", async () => {
  const send = (body) => hub.request("/api/v1/sys/page-speed", { method: "POST", headers: { authorization: "Bearer zztest-system-key", "content-type": "application/json" }, body: JSON.stringify(body) });
  const row = { page: "/live", device: "desktop", n: 1, total_ms: 4000, worst_ms: 4000, slow_n: 1, stuck_n: 0 };
  const person = { key: "7", name: "ZZTEST Person" };
  assert.equal((await send({ person, rows: [row], ...counts({ slow: [request({ page: "/live" })] }) })).status, 201);
  // An open tab from before a release, and a tab that only has requests to tell.
  assert.equal((await send({ person, rows: [row] })).status, 201);
  assert.equal((await send({ person, rows: [], ...counts() })).status, 201);
  const summary = (await hub.byHand("admin", "GET", "/api/v1/dev/page-speed?days=1&system=ZZ")).body;
  assert.deepEqual([summary.parts.length, summary.parts[0].slow, summary.parts[0].pages[0].page], [1, 2, "/live"]);
  const detail = (await hub.byHand("admin", "GET", "/api/v1/dev/page-speed/staff?days=1&system=ZZ&page=%2Flive&device=desktop")).body;
  assert.deepEqual([detail.people.length, detail.parts[0].slow, detail.requests], [1, 2, [{ path: "/api/orders", slow: 2, failed: 0, worstMs: 5000 }]]);
  assert.equal((await hub.byHand("admin", "GET", "/api/v1/dev/health")).status, 200);
});

test("times older than 30 days are deleted", async () => {
  await savePageSpeedTimes(db, "ZZ", "7", [opening()], readRequestCounts(counts()), Date.parse("2026-01-01T02:00:00Z"));
  await deleteOldPageSpeedTimes(db, 30, MORNING);
  const [{ left }] = await hub.sql`SELECT (SELECT count(*) FROM page_speed_slots WHERE day < '2026-02-01') + (SELECT count(*) FROM page_speed_requests WHERE day < '2026-02-01') + (SELECT count(*) FROM page_speed_totals WHERE day < '2026-02-01') AS left`;
  assert.equal(Number(left), 0);
});
