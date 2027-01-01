// The hub's own background work: a job that keeps failing shows in the hub's report. A throwaway Postgres.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { readJobCheck, watched } = await import("../src/services/health/job-failures.ts");
const { getDb } = await import("../src/db/client.ts");

test("a daily job is told at its first failure, a frequent one at its third, and a good run clears it", async () => {
  const db = getDb(hub.env);
  const fail = async () => { throw new Error("no answer"); };
  const NOW = Date.parse("2026-03-02T02:00:00Z");
  assert.equal((await readJobCheck(db)).status, "ok");

  await watched(db, "meetingMail", fail, NOW);
  await watched(db, "meetingMail", fail, NOW + 300_000);
  assert.equal((await readJobCheck(db)).status, "ok", "two misses are a blip");
  await watched(db, "digest", fail, NOW);
  assert.equal((await readJobCheck(db)).status, "warning", "one lost summary");
  await watched(db, "meetingMail", fail, NOW + 600_000);
  const check = await readJobCheck(db);
  assert.equal(check.status, "critical", "staff are not reminded of their meetings");
  assert.equal(check.value, "2 failing");
  assert.match(check.summary, /meeting reminders \(since 2 Mar,? 10:00\)/, "the time of the first failure, Malaysia time");
  assert.match(check.summary, /daily health summary/);

  await watched(db, "meetingMail", async () => {}, NOW + 900_000);
  await watched(db, "digest", async () => {}, NOW + 86_400_000);
  assert.equal((await readJobCheck(db)).value, "Running");
});

test("work that tells people something is red when it keeps failing, other work stays a warning", async () => {
  const db = getDb(hub.env);
  const fail = async () => { throw new Error("no answer"); };
  const statusAfter = async (job, runs) => {
    await hub.sql`DELETE FROM job_failures`;
    for (let run = 0; run < runs; run += 1) await watched(db, job, fail);
    return (await readJobCheck(db)).status;
  };
  for (const job of ["alarms", "digest", "briefs"]) assert.equal(await statusAfter(job, 2), "critical", job);
  assert.equal(await statusAfter("alarms", 1), "ok", "one miss is a blip");
  assert.deepEqual([await statusAfter("mailSync", 11), await statusAfter("mailSync", 12)], ["warning", "critical"]);
  assert.equal(await statusAfter("aiCosts", 5), "warning");
  await hub.sql`DELETE FROM job_failures`;
});

test("a watcher outside hears when the checks stopped or the alarms are not sent", async () => {
  const db = getDb(hub.env);
  const ask = async () => { const { status, body } = await hub.request("/api/health/alarms"); return [status, body.checks_running, body.alarms_sent]; };
  await hub.sql`DELETE FROM health_checks`;
  assert.deepEqual(await ask(), [503, false, true]);
  const [{ id }] = await hub.sql`INSERT INTO health_targets (name, check_url, active, created_at, updated_at) VALUES ('ZZTEST Shop', 'https://zztest.example', 1, '2026-03-01', '2026-03-01') RETURNING id`;
  const check = (minutesAgo) => hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms) VALUES (${id}, ${new Date(Date.now() - minutesAgo * 60_000).toISOString()}, 1, 1)`;
  await check(16);
  assert.deepEqual(await ask(), [503, false, true]);
  await check(4);
  assert.deepEqual(await ask(), [200, true, true]);
  for (let run = 0; run < 2; run += 1) await watched(db, "alarms", async () => { throw new Error("no answer"); });
  assert.deepEqual(await ask(), [503, true, false]);
});
