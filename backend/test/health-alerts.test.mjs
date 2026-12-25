// Who hears about a system's health, and how often by email. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub, PEOPLE } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { sendHealthAlerts, systemOfAlert } = await import("../src/services/health/alerts.ts");
const { getDb } = await import("../src/db/client.ts");

test("every start and fix is a hub notice; each system is emailed once a day at most", async () => {
  const mails = [];
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zztest" });
  };
  after(() => { globalThis.fetch = harnessFetch; });
  const env = { ...hub.env, RESEND_API_KEY: "zztest-mail-key", HEALTH_ALERT_TO: "it@example.test", HEALTH_ALERT_FROM: "hub@example.test" };
  const [target] = await hub.sql`INSERT INTO health_targets (name, check_url, active, created_at, updated_at) VALUES ('ZZTEST Shop', 'https://zztest.example', 1, '2026-03-01', '2026-03-01') RETURNING id`;
  // Noon in Malaysia, so every step below falls on one day.
  const noon = Date.parse("2026-03-02T04:00:00Z");
  const check = async (isUp, atMs) => {
    for (const offset of [2, 1]) await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms) VALUES (${target.id}, ${new Date(atMs - offset * 60_000).toISOString()}, ${isUp ? 1 : 0}, 1)`;
    await sendHealthAlerts(env, getDb(env), atMs);
  };

  await check(false, noon);
  await check(false, noon + 3_600_000);
  await check(true, noon + 2 * 3_600_000);
  await check(false, noon + 3 * 3_600_000);
  assert.equal(mails.length, 1);
  assert.equal(mails[0].subject, "Problem: ZZTEST Shop");
  const { notices } = (await hub.byHand("admin", "GET", "/api/v1/dev/notices")).body;
  assert.deepEqual(notices.map((notice) => notice.text.split(":")[0]), ["Problem", "Fixed", "Problem"]);
  assert.equal((await hub.byHand("none", "GET", "/api/v1/dev/notices")).body.unread, 0);

  await check(true, noon + 23 * 3_600_000);
  await check(false, noon + 24 * 3_600_000);
  assert.equal(mails.length, 2);
});

test("a problem goes to whoever can fix it, and to the watchers only when nobody can", async () => {
  const watcher = PEOPLE.benLim[0];
  await hub.sql`UPDATE users SET perm_allow = 'health_view' WHERE id = ${watcher}`;
  const countOf = async (person) => (await hub.byHand(person, "GET", "/api/v1/dev/notices")).body.notices.length;
  const report = async (atMs) => {
    await hub.sql`INSERT INTO health_targets (name, check_url, active, created_at, updated_at) VALUES (${`ZZTEST ${atMs}`}, 'https://zztest.example', 1, '2026-03-01', '2026-03-01')`;
    await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms) SELECT max(id), ${new Date(atMs - 60_000).toISOString()}, 0, 1 FROM health_targets`;
    await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms) SELECT max(id), ${new Date(atMs - 120_000).toISOString()}, 0, 1 FROM health_targets`;
    await sendHealthAlerts(hub.env, getDb(hub.env), atMs);
  };

  await report(Date.parse("2026-04-02T04:00:00Z"));
  assert.equal(await countOf("benLim"), 0);
  await hub.sql`UPDATE users SET active = 0 WHERE perm_allow LIKE '%health_edit%'`;
  await report(Date.parse("2026-04-03T04:00:00Z"));
  assert.ok((await countOf("benLim")) > 0);
});

test("a system's checked addresses and its report count as one system for the daily email", () => {
  const codes = new Map([[1, "ZZ"], [2, "ZZ"]]);
  const keys = ["target:1", "target:2", "report:ZZ:db"].map((key) => systemOfAlert({ key, system: "ZZTEST Shop" }, codes));
  assert.deepEqual(keys, ["ZZ", "ZZ", "ZZ"]);
  assert.equal(systemOfAlert({ key: "target:3", system: "ZZTEST Other" }, codes), "ZZTEST Other");
});
