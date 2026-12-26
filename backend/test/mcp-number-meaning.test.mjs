// "How is this number counted?" must give the rule the code really counts by, and "the AI is wrong" must reach IT once.
// The real app on a throwaway Postgres; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { describeMetric, findMetric, matchMetrics, METRICS } from "../src/services/mcp/metrics.ts";
import { TOOL_NEEDS } from "../src/services/mcp/visibility.ts";
import { SLA_HOURS } from "../src/services/mcp/period-tools.ts";
import { OLD_TICKET_DAYS } from "../src/services/mcp/daily-tools.ts";
import { SLOW_MS } from "../src/services/mcp/quick.ts";

test("the rules say what the code does", () => {
  const overdue = findMetric("it.tickets.overdue").howCounted;
  assert.match(overdue, new RegExp(`high ${SLA_HOURS.high} hours, medium ${SLA_HOURS.medium / 24} days, low ${SLA_HOURS.low / 24} days`));
  assert.match(findMetric("it.tickets.open_too_long").howCounted, new RegExp(`over ${OLD_TICKET_DAYS} days`));
  assert.match(findMetric("it.health.slow").howCounted, new RegExp(`more than ${SLOW_MS / 1000} seconds`));
});

test("each number has its own id and names tools that exist", () => {
  assert.equal(new Set(METRICS.map((metric) => metric.id)).size, METRICS.length);
  for (const metric of METRICS) for (const tool of metric.tools) assert.ok(tool in TOOL_NEEDS, `${metric.id}: ${tool}`);
});

test("a question finds its number; one the hub does not have is not made up", () => {
  const first = (question) => matchMetrics(question)[0]?.id;
  assert.equal(first("How is overdue worked out?"), "it.tickets.overdue");
  assert.equal(first("What does uptime mean?"), "it.health.uptime_24h");
  assert.equal(first("how many tickets were resolved"), "it.tickets.resolved");
  assert.equal(first("subscriptions per month"), "it.billing.fixed_plans");
  for (const args of [{ question: "staff turnover percentage" }, { id: "it.staff.turnover" }]) {
    const { body } = describeMetric(args);
    assert.equal(body.matched, false);
    assert.match(body.answer, /is not defined in the IT Hub/);
  }
});

describe("a wrong AI answer, through the connector", () => {
  let hub;
  before(async () => {
    hub = await startLiveHub();
  });
  after(async () => {
    await hub?.stop();
  });
  const wrong = { question: "How many tickets are overdue", ai_answer: "4", person_sees: "7", where: "Reports" };
  const report = (args = {}, person = "none") => hub.callTool(person, "report_wrong_answer", { ...wrong, ...args });

  test("anyone may file it, in their own name, and IT sees both numbers and the rule", async () => {
    const reply = await report();
    assert.equal(reply.ok, true, reply.text);
    const [ticket] = await hub.sql`SELECT * FROM tickets WHERE code = ${reply.value.ticket}`;
    assert.equal(ticket.system_code, "IT");
    assert.equal(ticket.reporter_name, "ZZTEST Cara");
    assert.equal(ticket.source_kind, "mcp_error");
    for (const line of [/Asked: How many tickets are overdue/, /The AI said: 4/, /The person sees: 7/, /high 24 hours/]) assert.match(ticket.description, line);
    const [line] = await hub.sql`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'ticket' AND entity_id = ${ticket.code} AND action = 'create'`;
    assert.equal(line.n, 1);
  });

  test("the same report on the same day gives the same ticket back", async () => {
    const again = await report();
    assert.equal(again.value.alreadyReported, true);
    const [{ n }] = await hub.sql`SELECT count(*)::int AS n FROM tickets WHERE source_kind = 'mcp_error'`;
    assert.equal(n, 1);
    assert.notEqual((await report({}, "it")).value.ticket, again.value.ticket);
  });

  test("private details typed by mistake are left out; dates stay", async () => {
    const reply = await report({ question: "overdue from 2026-12-01 for zz@example.test 012-345 6789, password is Abc12345" });
    const [ticket] = await hub.sql`SELECT title, description FROM tickets WHERE code = ${reply.value.ticket}`;
    assert.match(ticket.description, /2026-12-01/);
    assert.doesNotMatch(`${ticket.title} ${ticket.description}`, /zz@example|6789|Abc12345/);
  });

  test("nothing is filed without both answers, or past the most a day", async () => {
    assert.equal((await report({ person_sees: "" })).ok, false);
    for (let n = 0; n < 18; n++) assert.equal((await report({ person_sees: `${100 + n}` })).ok, true);
    const past = await report({ person_sees: "999" });
    assert.equal(past.ok, false);
    assert.match(past.text, /20 wrong answers/);
    assert.equal((await report()).value.alreadyReported, true);
  });

  test("the meaning of a number is open to everyone", async () => {
    const reply = await hub.callTool("none", "metric_definition", { question: "how is overdue counted" });
    assert.equal(reply.value.metrics[0].id, "it.tickets.overdue");
    assert.ok((await hub.callTool("none", "metric_definition", {})).value.count >= 15);
  });
});
