// A ticket is found the way people write its code, and a short list says it is short. The real app on a real Postgres,
// through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { cleanTicketCode } from "../src/services/mcp/ticket-code.ts";
import { parseTicketFileId } from "../src/services/mcp/get-document.ts";

test("a code gets its capitals and zeros, and nothing else is guessed", () => {
  const spellings = { "HC-0042": "HC-0042", "hc-42": "HC-0042", " hc-0042 ": "HC-0042", "2990-7": "2990-0007", "HC-12345": "HC-12345", "hc-00042": "HC-00042", "printer 42": "PRINTER 42", "HC42": "HC42", "hc-a1": "HC-A1" };
  for (const [typed, code] of Object.entries(spellings)) assert.equal(cleanTicketCode(typed), code, typed);
  assert.equal(cleanTicketCode(undefined), "");
  assert.deepEqual(parseTicketFileId("2990-0007:15"), { code: "2990-0007", attachmentId: 15 });
  assert.deepEqual(parseTicketFileId("hc-7:15"), { code: "HC-0007", attachmentId: 15 });
  assert.equal(parseTicketFileId("7:15"), null);
});

describe("ticket lookups through the connector", () => {
  let hub;
  const at = new Date().toISOString();
  const addTicket = (code, title, updatedAt = at) => hub.sql`INSERT INTO tickets (code, system_code, type, priority, title, description, reporter_external_id, reporter_name, status, created_at, updated_at, last_public_activity_at, last_public_actor)
    VALUES (${code}, 'ZZ', 'bug', 'low', ${title}, 'ZZTEST', 'zz', 'ZZTEST Reporter', 'open', ${at}, ${updatedAt}, ${at}, 'reporter')`;
  before(async () => {
    hub = await startLiveHub();
    await addTicket("ZZ-0042", "ZZTEST the one asked for");
    await addTicket("ZZ-0420", "ZZTEST a longer number");
    await addTicket("ZZ-0500", "zzprinter", "2020-01-01T00:00:00.000Z");
    for (let i = 0; i < 12; i++) await addTicket(`ZZ-06${String(i).padStart(2, "0")}`, `ZZTEST about a zzprinter ${i}`);
    await addTicket("ZZ-0700", "ZZTEST covid-19 form");
  });
  after(async () => {
    await hub?.stop();
  });

  test("every lookup opens zz-42 as ZZ-0042", async () => {
    for (const [tool, args] of [["fetch", { id: "zz-42" }], ["fetch", { id: "zz-0042" }], ["get_document", { number: "zz-42" }], ["search", { query: "zz-42" }]]) {
      const reply = await hub.callTool("it", tool, args);
      assert.equal(reply.ok, true, `${tool}: ${reply.text}`);
      assert.match(reply.text, /ZZTEST the one asked for/, tool);
      assert.doesNotMatch(reply.text, /a longer number/, tool);
    }
    for (const [tool, args] of [["propose_ticket_priority", { code: "zz-42", priority: "high" }], ["propose_change", { action_id: "tickets_update", target: "zz-42", changes: { priority: "high" } }]]) {
      const card = await hub.callTool("it", tool, args);
      assert.equal(card.ok, true, `${tool}: ${card.text}`);
      assert.match(card.value.summary, /ZZ-0042/);
    }
  });

  test("the change history is found by the short code too", async () => {
    const proposal = await hub.callTool("it", "propose_ticket_priority", { code: "ZZ-0042", priority: "medium" });
    assert.equal((await hub.confirm("it", proposal.value.confirmationId)).ok, true);
    for (const args of [{ number: "zz-42" }, { entity: "ticket", id: "zz-42" }]) {
      const reply = await hub.callTool("it", "audit_trail", args);
      assert.match(reply.text, /medium/, reply.text);
    }
  });

  test("a code that is not there is named, with what to try next", async () => {
    for (const [tool, args] of [["fetch", { id: "zz-999" }], ["get_document", { number: "zz-999" }]]) {
      const reply = await hub.callTool("it", tool, args);
      assert.equal(reply.ok, false);
      assert.match(reply.text, /No ticket ZZ-0999 .*search/);
    }
  });

  test("search gives the best matches first and says how many there are", async () => {
    const { value } = await hub.callTool("it", "search", { query: "zzprinter" });
    assert.equal(value.results.length, 10);
    assert.deepEqual([value.shown, value.total], [10, 13]);
    assert.equal(value.results[0].id, "ZZ-0500", "the exact title comes first, though it changed longest ago");
    assert.match(value.more, /10 best matches of 13/);
    const query = JSON.parse(value.more.match(/query (\{.*?\})/)[1]);
    const rest = await hub.callTool("it", "erp_get", { path: "/api/v1/dev/tickets", query });
    assert.equal(rest.value.tickets.length, 3, "the call it suggests gives the rest");
    assert.deepEqual(rest.value.tickets.filter((ticket) => value.results.some((result) => result.id === ticket.code)), []);
  });

  test("a short code finds its ticket first and still lists tickets that mention it as typed", async () => {
    const [{ id }] = await hub.sql`SELECT id FROM tickets WHERE code = 'ZZ-0700'`;
    await hub.sql`UPDATE tickets SET title = title || ' and form zz-42 error' WHERE id = ${id}`;
    const { value } = await hub.callTool("it", "search", { query: "zz-42" });
    assert.equal(value.results[0].id, "ZZ-0042");
    assert.deepEqual(value.alsoMentioning.results.map((ticket) => ticket.id), ["ZZ-0700"]);
    assert.equal((await hub.callTool("it", "search", { query: "zz-0042" })).value.alsoMentioning, undefined);
    // Many tickets whose own code starts the same must not hide it.
    await hub.sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, reporter_external_id, reporter_name, last_public_activity_at, last_public_actor, created_at, updated_at)
      SELECT 'ZZ-' || number, system_code, type, priority, status, 'ZZTEST other', '', reporter_external_id, reporter_name, last_public_activity_at, last_public_actor, created_at, updated_at FROM tickets, generate_series(4200, 4212) AS number WHERE id = ${id}`;
    assert.deepEqual((await hub.callTool("it", "search", { query: "zz-42" })).value.alsoMentioning.results.map((ticket) => ticket.id), ["ZZ-0700"]);
    // More than one read holds: the count is a floor, and says so.
    await hub.sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, reporter_external_id, reporter_name, last_public_activity_at, last_public_actor, created_at, updated_at)
      SELECT 'ZZ-' || number, system_code, type, priority, status, 'ZZTEST form zz-42 again', '', reporter_external_id, reporter_name, last_public_activity_at, last_public_actor, created_at, updated_at FROM tickets, generate_series(8000, 8119) AS number WHERE id = ${id}`;
    assert.match((await hub.callTool("it", "search", { query: "zz-42" })).value.alsoMentioning.more, /^At least \d+ more/);
    await hub.sql`DELETE FROM tickets WHERE code LIKE 'ZZ-80__' OR code LIKE 'ZZ-81__'`;
    await hub.sql`DELETE FROM tickets WHERE code LIKE 'ZZ-42__'`;
  });

  test("words that only look like a code are still searched as typed", async () => {
    const { value } = await hub.callTool("it", "search", { query: "covid-19" });
    assert.deepEqual([value.results[0]?.id, value.total, value.more], ["ZZ-0700", 1, undefined]);
  });

  test("list_modules says whether this person can change anything", async () => {
    assert.equal((await hub.callTool("it", "list_modules", {})).value.readOnly, false);
    await hub.setSwitch("actions_enabled", false);
    assert.equal((await hub.callTool("it", "list_modules", {})).value.readOnly, true);
  });
});
