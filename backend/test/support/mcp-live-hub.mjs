// The whole app on a throwaway Postgres, reached through the connector's own /api/mcp endpoint. Test records only (ZZTEST),
// and every call out of the hub is answered here, so nothing leaves this machine.
import { loadAppRoutes } from "./load-app.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findFreePort } from "./free-port.mjs";
import EmbeddedPostgres from "embedded-postgres";
import { sign } from "hono/jwt";
import postgres from "postgres";
import { HIGH_SWITCH, moduleSwitchKey, WRITE_MODULES } from "../../src/services/mcp/write-catalog.ts";
import { PERMISSIONS } from "../../src/services/perms.ts";

const MIGRATIONS = new URL("../../src/db/migrations/", import.meta.url);
const SESSION_SECRET = "zztest-session-secret";
const SYSTEM_KEY = "zztest-system-key";
const ORIGIN = "https://support.example";
const HOUR_FROM_NOW = new Date(Date.now() + 3_600_000).toISOString();
const ALL_PERMS = PERMISSIONS.map((permission) => permission.key).join(",");

// id: [name, permissions]
export const PEOPLE = {
  admin: [901, "ZZTEST Alice", ALL_PERMS],
  other: [902, "ZZTEST Dan", ALL_PERMS],
  it: [903, "ZZTEST Bob", "it,notifications"],
  none: [904, "ZZTEST Cara", ""],
  benLim: [905, "ZZTEST Ben Lim", "it"],
  benOng: [906, "ZZTEST Ben Ong", "it"],
};

// What a refused action must leave exactly as it was.
const BUSINESS_TABLES = [
  "tickets", "ticket_events", "accounts", "cards", "charges", "charge_splits", "statement_lines", "invoices", "invoice_lines", "project_refs",
  "vendor_workspaces", "health_targets", "health_checks", "meetings", "meeting_attendees", "meeting_mail", "meeting_rooms", "meeting_room_closures", "meeting_links", "notification_reads",
];

export async function startLiveHub() {
  const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-live-hub-"));
  const port = await findFreePort();
  const database = new EmbeddedPostgres({
    databaseDir, port, user: "postgres", password: "postgres", persistent: false, onLog: () => {},
    initdbFlags: ["--encoding=UTF8", "--locale=C"], postgresFlags: ["-c", "fsync=off", "-c", "max_connections=300"],
  });
  await database.initialise();
  await database.start();
  const url = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
  const sql = postgres(url, { max: 2, onnotice: () => {} });
  for (const name of fs.readdirSync(MIGRATIONS).filter((fileName) => fileName.endsWith(".sql")).sort()) {
    await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));
  }
  await loadAppRoutes();
  const { default: worker } = await import("../../src/index.ts");

  const outsideCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (target) => {
    outsideCalls.push(String(target?.url ?? target));
    return Response.json({ ok: true });
  };

  const storedFiles = [];
  const liveRoom = { idFromName: () => "zztest", get: () => ({ fetch: async () => new Response("ok"), broadcast: async () => {} }) };
  const env = { HYPERDRIVE: { connectionString: `${url}?idle_timeout=1` }, SESSION_SECRET, LIVE: liveRoom, FILES: { put: async (key) => void storedFiles.push(key), get: async () => null, delete: async () => null } };
  const cookies = {};
  const tokens = {};
  for (const [key, [id, name, perms]] of Object.entries(PEOPLE)) {
    await sql`INSERT INTO users (id, name, username, password_hash, active, created_at, perm_allow) VALUES (${id}, ${name}, ${`zztest-${key}`}, 'x', 1, ${new Date().toISOString()}, ${perms})`;
    await sql`INSERT INTO mcp_access (user_id) VALUES (${id})`;
    tokens[key] = `hbmcp_zztest${key}`;
    const accessHash = createHash("sha256").update(tokens[key]).digest("hex");
    await sql`INSERT INTO mcp_tokens (id, user_id, client_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at) VALUES (${`tok-${key}`}, ${id}, 'zztest', ${accessHash}, ${HOUR_FROM_NOW}, ${`r-${key}`}, ${HOUR_FROM_NOW})`;
    cookies[key] = `hub_session=${await sign({ sub: id, exp: Math.floor(Date.now() / 1000) + 3600 }, SESSION_SECRET, "HS256")}`;
  }
  await sql`INSERT INTO systems (code, name, api_key_hash) VALUES ('ZZ', 'ZZTEST System', ${createHash("sha256").update(SYSTEM_KEY).digest("hex")})`;
  await sql`INSERT INTO ticket_sequences (system_code, next_n) VALUES ('ZZ', 5000)`;

  const request = async (target, init) => {
    const pendingWork = [];
    const context = { waitUntil: (work) => pendingWork.push(work), passThroughOnException: () => {} };
    const response = await worker.fetch(new Request(ORIGIN + target, init), env, context);
    const text = await response.text();
    await Promise.allSettled(pendingWork);
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: response.status, body, cookie: /hub_session=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0] ?? null };
  };

  const hub = {
    sql,
    url,
    env,
    request,
    tokens,
    cookies,
    outsideCalls,
    storedFiles,
    async setSwitch(key, isOn) {
      await sql`INSERT INTO mcp_settings (key, enabled) VALUES (${key}, ${isOn ? 1 : 0}) ON CONFLICT (key) DO UPDATE SET enabled = EXCLUDED.enabled`;
    },
    // One tool call through the connector. The per-minute counter is cleared first: these are drills, not one person's day.
    async callTool(person, name, args) {
      await sql`DELETE FROM mcp_counters`;
      const { body } = await request("/api/mcp", {
        method: "POST",
        headers: { authorization: `Bearer ${tokens[person]}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const text = body?.result?.content?.[0]?.text ?? JSON.stringify(body);
      let value = null;
      try {
        value = JSON.parse(text);
      } catch {
        value = null;
      }
      return { ok: Boolean(body?.result) && !body.result.isError, text, value, parts: body?.result?.content ?? [] };
    },
    propose: (person, actionId, target, changes) => hub.callTool(person, "propose_change", { action_id: actionId, ...(target === undefined ? {} : { target }), changes: changes ?? {} }),
    confirm: (person, id) => hub.callTool(person, "confirm_action", { confirmationId: id }),
    cancel: (person, id) => hub.callTool(person, "cancel_action", { confirmationId: id }),
    // The person's own click or form in the hub's screens.
    byHand: (person, method, target, body) =>
      request(target, { method, headers: { cookie: cookies[person], origin: ORIGIN, "sec-fetch-site": "same-origin", ...(body === undefined || body instanceof FormData ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }) }),
    // The reporter's own app, which calls with its system's key. makeTicket's tickets belong to the reporter "zztest".
    asReporter: (method, target, body) =>
      request(target, { method, headers: { authorization: `Bearer ${SYSTEM_KEY}`, "x-reporter-id": "zztest", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    approve: (person, id) => hub.byHand(person, "POST", `/api/v1/ai-connector/approvals/${id}/approve`, {}),
    async fingerprint() {
      const parts = BUSINESS_TABLES.map((table) => `SELECT '${table}' AS name, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS sum FROM ${table} t`);
      const sums = await sql.unsafe(parts.join(" UNION ALL "));
      return JSON.stringify(sums.map((row) => [row.name, row.sum]).sort());
    },
    async stop() {
      globalThis.fetch = realFetch;
      await sql.end();
      await database.stop();
      fs.rmSync(databaseDir, { recursive: true, force: true });
    },
  };
  await hub.setSwitch("actions_enabled", true);
  await hub.setSwitch(HIGH_SWITCH, true);
  for (const module of WRITE_MODULES) await hub.setSwitch(moduleSwitchKey(module), true);
  return hub;
}
