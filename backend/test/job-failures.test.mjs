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
  await watched(db, "meetingMail", fail, NOW + 600_000);
  await watched(db, "digest", fail, NOW);
  const check = await readJobCheck(db);
  assert.equal(check.status, "warning");
  assert.equal(check.value, "2 failing");
  assert.match(check.summary, /meeting reminders \(since 2 Mar,? 10:00\)/, "the time of the first failure, Malaysia time");
  assert.match(check.summary, /daily health summary/);

  await watched(db, "meetingMail", async () => {}, NOW + 900_000);
  await watched(db, "digest", async () => {}, NOW + 86_400_000);
  assert.equal((await readJobCheck(db)).value, "Running");
});
