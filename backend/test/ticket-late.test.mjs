// Who hears that a ticket is late, and only once. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub, PEOPLE } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { findLateLevel, tellLateTickets } = await import("../src/services/ticket-late.ts");
const { getDb } = await import("../src/db/client.ts");

const bob = PEOPLE.it[0];
const HOUR = 3_600_000;
const NOW = Date.parse("2026-03-10T04:00:00Z");
const makeTicket = async (code, hoursOld, { assigneeId = null, status = "open" } = {}) => {
  const at = new Date(NOW - hoursOld * HOUR).toISOString();
  await hub.sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, occurred_at, reporter_external_id, reporter_name, assignee_id, last_public_activity_at, last_public_actor, created_at, updated_at)
    VALUES (${code}, 'ZZ', 'bug', 'high', ${status}, 'ZZTEST printer', '', ${at}, 'zztest', 'ZZTEST Rita', ${assigneeId}, ${at}, 'reporter', ${at}, ${at})`;
};
const noticesOf = async (person) => (await hub.byHand(person, "GET", "/api/v1/dev/notices")).body.notices.map((notice) => notice.text.split(":")[0]).sort();

test("late and twice late, each once", () => {
  assert.equal(findLateLevel("high", 24), null);
  assert.equal(findLateLevel("high", 25), 1);
  assert.equal(findLateLevel("high", 49), 2);
  assert.equal(findLateLevel("high", 200), null);
  assert.equal(findLateLevel("medium", 73), 1);
});

test("the assignee hears of a late ticket, the desk only when nobody has it, the desk's leads at twice the time", async () => {
  await makeTicket("ZZ-0001", 25, { assigneeId: bob });
  await makeTicket("ZZ-0002", 25);
  await makeTicket("ZZ-0003", 49, { assigneeId: bob });
  await makeTicket("ZZ-0004", 25, { assigneeId: bob, status: "waiting_reporter" });
  await makeTicket("ZZ-0005", 500);
  await tellLateTickets(getDb(hub.env), NOW);
  await tellLateTickets(getDb(hub.env), NOW + HOUR / 2);
  // Admins hold every permission here: Bob has only tickets and notifications, Ben Lim only tickets.
  assert.deepEqual(await noticesOf("it"), ["ZZ-0001 is late", "ZZ-0002 is late"]);
  assert.deepEqual(await noticesOf("admin"), ["ZZ-0002 is late", "ZZ-0003 is still not done after twice the time it should take"]);
  assert.deepEqual(await noticesOf("benLim"), []);
});
