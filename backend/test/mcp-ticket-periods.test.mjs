// A range that crosses a month end counts its own days only, and "overdue" is one number whichever tool is asked.
// The real app on a real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { addMonths, ticketPeriod } from "../src/services/mcp/period-tools.ts";
import { myToday } from "../src/services/mcp/quick.ts";

const DAY_MS = 86_400_000;
const TODAY = myToday();
const FIRST = addMonths(`${TODAY.slice(0, 7)}-01`, -1);
const moveDay = (day, by) => new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
// Seven days, the 4th of them the 1st of last month.
const FROM = moveDay(FIRST, -3);
const TO = moveDay(FIRST, 3);

test("ticket ranges: this month by default, any days up to 12 months back", () => {
  const today = "2026-11-25";
  const daysOf = (args) => {
    const period = ticketPeriod(args, today);
    return period.error ?? [period.current.from, period.current.to, period.previous.from, period.previous.to];
  };
  assert.deepEqual(daysOf({}), ["2026-11-01", "2026-11-25", "2026-10-01", "2026-10-25"]);
  assert.deepEqual(daysOf({ from: "2026-10-28", to: "2026-11-03" }), ["2026-10-28", "2026-11-03", "2026-10-21", "2026-10-27"]);
  assert.deepEqual(daysOf({ from: "2026-11-20" }).slice(0, 2), ["2026-11-20", today]);
  assert.deepEqual(daysOf({ period: "week", from: "2026-01-01" }).slice(0, 2), ["2026-11-23", today]);
  assert.match(daysOf({ from: "2025-10-01", to: "2025-12-31" }), /12 months at most/);
  for (const args of [{ from: "bad" }, { from: "2026-11-20", to: "2026-11-01" }, { from: "2026-02-31" }, { period: "fortnight" }]) assert.equal(typeof daysOf(args), "string", JSON.stringify(args));
});

describe("ticket numbers through the connector", () => {
  let hub;
  let nextCode = 7000;
  const ask = async (tool, args) => {
    const reply = await hub.callTool("it", tool, args);
    assert.equal(reply.ok, true, reply.text);
    return reply.value;
  };
  const addTicket = async ({ raised, done = null, priority = "low", assignee = 905, time = "10:00:00", legacy = null }) => {
    const raisedAt = new Date(`${raised}T${time}+08:00`).toISOString();
    const doneAt = done && new Date(`${done}T12:00:00+08:00`).toISOString();
    await hub.sql`INSERT INTO tickets (code, system_code, type, priority, title, description, reporter_external_id, reporter_name, status, assignee_id, created_at, updated_at, resolved_at, last_public_activity_at, last_public_actor, legacy_code)
      VALUES (${`ZZ-${nextCode++}`}, 'ZZ', 'bug', ${priority}, 'ZZTEST', 'ZZTEST', 'zz', 'ZZTEST Reporter', ${done ? "resolved" : "open"}, ${assignee}, ${raisedAt}, ${raisedAt}, ${doneAt}, ${raisedAt}, 'reporter', ${legacy})`;
  };

  before(async () => {
    hub = await startLiveHub();
    // In the week: one on each side of the month end, one a minute after it starts, one a minute before it ends.
    await addTicket({ raised: moveDay(FIRST, -1), done: FIRST });
    await addTicket({ raised: FIRST, done: moveDay(FIRST, 1), assignee: 906 });
    await addTicket({ raised: FROM, time: "00:01:00", done: moveDay(FROM, 1) });
    await addTicket({ raised: TO, time: "23:59:00", done: moveDay(TO, 1) });
    // The same two months, outside the week.
    await addTicket({ raised: moveDay(FIRST, -4), time: "23:59:00", done: moveDay(FIRST, -4) });
    await addTicket({ raised: moveDay(FIRST, 4), time: "00:01:00", done: moveDay(FIRST, 5) });
    await addTicket({ raised: moveDay(FIRST, 12), done: moveDay(FIRST, 13) });
  });
  after(async () => {
    await hub?.stop();
  });

  test("a week across a month end counts that week, beside the week before", async () => {
    const summary = await ask("ticket_summary", { from: FROM, to: TO });
    assert.deepEqual(summary.window, { from: FROM, to: TO });
    assert.equal(summary.inWindow.new, 4);
    assert.equal(summary.inWindow.resolved, 3);
    assert.deepEqual(Object.values(summary.inWindow.resolvedByPerson).sort(), [1, 2]);
    assert.deepEqual([summary.previous.from, summary.previous.to], [moveDay(FROM, -7), moveDay(FROM, -1)]);
    assert.deepEqual([summary.previous.new, summary.previous.resolved], [1, 1]);
  });

  test("a whole month gives the Reports page's own numbers", async () => {
    const summary = await ask("ticket_summary", { period: "last_month" });
    const { body: report } = await hub.byHand("it", "GET", "/api/v1/dev/tickets/report?range=last");
    const addUp = (rows) => rows.reduce((total, row) => total + row.n, 0);
    assert.ok(addUp(report.flow_opened) > 0);
    assert.equal(summary.inWindow.new, addUp(report.flow_opened));
    assert.equal(summary.inWindow.resolved, addUp(report.flow_done));
  });

  test("the flow route refuses days it cannot read, and anyone without the IT desk", async () => {
    for (const query of ["", "?from=x&to=y", "?from=2026-02-01&to=2026-01-01", "?from=2020-01-01&to=2026-01-01"]) {
      assert.equal((await hub.byHand("it", "GET", `/api/v1/dev/tickets/flow${query}`)).status, 400, query);
    }
    const days = "?from=2026-01-01&to=2026-02-01";
    assert.equal((await hub.byHand("it", "GET", `/api/v1/dev/tickets/flow${days}`)).status, 200);
    assert.equal((await hub.byHand("none", "GET", `/api/v1/dev/tickets/flow${days}`)).status, 403);
  });

  test("overdue is the same number in every tool, and age is never called overdue", async () => {
    const daysAgo = (days) => moveDay(TODAY, -days);
    await addTicket({ raised: daysAgo(5), priority: "high" });
    await addTicket({ raised: daysAgo(5), priority: "low" });
    await addTicket({ raised: daysAgo(40), priority: "high", legacy: "OLD-1" });
    const today = await ask("tickets_today", {});
    const overdue = await ask("tickets_overdue", {});
    assert.equal(overdue.pastSla.total, 1);
    assert.equal(today.overdue.total, overdue.pastSla.total);
    assert.equal(today.openOverNDays.days, 3);
    assert.equal(today.openOverNDays.total, 3);
    assert.equal((await ask("tickets_today", { olderThanDays: 30 })).openOverNDays.total, 1);
    assert.equal((await ask("tickets_today", { overdueDays: 30 })).openOverNDays.total, 1, "the old name still works");
    const brief = await ask("daily_brief", {});
    assert.doesNotMatch(brief.note, /stands in for overdue/);
    assert.match(brief.note, /age only, not overdue/);
  });
});
