import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { buildAuditRow, maskSecrets, recordAudit, systemActor, CRON_ACTOR } from "../src/services/audit/audit-core.ts";
import { auditTarget, mayReadAudit } from "../src/services/audit/audit-read.ts";
import { auditTrailQuery, AUDIT_TRAIL_TOOL } from "../src/services/mcp/audit-trail.ts";
import { toolAllowed } from "../src/services/mcp/visibility.ts";
import "./support/load-app.mjs";

const { default: auditRoute } = await import("../src/routes/portal/dev/audit.ts");

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const staff = { kind: "staff", userId: 7, name: "Ali", system: null, onBehalfOf: null, via: "portal" };
const noHeaders = () => undefined;

test("an update records the actor and only the changed fields, before and after", () => {
  const row = buildAuditRow(staff, {
    entity: "card",
    entityId: 3,
    action: "update",
    before: { nickname: "Ops", bank: "Maybank", holder: "Lee", updatedAt: "2026-12-01T00:00:00Z" },
    after: { nickname: "Ops Visa", bank: "Maybank", holder: "Lee", updatedAt: "2026-12-13T00:00:00Z" },
  });
  assert.equal(row.actor_user_id, 7);
  assert.equal(row.actor_name, "Ali");
  assert.equal(row.entity_id, "3");
  assert.deepEqual(row.before, { nickname: "Ops" });
  assert.deepEqual(row.after, { nickname: "Ops Visa" });
  assert.equal(buildAuditRow(staff, { entity: "card", entityId: 3, action: "update", before: { nickname: "A" }, after: { nickname: "A" } }), null, "nothing changed, nothing recorded");
});

test("a delete keeps the whole row as before", () => {
  const row = buildAuditRow(staff, { entity: "ticket", entityId: "HC-0042", action: "delete", before: { code: "HC-0042", title: "Printer", status: "open" } });
  assert.deepEqual(row.before, { code: "HC-0042", title: "Printer", status: "open" });
  assert.equal(row.after, null);
});

test("status changes, assignment and the reporter's confirm are recorded", () => {
  const status = buildAuditRow(staff, { entity: "ticket", entityId: "HC-0042", action: "status", before: { status: "open" }, after: { status: "in_progress" } });
  assert.deepEqual([status.before, status.after], [{ status: "open" }, { status: "in_progress" }]);
  const portal = source("routes/portal/dev/tickets.ts");
  assert.match(portal, /auditChange\("status", \{ status: ticket\.status \}, \{ status: changes\.status \}\)/);
  assert.match(portal, /auditChange\(\s*"assign"/);
  assert.match(portal, /if \(auditEntries\.length\) await recordChanges\(c, db, ticket\.code, auditEntries\)/);
  assert.match(portal, /async function recordChanges[^}]*await auditMany\(c, auditEntries, db\)/);
  const sys = source("routes/sys/tickets.ts");
  assert.match(sys, /action: "confirm", before: \{ status: "resolved" \}, after: \{ status: "closed" \}/);
  assert.match(source("index.ts"), /auditManyAs\(db, CRON_ACTOR, closedTickets\.map/);
  assert.equal(CRON_ACTOR.via, "cron");
});

test("a ticket from an ERP records the real person behind the API key", () => {
  const headers = { "X-Person-Name": "Siti", "X-Person-Email": "siti@houzs.my", "X-Person-Company": "Houzs Century", "X-Person-Department": "Sales" };
  const actor = systemActor("HC", "1234", (name) => headers[name]);
  assert.equal(actor.kind, "person");
  assert.equal(actor.system, "HC");
  assert.equal(actor.name, "Siti");
  assert.deepEqual(actor.onBehalfOf, { system: "HC", id: "1234", name: "Siti", email: "siti@houzs.my", company: "Houzs Century", department: "Sales" });
  const withoutHeaders = systemActor("CONTS", "lee@conts.my", noHeaders, "Lee from the form");
  assert.equal(withoutHeaders.name, "Lee from the form", "falls back to the reporter name the ERP sent");
  assert.equal(withoutHeaders.onBehalfOf.id, "lee@conts.my");
  assert.equal(systemActor("HC", "guest", noHeaders).kind, "guest");
  assert.equal(systemActor("HC", "system", noHeaders).kind, "system");
});

test("sign-in, failed sign-in and sign-out are recorded", () => {
  const auth = source("routes/portal/auth.ts");
  assert.match(auth, /await signIn\("sign_in"\)/);
  assert.match(auth, /await signIn\("sign_in_failed", note\)/);
  for (const reason of ["Unknown username or email", "Account locked", "Wrong password"]) assert.ok(auth.includes(`"${reason}"`), reason);
  assert.match(auth, /action: "sign_out"/);
});

test("secrets are masked when the row is built, before it is written", () => {
  const row = buildAuditRow(staff, {
    entity: "user",
    entityId: 9,
    action: "password_reset",
    after: { password: "Tr0ub4dor&3", passwordHash: "pbkdf2$abc", apiKeyHash: "f00", unsubToken: "t0k", pin: "1234", note: "card 4111 1111 1111 1111 and key sk-ant-admin01-abcdefghij", last4: "1111", bank: "Maybank" },
  });
  assert.equal(row.after.password, "***");
  assert.equal(row.after.passwordHash, "***");
  assert.equal(row.after.apiKeyHash, "***");
  assert.equal(row.after.unsubToken, "***");
  assert.equal(row.after.pin, "***");
  assert.equal(row.after.note, "card *** and key ***");
  assert.equal(row.after.last4, "1111");
  assert.equal(row.after.bank, "Maybank");
  assert.doesNotMatch(JSON.stringify(row), /Tr0ub4dor|pbkdf2|4111 1111|sk-ant/);
  const changed = buildAuditRow(staff, { entity: "user", entityId: 9, action: "update", before: { passwordHash: "old" }, after: { passwordHash: "new" } });
  assert.deepEqual([changed.before, changed.after], [{ passwordHash: "***" }, { passwordHash: "***" }], "a password change is recorded, never its value");
  assert.deepEqual(maskSecrets({ nested: { secret: "s", ok: 1 } }), { nested: { secret: "***", ok: 1 } });
  assert.deepEqual(maskSecrets({ mustChangePassword: 1 }), { mustChangePassword: 1 }, "a yes/no flag is not a secret");
});

test("a failed audit write never breaks the person's action", async () => {
  const reports = [];
  const written = await recordAudit(async () => { throw new Error("db down"); }, staff, [{ entity: "ticket", entityId: "HC-1", action: "status", before: { status: "open" }, after: { status: "closed" } }], (message) => reports.push(message));
  assert.equal(written, 0);
  assert.match(reports[0], /db down/);
  const inserted = [];
  await recordAudit(async (rows) => { inserted.push(...rows); }, staff, [{ entity: "ticket", entityId: "HC-1", action: "update", before: { a: 1 }, after: { a: 1 } }], () => {});
  assert.equal(inserted.length, 0, "no-op changes are not written");
});

test("the trail is append-only: the table refuses update and delete, and no route writes to it", () => {
  const migration = readFileSync(new URL("../src/db/migrations/027_audit_log.sql", import.meta.url), "utf8");
  assert.match(migration, /BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_refuse_change/);
  assert.match(migration, /BEFORE TRUNCATE ON audit_log/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  const route = source("routes/portal/dev/audit.ts");
  assert.doesNotMatch(route, /auditRoute\.(post|put|patch|delete)\(/);
  assert.equal(AUDIT_TRAIL_TOOL.annotations.readOnlyHint, true);
});

test("audit_trail takes a ticket code or an entity and id", () => {
  assert.deepEqual(auditTarget(undefined, "hc-0042"), { entity: "ticket", id: "HC-0042" });
  assert.deepEqual(auditTarget(undefined, "user 12"), { entity: "user", id: "12" });
  assert.deepEqual(auditTarget("card", "3"), { entity: "card", id: "3" });
  assert.equal(auditTarget("passwords", "1"), null);
  const query = auditTrailQuery({ number: "HC-0042", from: "2026-12-01", to: "2026-12-13" });
  assert.equal(query.ok, true);
  assert.deepEqual(query.query.entity, "ticket");
  assert.equal(query.query.to, "2026-12-13T16:00:00.000Z");
  assert.equal(auditTrailQuery({ number: "nonsense" }).ok, false);
  const noWrites = { toolAction: {}, permission: {}, actions: [] };
  assert.equal(toolAllowed("audit_trail", ["it"], { main: false }, noWrites), true);
  assert.equal(toolAllowed("audit_trail", [], { main: false }, noWrites), false, "no record permission at all: not listed");
  const tools = source("routes/mcp/connector/tools.ts");
  assert.match(tools, /readValue\(c, token, "\/api\/v1\/dev\/audit", trail\.query\)/, "read as the signed-in person");
});

test("each record's history needs that record page's permission", () => {
  assert.equal(mayReadAudit(["it"], "ticket"), true);
  assert.equal(mayReadAudit(["it"], "user"), false);
  assert.equal(mayReadAudit(["it"], "card"), false);
  assert.equal(mayReadAudit(["billing_view"], "card"), true);
  assert.equal(mayReadAudit(["users"], "user"), true);
});

function appFor(perms, auditRows) {
  const calls = [];
  const db = {
    execute: async (query) => {
      calls.push(query);
      return calls.length % 2 === 1 ? auditRows : [{ total: auditRows.length }];
    },
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", { id: 1, name: "Tester", perms });
    c.set("db", db);
    await next();
  });
  app.route("/", auditRoute);
  return { app, calls };
}

const ticketRow = {
  id: "5",
  at: "2026-12-13T02:00:00+00:00",
  action: "assign",
  actor_kind: "staff",
  actor_user_id: 7,
  actor_name: "Ali",
  actor_system: null,
  actor_on_behalf_of: null,
  via: "portal",
  before: JSON.stringify({ assignee: null, assigneeId: null }),
  after: JSON.stringify({ assignee: "Ali", assigneeId: 7 }),
  note: null,
  ip: null,
};

test("the audit endpoint refuses a record the person may not see", async () => {
  const { app, calls } = appFor(["it"], [ticketRow]);
  const refused = await app.request("/audit?entity=user&id=7");
  assert.equal(refused.status, 403);
  assert.equal(calls.length, 0, "refused before any read");
  const bad = await app.request("/audit?entity=passwords&id=1");
  assert.equal(bad.status, 400);
});

test("the audit endpoint returns who, when, the action and before/after for one they can see", async () => {
  const { app } = appFor(["it"], [ticketRow]);
  const response = await app.request("/audit?id=HC-0042");
  assert.equal(response.status, 200);
  const trail = await response.json();
  assert.equal(trail.entity, "ticket");
  assert.equal(trail.id, "HC-0042");
  assert.equal(trail.total, 1);
  const [entry] = trail.entries;
  assert.equal(entry.at, "2026-12-13T02:00:00.000Z");
  assert.equal(entry.action, "assign");
  assert.deepEqual(entry.who, { name: "Ali", kind: "staff", userId: 7, system: null, onBehalfOf: null });
  assert.deepEqual(entry.changes, [
    { field: "assignee", before: null, after: "Ali" },
    { field: "assigneeId", before: null, after: 7 },
  ]);
  const none = appFor(["it"], []);
  assert.equal((await none.app.request("/audit?id=HC-9999")).status, 404);
});
