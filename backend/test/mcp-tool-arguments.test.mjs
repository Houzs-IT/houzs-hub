// A call with something a tool cannot read is refused, never answered as if it had not been said. The real app on a real
// Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { makeMeeting, makeTicket } from "./support/mcp-drill-specs.mjs";
import { periodWindow, ticketPeriod } from "../src/services/mcp/period-tools.ts";

describe("arguments a tool does not know", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });
  const ask = (tool, args, person = "admin") => hub.callTool(person, tool, args);

  test("a filter a tool does not have is refused by name, with what it does take", async () => {
    for (const [tool, args, name] of [["open_tickets", { department: "Finance" }, "department"], ["ticket_summary", { assignee: "Ben" }, "assignee"], ["billing_summary", { period: "last_month" }, "period"], ["free_rooms", { start: "10:00" }, "start"], ["whoami", { user: "someone" }, "user"], ["meetings_today", { constructor: "x" }, "constructor"]]) {
      const reply = await ask(tool, args);
      assert.equal(reply.ok, false, tool);
      assert.match(reply.text, new RegExp(`${tool} does not take "${name}", so nothing was read or changed\\. It takes `));
    }
  });

  test("an unknown part of a change stops the proposal", async () => {
    const ticket = await makeTicket(hub.sql);
    const count = async () => (await hub.sql`SELECT count(*)::int AS n FROM mcp_pending_actions`)[0].n;
    const waiting = await count();
    assert.match((await ask("propose_ticket_priority", { code: ticket.code, priority: "high", due_date: "2027-01-01" }, "it")).text, /does not take "due_date"/);
    assert.equal(await count(), waiting);
  });

  test("an empty argument is not one, and every name a tool has always read still works", async () => {
    const ticket = await makeTicket(hub.sql);
    const meeting = await makeMeeting(hub.sql);
    for (const [tool, args] of [
      ["my_tickets", { system: null, note: "" }],
      ["search", { q: "ZZTEST" }],
      ["get_document", { code: ticket.code }],
      ["propose_ticket", { system_code: "ZZ", title: "ZZTEST", reporter_name: "ZZTEST Reporter" }],
      ["propose_ticket_comment", { id: ticket.code, comment: "ZZTEST note" }],
      ["propose_ticket_priority", { id: ticket.code, priority: "high" }],
      ["propose_ticket_pickup", { id: ticket.code }],
      ["propose_meeting_cancel", { meetingId: String(meeting.id) }],
      ["tickets_today", { overdueDays: 3 }],
    ]) {
      const reply = await ask(tool, args);
      assert.equal(reply.ok, true, `${tool}: ${reply.text}`);
    }
  });

  test("a month as YYYY-MM is a period", async () => {
    const thisMonth = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 7);
    const [byName, byWord] = await Promise.all([ask("ticket_summary", { period: thisMonth }), ask("ticket_summary", { period: "month" })]);
    assert.equal(byName.ok, true, byName.text);
    assert.deepEqual(byName.value.window, byWord.value.window);
    assert.match((await ask("ticket_summary", { period: "2999-01" })).text, /has not started/);
    assert.match((await ask("ticket_digest", { period: "month", from: "2026-11-01", to: "2026-11-05" })).text, /not both/);
  });
});

test("a past month is the whole month against the whole month before; this month is the same days", () => {
  const days = (window) => [window.current.from, window.current.to, window.previous.from, window.previous.to];
  assert.deepEqual(days(periodWindow("2026-02", "", "", "2026-12-25")), ["2026-02-01", "2026-02-28", "2026-01-01", "2026-01-31"]);
  assert.deepEqual(days(periodWindow("2026-12", "", "", "2026-12-25")), ["2026-12-01", "2026-12-25", "2026-11-01", "2026-11-25"]);
  assert.match(ticketPeriod({ period: "2025-06" }, "2026-12-25").error, /12 months/);
  assert.match(periodWindow("2026-13", "", "", "2026-12-25").error, /Unknown period/);
});

test("no tool says a period may be sent together with from and to", () => {
  const source = readFileSync(new URL("../src/routes/mcp/connector/tools.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /Overrides from \/ to/);
});
