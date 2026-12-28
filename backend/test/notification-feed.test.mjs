// Ticket activity and hub notices come back as one list, newest first. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub, PEOPLE } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { addHubNotice, describeHubNotice } = await import("../src/services/hub-notices.ts");
const { mcpDbFrom } = await import("../src/services/mcp/db.ts");

const bob = PEOPLE.it[0];
const cara = PEOPLE.none[0];
const feedOf = async (person, query = "") => (await hub.byHand(person, "GET", `/api/v1/dev/notices/feed${query}`)).body;
const titlesOf = (feed) => feed.notifications.map((notification) => notification.ticket_title);

test("a long sentence becomes a label, a title and one detail line", () => {
  assert.deepEqual(describeHubNotice('CONTS-0150 is late: "why cant auto rounding ?". High priority should be done within 24 hours.'), {
    label: "Late", ticket_code: "CONTS-0150", ticket_title: "why cant auto rounding ?", body: "High priority should be done within 24 hours.",
  });
  assert.deepEqual(describeHubNotice('2990-0092 is still not done after twice the time it should take: "Purchase order consignment". It is with Gan CGuang.'), {
    label: "Still late", ticket_code: "2990-0092", ticket_title: "Purchase order consignment", body: "Twice the time it should take. It is with Gan CGuang.",
  });
  assert.deepEqual(describeHubNotice("Problem: Houzs ERP: Background jobs: ac-snapshot-so: Last run never finished (started 3 h ago)"), {
    label: "Problem", ticket_code: null, ticket_title: "Houzs ERP", body: "Background jobs: ac-snapshot-so: Last run never finished (started 3 h ago)",
  });
  assert.deepEqual(describeHubNotice("Fixed: Houzs ERP: Down: Answered 404 (12 min)"), {
    label: "Fixed", ticket_code: null, ticket_title: "Houzs ERP", body: "Down: Answered 404 (12 min)",
  });
  assert.deepEqual(describeHubNotice("ZZTEST Dan asked for AI Connector access. Approve or reject it on the AI Connector page."), {
    label: "Hub", ticket_code: null, ticket_title: "ZZTEST Dan asked for AI Connector access.", body: "Approve or reject it on the AI Connector page.",
  });
  assert.deepEqual(describeHubNotice("Your morning brief for 2026-03-10 is ready."), {
    label: "Hub", ticket_code: null, ticket_title: "Your morning brief for 2026-03-10 is ready.", body: null,
  });
});

test("one list by date, and the tabs and Unread only cover hub notices too", async () => {
  const store = mcpDbFrom(hub.sql);
  const at = (day) => `2026-03-${day}T04:00:00.000Z`;
  await hub.sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, occurred_at, reporter_external_id, reporter_name, last_public_activity_at, last_public_actor, created_at, updated_at)
    VALUES ('ZZ-0001', 'ZZ', 'bug', 'high', 'open', 'ZZTEST printer', '', ${at("02")}, 'zztest', 'ZZTEST Rita', ${at("02")}, 'reporter', ${at("02")}, ${at("02")})`;
  await hub.sql`INSERT INTO ticket_events (ticket_id, kind, visibility, author_kind, author_name, created_at)
    SELECT id, 'created', 'public', 'reporter', 'ZZTEST Rita', ${at("02")} FROM tickets WHERE code = 'ZZ-0001'`;
  for (const person of [bob, cara]) {
    await addHubNotice(store, [person], "Problem: ZZTEST System: Down: Answered 404", "/health");
    await addHubNotice(store, [person], 'ZZ-0001 is late: "ZZTEST printer". High priority should be done within 24 hours.', "/tickets/ZZ-0001");
  }
  await hub.sql`UPDATE meeting_notifications SET created_at = ${at("01")} WHERE text LIKE 'Problem:%'`;
  await hub.sql`UPDATE meeting_notifications SET created_at = ${at("03")} WHERE text LIKE 'ZZ-0001 is late%'`;

  const everything = await feedOf("it");
  assert.deepEqual(everything.notifications.map((notification) => [notification.kind, notification.created_at.slice(0, 10)]), [["hub", "2026-03-03"], ["created", "2026-03-02"], ["hub", "2026-03-01"]]);
  assert.equal(everything.total, 3);
  assert.equal(everything.notifications[0].link, "/tickets/ZZ-0001");
  assert.equal(everything.notifications[0].is_read, false);

  assert.deepEqual(titlesOf(await feedOf("it", "?page_size=2&page=2")), ["ZZTEST System"]);
  assert.deepEqual((await feedOf("it", "?filter=hub")).notifications.map((notification) => notification.kind), ["hub", "hub"]);
  assert.deepEqual((await feedOf("it", "?filter=tickets")).notifications.map((notification) => notification.kind), ["created"]);

  await hub.byHand("it", "POST", "/api/v1/dev/notices/read", { id: everything.notifications[0].id });
  const unread = await feedOf("it", "?unread=1");
  assert.deepEqual(titlesOf(unread), ["ZZTEST System"]);
  assert.equal(unread.total, 1);

  // Cara cannot open tickets: she gets her hub notices and never the desk's ticket activity.
  assert.deepEqual((await feedOf("none")).notifications.map((notification) => notification.kind), ["hub", "hub"]);
  assert.deepEqual((await feedOf("none", "?filter=tickets")).notifications, []);

  // An imported note can carry an older date than the row before it: paging still shows every row once.
  await hub.sql`INSERT INTO ticket_events (ticket_id, kind, visibility, author_kind, author_name, created_at)
    SELECT id, 'created', 'public', 'reporter', 'ZZTEST Rita', ${at("01")} FROM tickets WHERE code = 'ZZ-0001'`;
  const datesOf = async (page) => (await feedOf("it", `?filter=tickets&page_size=1&page=${page}`)).notifications.map((notification) => notification.created_at.slice(0, 10));
  assert.deepEqual([await datesOf(1), await datesOf(2)], [["2026-03-01"], ["2026-03-02"]]);
  assert.deepEqual(await datesOf("1e9"), []);
  assert.deepEqual(await datesOf("1.5"), ["2026-03-01"]);
});
