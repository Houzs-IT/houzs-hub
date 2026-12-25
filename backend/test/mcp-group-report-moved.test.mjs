// The HR system moved from api.hris to api.hrms. The real group report routes, against a real Postgres (embedded-postgres):
// a sign-in made at the old address is never sent to the new one, and the page and the report ask for a reconnect.
import "./support/load-app.mjs";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { sign } from "hono/jwt";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { GROUP_SYSTEMS, movedRefusal, OFF_NOTE, systemByKey } from "../src/services/mcp/group-report.ts";
import { seal } from "../src/services/mcp/group-crypto.ts";
import { MCP_INNER_HEADER, mcpInnerSecret } from "../src/services/mcp/inner.ts";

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

  // HR is left out of the report for now; these keep the connection code working for the day it is let in.
  before(async () => {
    systemByKey("hris").isOff = false;
    const { default: groupReport } = await import("../src/routes/mcp/group-report.ts");
    databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-group-report-"));
    // Below the ports Linux hands out for outgoing calls, or another test's connection could be sitting on it.
    const port = 20_000 + Math.floor(Math.random() * 12_000);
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
    // Stands in for the other systems: writes down who was asked, signs people in, and answers company_report.
    globalThis.fetch = async (url, init) => {
      asked.push(String(url));
      const { origin, pathname } = new URL(url);
      if (pathname.startsWith("/.well-known/oauth-protected-resource")) return Response.json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
      if (pathname.startsWith("/.well-known/")) return Response.json({ authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register` });
      if (pathname === "/register") return Response.json({ client_id: "zztest-new-client" });
      if (pathname === "/token") return Response.json({ access_token: "zztest-new-access", refresh_token: "zztest-new-refresh", expires_in: 3600 });
      const { id } = JSON.parse(init.body);
      return Response.json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "{}" }] } });
    };
  });

  after(async () => {
    systemByKey("hris").isOff = true;
    globalThis.fetch = realFetch;
    await sql?.end();
    await database?.stop();
    if (databaseDir) fs.rmSync(databaseDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    asked = [];
    await sql`DELETE FROM group_report_connections`;
  });

  async function connect(system, mcpUrl, { expired = false } = {}) {
    await sql`INSERT INTO group_report_connections (system, user_id, mcp_url, client_id, token_endpoint, access_enc, access_expires_at, refresh_enc)
      VALUES (${system}, ${userId}, ${mcpUrl}, 'zztest-client', ${`${new URL(mcpUrl).origin}/token`}, ${await seal(REPORT_KEY, "zztest-access", `${system}:access`)}, ${new Date(Date.now() + (expired ? -1 : 1) * 3_600_000).toISOString()}, ${await seal(REPORT_KEY, "zztest-refresh", `${system}:refresh`)})`;
  }

  async function send(route, body) {
    const init = body ? { method: "POST", headers: { cookie, "content-type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify(body) } : { headers: { cookie } };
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

  test("an expired old sign-in is not renewed at the old address either", async () => {
    await connect("hris", OLD_HR, { expired: true });
    await send("/build", { month: "2026-11" });
    assert.deepEqual(asked, []);
    await sql`DELETE FROM group_report_connections`;
    await connect("hris", NEW_HR, { expired: true });
    await send("/build", { month: "2026-11" });
    assert.deepEqual([...new Set(asked)], [`${new URL(NEW_HR).origin}/token`, NEW_HR], "a new one is renewed and used at the new address");
  });

  test("Reconnect signs in at the new address and replaces the old sign-in", async () => {
    await connect("hris", OLD_HR);
    const { url } = await send("/connect/hris", {});
    assert.equal(new URL(url).origin, new URL(NEW_HR).origin);
    const state = new URL(url).searchParams.get("state");
    const reply = await app.request(`/report/callback?state=${state}&code=zztest-code`, { headers: { cookie } }, env);
    assert.equal(reply.headers.get("location"), "/group-report?connected=hris");
    assert.ok(asked.every((address) => address.startsWith(new URL(NEW_HR).origin)), asked.join(", "));
    const [saved] = await sql`SELECT mcp_url, token_endpoint, last_error FROM group_report_connections WHERE system = 'hris'`;
    assert.deepEqual({ ...saved }, { mcp_url: NEW_HR, token_endpoint: `${new URL(NEW_HR).origin}/token`, last_error: null });
    const [connected] = await sql`SELECT actor_user_id FROM audit_log WHERE entity_id = '/api/v1/group-report/connect/hris' AND action = 'connected'`;
    assert.ok(connected?.actor_user_id, "who connected it is in the history");
    asked = [];
    await send("/build", { month: "2026-11" });
    assert.deepEqual([...new Set(asked)], [NEW_HR]);
  });

  test("the monthly report leaves the old sign-in alone too", async () => {
    await connect("hris", OLD_HR);
    await connect("hookka", HOOKKA);
    // The 1st, 10:00 in Malaysia.
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T02:00:00Z") });
    try {
      const reply = await app.request("/report/tick", { method: "POST", headers: { [MCP_INNER_HEADER]: mcpInnerSecret() } }, env, { waitUntil: () => {}, passThroughOnException: () => {} });
      assert.equal(reply.status, 200, await reply.clone().text());
      assert.equal((await reply.json()).emailed, 0, "no email from a test");
    } finally {
      mock.timers.reset();
    }
    assert.deepEqual([...new Set(asked)], [HOOKKA]);
  });

  describe("while HR is left out", () => {
    before(() => { systemByKey("hris").isOff = true; });
    after(() => { systemByKey("hris").isOff = false; });

    test("the page shows HR as not connected, with no error and no way to connect", async () => {
      await connect("hris", OLD_HR);
      const hr = (await send("")).systems.find((system) => system.key === "hris");
      assert.deepEqual([hr.connected, hr.lastError, hr.offNote], [false, null, OFF_NOTE]);
      const reply = await app.request("/report/connect/hris", { method: "POST", headers: { cookie, "content-type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: "{}" }, env);
      assert.equal(reply.status, 409);
      assert.deepEqual(asked, []);
    });

    test("a built report and the monthly one leave HR out: no error, no zero, one plain line", async () => {
      const saved = [];
      env.FILES.put = async (_key, html) => { saved.push(html); };
      await connect("hris", NEW_HR);
      await connect("hookka", HOOKKA);
      const built = await send("/build", { month: "2026-11" });
      assert.deepEqual(built.systems.map((system) => system.key), ["hookka", "houzs", "conts"]);
      mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-01T02:00:00Z") });
      try {
        const reply = await app.request("/report/tick", { method: "POST", headers: { [MCP_INNER_HEADER]: mcpInnerSecret() } }, env, { waitUntil: () => {}, passThroughOnException: () => {} });
        assert.equal((await reply.json()).ok, true);
      } finally {
        mock.timers.reset();
      }
      assert.ok(asked.length && asked.every((address) => address.startsWith(new URL(HOOKKA).origin)), "HR was not asked");
      assert.equal(saved.length, 2);
      for (const html of saved) {
        assert.match(html, /Not connected, so not in this report: HRIS\./);
        assert.doesNotMatch(html, /People \(HRIS|HRIS did not answer|HRIS is not connected/);
      }
    });
  });

  test("another path at the same address is still the same system", () => {
    assert.equal(movedRefusal(systemByKey("hris"), NEW_HR.replace("/mcp", "/")), null);
  });
});
