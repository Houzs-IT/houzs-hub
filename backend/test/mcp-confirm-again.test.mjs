// Saying yes twice, or getting no clear answer, must never lead to a second ticket or a second reply. The real app on a
// real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeMeeting, makeTicket } from "./support/mcp-drill-specs.mjs";

const NEW_TICKET = { system_code: "ZZ", title: "ZZTEST printer offline", reporter_name: "ZZTEST Reporter" };
const REPLY = { body: "ZZTEST please restart it", visibility: "public", status: "waiting_reporter" };

describe("a second yes, and an answer that never came", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });

  const countRows = async (table) => (await hub.sql`SELECT count(*)::int AS total FROM ${hub.sql(table)}`)[0].total;
  const proposeId = async (person, actionId, target, changes) => {
    const proposal = await hub.propose(person, actionId, target, changes);
    assert.equal(proposal.ok, true, proposal.text);
    return proposal.value.confirmationId;
  };

  // The database refuses one step of the save, as a dropped connection halfway would.
  async function whileFailing(table, event, condition, run) {
    await hub.sql.unsafe(`CREATE FUNCTION zztest_fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'zztest secret detail'; END $$ LANGUAGE plpgsql;
      CREATE TRIGGER zztest_fail BEFORE ${event} ON ${table} FOR EACH ROW WHEN (${condition}) EXECUTE FUNCTION zztest_fail()`);
    try {
      return await run();
    } finally {
      await hub.sql.unsafe(`DROP TRIGGER zztest_fail ON ${table}; DROP FUNCTION zztest_fail()`);
    }
  }

  test("a second yes names the ticket the first one made, and makes no other", async () => {
    const id = await proposeId("it", "tickets_create", undefined, NEW_TICKET);
    const first = await hub.confirm("it", id);
    const code = first.text.match(/ZZ-\d{4}/)[0];
    const total = await countRows("tickets");
    const second = await hub.confirm("it", id);
    assert.equal(second.ok, true);
    assert.match(second.text, /already carried out and was not done again/);
    assert.ok(second.text.includes(code), second.text);
    assert.doesNotMatch(second.text, /[Pp]ropose it again/);
    assert.equal(await countRows("tickets"), total);
    const cancelled = await hub.cancel("it", id);
    assert.equal(cancelled.ok, false);
    assert.match(cancelled.text, /Nothing to cancel.*already carried out/);
  });

  test("two yeses at the same moment make one ticket, and neither is told to propose again", async () => {
    const id = await proposeId("it", "tickets_create", undefined, NEW_TICKET);
    const total = await countRows("tickets");
    const outcomes = await Promise.all([hub.confirm("it", id), hub.confirm("it", id)]);
    assert.equal(await countRows("tickets"), total + 1);
    assert.equal(outcomes.filter((outcome) => outcome.text.includes('"result":"Done')).length, 1);
    for (const outcome of outcomes) assert.doesNotMatch(outcome.text, /[Pp]ropose it again/);
  });

  test("a refusal is repeated with its reason", async () => {
    const ticket = await makeTicket(hub.sql);
    const id = await proposeId("it", "tickets_update", ticket.code, { status: "resolved" });
    await hub.sql`UPDATE tickets SET priority = 'high' WHERE id = ${ticket.id}`;
    const first = await hub.confirm("it", id);
    assert.match(first.text, /was changed by someone/);
    const second = await hub.confirm("it", id);
    assert.equal(second.ok, false);
    assert.ok(second.text.includes(first.text), second.text);
  });

  test("a reply that fails halfway saves nothing, says it is not known, and is sent once in the end", async () => {
    const ticket = await makeTicket(hub.sql);
    const eventsOf = async () => (await hub.sql`SELECT kind FROM ticket_events WHERE ticket_id = ${ticket.id} ORDER BY id`).map((event) => event.kind);
    const id = await proposeId("it", "tickets_comment_add", ticket.code, REPLY);
    const failed = await whileFailing("ticket_events", "INSERT", "NEW.kind = 'status'", () => hub.confirm("it", id));
    assert.equal(failed.ok, false);
    assert.match(failed.text, new RegExp(`It is not known whether this was saved. Check it in the IT Hub before trying again: .*${ticket.code}`));
    assert.doesNotMatch(failed.text, /Not done|secret detail/);
    assert.deepEqual(await eventsOf(), []);
    const second = await hub.confirm("it", id);
    assert.equal(second.ok, false);
    assert.match(second.text, /not tried again.*not known whether this was saved/);
    assert.deepEqual(await eventsOf(), []);
    const [logged] = await hub.sql`SELECT entity_id FROM audit_log WHERE action = 'ai_outcome_unknown'`;
    assert.equal(logged.entity_id, ticket.code);
    await hub.confirm("it", await proposeId("it", "tickets_comment_add", ticket.code, REPLY));
    assert.deepEqual(await eventsOf(), ["comment", "status"]);
  });

  test("by hand: a comment, a new ticket or a wrong status never leaves half behind", async () => {
    const ticket = await makeTicket(hub.sql);
    const comments = `/api/v1/dev/tickets/${ticket.code}/comments`;
    const atStart = [await countRows("tickets"), await countRows("ticket_events")];
    assert.equal((await whileFailing("tickets", "UPDATE", "true", () => hub.byHand("it", "POST", comments, REPLY))).status, 500);
    assert.equal((await whileFailing("ticket_events", "INSERT", "NEW.kind = 'created'", () => hub.byHand("it", "POST", "/api/v1/dev/tickets", NEW_TICKET))).status, 500);
    assert.equal((await hub.byHand("it", "POST", comments, { ...REPLY, status: "zztest" })).status, 400);
    assert.deepEqual([await countRows("tickets"), await countRows("ticket_events")], atStart);
  });

  test("a reporter's reply is saved together with the status it moves", async () => {
    const ticket = await makeTicket(hub.sql, { status: "waiting_reporter" });
    const reply = () => hub.asReporter("POST", `/api/v1/sys/tickets/${ticket.code}/replies`, { body: "ZZTEST still broken" });
    const atStart = await countRows("ticket_events");
    assert.equal((await whileFailing("tickets", "UPDATE", "true", reply)).status, 500);
    assert.equal(await countRows("ticket_events"), atStart);
    assert.deepEqual((await reply()).body, { ok: true, status: "in_progress" });
    assert.equal(await countRows("ticket_events"), atStart + 2);
  });

  test("a high-risk action says in chat how its approval ended", async () => {
    const proposeCancel = async () => {
      const meeting = await makeMeeting(hub.sql);
      const id = await proposeId("admin", "meetings_cancel", String(meeting.id), {});
      assert.match((await hub.confirm("admin", id)).text, /Not done yet/);
      return { id, meeting };
    };
    const approved = await proposeCancel();
    await hub.approve("admin", approved.id);
    assert.match((await hub.confirm("admin", approved.id)).text, /already carried out/);
    await hub.sql`DELETE FROM meetings`;

    const rejected = await proposeCancel();
    await hub.byHand("admin", "POST", `/api/v1/ai-connector/approvals/${rejected.id}/reject`, {});
    assert.match((await hub.confirm("admin", rejected.id)).text, /was cancelled or rejected before it was approved. Nothing was changed/);
    await hub.sql`DELETE FROM meetings`;

    const cancelled = await proposeCancel();
    await hub.cancel("admin", cancelled.id);
    assert.doesNotMatch((await hub.confirm("admin", cancelled.id)).text, /rejected in the hub/);
    await hub.sql`DELETE FROM meetings`;

    const lapsed = await proposeCancel();
    await hub.sql`UPDATE mcp_pending_actions SET expires_at = now() - interval '1 second' WHERE id = ${lapsed.id}`;
    assert.match((await hub.confirm("admin", lapsed.id)).text, /lapsed after 24 hours without an approval/);
    await hub.sql`DELETE FROM meetings`;

    const broken = await proposeCancel();
    const reply = await whileFailing("meetings", "UPDATE", "true", () => hub.approve("admin", broken.id));
    assert.equal(reply.status, 500);
    assert.match(reply.body.error, /It is not known whether this was saved/);
    const { body } = await hub.byHand("admin", "GET", "/api/v1/ai-connector/approvals");
    assert.equal(body.actions.find((action) => action.id === broken.id).state, "unknown");
  });

  test("an approval stopped before anything was sent is a plain failure, never an unknown one", async () => {
    const meeting = await makeMeeting(hub.sql);
    const id = await proposeId("admin", "meetings_cancel", String(meeting.id), {});
    await hub.confirm("admin", id);
    await hub.sql`ALTER TABLE meeting_attendees RENAME TO zztest_away`;
    try {
      assert.match((await hub.approve("admin", id)).body.error, /^Not done/);
    } finally {
      await hub.sql`ALTER TABLE zztest_away RENAME TO meeting_attendees`;
    }
    const { body } = await hub.byHand("admin", "GET", "/api/v1/ai-connector/approvals");
    assert.equal(body.actions.find((action) => action.id === id).state, "failed");
    assert.equal((await hub.sql`SELECT status FROM meetings WHERE id = ${meeting.id}`)[0].status, "scheduled");
  });

  test("a ticket refused for its type or priority leaves no file behind", async () => {
    const send = (extra) => {
      const form = new FormData();
      for (const [key, value] of Object.entries({ ...NEW_TICKET, ...extra })) form.set(key, value);
      form.append("files", new File(["zztest"], "zztest.txt", { type: "text/plain" }));
      return hub.byHand("it", "POST", "/api/v1/dev/tickets", form);
    };
    for (const wrong of [{ type: "zztest" }, { priority: "zztest" }]) assert.equal((await send(wrong)).status, 400);
    assert.deepEqual(hub.storedFiles, []);
    assert.equal((await send({})).status, 201);
    assert.equal(hub.storedFiles.length, 1);
  });

  test("somebody else, or another AI app, hears the same as for a confirmation that does not exist", async () => {
    const id = await proposeId("it", "tickets_create", undefined, NEW_TICKET);
    await hub.confirm("it", id);
    const unknown = await hub.confirm("other", `mcpa_${"a".repeat(24)}`);
    assert.equal(unknown.ok, false);
    assert.match(unknown.text, /The IT Hub has no such confirmation from you/);
    assert.equal((await hub.confirm("other", id)).text, unknown.text);
    await hub.sql`UPDATE mcp_pending_actions SET token_id = 'tok-zz-other' WHERE id = ${id}`;
    assert.equal((await hub.confirm("it", id)).text, unknown.text);
  });
});
