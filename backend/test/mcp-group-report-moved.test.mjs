// The HR system moved from api.hris to api.hrms. The real group report routes, against a real Postgres (embedded-postgres):
// a sign-in made at the old address is never sent to the new one, and the page and the report ask for a reconnect.
import "./support/load-app.mjs";
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { sign } from "hono/jwt";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { GROUP_SYSTEMS, movedRefusal, systemByKey } from "../src/services/mcp/group-report.ts";
import { seal } from "../src/services/mcp/group-crypto.ts";

const MIGRATIONS = new URL("../src/db/migrations/", import.meta.url);
const OLD_HR = "https://api.hris.houzscentury.com/mcp";
const NEW_HR = "https://api.hrms.houzscentury.com/mcp";
const HOOKKA = "https://erp.hookka.com/api/mcp";
const REPORT_KEY = "zztest-group-report-key-0123456789abcdef";
const SESSION_SECRET = "zztest-session-secret";
const MOVED = "HRIS has moved to a new address. Click Reconnect and sign in there once.";

test("the hub names the current HR address everywhere, and the old one nowhere", () => {
  assert.equal(systemByKey("hris").mcpUrl, NEW_HR);
  for (const file of ["../wrangler.toml", "../src/services/mcp/group-report.ts", "../../docs/ai-connector.md"]) {
    assert.doesNotMatch(fs.readFileSync(new URL(file, import.meta.url), "utf8"), /hris\.houzscentury\.com/, file);
  }
  const meetingUrls = JSON.parse(/^MEETING_ERP_URLS = '(.+)'$/m.exec(fs.readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8"))[1]);
  assert.equal(meetingUrls.HR, "https://hrms.houzscentury.com");
});

test("only a sign-in made at another address is refused", () => {
  for (const system of GROUP_SYSTEMS) assert.equal(movedRefusal(system, system.mcpUrl), null, system.key);
  assert.equal(movedRefusal(systemByKey("hris"), OLD_HR), MOVED);
  assert.equal(movedRefusal(systemByKey("hris"), ""), MOVED);
});

describe("group report after the HR system moved", () => {
  let database;
  let databaseDir;
  let sql;
  let app;
  let env;
  let cookie;
  let userId;
  let asked;
  const realFetch = globalThis.fetch;

  before(async () => {
    const { default: groupReport } = await import("../src/routes/mcp/group-report.ts");
    databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-group-report-"));
    const port = 55000 + Math.floor(Math.random() * 4000);
    database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
    await database.initialise();
    await database.start();
    const connectionString = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
    sql = postgres(connectionString, { max: 1 });
    for (const name of fs.readdirSync(MIGRATIONS).filter((fileName) => fileName.endsWith(".sql")).sort()) {
      await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));
    }
    [{ id: userId }] = await sql`INSERT INTO users (email, name, password_hash, active, perm_allow, must_change_password, created_at)
      VALUES ('zztest@example.test', 'ZZTEST Admin', 'x', 1, 'roles', 0, ${new Date().toISOString()}) RETURNING id`;
    cookie = `hub_session=${await sign({ sub: userId, exp: Math.floor(Date.now() / 1000) + 600 }, SESSION_SECRET, "HS256")}`;
    app = new Hono();
    app.route("/report", groupReport);
    env = { HYPERDRIVE: { connectionString }, SESSION_SECRET, GROUP_REPORT_KEY: REPORT_KEY, FILES: { put: async () => {} } };
    // Stands in for the other systems: writes down who was asked, and answers company_report.
    globalThis.fetch = async (url, init) => {
      asked.push(String(url));
      const { id } = JSON.parse(init.body);
      return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "{}" }] } });
    };
  });

  after(async () => {
    globalThis.fetch = realFetch;
    await sql?.end();
    await database?.stop();
    if (databaseDir) fs.rmSync(databaseDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    asked = [];
    await sql`DELETE FROM group_report_connections`;
  });

  async function connect(system, mcpUrl) {
    await sql`INSERT INTO group_report_connections (system, user_id, mcp_url, client_id, token_endpoint, access_enc, access_expires_at)
      VALUES (${system}, ${userId}, ${mcpUrl}, 'zztest-client', ${`${new URL(mcpUrl).origin}/token`}, ${await seal(REPORT_KEY, "zztest-access", `${system}:access`)}, ${new Date(Date.now() + 3_600_000).toISOString()})`;
  }

  async function send(route, body) {
    const init = body ? { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) } : { headers: { cookie } };
    const reply = await app.request(`/report${route}`, init, env, { waitUntil: () => {}, passThroughOnException: () => {} });
    assert.equal(reply.status, 200, await reply.clone().text());
    return reply.json();
  }

  test("an old sign-in is sent nowhere, and the page asks for a reconnect; other systems still report", async () => {
    await connect("hris", OLD_HR);
    await connect("hookka", HOOKKA);
    const before = (await send("")).systems;
    assert.equal(before.find((system) => system.key === "hris").lastError, MOVED);
    assert.equal(before.find((system) => system.key === "hookka").lastError, null);
    const built = await send("/build", { month: "2026-11" });
    assert.deepEqual([...new Set(asked)], [HOOKKA], "neither HR address was called");
    assert.equal(built.systems.find((system) => system.key === "hris").status, "error");
  });

  test("after a reconnect at the new address, HR is asked there and the notice is gone", async () => {
    await connect("hris", NEW_HR);
    await send("/build", { month: "2026-11" });
    assert.deepEqual([...new Set(asked)], [NEW_HR]);
    assert.equal((await send("")).systems.find((system) => system.key === "hris").lastError, null);
  });
});
