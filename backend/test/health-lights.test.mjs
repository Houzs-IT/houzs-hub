// Every light means something and a real problem reaches a person: what turns a light, and who is told when.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { buildDigest, sayDaySystem, summariseDaySystems } from "../src/services/health/digest-words.ts";
import { listSystemSignals } from "../src/services/health/signals.ts";

const hub = await startLiveHub();
after(() => hub.stop());

const { findProblems, sendHealthAlerts } = await import("../src/services/health/alerts.ts");
const { findStops, rateStops } = await import("../src/services/health/browser-stops.ts");
const { readDaysWithEvents } = await import("../src/services/health/day-events.ts");
const { computeNeedsOptimizing } = await import("../src/services/health/optimize.ts");
const { rateOpenings, rateRequests, readStaffSignals } = await import("../src/services/health/staff-waits.ts");
const { getDb, schema } = await import("../src/db/client.ts");
const db = getDb(hub.env);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = Date.parse("2026-03-02T04:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const check = (key, status, summary = "") => ({ key, label: key, value: "", status, summary });
const reportOf = (checks, changes = {}) => ({ ok: true, db: null, storage: null, checks, ...changes });
const SYSTEMS = [{ code: "ZZ", name: "ZZTEST System" }];
const signalsAt = (minutesOld, staff = new Map()) => listSystemSignals([], [{ systemCode: "ZZ", receivedAt: iso(NOON - minutesOld * MINUTE), report: reportOf([check("speed", "ok"), check("errors", "critical"), check("requests", "warning")]) }], SYSTEMS, [], staff, NOON)[0].signals;

test("a report that stopped says not measured, and another source that is fine does not turn it green", () => {
  assert.deepEqual(signalsAt(14), { speed: "ok", load: "warning", errors: "critical", capacity: "not_watched" });
  assert.deepEqual(signalsAt(16), { speed: "not_measured", load: "not_measured", errors: "not_measured", capacity: "not_watched" });
  const staff = new Map([["ZZ", [{ signal: "speed", status: "ok", note: "" }, { signal: "errors", status: "warning", note: "" }]]]);
  const mixed = signalsAt(16, staff);
  assert.deepEqual([mixed.speed, mixed.errors], ["not_measured", "warning"]);
});

test("a stuck database turns Speed red by the alarm's own rule", () => {
  const targets = [{ id: 1, name: "ZZTEST Shop", systemCode: "ZZ", active: 1, dbCheckUrl: "https://zztest.example/db" }];
  const runs = (...failed) => failed.map((dbFailed, i) => ({ targetId: 1, checkedAt: iso(NOON - (i * 5 + 1) * MINUTE), ok: 1, ms: 90, error: null, dbAsked: 10, dbFailed, dbMs: 40, dbError: null }));
  for (const [failed, isStuck] of [[[0, 0], false], [[1, 0], false], [[1, 1], true], [[0, 4], true]]) {
    const checks = runs(...failed);
    assert.equal(listSystemSignals(targets, [], SYSTEMS, checks, new Map(), NOON)[0].signals.speed, isStuck ? "critical" : "ok", String(failed));
    assert.equal(findProblems(targets, checks, [], new Map(), NOON).length, isStuck ? 1 : 0, String(failed));
  }
});

test("a quiet day is judged by share and by different people, and below 30 openings not at all", () => {
  const speedOf = (opened, slow, people) => rateOpenings([{ slot: 20, opened, slow }], people)[0];
  assert.equal(speedOf(49, 13, 3).status, "warning");
  assert.equal(speedOf(49, 13, 2).status, "ok", "two people may share one slow line");
  assert.equal(speedOf(49, 9, 9).status, "ok", "under one in five");
  assert.deepEqual(speedOf(29, 10, 5), { signal: "speed", status: "not_watched", note: "Staff waited over 3 s on 10 of 29 pages opened today (34%): too few to judge" });
});

test("single server errors are named beside a green light", () => {
  const addresses = [{ path: "/api/a", failed: 2 }, { path: "/api/b", failed: 1 }, { path: "/api/c", failed: 1 }, { path: "/api/d", failed: 1 }];
  const errors = rateRequests([{ hoursAgo: 0, asked: 60_000, over1500: 0, over2000: 0, failed: 4 }], addresses).find((entry) => entry.signal === "errors");
  assert.deepEqual(errors, { signal: "errors", status: "ok", note: "4 server errors in 24 h: /api/a (2), /api/b (1), /api/c (1) and 1 more addresses" });
});

test("pages that stop opening for 3 people, 10 times in a half hour, are red while it lasts", () => {
  const count = (changes) => ({ systemCode: "HC", day: "2026-03-02", slot: 29, stuck: 6, failed: 4, people: ["1", "2", "3"], ...changes });
  assert.deepEqual(findStops([count({ failed: 3 })]), []);
  assert.deepEqual(findStops([count({ people: ["1", "2"], stuck: 50 })]), []);
  const stops = findStops([count({ people: ["1", "2"], stuck: 3, failed: 0 }), count({ systemCode: "2990", people: ["2", "3"] })]);
  assert.deepEqual(stops, [{ program: "HC", day: "2026-03-02", slot: 29, people: 3, stopped: 13 }]);
  assert.deepEqual([29, 30, 31].map((slotNow) => rateStops(stops, slotNow)[0].status), ["critical", "critical", "ok"]);
  assert.equal(rateStops(stops, 31)[0].note, "Pages stopped opening between 14:30 and 15:00 for 3 people (13 stuck or failed)");
});

test("a stop the 5-minute checks missed reaches the light and stays in that day's history, as does a restart", async () => {
  const [{ id }] = await hub.sql`INSERT INTO health_targets (name, system_code, check_url, active, created_at, updated_at) VALUES ('ZZTEST Shop', 'ZZ', 'https://zztest.example', 0, '2026-03-01', '2026-03-01') RETURNING id`;
  await hub.sql`INSERT INTO health_days (day, target_id, checks, ok_count, down_minutes) VALUES ('2026-02-10', ${id}, 288, 288, 0), ('2026-02-11', ${id}, 288, 288, 0)`;
  for (const person of ["1", "2", "3", "4"]) await hub.sql`INSERT INTO page_speed_slots (day, slot, system_code, page, device, person_key, opened, worst_ms, slow, stuck) VALUES ('2026-02-10', 29, 'ZZ', '/orders', 'desktop', ${person}, 3, 60000, 3, 3)`;
  const during = (await readStaffSignals(db, Date.parse("2026-02-10T06:40:00Z"))).get("ZZ");
  assert.equal(during[0].status, "critical");
  await db.insert(schema.healthReports).values(["2026-02-10T08:00:00.000Z", "2026-02-11T02:00:00.000Z"].map((receivedAt) => ({ systemCode: "ZZ", receivedAt, ok: 1, report: reportOf([check("db_load", "warning", "Database restarted in the last 24 h (2026-02-10 14:45 MYT)")]) })));
  const rows = await readDaysWithEvents(db, "2026-02-10", "2026-02-11");
  assert.deepEqual(rows.map((row) => row.events?.map((event) => event.words)), [["pages stopped opening between 14:30 and 15:00 for 4 people (12 stuck or failed)", "database restarted at 14:45"], undefined]);
  const digest = buildDigest({ day: "2026-02-10", rows: [rows[0]], openProblems: [], unchecked: [] });
  assert.match(digest.text, /^Nothing is reported broken right now.\nTrouble yesterday: ZZTEST System: .*pages stopped opening/);
  await hub.sql`DELETE FROM health_reports`;
});

const dayRow = (day, systemCode, downMinutes, changes = {}) => ({ day, targetId: 1, name: "ZZTEST", systemCode, systemName: `ZZTEST ${systemCode}`, checks: 288, okCount: 200, avgMs: 400, maxMs: 900, downMinutes, criticals: 0, warnings: 0, ...changes });

test("a day with a known reason keeps its numbers and does not count as going down again", async () => {
  const rows = [dayRow("2026-12-26", "HC", 1255), dayRow("2026-12-29", "HC", 10), dayRow("2026-12-26", "ZZ", 5), dayRow("2026-12-29", "ZZ", 10)];
  assert.deepEqual(computeNeedsOptimizing(rows, [], Date.parse("2026-12-30T02:00:00Z")).map((entry) => entry.system), ["ZZTEST ZZ"]);
  const [{ id }] = await hub.sql`INSERT INTO health_targets (name, system_code, check_url, active, created_at, updated_at) VALUES ('ZZTEST Known', 'HC', 'https://zztest.example', 0, '2026-03-01', '2026-03-01') RETURNING id`;
  await hub.sql`INSERT INTO health_days (day, target_id, checks, ok_count, down_minutes) VALUES ('2026-12-26', ${id}, 288, 37, 1255)`;
  const [row] = await readDaysWithEvents(db, "2026-12-26", "2026-12-26");
  assert.deepEqual([row.downMinutes, row.events[0].kind], [1255, "hub_fault"]);
  assert.match(sayDaySystem(summariseDaySystems([row])[0]), /down about 1255 min.*checking fault/);
});

test("a problem that went quiet stays on the list as quiet for a week, and comes back up when it returns", () => {
  const rows = [dayRow("2026-03-01", "ZZ", 5), dayRow("2026-03-04", "ZZ", 5)];
  const quietOn = (day) => computeNeedsOptimizing(rows, [], Date.parse(`${day}T02:00:00Z`)).map((entry) => [entry.quietSince, entry.line]);
  assert.deepEqual(quietOn("2026-03-05"), [[null, "Keeps going down: on 2 of the last 7 days."]]);
  assert.deepEqual(quietOn("2026-03-06"), [["2026-03-04", "Keeps going down: on 2 of the 7 days up to 4 Mar."]]);
  assert.equal(quietOn("2026-03-11").length, 1);
  assert.equal(quietOn("2026-03-12").length, 0);
  const back = computeNeedsOptimizing([...rows, dayRow("2026-03-08", "ZZ", 5)], [], Date.parse("2026-03-09T02:00:00Z"));
  assert.equal(back[0].quietSince, null);
  const quiet = computeNeedsOptimizing(rows, [], Date.parse("2026-03-06T02:00:00Z"));
  assert.ok(buildDigest({ day: "2026-03-05", rows: [], openProblems: [], unchecked: [], optimizing: quiet }).text.endsWith("1 earlier problem quiet since a day or more: see the System health page."));
});

test("who is told, and when", async (t) => {
  const mails = [];
  const harnessFetch = globalThis.fetch;
  let isMailDown = false;
  globalThis.fetch = async (target, init) => {
    if (isMailDown) return new Response("no", { status: 500 });
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zztest" });
  };
  after(() => { globalThis.fetch = harnessFetch; });
  const env = { ...hub.env, RESEND_API_KEY: "zztest-mail-key", HEALTH_ALERT_TO: "it@example.test", HEALTH_ALERT_FROM: "hub@example.test" };
  const bell = async () => (await hub.byHand("admin", "GET", "/api/v1/dev/notices")).body.notices.map((notice) => notice.text);
  const startClean = async () => {
    for (const table of ["health_reports", "health_alerts", "mcp_counters", "meeting_notifications", "health_targets"]) await hub.sql`DELETE FROM ${hub.sql(table)}`;
    mails.length = 0;
  };
  const report = async (atMs, checks, changes) => {
    await db.insert(schema.healthReports).values({ systemCode: "ZZ", receivedAt: iso(atMs), ok: 1, report: reportOf(checks, changes) });
    await sendHealthAlerts(env, getDb(env), atMs);
  };

  await t.test("one red report alone is not told, the second is", async () => {
    await startClean();
    await report(NOON, [check("queue", "critical", "full")]);
    assert.deepEqual([mails.length, (await bell()).length], [0, 0]);
    await report(NOON + 5 * MINUTE, [check("queue", "ok")]);
    await report(NOON + 10 * MINUTE, [check("queue", "critical", "full")], { db: { ok: false, latency_ms: null } });
    assert.equal(mails.length, 0);
    await report(NOON + 15 * MINUTE, [check("queue", "critical", "full")]);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /- ZZTEST System: queue: full/);
  });

  await t.test("money and a refused key do not wait for a second report", async () => {
    await startClean();
    await report(NOON, [check("erp_payments", "critical", "5 waiting"), check("email", "critical", "The key was refused")]);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /5 waiting[^]*key was refused/);
  });

  await t.test("a second, different problem on the same day has its own email; one that goes on and off waits 6 hours", async () => {
    await startClean();
    const red = (key) => check(key, "critical", "broken");
    await report(NOON, [red("queue")]);
    await report(NOON + 5 * MINUTE, [red("queue"), red("disk")]);
    await report(NOON + 10 * MINUTE, [red("queue"), red("disk")]);
    assert.deepEqual(mails.map((mail) => /queue|disk/.exec(mail.text)[0]), ["queue", "disk"]);
    await report(NOON + 15 * MINUTE, []);
    for (const minutes of [20, 25]) await report(NOON + minutes * MINUTE, [red("queue")]);
    assert.equal(mails.length, 2);
    for (const minutes of [0, 5]) await report(NOON + 6 * HOUR + minutes * MINUTE, [red("queue")]);
    assert.equal(mails.length, 3, "still broken when the wait is over");
  });

  await t.test("a warning is told once when it is a day old, a short quiet spell does not start it again, and its end is told", async () => {
    await startClean();
    const yellow = [check("disk", "warning", "nearly full")];
    await report(NOON, yellow);
    await report(NOON + 10 * HOUR, yellow);
    assert.deepEqual(await bell(), []);
    await report(NOON + 10 * HOUR + 5 * MINUTE, []);
    await report(NOON + 11 * HOUR, yellow);
    for (const hours of [13, 15, 17, 19, 21, 23]) await report(NOON + hours * HOUR - MINUTE, yellow);
    assert.equal(mails.length, 0);
    isMailDown = true;
    await assert.rejects(report(NOON + 24 * HOUR, yellow), /Resend answered 500/);
    isMailDown = false;
    await report(NOON + 24 * HOUR + 5 * MINUTE, yellow);
    await report(NOON + 25 * HOUR, yellow);
    assert.deepEqual(mails.map((mail) => mail.subject), ["Warning: ZZTEST System"]);
    assert.equal((await bell()).length, 1);
    assert.match((await bell())[0], /^Warning: ZZTEST System: disk: nearly full \(since 2 Mar,? 12:00\)/);
    await report(NOON + 28 * HOUR, []);
    assert.match((await bell())[0], /^Fixed: ZZTEST System: disk: nearly full \(28 hours\)/);
  });

  await t.test("a warning that lasted less than a day is never told, one about money at once", async () => {
    await startClean();
    await report(NOON, [check("disk", "warning"), check("erp_payments", "warning", "1 needs a person")]);
    await report(NOON + 5 * MINUTE, [check("disk", "warning"), check("erp_payments", "warning", "1 needs a person")]);
    await report(NOON + 3 * HOUR, [check("erp_payments", "warning", "1 needs a person")]);
    assert.equal(mails.length, 1);
    assert.deepEqual((await bell()).map((text) => text.split(" (")[0]), ["Warning: ZZTEST System: erp_payments: 1 needs a person"]);
  });

  await t.test("a warning that turned red, or whose report stopped, is not told as fixed", async () => {
    const payments = (status) => [check("erp_payments", status, "1 needs a person")];
    const fixedLines = async () => (await bell()).filter((text) => text.startsWith("Fixed"));
    await startClean();
    await report(NOON, payments("warning"));
    for (const hours of [1, 2, 3, 4]) await report(NOON + hours * HOUR, payments("critical"));
    assert.deepEqual(await fixedLines(), [], "red now");
    await startClean();
    await report(NOON, payments("warning"));
    for (const hours of [1, 2, 3, 4]) await sendHealthAlerts(env, getDb(env), NOON + hours * HOUR);
    assert.deepEqual(await fixedLines(), [], "nobody knows");
    await report(NOON + 5 * HOUR, payments("ok"));
    await report(NOON + 8 * HOUR, payments("ok"));
    assert.equal((await fixedLines()).filter((text) => text.includes("erp_payments")).length, 1);
  });

  await t.test("a payment check that could not be read is no money warning, and does not use up the word about a real one", async () => {
    await startClean();
    await report(NOON, [check("erp_payments", "warning", "Could not be checked.")]);
    assert.deepEqual([mails.length, (await bell()).length], [0, 0]);
    await report(NOON + 5 * MINUTE, [check("erp_payments", "warning", "1 needs a person")]);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /1 needs a person/);
    await report(NOON + 10 * MINUTE, [check("erp_payments", "critical", "Could not be checked.")]);
    assert.equal(mails.length, 1, "red and unread waits for a second report");
  });

  await t.test("the daily summary names every open warning, and not as something broken", async () => {
    const { sendDailyDigest } = await import("../src/services/health/digest.ts");
    await startClean();
    await report(NOON, [check("erp_payments", "warning", "1 needs a person")]);
    mails.length = 0;
    await sendDailyDigest(env, getDb(env), NOON + 22 * HOUR);
    assert.match(mails[0].text, /Warnings:\n- ZZTEST System: erp_payments: 1 needs a person \(since 2 Mar,? 12:00\)/);
    assert.doesNotMatch(mails[0].text, /Needs a person today/);
  });

  await t.test("what the staff's browsers measured reaches a person too", async () => {
    await startClean();
    await hub.sql`INSERT INTO page_speed_totals (day, slot, system_code, asked, over_1500, over_2000, failed) VALUES ('2026-03-02', 24, 'ZZ', 100, 0, 0, 30)`;
    await report(NOON, []);
    assert.equal(mails.length, 1);
    assert.match(mails[0].text, /ZZTEST System: Errors, as staff see it: 30 server errors in 24 h/);
    await hub.sql`DELETE FROM page_speed_totals`;
  });
});

test("a long detail text is kept", async () => {
  const detail = "z".repeat(1500);
  await hub.request("/api/v1/sys/health", { method: "POST", headers: { authorization: "Bearer zztest-system-key", "content-type": "application/json" }, body: JSON.stringify({ ok: true, checks: [{ key: "queue", label: "Queue", status: "ok", detail }] }) });
  const [{ report }] = await hub.sql`SELECT report FROM health_reports ORDER BY id DESC LIMIT 1`;
  assert.equal(report.checks[0].detail.length, 1500);
});
