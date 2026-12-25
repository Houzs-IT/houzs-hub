// Who a ticket's activity reaches on the bell. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub, PEOPLE } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const [adminId, bob] = [PEOPLE.admin[0], PEOPLE.it[0]];

const makeTicket = async (code) => {
  const at = new Date().toISOString();
  const [ticket] = await hub.sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, occurred_at, reporter_external_id, reporter_name, last_public_activity_at, last_public_actor, created_at, updated_at)
    VALUES (${code}, 'ZZ', 'bug', 'medium', 'open', ${`ZZTEST ${code}`}, '', ${at}, 'zztest', 'ZZTEST Rita', ${at}, 'reporter', ${at}, ${at}) RETURNING id`;
  await addEvent(ticket.id, "created", null, "reporter");
  return ticket.id;
};

async function addEvent(ticketId, kind, userId, authorKind = "developer", toValue = null, fromValue = null) {
  await hub.sql`INSERT INTO ticket_events (ticket_id, kind, visibility, author_kind, author_name, user_id, from_value, to_value, created_at)
    VALUES (${ticketId}, ${kind}, 'public', ${authorKind}, 'ZZTEST', ${userId}, ${fromValue}, ${toValue}, ${new Date().toISOString()})`;
}

const readBell = async (person, query = "") => {
  const { body } = await hub.byHand(person, "GET", `/api/v1/dev/notifications${query}`);
  return body.notifications.map((notification) => `${notification.ticket_code} ${notification.kind}`).sort();
};
const readCount = async (person) => (await hub.byHand(person, "GET", "/api/v1/dev/tickets/stats")).body.unread_notifications;
const assign = (ticketId, userId) => hub.sql`UPDATE tickets SET assignee_id = ${userId} WHERE id = ${ticketId}`;

test("the desk hears of a ticket until somebody has it, then only its assignee does, and never of their own action", async () => {
  // Everybody's bell starts here.
  for (const person of ["admin", "other", "it"]) await readCount(person);
  const ticketId = await makeTicket("ZZ-0001");
  await addEvent(ticketId, "comment", null, "reporter");
  for (const person of ["other", "it"]) assert.deepEqual(await readBell(person), ["ZZ-0001 comment", "ZZ-0001 created"]);

  await assign(ticketId, bob);
  await addEvent(ticketId, "status", adminId, "developer", "on_hold", "open");
  await addEvent(ticketId, "comment", bob);
  await addEvent(ticketId, "status", null, "system", "in_progress", "waiting_reporter");
  assert.deepEqual(await readBell("it"), ["ZZ-0001 comment", "ZZ-0001 status"]);
  assert.deepEqual(await readBell("other"), []);
  assert.deepEqual(await readBell("admin"), []);
  assert.equal(await readCount("it"), 2);
  assert.equal(await readCount("other"), 0);
  assert.deepEqual(await readBell("it", "?unread=1"), await readBell("it"));

  await hub.sql`UPDATE users SET active = 0 WHERE id = ${bob}`;
  assert.deepEqual(await readBell("other"), ["ZZ-0001 comment", "ZZ-0001 comment", "ZZ-0001 created", "ZZ-0001 status"]);
  await hub.sql`UPDATE users SET active = 1 WHERE id = ${bob}`;
});

test("an assignee without Get notifications hears of their own ticket only, and one who can no longer open tickets counts as nobody", async () => {
  const [ben, cara] = [PEOPLE.benLim[0], PEOPLE.none[0]];
  for (const person of ["benLim", "other"]) await readCount(person);
  const [ticketId, unassignedId] = [await makeTicket("ZZ-0002"), await makeTicket("ZZ-0003")];
  await assign(ticketId, ben);
  await addEvent(ticketId, "comment", null, "reporter");
  await addEvent(unassignedId, "comment", null, "reporter");
  const only = async (person, code) => (await readBell(person)).filter((line) => line.startsWith(code));
  assert.deepEqual(await readBell("benLim"), ["ZZ-0002 comment"]);
  assert.equal(await readCount("benLim"), 1);
  assert.deepEqual(await only("other", "ZZ-0002"), []);
  assert.deepEqual(await only("other", "ZZ-0003"), ["ZZ-0003 comment", "ZZ-0003 created"]);

  await assign(ticketId, cara);
  assert.deepEqual(await readBell("benLim"), []);
  assert.deepEqual(await only("other", "ZZ-0002"), ["ZZ-0002 comment", "ZZ-0002 created"]);
});
