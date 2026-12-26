// The daily rollup and the morning summary. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { buildDigest, sayDaySystem, summariseDaySystems } from "../src/services/health/digest-words.ts";

const hub = await startLiveHub();
after(() => hub.stop());

const { rollUpDay, readDays } = await import("../src/services/health/rollup.ts");
const { sendDailyDigest } = await import("../src/services/health/digest.ts");
const { getDb, schema } = await import("../src/db/client.ts");

const row = (changes) => ({ day: "2026-03-01", targetId: 1, name: "ZZTEST Shop", systemCode: "ZZ", systemName: "ZZTEST System", checks: 288, okCount: 288, avgMs: 400, maxMs: 900, downMinutes: 0, criticals: 0, warnings: 0, ...changes });

test("summary wording: a good day", () => {
  const digest = buildDigest({ day: "2026-03-01", rows: [row()], openProblems: [], unchecked: [] });
  assert.equal(digest.subject, "System health, 1 March 2026: all fine");
  assert.equal(digest.notice, "Daily system health: All systems were fine yesterday.");
  assert.match(digest.text, /- ZZTEST System: no downtime, slowest average 400 ms, no serious problems$/);
});

test("summary wording: an empty day never claims all was fine", () => {
  const digest = buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: ["ZZTEST Shop"] });
  assert.equal(digest.subject, "System health, 1 March 2026: no results");
  assert.equal(digest.text, "There are no health results for yesterday, so we cannot say if the systems were fine.");
});

test("summary wording: a bad day leads with what needs a person", () => {
  const rows = [row({ downMinutes: 20, avgMs: 2500, criticals: 1, warnings: 2 }), row({ targetId: 2, downMinutes: 5 })];
  const digest = buildDigest({ day: "2026-03-01", rows, openProblems: [{ system: "ZZTEST System", what: "Down: Answered 502" }], unchecked: ["ZZTEST New"] });
  assert.equal(digest.subject, "System health, 1 March 2026: needs a person today");
  assert.ok(digest.text.startsWith("Needs a person today: ZZTEST System: Down: Answered 502.\nTrouble yesterday: ZZTEST System: down about 20 min, slowest average 2500 ms (slow), 1 serious problem, 2 warnings.\nNot checked yesterday: ZZTEST New."));
  assert.doesNotMatch(digest.text, /All systems were fine/);
  const [neverUp] = summariseDaySystems([row({ avgMs: null, downMinutes: 1440 })]);
  assert.equal(sayDaySystem(neverUp), "ZZTEST System: down about 1440 min, never answered, no serious problems");
});

const addTarget = async (name) => (await hub.sql`INSERT INTO health_targets (name, system_code, check_url, active, created_at, updated_at) VALUES (${name}, 'ZZ', 'https://zztest.example', 1, '2026-03-01', '2026-03-01') RETURNING id`)[0].id;

test("rollup: one Malaysia day per address, with the system's report problems counted once each", async () => {
  const db = getDb(hub.env);
  const targetId = await addTarget("ZZTEST Shop");
  // 1 March in Malaysia runs from 28 February 16:00 to 1 March 16:00, UTC.
  const checks = [["2026-02-28T15:59:00.000Z", 0, 9999], ["2026-02-28T16:00:00.000Z", 1, 100], ["2026-03-01T01:00:00.000Z", 1, 301], ["2026-03-01T02:00:00.000Z", 0, 5000], ["2026-03-01T15:59:00.000Z", 0, null], ["2026-03-01T16:00:00.000Z", 0, 1]];
  for (const [checkedAt, ok, ms] of checks) await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms) VALUES (${targetId}, ${checkedAt}, ${ok}, ${ms})`;
  const report = (receivedAt, statuses) => db.insert(schema.healthReports).values({ systemCode: "ZZ", receivedAt, ok: 1, report: { ok: true, checks: statuses.map(([key, status]) => ({ key, label: key, status, value: "", summary: "" })) } });
  await report("2026-03-01T03:00:00.000Z", [["queue", "warning"], ["disk", "warning"], ["mail", "ok"]]);
  await report("2026-03-01T03:05:00.000Z", [["queue", "critical"], ["disk", "warning"]]);
  await report("2026-03-01T16:05:00.000Z", [["late", "critical"]]);
  await hub.sql`INSERT INTO health_days (day, target_id, checks, ok_count, down_minutes) VALUES ('2025-01-25', ${targetId}, 1, 1, 0), ('2025-01-26', ${targetId}, 1, 1, 0)`;

  await rollUpDay(db, "2026-03-01");
  await rollUpDay(db, "2026-03-01");

  const rows = await readDays(db, "2026-03-01", "2026-03-01");
  assert.equal(rows.length, 1);
  const { checks: checkCount, okCount, avgMs, maxMs, downMinutes, criticals, warnings } = rows[0];
  assert.deepEqual([checkCount, okCount, avgMs, maxMs, downMinutes, criticals, warnings], [4, 2, 201, 301, 10, 1, 1]);
  // 400 days are kept, the rolled day included.
  const kept = await hub.sql`SELECT day FROM health_days ORDER BY day`;
  assert.deepEqual(kept.map((keptRow) => keptRow.day), ["2025-01-26", "2026-03-01"]);
});

test("the morning summary is one notice per person and one email a day", async () => {
  const mails = [];
  const harnessFetch = globalThis.fetch;
  let isMailDown = true;
  globalThis.fetch = async (target, init) => {
    if (isMailDown) return new Response("no", { status: 500 });
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zztest" });
  };
  after(() => { globalThis.fetch = harnessFetch; });
  const env = { ...hub.env, RESEND_API_KEY: "zztest-mail-key", HEALTH_ALERT_TO: "it@example.test" };
  const tenInMalaysia = Date.parse("2026-03-02T02:00:00Z");

  await assert.rejects(sendDailyDigest(env, getDb(env), tenInMalaysia), /Resend answered 500/);
  isMailDown = false;
  await sendDailyDigest(env, getDb(env), tenInMalaysia);
  await sendDailyDigest(env, getDb(env), tenInMalaysia);

  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "System health, 1 March 2026: had trouble");
  const { notices } = (await hub.byHand("admin", "GET", "/api/v1/dev/notices")).body;
  assert.equal(notices.length, 1);
  assert.match(notices[0].text, /Trouble yesterday: ZZTEST System: down about 10 min/);
  assert.equal((await hub.byHand("none", "GET", "/api/v1/dev/notices")).body.notices.length, 0);
});

test("the past days are for people who see System health, and the quick answer names yesterday", async () => {
  const yesterday = new Date(Date.now() + 8 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
  const [{ id }] = await hub.sql`SELECT min(id) AS id FROM health_targets WHERE name = 'ZZTEST Shop'`;
  await hub.sql`INSERT INTO health_days (day, target_id, checks, ok_count, avg_ms, down_minutes) VALUES (${yesterday}, ${id}, 288, 287, 120, 5)`;

  assert.equal((await hub.byHand("none", "GET", "/api/v1/dev/health/days")).status, 403);
  const { body } = await hub.byHand("admin", "GET", "/api/v1/dev/health/days");
  assert.equal(body.to, yesterday);
  assert.deepEqual([body.rows.at(-1).day, body.rows.at(-1).name, body.rows.at(-1).downMinutes], [yesterday, "ZZTEST Shop", 5]);

  const answer = await hub.callTool("admin", "health_summary", {});
  const signals = answer.value.signals.find((entry) => entry.system === "ZZTEST System");
  assert.deepEqual(signals && [signals.speed, signals.load, signals.errors, signals.capacity, signals.fromReportMinsAgo > 15], ["not_watched", "not_watched", "not_watched", "not_watched", true]);
  assert.deepEqual(answer.value.yesterday, { day: yesterday, systems: ["ZZTEST System: down about 5 min, slowest average 120 ms, no serious problems"] });
});
