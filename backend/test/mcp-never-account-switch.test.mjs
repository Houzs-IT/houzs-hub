import "./support/load-app.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { catalogEntry, checkChanges, WRITE_CATALOG, WRITE_MODULES } from "../src/services/mcp/write-catalog.ts";
import { approveAction, confirmAction, listWriteActions, proposeChange } from "../src/services/mcp/write-actions.ts";

// The owner's rule, his answer on 2026-12-25: 也关掉, switching a hub account on or off as well, because switching an
// account off ends that person's access, which decides whether someone can get in at all. So users_update offers the
// display name alone, and a proposal that was already waiting with active in it is refused at confirm and at approve.
// This is the hub account switch only: every other module's own on / off field is left as it was.
const ALL_ON = { main: true, high: true, modules: Object.fromEntries(WRITE_MODULES.map((module) => [module, true])) };
const ALL_PERMS = ["it", "users", "roles", "billing_edit", "accounts_edit", "health_edit", "delete_tickets"];

test("never account switch: users_update offers the display name alone", () => {
  const entry = catalogEntry("users_update");
  assert.deepEqual(Object.keys(entry.body ?? {}), ["name"], "active is left out");
  // The route refuses a name change unless the person holds users, so the card may not promise it to anyone else.
  assert.deepEqual(entry.needs, [["users"]]);
  const refused = checkChanges(entry, { active: false });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /Not a field of users_update: active/);
  assert.equal(checkChanges(entry, { name: "ZZTEST Bob", active: true }).ok, false, "active alongside a name change is refused");
  assert.deepEqual(checkChanges(entry, { name: "ZZTEST Bob" }), { ok: true, body: { name: "ZZTEST Bob" } });
});

test("never account switch: the summary says the switch is in the hub only", () => {
  const entry = catalogEntry("users_update");
  assert.match(entry.summary, /display name/i);
  assert.match(entry.summary, /in the hub only/i, "the summary says where switching an account on or off is done");
  assert.doesNotMatch(entry.summary, /switch the account on or off \(/i, "the summary may not offer the switch itself");
});

test("never account switch: no action in the users module writes the account's on / off field", () => {
  for (const entry of WRITE_CATALOG.filter((candidate) => candidate.module === "users" && candidate.tier !== "excluded")) {
    assert.equal("active" in (entry.body ?? {}), false, `${entry.id} switches a hub account on or off`);
  }
  const listed = listWriteActions(ALL_PERMS, ALL_ON, undefined, {});
  const users = listed.actions.find((action) => action.action_id === "users_update");
  assert.ok(users, "the display name change stays");
  assert.deepEqual(Object.keys(users.fields), ["name"], "the AI is offered the display name alone");
});

// Other modules keep their own on / off fields: the owner closed the hub account switch and named nothing else.
test("never account switch: another module's own on / off field is untouched", () => {
  const link = catalogEntry("meetings_link_update");
  assert.equal("active" in (link.body ?? {}), true, "a guest booking link still turns on and off through the AI");
});

// The real route against a real Postgres: leaving active and roles out must keep both, for an account that is on and for
// one that is off. A route that wrote every field would switch an account on or off on a mere rename.
test("never account switch: a rename through the real route keeps the account's on / off state and roles", async () => {
  const { default: users } = await import("../src/routes/portal/admin/users.ts");
  const { getDb } = await import("../src/db/client.ts");
  const migrations = new URL("../src/db/migrations/", import.meta.url);
  const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-account-switch-"));
  const port = 55000 + Math.floor(Math.random() * 4000);
  const database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
  let sql;
  try {
    await database.initialise();
    await database.start();
    const connectionString = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
    sql = postgres(connectionString, { max: 1 });
    for (const name of fs.readdirSync(migrations).filter((fileName) => fileName.endsWith(".sql")).sort()) {
      await sql.unsafe(fs.readFileSync(new URL(name, migrations), "utf8"));
    }
    const [{ key: roleKey }] = await sql`SELECT key FROM roles ORDER BY key LIMIT 1`;
    const env = { HYPERDRIVE: { connectionString } };
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("db", getDb(c.env));
      c.set("user", { id: 999999, name: "ZZTEST Admin", perms: ["users"] });
      await next();
    });
    app.route("/", users);

    for (const active of [1, 0]) {
      const [{ id }] = await sql`INSERT INTO users (email, name, password_hash, active, created_at)
        VALUES (${`zztest${active}@example.test`}, 'ZZTEST Old', 'x', ${active}, ${new Date().toISOString()}) RETURNING id`;
      await sql`INSERT INTO user_roles (user_id, role_key) VALUES (${id}, ${roleKey})`;
      const { body } = checkChanges(catalogEntry("users_update"), { name: "ZZTEST New" });
      const pendingWork = [];
      const context = { waitUntil: (work) => pendingWork.push(work), passThroughOnException: () => {} };
      const reply = await app.request(`/users/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, env, context);
      assert.equal(reply.status, 200, await reply.clone().text());
      await Promise.allSettled(pendingWork);
      const [saved] = await sql`SELECT name, active FROM users WHERE id = ${id}`;
      assert.deepEqual({ ...saved }, { name: "ZZTEST New", active }, "only the name moved");
      const roles = await sql`SELECT role_key FROM user_roles WHERE user_id = ${id}`;
      assert.deepEqual(roles.map((role) => role.role_key), [roleKey], "the roles stay");
    }
  } finally {
    await sql?.end();
    await database.stop();
    fs.rmSync(databaseDir, { recursive: true, force: true });
  }
});

function makeStore(row, created) {
  return {
    async switches() {
      return structuredClone(ALL_ON);
    },
    async create(newRow) {
      created.push(newRow);
    },
    async peek() {
      return row;
    },
    async peekAwaiting() {
      return row;
    },
    async finish() {},
    async markAwaiting() {
      return true;
    },
    async claim() {
      return { ok: true, row };
    },
    async countToday() {
      return 0;
    },
  };
}

function makeDeps(store, writes) {
  return {
    store,
    tokenId: "tok1",
    userId: 7,
    userName: "ZZTEST Alice",
    perms: ALL_PERMS,
    origin: "https://support.example",
    read: async () => ({ status: 200, body: { users: [{ id: 9, name: "ZZTEST Bob", email: "bob@example.test", username: "zztestbob", active: 1, roles: ["developer"], permAllow: "", permDeny: "", lockedUntil: null }] } }),
    write: async (id, req) => {
      writes.push(req);
      return { status: 200, body: { user: { id: 9, name: "ZZTEST Bob" } } };
    },
    audit: async () => {},
    now: () => Date.parse("2026-12-25T02:00:00Z"),
  };
}

test("never account switch: propose_change refuses active and stores nothing", async () => {
  for (const changes of [{ active: false }, { active: true }, { name: "ZZTEST Bob", active: false }]) {
    const writes = [];
    const created = [];
    const outcome = await proposeChange(makeDeps(makeStore(null, created), writes), "users_update", "9", changes);
    assert.equal(outcome.ok, false, JSON.stringify(changes));
    assert.equal(outcome.status, 400, JSON.stringify(changes));
    assert.match(outcome.text, /Not a field of users_update: active/, JSON.stringify(changes));
    assert.equal(created.length, 0, "nothing is stored");
    assert.equal(writes.length, 0, "nothing reaches the route");
  }
});

test("never account switch: a proposal already waiting with active in it never switches the account off", async () => {
  const payload = { path: "/api/v1/dev/admin/users/9", params: { id: "9" }, label: "9", body: { name: "ZZTEST Bob", active: false }, seen: { name: "ZZTEST Bob", active: 1 } };
  for (const firstConfirmedAt of [null, "2026-12-25T01:59:00Z"]) {
    const writes = [];
    const row = { kind: "users_update", tier: "high", payload, summary: "x", firstConfirmedAt };
    // users_update is high risk, so a confirm from the chat never carries it out at all: it only parks it for the
    // person's own Approve in the hub. Approve is where a stored body reaches the route, and that is where the
    // re-check of the stored changes against the catalog refuses it.
    const confirmed = await confirmAction(makeDeps(makeStore(row, []), writes), "mcpa_0123456789abcdef01234567");
    assert.equal(confirmed.status, 202, "the chat does not carry it out");
    assert.match(confirmed.text, /never carried out from the chat/);
    assert.equal(writes.length, 0, "confirming it reaches no route");
    const approved = await approveAction(makeDeps(makeStore(row, []), writes), "mcpa_0123456789abcdef01234567");
    assert.equal(approved.ok, false, "approving it does not switch the account off");
    assert.match(approved.text, /blocked by the AI connector's write fence/);
    assert.equal(approved.status, 400);
    assert.equal(writes.length, 0, "nothing reaches the route");
  }
});

test("never account switch: approving a display name change still writes, and sends no active", async () => {
  const writes = [];
  const row = { kind: "users_update", tier: "high", payload: { path: "/api/v1/dev/admin/users/9", params: { id: "9" }, label: "9", body: { name: "ZZTEST Bobby" }, seen: { name: "ZZTEST Bob" } }, summary: "x", firstConfirmedAt: "2026-12-25T01:59:00Z" };
  const approved = await approveAction(makeDeps(makeStore(row, []), writes), "mcpa_0123456789abcdef01234567");
  assert.equal(approved.ok, true, approved.text);
  assert.deepEqual(writes.map((req) => req.body), [{ name: "ZZTEST Bobby" }], "the account's on / off field is not sent at all");
});

// What the hub itself tells people the AI may change: the connector's own instructions, the how-to guides, the AI
// Connector page and its spec. None of them may still offer switching an account on or off as a high-risk action.
const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("never account switch: nothing the hub tells people offers switching an account on or off", () => {
  const texts = {
    "routes/mcp/connector/index.ts": source("routes/mcp/connector/index.ts"),
    "services/mcp/howto/guides-hub.ts": source("services/mcp/howto/guides-hub.ts"),
    "services/mcp/howto/screens.ts": source("services/mcp/howto/screens.ts"),
    "routes/mcp/admin-dashboard.ts": source("routes/mcp/admin-dashboard.ts"),
    "docs/ai-connector-page-spec.md": readFileSync(new URL("../../docs/ai-connector-page-spec.md", import.meta.url), "utf8"),
  };
  for (const [name, text] of Object.entries(texts)) {
    assert.doesNotMatch(text, /high[- ]risk[^".\n]*switching a user account/i, `${name} still offers switching an account on or off as a high-risk action`);
  }
  assert.match(texts["services/mcp/howto/guides-hub.ts"], /switching an account on or off[^".\n]*never go through the AI/i, "the guide's never list names the account switch");
});
