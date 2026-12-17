import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { PgDialect } from "drizzle-orm/pg-core";
import { loadAppRoutes } from "./support/load-app.mjs";
import { HIGH_SWITCH, moduleSwitchKey, WRITE_MODULES, writableEntryFor } from "../src/services/mcp/write-catalog.ts";
import { MAIN_SWITCH, SEED_SWITCHES_SQL, SET_SWITCHES_SQL, SWITCH_KEYS, WRITE_LIMITS } from "../src/services/mcp/write-actions.ts";

// Synthetic users only; the database is an in-memory stand-in that answers the switch statement the way Postgres does
// (the statement itself was also run against a throwaway Postgres: audit failure, 409 gate and the missing-row race).
const ADMIN = { id: 7, name: "ZZTEST Admin", perms: ["users", "it"] };
const STAFF = { id: 8, name: "ZZTEST Staff", perms: ["it"] };
const HUB = "http://localhost";
const SAME_ORIGIN = { "Sec-Fetch-Site": "same-origin", Origin: HUB };
const dialect = new PgDialect();
// Through the app loader: the route files import "./x" the way wrangler resolves it.
await loadAppRoutes();
const { default: dashboard } = await import("../src/routes/mcp/admin-dashboard.ts");
const { auditRequests } = await import("../src/services/audit/index.ts");

const sorted = (keys) => [...keys].sort();

function fakeDb({ on = [], failAudit = false } = {}) {
  const settings = new Map(on.map((key) => [key, 1]));
  const switchStatements = [];
  const auditRows = [];
  const result = (rows) => Object.assign([...rows], { count: rows.length });
  const unsafe = async (text, params) => {
    if (text.includes(SEED_SWITCHES_SQL.slice(0, 40))) {
      for (const key of JSON.parse(params[0])) if (!settings.has(key)) settings.set(key, 0);
      return result([]);
    }
    if (text.includes("INSERT INTO audit_log")) {
      switchStatements.push({ text, params });
      const [keysJson, target, expectedJson, hasExpected, , , , action, actorKind, actorUserId, actorName, , , via, , note, ip] = params;
      const diff = sorted(JSON.parse(keysJson).filter((key) => (settings.get(key) ?? 0) !== target));
      const expected = sorted(JSON.parse(expectedJson));
      const ok = !hasExpected || JSON.stringify(diff) === JSON.stringify(expected);
      const row = { ok, would_change: JSON.stringify(diff), changed: "[]" };
      if (!ok || !diff.length) return result([row]);
      // One statement: an audit insert that fails takes the switch change down with it.
      if (failAudit) throw new Error('audit_log insert failed');
      for (const key of diff) {
        auditRows.push({ entity: "ai_action_switch", entityId: key, action, actorKind, actorUserId, actorName, via, before: { enabled: (settings.get(key) ?? 0) === 1 }, after: { enabled: target === 1 }, note, ip });
      }
      row.changed = JSON.stringify(diff.map((key) => ({ key, before: settings.get(key) ?? 0 })));
      for (const key of diff) settings.set(key, target);
      return result([row]);
    }
    if (text.startsWith("SELECT key, enabled FROM mcp_settings")) return result([...settings].map(([key, enabled]) => ({ key, enabled })));
    throw new Error(`unexpected statement: ${text.slice(0, 60)}`);
  };
  // The catch-all request audit: any row here would be a second, generic row.
  const execute = async (query) => {
    const { sql, params } = dialect.sqlToQuery(query);
    assert.match(sql, /^INSERT INTO audit_log/);
    auditRows.push({ entity: params[0], entityId: params[1] });
  };
  return { db: { $client: { unsafe }, execute }, settings, switchStatements, auditRows };
}

function appAs(user, fake, { viaMcp = false, aiApproved = false } = {}) {
  const app = new Hono();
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

const post = (app, path, body, headers = SAME_ORIGIN) =>
  app.request(`${HUB}/api/v1/ai-connector${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

const onKeys = (fake) => sorted([...fake.settings].filter(([, enabled]) => enabled === 1).map(([key]) => key));
const offKeysOf = (on) => SWITCH_KEYS.filter((key) => !on.includes(key));

test("turn all on: main, every module and high-risk in ONE statement with its audit rows", async () => {
  const on = [moduleSwitchKey("tickets")];
  const fake = fakeDb({ on });
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true, expected: offKeysOf(on) });
  assert.equal(response.status, 200);
  const reply = await response.json();
  assert.equal(fake.switchStatements.length, 1, "switches and audit rows go in one statement");
  assert.deepEqual(onKeys(fake), sorted(SWITCH_KEYS));
  assert.equal(reply.actions.enabled, true);
  assert.ok(reply.actions.list.every((x) => x.enabled));
  assert.deepEqual(sorted(reply.changed), sorted(offKeysOf(on)));
  assert.deepEqual(sorted(fake.auditRows.map((row) => row.entityId)), sorted(offKeysOf(on)), "the switch already on writes no row, and no catch-all row");
  for (const row of fake.auditRows) {
    assert.deepEqual(
      { ...row, entityId: undefined },
      { entity: "ai_action_switch", entityId: undefined, action: "switch_on", actorKind: "staff", actorUserId: ADMIN.id, actorName: ADMIN.name, via: "portal", before: { enabled: false }, after: { enabled: true }, note: "Turn all on", ip: null },
    );
  }
});

test("idempotent: all already on (or all already off) writes nothing and no audit rows", async () => {
  const allOn = fakeDb({ on: [...SWITCH_KEYS] });
  const onReply = await (await post(appAs(ADMIN, allOn), "/admin/actions/all", { enabled: true, expected: [] })).json();
  assert.deepEqual(onReply.changed, []);
  assert.equal(allOn.auditRows.length, 0);
  const allOff = fakeDb();
  const offReply = await (await post(appAs(ADMIN, allOff), "/admin/actions/all", { enabled: false, expected: [] })).json();
  assert.deepEqual(offReply.changed, []);
  assert.equal(allOff.auditRows.length, 0);
});

test("turn all off: every switch off, high-risk included; rows say before on, after off", async () => {
  const on = [MAIN_SWITCH, HIGH_SWITCH, moduleSwitchKey("billing")];
  const fake = fakeDb({ on });
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: false, expected: on });
  assert.equal(response.status, 200);
  assert.deepEqual(onKeys(fake), []);
  assert.deepEqual(sorted(fake.auditRows.map((row) => row.entityId)), sorted(on));
  assert.ok(fake.auditRows.every((row) => row.action === "switch_off" && row.before.enabled === true && row.after.enabled === false && row.note === "Turn all off"));
});

test("atomic: when the audit insert fails, no switch changes (both routes)", async () => {
  const on = [moduleSwitchKey("tickets")];
  const fake = fakeDb({ on, failAudit: true });
  assert.equal((await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true, expected: offKeysOf(on) })).status, 500);
  assert.equal((await post(appAs(ADMIN, fake), "/admin/actions", { key: MAIN_SWITCH, enabled: true })).status, 500);
  assert.deepEqual(onKeys(fake), on);
  assert.equal(fake.auditRows.length, 0);
});

test("atomic: switches and audit rows are one SQL statement; missing rows are seeded off first so they can be locked", () => {
  assert.equal(SET_SWITCHES_SQL.trim().split(";").filter(Boolean).length, 1);
  assert.match(SET_SWITCHES_SQL, /FOR UPDATE/);
  assert.match(SET_SWITCHES_SQL, /INSERT INTO mcp_settings[\s\S]+INSERT INTO audit_log/);
  assert.match(SET_SWITCHES_SQL, /WHERE \(SELECT ok FROM gate\)/);
  assert.match(SEED_SWITCHES_SQL, /^INSERT INTO mcp_settings \(key, enabled\) SELECT [^;]+, 0 ON CONFLICT \(key\) DO NOTHING$/);
});

test("stale dialog: 409 and nothing written when the switches to change differ from the ones shown", async () => {
  const fake = fakeDb({ on: [MAIN_SWITCH] });
  const response = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true, expected: SWITCH_KEYS });
  assert.equal(response.status, 409);
  const reply = await response.json();
  assert.equal(reply.code, "switches_changed");
  assert.deepEqual(sorted(reply.wouldChange), sorted(offKeysOf([MAIN_SWITCH])));
  assert.deepEqual(onKeys(fake), [MAIN_SWITCH]);
  assert.equal(fake.auditRows.length, 0);
  const missing = await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true });
  assert.equal(missing.status, 400, "expected is required");
});

test("permission: only whoever may change one switch (Manage users) may turn all on; others change nothing", async () => {
  const fake = fakeDb();
  assert.equal((await post(appAs(STAFF, fake), "/admin/actions", { key: MAIN_SWITCH, enabled: true })).status, 403);
  assert.equal((await post(appAs(STAFF, fake), "/admin/actions/all", { enabled: true, expected: SWITCH_KEYS })).status, 403);
  assert.equal(fake.switchStatements.length, 0);
  assert.deepEqual(fake.auditRows.map((row) => row.entity), ["request", "request"], "only the two refusals are recorded");
});

test("connector tokens can never turn switches on, even for an admin", async () => {
  for (const [options, headers] of [
    [{ viaMcp: true }, SAME_ORIGIN],
    [{ aiApproved: true }, SAME_ORIGIN],
    [{}, { ...SAME_ORIGIN, Authorization: "Bearer hbmcp_ZZTEST" }],
  ]) {
    const fake = fakeDb();
    assert.equal((await post(appAs(ADMIN, fake, options), "/admin/actions/all", { enabled: true, expected: SWITCH_KEYS }, headers)).status, 403);
    assert.equal((await post(appAs(ADMIN, fake, options), "/admin/actions", { key: MAIN_SWITCH, enabled: true }, headers)).status, 403);
    assert.equal(fake.switchStatements.length, 0);
  }
  assert.equal(writableEntryFor("POST", "/api/v1/ai-connector/admin/actions/all"), null, "excluded from the write catalog");
});

test("origin: admin writes only from the hub's own pages", async () => {
  for (const headers of [{}, { "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Origin: "https://evil.example" }, { "Sec-Fetch-Site": "cross-site", Origin: HUB }]) {
    const fake = fakeDb();
    assert.equal((await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true, expected: SWITCH_KEYS }, headers)).status, 403, JSON.stringify(headers));
    assert.equal((await post(appAs(ADMIN, fake), "/admin/actions", { key: MAIN_SWITCH, enabled: true }, headers)).status, 403);
    assert.equal((await post(appAs(ADMIN, fake), "/admin/access", { userId: 1 }, headers)).status, 403);
    assert.equal(fake.switchStatements.length, 0);
  }
  for (const headers of [{ "Sec-Fetch-Site": "same-origin" }, { Origin: HUB }]) {
    assert.equal((await post(appAs(ADMIN, fakeDb()), "/admin/actions/all", { enabled: true, expected: SWITCH_KEYS }, headers)).status, 200, JSON.stringify(headers));
  }
});

test("bad body is refused before anything is written", async () => {
  const fake = fakeDb();
  assert.equal((await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: "yes", expected: [] })).status, 400);
  assert.equal((await post(appAs(ADMIN, fake), "/admin/actions/all", { enabled: true, expected: [1] })).status, 400);
  assert.equal(fake.switchStatements.length, 0);
});

test("single switch: same audit row in the same statement, and no row when it is already in place", async () => {
  const fake = fakeDb();
  const key = moduleSwitchKey(WRITE_MODULES[0]);
  await post(appAs(ADMIN, fake), "/admin/actions", { key, enabled: true });
  await post(appAs(ADMIN, fake), "/admin/actions", { key, enabled: true });
  assert.equal(fake.auditRows.length, 1);
  assert.deepEqual(fake.auditRows[0], { entity: "ai_action_switch", entityId: key, action: "switch_on", actorKind: "staff", actorUserId: ADMIN.id, actorName: ADMIN.name, via: "portal", before: { enabled: false }, after: { enabled: true }, note: null, ip: null });
});

test("nothing else changes: daily limits stay 30 and 10", () => {
  assert.deepEqual(WRITE_LIMITS, { normal: 30, high: 10 });
});
