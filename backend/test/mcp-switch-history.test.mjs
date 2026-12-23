import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { loadAppRoutes } from "./support/load-app.mjs";

// Synthetic users and rows only; the database is an in-memory stand-in for the two history queries.
const ADMIN = { id: 7, name: "ZZTEST Admin", perms: ["users", "it"] };
const STAFF = { id: 8, name: "ZZTEST Staff", perms: ["it"] };
await loadAppRoutes();
const { default: history } = await import("../src/routes/mcp/admin-switch-history.ts");
const { moduleNeedsText, switchName } = await import("../src/routes/mcp/admin-shared.ts");

const ROWS = [
  { id: "3", at: "2026-12-14T03:00:00.000Z", actor_name: "ZZTEST Admin", entity_id: "mcp.write.high", before_enabled: "true", after_enabled: "false", note: "Turn all off" },
  { id: "2", at: "2026-12-14T02:00:00.000Z", actor_name: "ZZTEST Admin", entity_id: "actions_enabled", before_enabled: "false", after_enabled: "true", note: null },
];

function fakeDb() {
  const statements = [];
  const unsafe = async (text, params) => {
    statements.push({ text, params });
    const result = (rows) => Object.assign([...rows], { count: rows.length });
    if (text.includes("COUNT(*)")) return result([{ n: ROWS.length }]);
    if (text.includes("FROM audit_log")) return result(ROWS);
    throw new Error(`unexpected statement: ${text.slice(0, 60)}`);
  };
  return { db: { $client: { unsafe } }, statements };
}

function appAs(user, fake, { viaMcp = false, aiApproved = false } = {}) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", user);
    c.set("db", fake.db);
    if (viaMcp) c.set("viaMcp", true);
    if (aiApproved) c.set("aiApproved", true);
    await next();
  });
  app.route("/api/v1/ai-connector", history);
  return app;
}

const get = (app, query = "", headers = {}) => app.request(`http://localhost/api/v1/ai-connector/admin/switch-history${query}`, { headers });

test("change history: switch rows newest first, with who, when, the switch's page name, before and after", async () => {
  const fake = fakeDb();
  const response = await get(appAs(ADMIN, fake));
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(reply.total, 2);
  assert.deepEqual(reply.changes[0], { id: "3", at: "2026-12-14T03:00:00.000Z", by: "ZZTEST Admin", key: "mcp.write.high", name: "High-risk actions", before: true, after: false, note: "Turn all off" });
  assert.equal(reply.changes[1].name, "Allow AI actions");
  const [rowsQuery] = fake.statements;
  assert.match(rowsQuery.text, /WHERE entity = 'ai_action_switch' ORDER BY at DESC, id DESC LIMIT \$1 OFFSET \$2/);
  assert.deepEqual(rowsQuery.params, [25, 0]);
});

test("change history: paged with a capped page number", async () => {
  const fake = fakeDb();
  await get(appAs(ADMIN, fake), "?page=3");
  await get(appAs(ADMIN, fake), "?page=999999");
  await get(appAs(ADMIN, fake), "?page=-4");
  const offsets = fake.statements.filter((statement) => !statement.text.includes("COUNT(*)")).map((statement) => statement.params[1]);
  assert.deepEqual(offsets, [50, 399 * 25, 0]);
});

test("change history: same admin permission; connector tokens refused", async () => {
  const fake = fakeDb();
  assert.equal((await get(appAs(STAFF, fake))).status, 403);
  assert.equal((await get(appAs(ADMIN, fake, { viaMcp: true }))).status, 403);
  assert.equal((await get(appAs(ADMIN, fake, { aiApproved: true }))).status, 403);
  assert.equal((await get(appAs(ADMIN, fake), "", { Authorization: "Bearer hbmcp_ZZTEST" })).status, 403);
  assert.equal(fake.statements.length, 0);
});

test("AI write actions rows: page names and the permission each module needs", () => {
  assert.equal(switchName("mcp.write.tickets"), "Tickets");
  assert.equal(switchName("mcp.write.roles"), "Roles and permissions");
  assert.equal(moduleNeedsText("tickets"), "IT tickets", "Delete tickets is never needed: no delete goes through the AI connector");
  assert.equal(moduleNeedsText("billing"), "Edit system billing");
  assert.equal(moduleNeedsText("meetings"), "signed in only (the record's own rules still apply)");
});
