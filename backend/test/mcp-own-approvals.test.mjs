// "Has it been approved?", "what may you change for me?" and a switched-off action, answered in words that match the hub's
// own page. The real app on a real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeMeeting } from "./support/mcp-drill-specs.mjs";
import { ALL_PAGES_MAX_ROWS } from "../src/services/mcp/all-pages.ts";
import { MODULE_CHANGES, moduleName, WRITE_MODULES } from "../src/services/mcp/write-catalog.ts";

describe("what became of my requests, and what the AI may change", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });
  const sendCancel = async () => {
    const meeting = await makeMeeting(hub.sql);
    const { value } = await hub.callTool("admin", "propose_meeting_cancel", { id: String(meeting.id) });
    const reply = await hub.confirm("admin", value.confirmationId);
    assert.match(reply.text, /high risk/);
    return { id: value.confirmationId, meetingId: String(meeting.id) };
  };
  const read = async (person = "admin") => {
    const reply = await hub.callTool(person, "my_ai_approvals", {});
    assert.equal(reply.ok, true, reply.text);
    return reply.value;
  };

  test("waiting, approved, rejected, lapsed and unknown each read as what they are", async () => {
    const [waiting, approved, rejected, lapsed, unknown] = [await sendCancel(), await sendCancel(), await sendCancel(), await sendCancel(), await sendCancel()];
    assert.equal((await hub.approve("admin", approved.id)).status, 200);
    assert.equal((await hub.byHand("admin", "POST", `/api/v1/ai-connector/approvals/${rejected.id}/reject`, {})).status, 200);
    await hub.sql`UPDATE mcp_pending_actions SET expires_at = now() - interval '1 minute' WHERE id = ${lapsed.id}`;
    await hub.sql`UPDATE mcp_pending_actions SET used_at = now(), result_status = 502, result_note = 'ZZTEST not known' WHERE id = ${unknown.id}`;
    const summary = await read();
    assert.equal(summary.waiting, 1);
    assert.deepEqual(summary.requests.map((request) => request.state).sort(), ["approved", "expired", "rejected", "unknown", "waiting"]);
    const open = summary.requests.find((request) => request.state === "waiting");
    assert.ok(open.approveBefore);
    const page = (await hub.byHand("admin", "GET", "/api/v1/ai-connector/approvals")).body;
    assert.deepEqual(summary.requests.map((request) => request.summary), page.actions.map((action) => action.summary));
    // Finished ones too: "which one was approved?" needs the record's name.
    for (const [state, sent] of [["waiting", waiting], ["approved", approved], ["rejected", rejected], ["expired", lapsed]]) {
      const [title] = await hub.sql`SELECT title FROM meetings WHERE id = ${sent.meetingId}`;
      assert.ok(summary.requests.find((request) => request.state === state).summary.includes(title.title), state);
    }
    assert.deepEqual(summary.requests.map((request) => request.state), page.actions.map((action) => action.state), "the hub's page says the same");
    assert.match(summary.page, /\/ai-connector#approvals$/);
  });

  test("nobody sees another person's requests, and the answer carries no way to approve", async () => {
    await sendCancel();
    assert.deepEqual((await read("it")).requests, []);
    const [{ id }] = await hub.sql`SELECT id FROM mcp_pending_actions ORDER BY created_at DESC LIMIT 1`;
    assert.ok(!JSON.stringify(await read()).includes(id));
    assert.equal((await hub.callTool("admin", "erp_get", { path: "/api/v1/ai-connector/approvals" })).ok, false, "the approvals path stays closed");
  });

  test("whoami names this system and the same number of actions as list_write_actions", async () => {
    for (const person of ["admin", "it", "none"]) {
      const { value } = await hub.callTool(person, "whoami", {});
      const offered = await hub.callTool(person, "list_write_actions", {});
      assert.equal(value.system, "Houzs IT Hub");
      assert.equal(value.aiActions.allowed, offered.value.actions.length, person);
      assert.equal(value.readOnly, value.aiActions.allowed === 0, person);
    }
  });

  test("a switched-off action names the switch as the page shows it", async () => {
    await hub.setSwitch("mcp.write.tickets", false);
    const off = await hub.callTool("it", "propose_ticket_priority", { code: "ZZ-5000", priority: "high" });
    const me = await hub.callTool("it", "whoami", {});
    await hub.setSwitch("mcp.write.tickets", true);
    assert.equal(off.ok, false);
    assert.match(off.text, /Someone with Manage users must turn on "Tickets" on the hub's AI Connector page/);
    assert.doesNotMatch(off.text, /mcp\.write/);
    assert.equal(me.value.aiActions.modules.find((module) => module.module === "Tickets").on, false);
    await hub.setSwitch("mcp.write.high", false);
    const high = await hub.callTool("admin", "propose_meeting_cancel", { id: String((await makeMeeting(hub.sql)).id) });
    await hub.setSwitch("mcp.write.high", true);
    assert.match(high.text, /turn on "High-risk actions"/);
  });
});

test("the connector document lists the switches and the row limit the code has", () => {
  const doc = readFileSync(new URL("../../docs/ai-connector.md", import.meta.url), "utf8");
  for (const module of WRITE_MODULES) assert.ok(doc.includes(`- **${moduleName(module)}:** ${MODULE_CHANGES[module]}`), module);
  assert.ok(doc.includes(`joins up to ${ALL_PAGES_MAX_ROWS.toLocaleString("en-US")} rows`));
});
