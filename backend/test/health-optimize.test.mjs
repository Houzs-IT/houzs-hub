// The "Needs optimizing" list and its Monday paragraph. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { buildDigest } from "../src/services/health/digest-words.ts";

const hub = await startLiveHub();
after(() => hub.stop());

const { computeNeedsOptimizing, readNeedsOptimizing } = await import("../src/services/health/optimize.ts");
const { sendDailyDigest } = await import("../src/services/health/digest.ts");
const { getDb, schema } = await import("../src/db/client.ts");

const row = (day, changes) => ({ day, targetId: 1, name: "ZZTEST Shop", systemCode: "ZZ", systemName: "ZZTEST System", checks: 288, okCount: 288, avgMs: 400, maxMs: 900, downMinutes: 0, criticals: 0, warnings: 0, ...changes });
const days = (count) => Array.from({ length: count }, (_, index) => `2026-03-0${index + 1}`);
const reportDay = (day, changes) => ({ systemCode: "ZZ", systemName: "ZZTEST System", checkName: "queue", day, label: "Job queue", summary: `waiting on ${day}`, lastAt: `${day}T12:00:00.000Z`, ...changes });
// The morning after the last of so many days from 1 March on.
const after1March = (dayCount) => Date.parse("2026-03-01T01:00:00Z") + dayCount * 86_400_000;
const kinds = (entries) => entries.map((entry) => entry.kind);

test("slow: 3 days over 2000 ms, not 2, and not at exactly 2000 ms", () => {
  assert.deepEqual(computeNeedsOptimizing(days(2).map((day) => row(day, { avgMs: 2001 })), [], after1March(2)), []);
  assert.deepEqual(computeNeedsOptimizing(days(3).map((day) => row(day, { avgMs: 2000 })), [], after1March(3)), []);
  const [entry] = computeNeedsOptimizing(days(3).map((day) => row(day, { avgMs: 2001 })), [], after1March(3));
  assert.deepEqual(entry, { kind: "slow", system: "ZZTEST System", quietSince: null, line: "Slow to answer: over 2 seconds on average on 3 of the last 7 days.", evidence: "Average answer time: 1 Mar 2001 ms, 2 Mar 2001 ms, 3 Mar 2001 ms" });
});

test("down: 2 days with downtime, not 1; two addresses on one day are one day", () => {
  const oneDay = [row("2026-03-01", { downMinutes: 5 }), row("2026-03-01", { targetId: 2, downMinutes: 20 }), row("2026-03-02")];
  assert.deepEqual(computeNeedsOptimizing(oneDay, [], after1March(2)), []);
  const [entry] = computeNeedsOptimizing([...oneDay, row("2026-03-03", { downMinutes: 10 })], [], after1March(3));
  assert.equal(entry.line, "Keeps going down: on 2 of the last 7 days.");
  assert.equal(entry.evidence, "About 30 min down in all: 1 Mar 20 min, 3 Mar 10 min");
});

test("recurring: the same check on 4 days, not 3, and not 4 days spread over two checks or systems", () => {
  assert.deepEqual(computeNeedsOptimizing([], days(3).map((day) => reportDay(day)), after1March(3)), []);
  const spread = [...days(2).map((day) => reportDay(day)), reportDay("2026-03-03", { checkName: "disk" }), reportDay("2026-03-04", { systemCode: "YY" })];
  assert.deepEqual(computeNeedsOptimizing([], spread, after1March(4)), []);
  const [entry] = computeNeedsOptimizing([], days(4).map((day) => reportDay(day)), after1March(4));
  assert.deepEqual(entry, { kind: "recurring", system: "ZZTEST System", quietSince: null, line: "The same problem keeps coming back: Job queue.", evidence: "Seen on 4 of the last 7 days. Latest: waiting on 2026-03-04" });
});

test("no data gives an empty list, and the summary says nothing about optimizing", () => {
  assert.deepEqual(computeNeedsOptimizing([], [], after1March(3)), []);
  assert.doesNotMatch(buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: [], optimizing: [] }).text, /optimizing/);
});

test("the summary lists 5 entries at most", () => {
  const optimizing = Array.from({ length: 7 }, (_, index) => ({ kind: "slow", system: `ZZTEST ${index}`, line: "Slow.", evidence: "" }));
  const { text } = buildDigest({ day: "2026-03-01", rows: [], openProblems: [], unchecked: [], optimizing });
  assert.ok(text.endsWith("- ZZTEST 4: Slow.\nAnd 2 more on the System health page."));
});

// 2 March 2026 is a Monday.
const at = (day) => Date.parse(`${day}T02:00:00Z`);

test("the list is read from the last 7 Malaysia days, for people who see System health", async () => {
  const db = getDb(hub.env);
  const report = (receivedAt, status, summary) => db.insert(schema.healthReports).values({ systemCode: "ZZ", receivedAt, ok: 1, report: { ok: true, checks: [{ key: "queue", label: "Job queue", status, value: "", summary }] } });
  // Read on 7 March: the window of reports starts on 1 March, Malaysia time (28 February 16:00 UTC).
  await report("2026-02-28T15:59:00.000Z", "critical", "too old");
  await report("2026-02-28T16:00:00.000Z", "warning", "first");
  await report("2026-03-02T01:00:00.000Z", "warning", "second");
  await report("2026-03-03T01:00:00.000Z", "critical", "third");
  await report("2026-03-03T02:00:00.000Z", "ok", "fine again");
  await report("2026-03-04T01:00:00.000Z", "ok", "fine");
  assert.deepEqual(await readNeedsOptimizing(db, at("2026-03-07")), []);
  await report("2026-03-05T01:00:00.000Z", "warning", "earlier that day");
  await report("2026-03-05T02:00:00.000Z", "warning", "newest");
  const entries = await readNeedsOptimizing(db, at("2026-03-07"));
  assert.deepEqual(kinds(entries), ["recurring"]);
  assert.deepEqual([entries[0].evidence, entries[0].quietSince], ["Seen on 4 of the 7 days up to 5 Mar. Latest: newest", "2026-03-05"]);

  assert.equal((await hub.byHand("none", "GET", "/api/v1/dev/health/optimize")).status, 403);
  const answer = await hub.byHand("admin", "GET", "/api/v1/dev/health/optimize");
  assert.equal(answer.status, 200);
  assert.ok(Array.isArray(answer.body.entries));
  assert.equal(typeof (await hub.callTool("admin", "health_summary", {})).value.needsOptimizing.count, "number");
});

test("the paragraph goes out on Monday only, and a list that cannot be read does not stop the summary", async () => {
  const mails = [];
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zztest" });
  };
  after(() => { globalThis.fetch = harnessFetch; });
  const env = { ...hub.env, RESEND_API_KEY: "zztest-mail-key", HEALTH_ALERT_TO: "it@example.test" };
  const [{ id }] = await hub.sql`INSERT INTO health_targets (name, system_code, check_url, active, created_at, updated_at) VALUES ('ZZTEST Shop', 'ZZ', 'https://zztest.example', 1, '2026-03-01', '2026-03-01') RETURNING id`;
  // Down on two days that are inside the last 7 of Sunday, Monday and Tuesday alike.
  for (const day of ["2026-02-24", "2026-02-25", "2026-02-28", "2026-03-01"]) await hub.sql`INSERT INTO health_days (day, target_id, checks, ok_count, down_minutes) VALUES (${day}, ${id}, 288, 287, 5)`;

  for (const day of ["2026-03-01", "2026-03-02", "2026-03-03"]) await sendDailyDigest(env, getDb(env), at(day));
  assert.deepEqual(mails.map((mail) => mail.text.includes("Needs optimizing this week:\n- ZZTEST System: Keeps going down")), [false, true, false]);
  assert.doesNotMatch(mails[0].text + mails[2].text, /optimizing/);

  // The next Monday, with the reports unreadable.
  await hub.sql`ALTER TABLE health_reports RENAME TO health_reports_gone`;
  try {
    await assert.rejects(readNeedsOptimizing(getDb(env), at("2026-03-09")));
    await sendDailyDigest(env, getDb(env), at("2026-03-09"));
  } finally {
    await hub.sql`ALTER TABLE health_reports_gone RENAME TO health_reports`;
  }
  assert.equal(mails.length, 4);
  assert.doesNotMatch(mails[3].text, /optimizing/);
});
