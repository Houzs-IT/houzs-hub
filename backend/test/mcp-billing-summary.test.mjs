// "What did our systems cost?" must match the System billing page, and must never add two currencies or two kinds of
// figure together. The real app on a real Postgres, through the connector's own endpoint; test records only.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { summariseBilling } from "../src/services/mcp/billing-summary.ts";

const NOW = "2026-01-01T00:00:00.000Z";

describe("billing_summary through the connector", () => {
  let hub;
  const ids = {};
  const addCharge = async (key, extra) => {
    const row = { register_id: `ZZ-${key}`, vendor: `ZZTEST ${key}`, used_for: key, system_code: "", amount: null, currency: "USD", billed: "", status: "confirmed", split_by_usage: 0, created_at: NOW, updated_at: NOW, ...extra };
    [{ id: ids[key] }] = await hub.sql`INSERT INTO charges ${hub.sql(row)} RETURNING id`;
  };
  const addLine = async (key, day, amount, checked = 0) => {
    const row = { txn_date: day, card: "", description: `ZZTEST ${key}`, register_id: key ? `ZZ-${key}` : "", amount_myr: amount, notes: "", checked_by_hand: checked, created_at: NOW, updated_at: NOW };
    const [{ id }] = await hub.sql`INSERT INTO statement_lines ${hub.sql(row)} RETURNING id`;
    return id;
  };
  const addInvoice = (key, day, total, currency, lineId = null) =>
    hub.sql`INSERT INTO invoices ${hub.sql({ vendor: `ZZTEST ${key}`, invoice_no: `ZZ-${key}-${day}`, invoice_date: day, total, currency, charge_id: ids[key] ?? null, statement_line_id: lineId, created_at: NOW, updated_at: NOW })}`;
  before(async () => {
    hub = await startLiveHub();
    for (const table of ["invoice_lines", "invoices", "statement_lines", "charge_splits", "charges", "usage_costs", "module_usage", "vendor_workspaces"]) await hub.sql`DELETE FROM ${hub.sql(table)}`;
    await addCharge("Hosting", { system_code: "HC", amount: 25, billed: "monthly" });
    await addCharge("Domain", { system_code: "HC", amount: 120, currency: "MYR", billed: "yearly" });
    await addCharge("Shared", { amount: 100, billed: "monthly" });
    await hub.sql`INSERT INTO charge_splits (charge_id, system_code, percent) VALUES (${ids.Shared}, 'HC', 70), (${ids.Shared}, 'HK', 30)`;
    await addCharge("Tokens", { billed: "credit", split_by_usage: 1 });
    await addCharge("Nobody", { status: "to_confirm", amount: 9, billed: "monthly" });
    await addCharge("Gone", { system_code: "HK", status: "cancelled", amount: 999, billed: "monthly" });
    await hub.sql`INSERT INTO vendor_workspaces (vendor, workspace_id, name, system_code, updated_at) VALUES ('ZZTEST Tokens', 'w1', 'ZZ one', 'HC', ${NOW}), ('ZZTEST Tokens', 'w2', 'ZZ two', 'HK', ${NOW})`;
    await hub.sql`INSERT INTO usage_costs (day, vendor, workspace_id, usd, currency) VALUES ('2026-03-01', 'ZZTEST Tokens', 'w1', 60, 'USD'), ('2026-03-02', 'ZZTEST Tokens', 'w2', 40, 'USD')`;
    // HC's own log says a quarter of its workspace was used for the hub.
    await hub.sql`INSERT INTO module_usage (day, vendor, source_system, system_code, module, usd, calls, received_at) VALUES ('2026-03-01', 'ZZTEST Tokens', 'HC', 'HC', 'scan_so', 3, 3, ${NOW}), ('2026-03-01', 'ZZTEST Tokens', 'HC', 'HUB', 'assistant', 1, 1, ${NOW})`;
    const hosting = await addLine("Hosting", "2026-03-05", 110.5);
    await addLine("Shared", "2026-03-06", 400, 1);
    await addLine("Tokens", "2026-03-07", 200);
    await addLine("", "2026-03-08", 33.3);
    await addLine("Hosting", "2026-02-05", 100);
    await addLine("Hosting", "2026-02-27", 7);
    await addInvoice("Hosting", "2026-03-04", 25, "USD", hosting);
    await addInvoice("Domain", "2026-03-04", 120, "MYR");
    await addInvoice("Unlinked", "2026-03-04", 5, "USD");
  });
  after(async () => {
    await hub?.stop();
  });
  const ask = async (args = {}, person = "admin") => {
    const reply = await hub.callTool(person, "billing_summary", args);
    assert.equal(reply.ok, true, reply.text);
    return reply.value;
  };
  const systemIn = (summary, code) => summary.systems.find((system) => system.code === code);

  test("one month: paid, billed and fixed plans by system, shared costs split", async () => {
    const summary = await ask({ month: "2026-03" });
    assert.deepEqual(summary.total, { services: 5, paidRM: 743.8, paidBeforeRM: 107, billed: { USD: 30, MYR: 120 }, fixedPlansPerMonth: { USD: 134, MYR: 10 } });
    // 110.50 + 70% of 400 + 45% of 200 (60 of 100, three quarters of it its own).
    assert.deepEqual(systemIn(summary, "HC"), { code: "HC", system: "Houzs ERP", services: 4, paidRM: 480.5, paidBeforeRM: 107, ofWhichPerUseRM: 90, billed: { USD: 25, MYR: 120 }, fixedPlansPerMonth: { USD: 95, MYR: 10 } });
    assert.equal(systemIn(summary, "HK").paidRM, 200);
    assert.equal(systemIn(summary, "HUB").paidRM, 30);
    assert.equal(systemIn(summary, null).toConfirm, 1);
    assert.deepEqual([summary.notMatched.paidRM, summary.notMatched.lines, summary.notMatched.billed], [33.3, 1, { USD: 5 }]);
    assert.equal(summary.linesNotChecked, 2);
    const bySystem = summary.systems.reduce((sum, system) => sum + system.paidRM, 0);
    assert.equal(Math.round((bySystem + summary.notMatched.paidRM) * 100) / 100, summary.total.paidRM);
  });

  test("one system: its own services and its share of each", async () => {
    const summary = await ask({ month: "2026-03", system: "hookka" });
    assert.deepEqual(summary.systems.map((system) => system.code), ["HK"]);
    assert.deepEqual(summary.topServices.list.map((service) => [service.for, service.sharePercent, service.paidRM]), [["Shared", 30, 120], ["Tokens", 40, 80]]);
    assert.equal(summary.total, undefined);
    assert.deepEqual((await ask({ month: "2026-03", system: "none" })).topServices.list.map((service) => service.for), ["Nobody"]);
  });

  test("with no month it answers for the page's own default, the latest statement", async () => {
    assert.equal((await ask()).month, "2026-03");
  });

  test("a month with no statement is unknown, not zero", async () => {
    const january = await ask({ month: "2026-01" });
    assert.match(january.noStatement, /2026-01 or 2025-12, .*not known/);
    assert.deepEqual([january.total.paidRM, january.total.paidBeforeRM], [null, null]);
    const february = await ask({ month: "2026-02" });
    assert.match(february.noStatement, /line for 2026-01,/);
    assert.deepEqual([february.total.paidRM, february.total.paidBeforeRM, systemIn(february, "HC").paidBeforeRM], [107, null, null]);
  });

  test("a month or system it cannot read is refused", async () => {
    for (const [args, words] of [[{ month: "March" }, /YYYY-MM/], [{ month: "2026-13" }, /YYYY-MM/], [{ month: "2999-01" }, /not started/], [{ system: "Houzs" }, /More than one system/], [{ system: "SAP" }, /No system is called/], [{ system: "constructor" }, /No system is called/]]) {
      const reply = await hub.callTool("admin", "billing_summary", args);
      assert.equal(reply.ok, false);
      assert.match(reply.text, words);
    }
  });

  test("only someone who may see System billing gets it", async () => {
    const reply = await hub.callTool("none", "billing_summary", {});
    assert.equal(reply.ok, false);
    assert.doesNotMatch(reply.text, /ZZTEST|743/);
  });

  test("last month's usage is shared by last month's own log", () => {
    const usage = (month, workspaceId, usd) => ({ vendor: "V", month, workspaceId, usd, currency: "USD" });
    const reply = {
      charges: [{ id: 1, registerId: "R", vendor: "V", splits: [], splitByUsage: 1, amount: null, currency: "USD", billed: "usage", status: "confirmed" }],
      systems: [{ code: "HC", name: "Houzs ERP" }, { code: "HK", name: "Hookka" }],
      workspaces: [{ vendor: "V", workspaceId: "a", systemCode: "HC" }, { vendor: "V", workspaceId: "b", systemCode: "HK" }],
      usage: [usage("2026-03", "a", 1), usage("2026-03", "b", 3), usage("2026-02", "a", 1), usage("2026-02", "b", 1)],
      lines: [{ id: 1, txnDate: "2026-03-05", registerId: "R", amountMyr: 100 }, { id: 2, txnDate: "2026-02-05", registerId: "R", amountMyr: 100 }],
    };
    const { systems } = summariseBilling(reply, { month: "2026-03", system: "" }, "2026-06-01").body;
    assert.deepEqual(systems.map((system) => [system.code, system.paidRM, system.paidBeforeRM]), [["HK", 75, 50], ["HC", 25, 50]]);
  });

  test("a month still running is compared with the same days before", async () => {
    const line = (id, txnDate, amountMyr) => ({ id, txnDate, amountMyr, registerId: "" });
    const reply = { charges: [], systems: [], invoices: [], lines: [line(1, "2026-03-05", 10), line(2, "2026-02-05", 4), line(3, "2026-02-27", 90)] };
    const running = summariseBilling(reply, { month: "", system: "" }, "2026-03-10").body;
    assert.deepEqual([running.total.paidRM, running.total.paidBeforeRM, running.comparedWith], [10, 4, "2026-02, day 1 to 10"]);
    assert.equal(summariseBilling(reply, { month: "2026-03", system: "" }, "2026-04-10").body.total.paidBeforeRM, 94);
  });
});
