// Page timings: what is kept of a send, how sends add up, who may read them and when they go. A throwaway Postgres.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());

const { NO_SPLIT } = await import("../src/services/page-speed-split.ts");
const { deleteOldPageSpeed, readPageSpeedPerson, readPageSpeedRows } = await import("../src/services/page-speed.ts");
const { describePage } = await import("../../frontend/src/pages/admin/slow-pages.ts");
const { getDb } = await import("../src/db/client.ts");

const timing = (changes = {}) => ({ page: "/orders/:id", device: "desktop", n: 3, total_ms: 5200, worst_ms: 3100, slow_n: 1, stuck_n: 0, ...changes });
const person = { key: "7", name: "ZZTEST Person" };
const sendAsSystem = (body, key = "zztest-system-key") =>
  hub.request("/api/v1/sys/page-speed", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const readAsAdmin = async (query) => (await hub.byHand("admin", "GET", `/api/v1/dev/page-speed${query}`)).body;

test("bad rows are dropped, unknown fields too, numbers are capped and the same page is added up", () => {
  const rows = readPageSpeedRows({
    rows: [
      timing({ extra: "kept out" }),
      timing({ n: 1, total_ms: 900, worst_ms: 900, slow_n: 0 }),
      timing({ page: "phone:orders", device: "phone", n: 5000, total_ms: 999_999_999, worst_ms: 999_999, slow_n: 6000, stuck_n: 6000 }),
      timing({ page: "orders" }),
      timing({ page: `/${"a".repeat(120)}` }),
      timing({ device: "tablet" }),
      timing({ n: 1.5 }),
      timing({ total_ms: -1 }),
      timing({ worst_ms: "3100" }),
      timing({ n: 0 }),
      null,
    ],
  });
  assert.deepEqual(rows, [
    { page: "/orders/:id", device: "desktop", opened: 4, totalMs: 6100, worstMs: 3100, slow: 1, stuck: 0, split: NO_SPLIT },
    { page: "phone:orders", device: "phone", opened: 1000, totalMs: 60_000_000, worstMs: 60_000, slow: 1000, stuck: 1000, split: NO_SPLIT },
  ]);
  assert.equal(readPageSpeedRows({}), null);
  assert.equal(readPageSpeedPerson({ person: { name: "ZZTEST" } }), null);
  assert.deepEqual(readPageSpeedPerson({ person: { key: "9".repeat(70), name: "" } }), { key: "9".repeat(60), name: "9".repeat(60) });
});

test("a wrong key and a body without a person or rows are refused", async () => {
  assert.equal((await sendAsSystem({ person, rows: [timing()] }, "zztest-wrong-key")).status, 401);
  assert.equal((await sendAsSystem({ rows: [timing()] })).status, 400);
  assert.equal((await sendAsSystem({ person })).status, 400);
  const [{ count }] = await hub.sql`SELECT count(*)::int AS count FROM page_speed`;
  assert.equal(count, 0);
});

test("sends add up, keep the worst time and the newest name, and are summed per page", async () => {
  assert.equal((await sendAsSystem({ person, rows: [timing()] })).status, 201);
  assert.equal((await sendAsSystem({ person: { key: "7", name: "ZZTEST Renamed" }, rows: [timing({ n: 1, total_ms: 9000, worst_ms: 9000, stuck_n: 1 })] })).status, 201);
  assert.equal((await sendAsSystem({ person: { key: "8", name: "ZZTEST Other" }, rows: [timing({ n: 1, total_ms: 200, worst_ms: 200, slow_n: 0 }), timing({ page: "/quick", n: 1, total_ms: 100, worst_ms: 100, slow_n: 0 })] })).status, 201);

  const summary = await readAsAdmin("?days=1");
  assert.deepEqual(summary.pages, [
    { system: "ZZ", page: "/orders/:id", device: "desktop", opened: 5, averageMs: 2880, worstMs: 9000, slow: 2, stuck: 1, staff: 2, slowStaff: 1, split: null, slowSplit: null },
    { system: "ZZ", page: "/quick", device: "desktop", opened: 1, averageMs: 100, worstMs: 100, slow: 0, stuck: 0, staff: 1, slowStaff: 0, split: null, slowSplit: null },
  ]);
  assert.deepEqual([summary.total, summary.slowTotal, summary.systems], [2, 0, [{ code: "ZZ", name: "ZZTEST System" }]]);
  assert.equal((await readAsAdmin("?days=7&device=phone")).total, 0);

  const { people } = await readAsAdmin("/staff?system=ZZ&page=%2Forders%2F%3Aid&device=desktop&days=7");
  assert.deepEqual(people, [
    { key: "7", name: "ZZTEST Renamed", opened: 4, averageMs: 3550, worstMs: 9000, slow: 2, stuck: 1, split: null, slowSplit: null },
    { key: "8", name: "ZZTEST Other", opened: 1, averageMs: 200, worstMs: 200, slow: 0, stuck: 0, split: null, slowSplit: null },
  ]);
});

const parts = (changes = {}) => ({ server_ms: 1000, network_ms: 2000, code_ms: 500, slow_ms: 3100, slow_server_ms: 600, slow_network_ms: 1800, slow_code_ms: 400, ...changes });

test("parts that do not add up are dropped and the timing beside them is kept", () => {
  const splitOf = (sentParts) => readPageSpeedRows({ rows: [timing({ parts: sentParts })] })[0].split;
  const known = { splitOpened: 3, splitMs: 5200, serverMs: 1000, networkMs: 2000, codeMs: 500, slowSplitOpened: 1, slowMs: 3100, slowServerMs: 600, slowNetworkMs: 1800, slowCodeMs: 400 };
  assert.deepEqual(splitOf(parts()), known);
  for (const wrong of [undefined, null, "fast", {}, parts({ server_ms: 1.5 }), parts({ code_ms: -1 }), parts({ network_ms: 9000 }), parts({ slow_ms: 5300 }), parts({ slow_code_ms: 900 })]) assert.deepEqual(splitOf(wrong), NO_SPLIT);
  const [merged] = readPageSpeedRows({ rows: [timing({ parts: parts() }), timing()] });
  assert.equal(merged.opened, 6);
  assert.deepEqual(merged.split, known);
});

test("the split is averaged over the openings that told it, beside an older version's sends", async () => {
  await hub.sql`DELETE FROM page_speed`;
  for (const row of [timing({ parts: parts() }), timing({ parts: parts() }), timing({ n: 4 })]) assert.equal((await sendAsSystem({ person, rows: [row] })).status, 201);
  const split = { opened: 6, serverMs: 333, networkMs: 667, codeMs: 167, otherMs: 566 };
  const slowSplit = { opened: 2, serverMs: 600, networkMs: 1800, codeMs: 400, otherMs: 300 };
  const [page] = (await readAsAdmin("?days=1")).pages;
  assert.deepEqual([page.opened, page.averageMs, page.slow, page.split, page.slowSplit], [10, 1560, 3, split, slowSplit]);
  const { people } = await readAsAdmin("/staff?system=ZZ&page=%2Forders%2F%3Aid&device=desktop&days=7");
  assert.deepEqual([people.length, people[0].split, people[0].slowSplit], [1, split, slowSplit]);
  await hub.sql`DELETE FROM page_speed`;
});

test("any signed-in person sends the hub's own timings, only health access reads them, and no send is audited", async () => {
  assert.equal((await hub.byHand("none", "POST", "/api/v1/dev/page-speed", { rows: [timing({ page: "/tickets" })] })).status, 201);
  assert.equal((await hub.byHand("none", "GET", "/api/v1/dev/page-speed")).status, 403);
  assert.equal((await hub.byHand("none", "GET", "/api/v1/dev/page-speed/staff?system=ZZ&page=/quick&device=desktop")).status, 403);
  const [own] = await hub.sql`SELECT person_key, person_name FROM page_speed WHERE system_code = 'IT'`;
  assert.deepEqual({ ...own }, { person_key: "904", person_name: "ZZTEST Cara" });
  const [{ count }] = await hub.sql`SELECT count(*)::int AS count FROM audit_log WHERE entity_id LIKE '%/page-speed'`;
  assert.equal(count, 0);
});

test("rows older than 30 days are deleted", async () => {
  await hub.sql`DELETE FROM page_speed`;
  const nowMs = Date.parse("2026-03-31T04:00:00Z");
  for (const day of ["2026-03-01", "2026-03-02"]) {
    await hub.sql`INSERT INTO page_speed (day, system_code, page, device, person_key, person_name, opened, total_ms, worst_ms, slow, stuck) VALUES (${day}, 'ZZ', '/a', 'desktop', '7', 'ZZTEST Person', 1, 1, 1, 0, 0)`;
  }
  await deleteOldPageSpeed(getDb(hub.env), nowMs);
  const rows = await hub.sql`SELECT day FROM page_speed`;
  assert.deepEqual(rows.map((row) => row.day), ["2026-03-02"]);
});

test("a page pattern reads as a name", () => {
  assert.deepEqual(["/purchase-orders/:id", "/", "phone:orders"].map((pattern) => describePage(pattern)), ["Purchase orders › detail", "Home", "Orders"]);
});
