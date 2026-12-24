// A ticket filter the hub does not understand must never answer with everyone's tickets, or with zero.
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { OPEN_STATUSES, resolvePerson, resolveSystem } from "../src/services/mcp/ticket-filters.ts";

const SYSTEMS = [["2990", "2990s POS system"], ["CARRES", "Carres ERP"], ["CONNECT", "Houzs Connect"], ["CONTS", "Theconts ERP"], ["CPOS", "Carres POS system"], ["HC", "Houzs ERP"], ["HK", "Hookka ERP"], ["HR", "Houzs HRIS"], ["IT", "IT Support"]]
  .map(([code, name]) => ({ code, name, active: 1 }));
const NAMES = {
  HK: ["HK", "hk", "Hookka", "HOOKKA", "hookka erp", "Hookka ERP", "Hookka system", "Hookka 系统"],
  HC: ["HC", "Houzs", "houzs erp", "Houzs Century"],
  2990: ["2990", "2990s", "2990's", "2990s POS", "2990 pos system"],
  CONTS: ["conts", "The Conts", "Theconts", "theconts erp"],
  CONNECT: ["Connect", "Houzs Connect"],
  CARRES: ["Carres", "carres erp"],
  CPOS: ["CPOS", "Carres POS", "Carres POS system"],
  HR: ["HR", "HRIS", "HRMS", "Houzs HRIS", "Houzs HRMS", "Houzs HR"],
  IT: ["IT", "IT Support"],
};

test("a system is found by its code, its name or its everyday name", () => {
  for (const [code, spellings] of Object.entries(NAMES)) {
    for (const spelling of spellings) assert.equal(resolveSystem(spelling, SYSTEMS).system?.code, code, spelling);
  }
});

test("a system nobody knows is refused with the full list, never guessed", () => {
  for (const typed of ["Hooka", "Dream Crafter", "POS", "ERP", "system", "Houz", "公司"]) {
    const { error } = resolveSystem(typed, SYSTEMS);
    assert.match(error ?? "", /HK \(Hookka ERP\)/, typed);
  }
});

test("a person is matched on whole words: Ali is never Khalid", () => {
  const people = [{ id: 3, name: "Khalid Rahman" }, { id: 4, name: "Tan Wei Ming" }, { id: 5, name: "Lim Wei Jie" }, { id: 6, name: "陈伟明" }];
  const refused = resolvePerson("Ali", people, 1);
  assert.match(refused.error, /No active hub user matches "Ali"\..*Khalid Rahman \(id 3\)/);
  assert.equal(resolvePerson("wei ming", people, 1).id, 4);
  assert.equal(resolvePerson("Khalid", people, 1).id, 3);
  assert.equal(resolvePerson("陈伟明", people, 1).id, 6);
  assert.match(resolvePerson("wei", people, 1).error, /matches 2 people/);
  assert.match(resolvePerson("ming tan", people, 1).error, /No active hub user/);
  assert.equal(resolvePerson("ali", [...people, { id: 9, name: "Ali Hassan" }], 1).id, 9);
});

describe("through the connector, on a real database", () => {
  let hub;
  const ask = (tool, args) => hub.callTool("it", tool, args);

  before(async () => {
    hub = await startLiveHub();
    const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
    const addTicket = (code, system, status, priority, assignee, days) => hub.sql`INSERT INTO tickets
      (code, system_code, type, priority, title, description, reporter_external_id, reporter_name, status, assignee_id, created_at, updated_at, last_public_activity_at, last_public_actor)
      VALUES (${code}, ${system}, 'bug', ${priority}, 'ZZTEST', 'ZZTEST', 'zz', 'ZZTEST Reporter', ${status}, ${assignee}, ${daysAgo(days)}, ${daysAgo(days)}, ${daysAgo(days)}, 'reporter')`;
    await addTicket("HK-9001", "HK", "open", "high", 905, 1);
    await addTicket("HK-9002", "HK", "resolved", "low", 905, 9);
    await addTicket("HC-9001", "HC", "open", "medium", 906, 9);
    await addTicket("HC-9002", "HC", "in_progress", "high", null, 2);
  });
  after(() => hub?.stop());

  test("open_tickets counts one person's tickets when asked by name", async () => {
    const answer = await ask("open_tickets", { assignee: "Ben Lim" });
    assert.equal(answer.value.matching, 1, answer.text);
    assert.deepEqual(answer.value.filters, { status: "active", assignee: "ZZTEST Ben Lim (id 905)" });
    assert.equal((await ask("open_tickets", { assignee: "none" })).value.matching, 1);
    assert.equal((await ask("open_tickets", {})).value.matching, 3);
  });

  test("a system's name gives the same answer as its code, in every ticket tool", async () => {
    for (const tool of ["ticket_summary", "tickets_today", "open_tickets", "tickets_overdue", "ticket_digest", "data_gaps"]) {
      const byCode = await ask(tool, { system: "HK" });
      const byName = await ask(tool, { system: "Hookka" });
      assert.ok(byCode.ok, byCode.text);
      const strip = ({ asOf: _asOf, quotedData: _opens, quotedDataEnd: _closes, ...answer }) => answer;
      assert.deepEqual(strip(byName.value), strip(byCode.value), tool);
      assert.match(JSON.stringify(byName.value.filtersUsed ?? byName.value.filters), /HK \(Hookka ERP\)/, tool);
    }
  });

  test("the export says which filters it used, and takes a name", async () => {
    const answer = await ask("export_excel", { list: "tickets", assignee: "Ben Lim", priority: "urgent" });
    assert.equal(answer.value.rows, 1, answer.text);
    assert.deepEqual(answer.value.filtersUsed, { status: "all", priority: "high", assignee: "ZZTEST Ben Lim (id 905)" });
  });

  const REFUSED = [
    { system: "Hooka" }, { system: "HK,Nowhere" }, { status: "pending" }, { status: "open,pending" }, { priority: "critical" }, { priority: "high,critical" },
    { type: "feature" }, { assignee: "Nobody Here" }, { assignee: "Ben" }, { assignee: "me,Nobody Here" },
  ];
  for (const filter of REFUSED) {
    test(`${JSON.stringify(filter)} is refused, not dropped`, async () => {
      for (const [tool, extra] of [["open_tickets", {}], ["export_excel", { list: "tickets" }]]) {
        const answer = await ask(tool, { ...extra, ...filter });
        assert.equal(answer.ok, false, `${tool}: ${answer.text}`);
        assert.doesNotMatch(answer.text, /HK-9001|HC-9001/);
      }
    });
  }

  test("an unknown system, a second system or an unreadable number is refused by the quick answers", async () => {
    for (const tool of ["ticket_summary", "tickets_today", "tickets_overdue", "ticket_digest", "data_gaps"]) {
      const answer = await ask(tool, { system: "Hooka" });
      assert.equal(answer.ok, false, tool);
      assert.match(answer.text, /HK \(Hookka ERP\)/, tool);
    }
    for (const tool of ["ticket_summary", "tickets_today"]) assert.equal((await ask(tool, { system: "HK,HC" })).ok, false, tool);
    const unreadable = [["tickets_today", { overdueDays: "a week" }], ["open_tickets", { olderThanDays: "seven" }], ["ticket_digest", { limit: "all" }], ["meetings_today", { date: "tomorrow" }], ["meetings_today", { date: "2026-02-30" }], ["export_excel", { list: "tickets", from: "2026-02-30" }]];
    for (const [tool, args] of unreadable) assert.equal((await ask(tool, args)).ok, false, `${tool} ${JSON.stringify(args)}`);
  });

  test("status words people use, and active with a finished status, are all counted", async () => {
    assert.equal((await ask("open_tickets", { status: "in progress" })).value.matching, 1);
    assert.equal((await ask("open_tickets", { status: "active,resolved" })).value.matching, 4);
    assert.equal((await ask("open_tickets", { status: "all" })).value.matching, 4);
    const { ACTIVE_STATUSES } = await import("../src/services/tickets.ts");
    assert.deepEqual(OPEN_STATUSES, [...ACTIVE_STATUSES]);
  });

  test("reading the ticket list directly checks the same filters", async () => {
    const readTickets = (query) => ask("erp_get", { path: "/api/v1/dev/tickets", query });
    assert.equal((await readTickets({ status: "pending" })).ok, false);
    assert.equal((await readTickets({ assignee: "Nobody Here" })).ok, false);
    assert.equal((await readTickets({ system: "Hookka", status: "active", page_size: 5 })).value.total, 1);
    assert.equal((await readTickets({ q: "ZZTEST" })).value.total, 4);
  });

  test("a direct read never drops a filter it was given", async () => {
    const read = (path, query) => ask("erp_get", { path, ...(query ? { query } : {}) });
    const inPath = await read("/api/v1/dev/tickets?system=Hookka&status=active");
    assert.equal(inPath.ok, false);
    assert.match(inPath.text, /Put the filters in query/);
    const misspelt = await read("/api/v1/dev/tickets", { Status: "open" });
    assert.equal(misspelt.ok, false);
    assert.match(misspelt.text, /no filter called "Status".*Filters: status/);
    const range = { from: new Date(Date.now() - 30 * 86_400_000).toISOString(), to: new Date().toISOString() };
    const digest = (system) => read("/api/v1/dev/tickets/digest", { ...range, system });
    assert.equal((await digest("Hookka")).value.total, 2);
    assert.equal((await digest("HK")).value.total, 2);
    assert.equal((await digest("Hooka")).ok, false);
  });

  test("a blank status still means the open tickets", async () => {
    for (const status of [" ", ",", "", null]) {
      const { value } = await ask("open_tickets", { status });
      assert.deepEqual([value.matching, value.filters?.status], [3, "active"], JSON.stringify(status));
    }
  });

  test("propose_ticket takes the system's name", async () => {
    const proposal = await ask("propose_ticket", { system: "Hookka", title: "ZZTEST printer" });
    assert.equal(proposal.ok, true, proposal.text);
    assert.match(proposal.value.summary, /"Hookka ERP" \(HK\)/);
  });
});
