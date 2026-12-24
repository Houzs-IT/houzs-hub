// What a card says about the reporter must match what the reporter's own app shows them. The real app on a real Postgres,
// through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeTicket } from "./support/mcp-drill-specs.mjs";

const PROMISE = /reporter sees|reporter will see/i;
const CANNOT_SEE = /cannot see/;

describe("a card never promises a reply the reporter cannot see", () => {
  let hub;
  let walkInCode;
  before(async () => {
    hub = await startLiveHub();
    const proposal = await hub.callTool("it", "propose_ticket", { system: "ZZ", title: "ZZTEST printer offline", reporterName: "ZZTEST Reporter" });
    walkInCode = (await hub.confirm("it", proposal.value.confirmationId)).text.match(/ZZ-\d{4}/)[0];
  });
  after(async () => {
    await hub?.stop();
  });

  const PUBLIC_MOVES = [
    ["a public comment", "propose_ticket_comment", (code) => ({ code, body: "ZZTEST restart it", visibility: "public" })],
    ["a status change", "propose_ticket_update", (code) => ({ code, status: "waiting_reporter" })],
    ["a public comment by propose_change", "propose_change", (code) => ({ action_id: "tickets_comment_add", target: code, changes: { body: "ZZTEST restart it", visibility: "public" } })],
    ["an internal comment that moves the status", "propose_change", (code) => ({ action_id: "tickets_comment_add", target: code, changes: { body: "ZZTEST note", visibility: "internal", status: "waiting_reporter" } })],
    ["a status change by propose_change", "propose_change", (code) => ({ action_id: "tickets_update", target: code, changes: { status: "waiting_reporter" } })],
  ];
  const readCard = async (tool, args) => {
    const proposal = await hub.callTool("it", tool, args);
    assert.equal(proposal.ok, true, proposal.text);
    return proposal;
  };

  for (const [name, tool, argsFor] of PUBLIC_MOVES) {
    test(`${name}: said not to reach the reporter of a ticket logged in the hub`, async () => {
      const card = await readCard(tool, argsFor(walkInCode));
      assert.match(card.text, CANNOT_SEE);
      assert.match(card.text, /Contact them directly/);
      assert.doesNotMatch(card.text, PROMISE);
      assert.equal(/Waiting Reporter will wait/.test(card.text), /waiting_reporter/.test(JSON.stringify(argsFor(""))));
    });

    test(`${name}: said to be public on a ticket from the reporter's own app`, async () => {
      const ticket = await makeTicket(hub.sql);
      const card = await readCard(tool, argsFor(ticket.code));
      assert.match(card.text, PROMISE);
      assert.doesNotMatch(card.text, CANNOT_SEE);
    });
  }

  test("a ticket imported from the old Sheet and not yet linked: said not to reach its reporter", async () => {
    const ticket = await makeTicket(hub.sql);
    await hub.sql`UPDATE tickets SET reporter_external_id = 'sheet:zztest reporter' WHERE id = ${ticket.id}`;
    for (const [, tool, argsFor] of PUBLIC_MOVES) {
      const card = await readCard(tool, argsFor(ticket.code));
      assert.match(card.text, CANNOT_SEE);
      assert.doesNotMatch(card.text, PROMISE);
    }
  });

  test("a new ticket: said not to be seen by its reporter", async () => {
    for (const [tool, args] of [["propose_ticket", { system: "ZZ", title: "ZZTEST", reporterName: "ZZTEST Reporter" }], ["propose_change", { action_id: "tickets_create", changes: { system_code: "ZZ", title: "ZZTEST", reporter_name: "ZZTEST Reporter" } }]]) {
      assert.match((await readCard(tool, args)).text, CANNOT_SEE);
    }
  });

  test("nothing is said about the reporter when nothing public changes", async () => {
    for (const code of [walkInCode, (await makeTicket(hub.sql)).code]) {
      for (const [tool, args] of [["propose_ticket_comment", { code, body: "ZZTEST note" }], ["propose_ticket_update", { code, module: "Printing" }]]) {
        assert.deepEqual((await readCard(tool, args)).value.warnings, []);
      }
    }
  });

  test("the reporter's own app agrees: it opens their ticket and not the one logged in the hub", async () => {
    const own = await makeTicket(hub.sql);
    assert.equal((await hub.asReporter("GET", `/api/v1/sys/tickets/${own.code}`)).status, 200);
    assert.equal((await hub.asReporter("GET", `/api/v1/sys/tickets/${walkInCode}`)).status, 404);
  });
});
