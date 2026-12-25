// The notices list holds what the bell counts. A throwaway Postgres; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub, PEOPLE } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

test("an old unread notice is not pushed off the list by newer read ones", async () => {
  const key = `hub:${PEOPLE.it[0]}`;
  await hub.sql`INSERT INTO meeting_notifications (person_key, text, created_at) VALUES (${key}, ${"ZZTEST old\n/"}, '2026-03-01')`;
  await hub.sql`INSERT INTO meeting_notifications (person_key, text, created_at, read_at) SELECT ${key}, ${"ZZTEST read\n/"}, '2026-03-02', now() FROM generate_series(1, 30)`;
  const { notices, unread } = (await hub.byHand("it", "GET", "/api/v1/dev/notices")).body;
  assert.equal(unread, 1);
  assert.equal(notices.filter((notice) => !notice.isRead).length, unread);
});
