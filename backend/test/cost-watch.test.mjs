// A day of AI use or database traffic far above the usual one shows on the health page. A throwaway Postgres; no vendor is asked.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { describeAiCost, describeEgress, findJumps, forecastMonth, readBuckets, readCostChecks, syncEgress } = await import("../src/services/health/cost-watch.ts");
const { getDb } = await import("../src/db/client.ts");

const TODAY = "2026-03-18";
const NOW = Date.parse(`${TODAY}T02:00:00Z`);
const GB = 1_000_000_000;
const dayBefore = (back) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);
const costs = (amounts, source = "ZZTEST") => amounts.map((amount, index) => ({ day: dayBefore(index + 1), source, amount }));
const steady = (amount, days) => Array.from({ length: days }, () => amount);

test("a day over twice a busy day is a jump, also when the bill settled a day late", () => {
  assert.equal(findJumps(costs([11, ...steady(5, 14)]), TODAY, 5)[0].day, "2026-03-17");
  assert.equal(findJumps(costs([5, 11, ...steady(5, 14)]), TODAY, 5)[0].day, "2026-03-16");
  assert.deepEqual(findJumps(costs([10, ...steady(5, 14)]), TODAY, 5), []);
});

test("small change, quiet weekends and the first days of a system are no jump", () => {
  assert.deepEqual(findJumps(costs([4, ...steady(1, 14)]), TODAY, 5), []);
  assert.deepEqual(findJumps(costs([6, 6, 0.2, 0.2, 6, 6, 6, 6, 6, 0.2, 0.2, 6, 6, 6]), TODAY, 5), []);
  assert.deepEqual(findJumps(costs([9]), TODAY, 5), []);
});

test("a system that used nothing for days and then a lot is a jump", () => {
  const rows = [{ day: dayBefore(1), source: "ZZTEST", amount: 9 }, { day: dayBefore(12), source: "ZZTEST", amount: 1 }];
  assert.equal(findJumps(rows, TODAY, 5)[0].usual, 0);
});

test("the month is carried on from finished days only, and not before there are enough", () => {
  assert.equal(forecastMonth([...costs(steady(2, 17)), { day: TODAY, source: "ZZTEST", amount: 99 }], TODAY), 62);
  assert.equal(forecastMonth(costs(steady(2, 17)), "2026-03-05"), null);
});

test("the AI check warns and names the system, by a day or by the month", () => {
  const jump = describeAiCost([...costs([20, ...steady(3, 30)], "ZZTEST Shop"), ...costs(steady(3, 30), "ZZTEST Calm")], TODAY);
  assert.equal(jump.status, "warning");
  assert.match(jump.summary, /ZZTEST Shop used US\$20\.00 on 17 Mar, a busy day is US\$3\.00/);
  assert.doesNotMatch(jump.summary, /Calm/);
  const rising = describeAiCost(costs([...steady(3, 17), ...steady(1.6, 28)]), TODAY);
  assert.equal(describeAiCost(costs(steady(3, 30)), TODAY).status, "ok", "started in the middle of last month");
  assert.match(rising.summary, /on the way to US\$93\.00 this month, last month was US\$44\.80/);
  assert.equal(describeAiCost(costs(steady(3, 45)), TODAY).status, "ok");
  assert.equal(describeAiCost([], TODAY).status, "off");
});

const traffic = (uncached, cached = 0) => Array.from({ length: 30 }, (_, index) => ({ day: dayBefore(index + 1), organization: "ZZTEST Org", uncachedBytes: uncached * GB, cachedBytes: cached * GB }));

test("traffic warns on a jump, and on a month over the included amount with what it costs", () => {
  const [calmDay, calmMonth] = describeEgress(traffic(7), TODAY);
  assert.deepEqual([calmDay.status, calmMonth.status], ["ok", "ok"]);
  const jumped = traffic(7);
  jumped[0].uncachedBytes = 20 * GB;
  assert.match(describeEgress(jumped, TODAY)[0].summary, /ZZTEST Org used 20\.0 GB on 17 Mar, a busy day is 7\.0 GB/);
  const [, overMonth] = describeEgress(traffic(10), TODAY);
  assert.equal(overMonth.status, "warning");
  assert.match(overMonth.summary, /on the way to 310\.0 GB, about US\$5\.40 extra/);
  assert.equal(describeEgress(traffic(6, 6), TODAY)[1].status, "ok", "cached traffic has its own included amount");
  assert.deepEqual(describeEgress([], TODAY).map((check) => check.status), ["off"]);
});

const bucket = (day, quantity, cached) => ({ start_at: `${day}T00:00:00Z`, end_at: new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString(), quantity, variants: [{ variant: "uncached", quantity: quantity - cached }, { variant: "cached", quantity: cached }] });
const answerOf = (buckets) => ({ data: { attributes: { granularity: "daily", buckets } } });

test("an answer in another shape is refused, not read as no traffic", () => {
  for (const body of [null, {}, { data: {} }]) assert.throws(() => readBuckets(body, "ZZTEST"), /no days in it/);
  const weekly = { ...bucket(dayBefore(8), 5, 0), end_at: `${dayBefore(1)}T00:00:00Z` };
  assert.throws(() => readBuckets(answerOf([weekly]), "ZZTEST"), /not for one day/);
});

test("the daily read keeps each organisation's days, and the checks read them back", async () => {
  const db = getDb(hub.env);
  const harnessFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (target) => {
    asked.push(new URL(target));
    return Response.json(target.endsWith("/v1/organizations") ? [{ id: "zzorg", slug: "zzorg", name: "ZZTEST Org" }] : answerOf(traffic(3).map((row) => bucket(row.day, 4 * GB, GB))));
  };
  try {
    await syncEgress(hub.env, db, NOW);
    assert.equal(asked.length, 0, "no token, nothing asked");
    const env = { ...hub.env, SUPABASE_USAGE_TOKEN: "zztest" };
    await syncEgress(env, db, NOW);
    await syncEgress(env, db, NOW);
  } finally {
    globalThis.fetch = harnessFetch;
  }
  assert.equal(asked[1].searchParams.get("start_at"), "2026-02-16T00:00:00Z");
  const rows = await hub.sql`SELECT count(*)::int AS days, sum(uncached_bytes)::text AS uncached, sum(cached_bytes)::text AS cached FROM egress_days`;
  assert.deepEqual({ ...rows[0] }, { days: 30, uncached: String(90 * GB), cached: String(30 * GB) });
  await hub.sql`INSERT INTO vendor_workspaces (vendor, workspace_id, name, system_code, updated_at, updated_by) VALUES ('Anthropic', 'zzw', 'ZZTEST Shop', '', '2026-03-01', 'zztest')`;
  for (const { day, amount } of costs([20, ...steady(3, 14)])) await hub.sql`INSERT INTO usage_costs (day, vendor, workspace_id, usd) VALUES (${day}, 'Anthropic', 'zzw', ${amount})`;
  const checks = await readCostChecks(db, NOW);
  assert.deepEqual(checks.map((check) => [check.key, check.status]), [["money_ai_cost", "warning"], ["money_egress", "ok"], ["egress_month", "ok"]]);
  assert.match(checks[0].summary, /^ZZTEST Shop used/);
});
