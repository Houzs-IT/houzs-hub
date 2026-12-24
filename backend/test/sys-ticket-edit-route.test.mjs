// PATCH /api/v1/sys/tickets/:code through the real sys router, against a real Postgres (embedded-postgres, the same harness
// as meeting-person-per-company.test.mjs). Migrations 001-033 run first, so the ticket_events kind 'edit' is checked by the real constraint.
import "./support/load-app.mjs";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { findFreePort } from "./support/free-port.mjs";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";

const MIGRATIONS = new URL("../src/db/migrations/", import.meta.url);
const SYSTEM_KEY = "zztest-system-key";
const OWNER = "R1";
const OTHER_REPORTER = "R2";
const EDIT = { title: "New title", description: "New details" };

describe("PATCH /api/v1/sys/tickets/:code against a real database", () => {
  let database;
  let databaseDir;
  let sql;
  let app;
  let env;
  let seedTypes;

  before(async () => {
    const { sha256Hex } = await import("../src/services/crypto.ts");
    const { default: sys } = await import("../src/routes/sys/index.ts");
    const { TICKET_PRIORITIES, TICKET_TYPES } = await import("../src/db/schema.ts");

    databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-sys-edit-"));
    const port = await findFreePort();
    database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
    await database.initialise();
    await database.start();
    sql = postgres(`postgres://postgres:postgres@127.0.0.1:${port}/postgres`, { max: 1 });
    for (const name of fs.readdirSync(MIGRATIONS).filter((fileName) => fileName.endsWith(".sql")).sort()) {
      await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }

    const now = new Date().toISOString();
    // Some migrations seed the IT system already; the test gives it a known key.
    await sql`INSERT INTO systems (code, name, api_key_hash, active, created_at) VALUES ('IT', 'IT', ${await sha256Hex(SYSTEM_KEY)}, 1, ${now})
      ON CONFLICT (code) DO UPDATE SET api_key_hash = EXCLUDED.api_key_hash, active = 1`;

    app = new Hono();
    app.route("/api/v1/sys", sys);
    // getDb(env) reads HYPERDRIVE.connectionString; LIVE is the Durable Object the broadcast middleware notifies.
    env = {
      HYPERDRIVE: { connectionString: `postgres://postgres:postgres@127.0.0.1:${port}/postgres` },
      LIVE: { idFromName: () => "hub", get: () => ({ broadcast: async () => {} }) },
    };
    seedTypes = { type: TICKET_TYPES[0], priority: TICKET_PRIORITIES[0] };
  });

  after(async () => {
    await sql?.end();
    await database?.stop();
    if (databaseDir) fs.rmSync(databaseDir, { recursive: true, force: true });
  });

  async function seedTicket(code, status, assigneeId = null) {
    const now = new Date().toISOString();
    await sql`INSERT INTO tickets (code, system_code, type, priority, status, title, description, reporter_external_id, reporter_name, assignee_id, last_public_activity_at, last_public_actor, created_at, updated_at)
      VALUES (${code}, 'IT', ${seedTypes.type}, ${seedTypes.priority}, ${status}, 'Old title', 'Old details', ${OWNER}, 'Reporter One', ${assigneeId}, ${now}, 'reporter', ${now}, ${now})`;
  }

  async function patchAs(code, reporterId, body) {
    const pendingWork = [];
    const response = await app.request(`/api/v1/sys/tickets/${code}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${SYSTEM_KEY}`, "X-Reporter-Id": reporterId, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, env, { waitUntil: (work) => pendingWork.push(work), passThroughOnException() {} });
    await Promise.all(pendingWork);
    return response;
  }

  async function rowOf(code) {
    const [row] = await sql`SELECT title, description FROM tickets WHERE code = ${code}`;
    return row;
  }

  test("the reporter edits their own open request: the row changes and one public edit event is written", async () => {
    await seedTicket("IT-0001", "open");
    const response = await patchAs("IT-0001", OWNER, EDIT);
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).ok, true);
    assert.deepEqual(await rowOf("IT-0001"), { title: "New title", description: "New details" });
    const events = await sql`SELECT e.kind, e.visibility, e.author_kind FROM ticket_events e JOIN tickets t ON t.id = e.ticket_id WHERE t.code = 'IT-0001'`;
    assert.deepEqual(events.map(({ kind, visibility, author_kind: authorKind }) => ({ kind, visibility, authorKind })), [{ kind: "edit", visibility: "public", authorKind: "reporter" }]);
  });

  test("another reporter in the same system is refused as not found, and the row stays as it was", async () => {
    await seedTicket("IT-0002", "open");
    const response = await patchAs("IT-0002", OTHER_REPORTER, EDIT);
    assert.equal(response.status, 404);
    assert.deepEqual(await rowOf("IT-0002"), { title: "Old title", description: "Old details" });
  });

  test("a request IT has moved on from (in progress) is refused with 409, and the row stays as it was", async () => {
    await seedTicket("IT-0003", "in_progress");
    const response = await patchAs("IT-0003", OWNER, EDIT);
    assert.equal(response.status, 409);
    assert.deepEqual(await rowOf("IT-0003"), { title: "Old title", description: "Old details" });
  });

  test("an open request that already has an assignee is refused with 409, and the row stays as it was", async () => {
    await sql`INSERT INTO users (id, name) VALUES (7, 'IT Dev') ON CONFLICT (id) DO NOTHING`;
    await seedTicket("IT-0004", "open", 7);
    const response = await patchAs("IT-0004", OWNER, EDIT);
    assert.equal(response.status, 409);
    assert.deepEqual(await rowOf("IT-0004"), { title: "Old title", description: "Old details" });
  });
});
