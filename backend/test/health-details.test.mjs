// The details behind a health report, and "Mark as dealt with": who may press, what may be closed, and how the answer
// comes back. A throwaway Postgres and invented records only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { startLiveHub } from "./support/mcp-live-hub.mjs";

const hub = await startLiveHub();
after(() => hub.stop());
const { readDetails } = await import("../src/services/health/details.ts");

const KEY = "zztest-hc-key";
const READ_AT = "2026-03-01T00:00:00.000Z";
const transfer = (changes = {}) => ({ key: "email_outbox", label: "Emails", status: "warning", note: "", handled_by: "IT", can_close: true, open: 143, waiting: 2, oldest_waiting_min: 4, failed: 3, refused: 0, older: 140, last_good_at: READ_AT, ...changes });
const message = (transfers = [transfer()]) => ({ time: READ_AT, sections: { transfers: { status: "warning", summary: "143 failed", read_at: READ_AT, total: transfers.length, rows: transfers } } });
const post = (path, body, key = KEY) => hub.request(`/api/v1/sys/health/details${path}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
const press = (person, changes = {}) => hub.byHand(person, "POST", "/api/v1/dev/health/details/close-transfer", { system: "HC", transfer: "email_outbox", through: READ_AT, ...changes });
const read = async (person = "admin") => hub.byHand(person, "GET", "/api/v1/dev/health/details?system=HC");

before(async () => {
  await hub.sql`INSERT INTO systems (code, name, api_key_hash) VALUES ('HC', 'ZZTEST Alpha', ${createHash("sha256").update(KEY).digest("hex")}) ON CONFLICT (code) DO UPDATE SET api_key_hash = excluded.api_key_hash, active = 1`;
});

test("unknown sections and fields are dropped, rows are capped and the true total is kept", () => {
  const { sections } = readDetails({ sections: { jobs: { status: "strange", summary: `a\0b${"\u{1F600}".repeat(400)}`, total: 250, rows: [...Array(150).fill({ name: "ZZTEST job", status: "ok", secret: "x" }), null] }, other: { rows: [] }, errors: { total: 1, rows: "none" } } });
  assert.deepEqual(Object.keys(sections), ["jobs", "errors"]);
  assert.deepEqual([sections.jobs.status, sections.jobs.total, sections.jobs.rows.length, Array.from(sections.jobs.summary).length], ["not_measured", 250, 100, 300]);
  assert.deepEqual(sections.jobs.rows[0], { name: "ZZTEST job", status: "ok", note: "", last_at: null, last_good_at: null });
  assert.deepEqual([sections.errors.total, sections.errors.rows], [1, []]);
  assert.equal(readDetails({ rows: [] }), null);
  assert.equal(readDetails(null), null);
});

test("the seven lists of slow calls fit in one section, and the hours of the database memory keep their gaps", () => {
  const call = { view: "Slowest", period: "24 hours", name: "GET /api/orders/:id", count: 40, slow_ms: 3210.4, slow_share: "2.5%", secret: "x" };
  const hour = { from: READ_AT, status: "not_measured", note: "Nothing was recorded" };
  const { sections } = readDetails({ sections: { slow_server: { status: "ok", total: 250, rows: Array(250).fill(call) }, memory_hours: { status: "ok", rows: [hour] } } });
  assert.equal(sections.slow_server.rows.length, 200);
  assert.deepEqual([sections.slow_server.rows[0].slow_ms, sections.slow_server.rows[0].usual_ms, "secret" in sections.slow_server.rows[0]], [3210, null, false]);
  assert.deepEqual(sections.memory_hours.rows[0], { ...hour, free_percent: null, overflow_percent: null, load: "", connections: null });
});

test("a wrong key, a body that is not details and one too large are refused", async () => {
  assert.equal((await post("", message(), "zztest-wrong")).status, 401);
  assert.equal((await post("/results", { results: [] }, "zztest-wrong")).status, 401);
  assert.equal((await post("", "{")).status, 400);
  assert.equal((await post("", { ok: true })).status, 400);
  assert.equal((await post("", JSON.stringify(message()) + " ".repeat(257 * 1024))).status, 413);
});

test("only the newest details are kept, and only people with System health read them", async () => {
  assert.equal((await read()).body.receivedAt, null);
  assert.deepEqual((await post("", message([]))).body, { ok: true, requests: [] });
  assert.equal((await post("", message())).status, 201);
  const [{ count }] = await hub.sql`SELECT count(*)::int AS count FROM health_details`;
  assert.equal(count, 1);
  assert.equal((await read()).body.sections.transfers.rows[0].open, 143);
  assert.equal((await read("none")).status, 403);
  assert.equal((await press("none")).status, 403);
});

test("customer payments and clock records are never closed here, whatever the system says", async () => {
  await post("", message([transfer(), transfer({ key: "connect_payment_pushes" }), transfer({ key: "hris_clock" }), transfer({ key: "scan_jobs", can_close: false }), transfer({ key: "sync_command", open: 0 })]));
  const rows = (await read()).body.sections.transfers.rows;
  assert.deepEqual(rows.filter((row) => row.can_close).map((row) => row.key), ["email_outbox", "sync_command"]);
  for (const name of ["connect_payment_pushes", "hris_clock", "scan_jobs"]) assert.equal((await press("admin", { transfer: name })).status, 403, name);
  assert.equal((await press("admin", { transfer: "sync_command" })).status, 409);
  assert.equal((await press("admin", { transfer: "nothing" })).status, 404);
  assert.equal((await press("admin", { through: "2026-03-01T00:00:01Z" })).status, 400, "never newer than the list that was read");
  assert.equal((await press("admin", { through: "soon" })).status, 400);
  const [{ count }] = await hub.sql`SELECT count(*)::int AS count FROM health_close_requests`;
  assert.equal(count, 0);
});

test("a press is handed out until the system answers, once at a time, with the person's name", async () => {
  const { status, body } = await press("admin");
  assert.equal(status, 201);
  assert.equal((await press("other")).status, 409);
  const asked = { id: body.request.id, transfer: "email_outbox", through: READ_AT, asked_by: "ZZTEST Alice" };
  assert.deepEqual((await post("", message())).body.requests, [asked]);
  assert.deepEqual((await post("", message())).body.requests, [asked], "a lost answer is asked again");
  assert.equal((await post("", message(), "zztest-system-key")).body.requests.length, 0, "another system never hears it");
  await post("/results", { results: [{ id: asked.id, ok: true, closed: 1 }] }, "zztest-system-key");
  assert.equal((await read()).body.requests[0].state, "asked", "another system cannot answer it");
  await post("/results", { results: [{ id: asked.id, ok: true, closed: 143 }, null] });
  await post("/results", { results: [{ id: asked.id, ok: false, error: "late" }] });
  const [request] = (await read()).body.requests;
  assert.deepEqual([request.state, request.closed, request.error], ["done", 143, null]);
  assert.deepEqual((await post("", message())).body.requests, []);
  const [entry] = await hub.sql`SELECT actor_name, entity_id FROM audit_log WHERE entity = 'health_transfer'`;
  assert.deepEqual([entry.actor_name, entry.entity_id], ["ZZTEST Alice", "HC:email_outbox"]);
});

test("a press the system never heard runs out, and can be made again", async () => {
  const { body } = await press("admin");
  await hub.sql`UPDATE health_close_requests SET asked_at = '2026-03-01T00:00:00.000Z' WHERE id = ${body.request.id}`;
  assert.deepEqual((await post("", message())).body.requests, []);
  const again = await press("other");
  assert.equal(again.status, 201);
  await post("/results", { results: [{ id: again.body.request.id, ok: false, closed: null, error: "The database did not answer" }] });
  const [request] = (await read()).body.requests;
  assert.deepEqual([request.state, request.error], ["failed", "The database did not answer"]);
});
