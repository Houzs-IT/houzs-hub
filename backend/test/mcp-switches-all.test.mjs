import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { PgDialect } from "drizzle-orm/pg-core";
import { loadAppRoutes } from "./support/load-app.mjs";
import { HIGH_SWITCH, moduleSwitchKey, WRITE_MODULES, writableEntryFor } from "../src/services/mcp/write-catalog.ts";
import { MAIN_SWITCH, setSwitchesSql, SWITCH_KEYS, WRITE_LIMITS } from "../src/services/mcp/write-actions.ts";

// Synthetic users only; the database is an in-memory stand-in that answers the switch statement the way Postgres does.
const ADMIN = { id: 7, name: "ZZTEST Admin", perms: ["users", "it"] };
const STAFF = { id: 8, name: "ZZTEST Staff", perms: ["it"] };
const dialect = new PgDialect();
// Through the app loader: the route files import "./x" the way wrangler resolves it.
await loadAppRoutes();
const { default: dashboard } = await import("../src/routes/mcp/admin-dashboard.ts");
const { auditRequests } = await import("../src/services/audit/index.ts");

function fakeDb({ on = [], failSwitchStatement = false } = {}) {
  const settings = new Map(on.map((key) => [key, 1]));
  const switchStatements = [];
  const auditRows = [];
  const result = (rows) => Object.assign([...rows], { count: rows.length });
  const unsafe = async (text, params) => {
    if (text.includes("INSERT INTO mcp_settings")) {
      switchStatements.push({ text, params });
      if (failSwitchStatement) throw new Error("connection lost");
      const keyCount = params.length - 4;
      const keys = params.slice(0, keyCount);
      const [target] = params.slice(keyCount);
      // One statement: every changed row is decided before any is written, like the CTE.
      const changed = keys.filter((key) => (settings.get(key) ?? 0) !== target).sort();
      const before = changed.map((key) => ({ key, before: settings.get(key) ?? 0 }));
      for (const key of changed) settings.set(key, target);
      return result(before);
    }
    if (text.startsWith("SELECT key, enabled FROM mcp_settings")) return result([...settings].map(([key, enabled]) => ({ key, enabled })));
    throw new Error(`unexpected statement: ${text.slice(0, 60)}`);
  };
  const execute = async (query) => {
    const { sql, params } = dialect.sqlToQuery(query);
    assert.match(sql, /^INSERT INTO audit_log/);
    for (let i = 0; i < params.length; i += 13) {
      const [entity, entityId, action, , actorUserId, actorName, , , via, before, after, note] = params.slice(i, i + 13);
      auditRows.push({ entity, entityId, action, actorUserId, actorName, via, before: JSON.parse(before), after: JSON.parse(after), note });
    }
  };
  return { db: { $client: { unsafe }, execute }, settings, switchStatements, auditRows };
}

function appAs(user, fake, { viaMcp = false, aiApproved = false } = {}) {
  const app = new Hono();
  // The app's catch-all request audit runs too, so "no rows" really means none.
  app.use("*", auditRequests);
  app.use("*", async (c, next) => {
    c.set("user", user);
    c.set("db", fake.db);
    if (viaMcp) c.set("viaMcp", true);
    if (aiApproved) c.set("aiApproved", true);
    await next();
  });
  app.route("/api/v1/ai-connector", dashboard);
  return app;
}

const post = (app, path, body, headers = {}) =>
  app.request(`/api/v1/ai-connector${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

const onCount = (fake) => [...fake.settings.values()].filter((enabled) => enabled === 1).length;

test("turn all on: main, every module and high-risk in ONE statement, one audit row per changed switch", async () => {
  const fake = fakeDb({ on: [moduleSwitchKey("tickets")] });
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(fake.switchStatements.length, 1, "all switches go in one statement");
  assert.deepEqual(fake.switchStatements[0].params.slice(0, SWITCH_KEYS.length), [...SWITCH_KEYS]);
  assert.equal(onCount(fake), SWITCH_KEYS.length);
  assert.equal(reply.actions.enabled, true);
  assert.ok(reply.actions.list.every((x) => x.enabled));
  const expected = SWITCH_KEYS.filter((key) => key !== moduleSwitchKey("tickets"));
  assert.deepEqual(reply.changed.sort(), [...expected].sort());
  assert.deepEqual(fake.auditRows.map((row) => row.entityId).sort(), [...expected].sort(), "the switch already on writes no row");
  for (const row of fake.auditRows) {
    assert.equal(row.entity, "ai_action_switch");
    assert.equal(row.action, "switch_on");
    assert.equal(row.actorUserId, ADMIN.id);
    assert.equal(row.actorName, ADMIN.name);
    assert.equal(row.via, "portal");
    assert.deepEqual(row.before, { enabled: false });
    assert.deepEqual(row.after, { enabled: true });
    assert.equal(row.note, "Turn all on");
  }
});

test("idempotent: all already on (or all already off) writes nothing and no audit rows", async () => {
  const allOn = fakeDb({ on: [...SWITCH_KEYS] });
  const onReply = await (await post(appAs(ADMIN, allOn), "/admin/actions/all", { enabled: true })).json();
  assert.deepEqual(onReply.changed, []);
  assert.equal(allOn.auditRows.length, 0);
  const allOff = fakeDb();
  const offReply = await (await post(appAs(ADMIN, allOff), "/admin/actions/all", { enabled: false })).json();
  assert.deepEqual(offReply.changed, []);
  assert.equal(allOff.auditRows.length, 0);
});

test("turn all off: every switch off, rows say before on, after off", async () => {
  const fake = fakeDb({ on: [MAIN_SWITCH, HIGH_SWITCH, moduleSwitchKey("billing")] });
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: false });
  assert.equal(response.status, 200);
  assert.equal(onCount(fake), 0);
  assert.deepEqual(fake.auditRows.map((row) => row.entityId).sort(), [MAIN_SWITCH, HIGH_SWITCH, moduleSwitchKey("billing")].sort());
  assert.ok(fake.auditRows.every((row) => row.action === "switch_off" && row.before.enabled === true && row.after.enabled === false && row.note === "Turn all off"));
});

test("atomic: when the statement fails, no switch changes and no audit row is written", async () => {
  const fake = fakeDb({ on: [moduleSwitchKey("tickets")], failSwitchStatement: true });
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true });
  assert.equal(response.status, 500);
  assert.deepEqual([...fake.settings], [[moduleSwitchKey("tickets"), 1]]);
  assert.equal(fake.auditRows.length, 0);
});

test("atomic: the switch change is one SQL statement (rows locked, only changed rows written and returned)", () => {
  const statement = setSwitchesSql(SWITCH_KEYS.length);
  assert.equal(statement.trim().split(";").filter(Boolean).length, 1);
  assert.match(statement, /FOR UPDATE/);
  assert.match(statement, /WHERE enabled <> \?::int/);
  assert.match(statement, /ON CONFLICT \(key\) DO UPDATE/);
  assert.equal((statement.match(/\?/g) ?? []).length, SWITCH_KEYS.length + 4);
});

test("permission: only whoever may change one switch (Manage users) may turn all on; others change nothing", async () => {
  const fake = fakeDb();
  const one = await post(appAs(STAFF, fake), "/admin/actions", { key: MAIN_SWITCH, enabled: true });
  const all = await post(appAs(STAFF, fake), "/admin/actions/all", { enabled: true });
  assert.equal(one.status, 403);
  assert.equal(all.status, 403);
  assert.equal(fake.switchStatements.length, 0);
  assert.equal(fake.auditRows.length, 0);
});

test("connector tokens can never turn switches on, even for an admin", async () => {
  for (const [options, headers] of [
    [{ viaMcp: true }, {}],
    [{ aiApproved: true }, {}],
    [{}, { Authorization: "Bearer hbmcp_ZZTEST" }],
  ]) {
    const fake = fakeDb();
    const all = await post(appAs(ADMIN, fake, options), "/admin/actions/all", { enabled: true }, headers);
    const one = await post(appAs(ADMIN, fake, options), "/admin/actions", { key: MAIN_SWITCH, enabled: true }, headers);
    assert.equal(all.status, 403);
    assert.equal(one.status, 403);
    assert.equal(fake.switchStatements.length, 0);
  }
  assert.equal(writableEntryFor("POST", "/api/v1/ai-connector/admin/actions/all"), null, "excluded from the write catalog");
});

test("bad body is refused before anything is written", async () => {
  const fake = fakeDb();
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: "yes" });
  assert.equal(response.status, 400);
  assert.equal(fake.switchStatements.length, 0);
});

test("single switch: same audit row shape, and no row when it is already in place", async () => {
  const fake = fakeDb();
  await post(appAs(ADMIN, fake), "/admin/actions", { key: moduleSwitchKey(WRITE_MODULES[0]), enabled: true });
  await post(appAs(ADMIN, fake), "/admin/actions", { key: moduleSwitchKey(WRITE_MODULES[0]), enabled: true });
  assert.equal(fake.auditRows.length, 1);
  assert.deepEqual({ ...fake.auditRows[0], note: fake.auditRows[0].note ?? null }, {
    entity: "ai_action_switch",
    entityId: moduleSwitchKey(WRITE_MODULES[0]),
    action: "switch_on",
    actorUserId: ADMIN.id,
    actorName: ADMIN.name,
    via: "portal",
    before: { enabled: false },
    after: { enabled: true },
    note: null,
  });
});

test("nothing else changes: daily limits stay 30 and 10", () => {
  assert.deepEqual(WRITE_LIMITS, { normal: 30, high: 10 });
});
