// One ordinary triage step is one card and one save. The real app on a real Postgres, through the connector's own
// endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeTicket } from "./support/mcp-drill-specs.mjs";

describe("triage in one card", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });
  const readTicket = async (id) => ({ ...(await hub.sql`SELECT status, priority, type, module, assignee_id FROM tickets WHERE id = ${id}`)[0] });
  const kindsOf = async (id) => (await hub.sql`SELECT kind FROM ticket_events WHERE ticket_id = ${id} ORDER BY id`).map((event) => event.kind);
  const propose = async (tool, args) => {
    const card = await hub.callTool("it", tool, args);
    assert.equal(card.ok, true, card.text);
    return card.value;
  };
  const MOVES = { status: "waiting", assignee: "Ben Lim", priority: "high", type: "development", module: "Printing" };
  const MOVED = { status: "waiting_reporter", priority: "high", type: "development", module: "Printing", assignee_id: 905 };
  const LINES = [/status: open → waiting_reporter/, /Assignee: nobody → ZZTEST Ben Lim/, /priority: medium → high/, /type: bug → development/, /module: .* → Printing/];

  test("status, assignee, priority, type and module go in one ticket card", async () => {
    const ticket = await makeTicket(hub.sql);
    const card = await propose("propose_ticket_update", { code: ticket.code, ...MOVES });
    for (const line of LINES) assert.match(card.summary, line);
    assert.equal((await hub.confirm("it", card.confirmationId)).ok, true);
    assert.deepEqual(await readTicket(ticket.id), MOVED);
  });

  test("picking up an Open ticket says the reporter also sees the new status", async () => {
    for (const [status, said] of [["open", /the reporter sees the new status and who has the ticket/], ["testing", /the reporter sees who has the ticket/]]) {
      const ticket = await makeTicket(hub.sql, { status });
      const card = await hub.callTool("it", "propose_ticket_pickup", { code: ticket.code });
      assert.match(card.text, said, status);
      await hub.confirm("it", card.value.confirmationId);
      const page = (await hub.asReporter("GET", `/api/v1/sys/tickets/${ticket.code}`)).body;
      assert.equal(JSON.stringify(page).includes('"in_progress"'), status === "open");
    }
  });

  test("a reply goes in the same card, and all of it is saved with one yes", async () => {
    const ticket = await makeTicket(hub.sql);
    const card = await propose("propose_ticket_comment", { code: ticket.code, body: "ZZTEST we are checking", visibility: "public", ...MOVES });
    for (const line of [...LINES, /ZZTEST we are checking/]) assert.match(card.summary, line);
    assert.equal((await hub.confirm("it", card.confirmationId)).ok, true);
    assert.deepEqual(await readTicket(ticket.id), MOVED);
    assert.deepEqual((await kindsOf(ticket.id)).sort(), ["assign", "comment", "module", "priority", "status", "type"]);
  });

  test("a comment card can unassign and clear the module, and leaves out what already stands", async () => {
    const ticket = await makeTicket(hub.sql, { assigneeId: 905 });
    await hub.sql`UPDATE tickets SET module = 'Printing' WHERE id = ${ticket.id}`;
    const card = await propose("propose_ticket_comment", { code: ticket.code, body: "ZZTEST back to the queue", assignee: "none", module: "none", priority: "medium" });
    assert.match(card.summary, /Assignee: ZZTEST Ben Lim → nobody/);
    assert.doesNotMatch(card.summary, /priority:/);
    assert.equal((await hub.confirm("it", card.confirmationId)).ok, true);
    const { assignee_id, module } = await readTicket(ticket.id);
    assert.deepEqual([assignee_id, module], [null, null]);
  });

  test("an internal comment says which of its changes the reporter still sees, and they do see those", async () => {
    const ticket = await makeTicket(hub.sql);
    const card = await propose("propose_ticket_comment", { code: ticket.code, body: "ZZTEST secret note", assignee: "Ben Lim", priority: "high" });
    assert.match(card.warnings.join(" "), /reporter sees who has the ticket and the new priority in their system/);
    assert.equal((await hub.confirm("it", card.confirmationId)).ok, true);
    const page = JSON.stringify((await hub.asReporter("GET", `/api/v1/sys/tickets/${ticket.code}`)).body);
    assert.match(page, /ZZTEST Ben Lim/);
    assert.match(page, /"priority":"high"/);
    assert.doesNotMatch(page, /secret note/);
    const quiet = await propose("propose_ticket_comment", { code: ticket.code, body: "ZZTEST another", priority: "high", module: "Printing" });
    assert.doesNotMatch(JSON.stringify(quiet), /reporter sees/);
  });

  test("the card is refused, and nothing is saved, when a colleague took the ticket in between", async () => {
    const ticket = await makeTicket(hub.sql);
    const card = await propose("propose_ticket_comment", { code: ticket.code, body: "ZZTEST mine", assignee: "me" });
    await hub.sql`UPDATE tickets SET assignee_id = 906 WHERE id = ${ticket.id}`;
    const outcome = await hub.confirm("it", card.confirmationId);
    assert.equal(outcome.ok, false);
    assert.match(outcome.text, /was changed by someone/);
    assert.deepEqual(await kindsOf(ticket.id), []);
  });

  test("a value the hub does not know is refused, on both tools", async () => {
    const { code } = await makeTicket(hub.sql);
    for (const wrong of [{ priority: "critical" }, { type: "feature" }, { status: "pending" }, { assignee: "Nobody Here" }]) {
      for (const [tool, extra] of [["propose_ticket_update", {}], ["propose_ticket_comment", { body: "ZZTEST" }]]) assert.equal((await hub.callTool("it", tool, { code, ...extra, ...wrong })).ok, false, JSON.stringify(wrong));
    }
    assert.match((await hub.callTool("it", "propose_ticket_update", { code })).text, /Say what to change/);
  });
});
