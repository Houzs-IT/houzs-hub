import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./support/load-app.mjs";

const { createTicketOnce, isUniqueViolation, measureJsonbBytes, META_MAX_BYTES, metaRefusal, readMeta, readSince, readTicketExtras, repeatReply } = await import("../src/services/ticket-meta.ts");
const { InputError, readInput } = await import("../src/services/tickets.ts");
const { secondsToNextMinute, SYS_RATE_LIMITS, sysSlots } = await import("../src/services/sys-rate-limit.ts");
const { takeSlots } = await import("../src/services/mcp/store.ts");

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");

test("meta, source_kind and idempotency_key are read and checked", () => {
  const extras = readTicketExtras({
    meta: JSON.stringify({ system: "HR", call_id: "mcpl_abc", mcp_value: 12, staff_value: 14 }),
    source_kind: "mcp_error",
    idempotency_key: "a".repeat(64),
  });
  assert.deepEqual(extras.meta, { system: "HR", call_id: "mcpl_abc", mcp_value: 12, staff_value: 14 });
  assert.equal(extras.sourceKind, "mcp_error");
  assert.equal(extras.idempotencyKey, "a".repeat(64));
  assert.deepEqual(readTicketExtras({ title: "Plain ticket" }), { meta: null, sourceKind: null, idempotencyKey: null }, "old callers send none of them");
  for (const badSourceKind of ["MCP", "mcp-error", "1mcp", "x".repeat(41)]) assert.throws(() => readTicketExtras({ source_kind: badSourceKind }), InputError, badSourceKind);
  for (const badKey of ["short", "has space in it", "k".repeat(129), "semi;colon;key"]) assert.throws(() => readTicketExtras({ idempotency_key: badKey }), InputError, badKey);
});

test("meta must be a JSON object of at most 8 KB", () => {
  assert.equal(readMeta(undefined), null);
  assert.equal(readMeta("  "), null);
  for (const notObject of ["[1,2]", "12", '"text"', "null", "{not json"]) assert.throws(() => readMeta(notObject), /JSON object/, notObject);
  const justFits = { question: "q".repeat(META_MAX_BYTES - 20) };
  assert.ok(JSON.stringify(justFits).length <= META_MAX_BYTES);
  assert.deepEqual(readMeta(JSON.stringify(justFits)), justFits);
  assert.throws(() => readMeta(JSON.stringify({ question: "q".repeat(META_MAX_BYTES) })), /larger than 8192 bytes/);
  assert.throws(() => readMeta(JSON.stringify({ question: "中".repeat(3000) })), /larger than/, "measured in bytes, not characters");
  assert.deepEqual(readMeta(`{\n  "system": "HK"\n}`), { system: "HK" }, "spacing in the raw text does not count");
});

test("a JSON body keeps an object field as JSON text", async () => {
  const jsonBody = { title: "Wrong number", meta: { system: "HC", mcp_value: 3 }, priority: "medium" };
  const fakeContext = { req: { header: (name) => (name === "Content-Type" ? "application/json" : undefined), json: async () => jsonBody } };
  const { fields } = await readInput(fakeContext);
  assert.equal(fields.meta, '{"system":"HC","mcp_value":3}');
  assert.deepEqual(readMeta(fields.meta), { system: "HC", mcp_value: 3 });
  assert.equal(fields.priority, "medium");
});

test("a repeat call with the same idempotency key returns the first ticket and creates nothing", async () => {
  let createdCount = 0;
  const firstTicket = { code: "ZZ-0001" };
  const createdOnce = await createTicketOnce("key-00000001", { findExisting: async () => null, create: async () => (createdCount++, firstTicket) });
  assert.deepEqual(createdOnce, { ticket: firstTicket, isRepeat: false });
  const repeated = await createTicketOnce("key-00000001", { findExisting: async () => firstTicket, create: async () => (createdCount++, { code: "ZZ-0002" }) });
  assert.deepEqual(repeated, { ticket: firstTicket, isRepeat: true });
  assert.equal(createdCount, 1);

  let lookups = 0;
  const noKey = await createTicketOnce(null, { findExisting: async () => (lookups++, firstTicket), create: async () => ({ code: "ZZ-0003" }) });
  assert.deepEqual(noKey, { ticket: { code: "ZZ-0003" }, isRepeat: false });
  assert.equal(lookups, 0, "without a key every call is a new ticket, as before");
});

test("two retries at once: the unique index refuses the second, which then returns the first", async () => {
  const winner = { code: "ZZ-0007" };
  let lookups = 0;
  const duplicateKeyError = Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("duplicate key"), { code: "23505" }) });
  const raced = await createTicketOnce("key-00000002", {
    findExisting: async () => (lookups++ === 0 ? null : winner),
    create: async () => {
      throw duplicateKeyError;
    },
  });
  assert.deepEqual(raced, { ticket: winner, isRepeat: true });
  assert.equal(isUniqueViolation(duplicateKeyError), true, "found under drizzle's wrapper");
  assert.equal(isUniqueViolation(new Error("other")), false);
  await assert.rejects(
    createTicketOnce("key-00000003", { findExisting: async () => null, create: async () => Promise.reject(new InputError("title is required")) }),
    /title is required/,
    "other errors still surface",
  );
});

test("since is a date or ISO time", () => {
  assert.equal(readSince(undefined), null);
  assert.equal(readSince("2026-12-01"), "2026-12-01T00:00:00.000Z");
  assert.equal(readSince("2026-12-01T08:00:00+08:00"), "2026-12-01T00:00:00.000Z");
  assert.throws(() => readSince("last week"), InputError);
});

test("each system has its own per-minute limit, writes at 60 by default", async () => {
  const at = Date.parse("2026-12-16T03:04:30Z");
  const [writeSlot] = sysSlots("HK", "POST", "u42", at);
  const [readSlot] = sysSlots("HK", "GET", "u42", at);
  assert.equal(SYS_RATE_LIMITS.writesPerMinute, 60);
  assert.equal(writeSlot.limit, 60);
  assert.equal(readSlot.limit, SYS_RATE_LIMITS.readsPerMinute);
  assert.match(writeSlot.key, /^sys:HK:write:min:\d+$/);
  assert.match(readSlot.key, /^sys:HK:read:min:\d+$/);
  assert.notEqual(sysSlots("HC", "POST", "u42", at)[0].key, writeSlot.key, "one system's calls never use up another's");
  assert.notEqual(sysSlots("HK", "POST", "u42", at + 60_000)[0].key, writeSlot.key, "a new minute starts a new window");
  assert.equal(secondsToNextMinute(at), 30);
  const fakeDb = (row) => ({ prepare: () => ({ bind() { return this; }, first: async () => row, run: async () => ({ count: 0 }) }) });
  assert.equal(await takeSlots(fakeDb({ s0: 61 }), [writeSlot]), -1);
  assert.equal(await takeSlots(fakeDb({ s0: null }), [writeSlot]), 0, "a full window is refused");
});

test("systemAuth refuses a full window with 429 and fails closed when the limiter is down", () => {
  const auth = source("middleware/system-auth.ts");
  assert.match(auth, /fullSlot = await takeSlots\(mcpDbOf\(db\), sysSlots\(system\.code, c\.req\.method, reporterId\)\)/);
  assert.ok(auth.indexOf('const reporterId = (c.req.header("X-Reporter-Id")') < auth.indexOf("takeSlots("), "the bucket is picked from the reporter");
  assert.match(auth, /if \(fullSlot >= 0\) return c\.json\(\{[^}]*\}, 429, \{ "Retry-After"/);
  assert.match(auth, /catch \(error\) \{[\s\S]{0,400}503\);/);
  assert.ok(auth.indexOf("takeSlots(") < auth.indexOf("if (!reporterId)"), "limited before any ticket work");
  assert.match(source("routes/sys/index.ts"), /sys\.use\("\*", systemAuth\);\s*sys\.route\("\/meetings", sysMeetings\);\s*sys\.route\("\/", tickets\);/);
});

test("the sys ticket routes: 200 for a repeat, own tickets only, system-wide only for the system itself", () => {
  const route = source("routes/sys/tickets.ts");
  assert.match(route, /if \(isRepeat\) \{\s*const repeated = repeatReply\(ticket, c\.get\("reporterId"\)\);\s*return c\.json\(repeated\.body, repeated\.status\);/);
  assert.match(route, /const refusal = metaRefusal\(err\);\s*if \(refusal\) return c\.json\(\{ error: refusal \}, 400\);/);
  assert.match(route, /findExisting: \(\) => findTicketByIdempotencyKey\(db, systemCode,/);
  assert.match(route, /const isSystemWide = c\.get\("reporterId"\) === SYSTEM_REPORTER_ID && sourceKind !== null;/);
  assert.match(route, /eq\(ticketsTable\.systemCode, c\.get\("systemCode"\)\),\s*isSystemWide \? undefined : eq\(ticketsTable\.reporterExternalId, c\.get\("reporterId"\)\)/);
  assert.match(route, /const SYSTEM_REPORTER_ID = "system";/);
  const publicTicket = route.slice(route.indexOf("function publicTicket"), route.indexOf("async function ownTicket"));
  assert.doesNotMatch(publicTicket, /meta|idempotency|sourceKind/, "a reporter's ticket view is unchanged");
  const lookup = source("services/ticket-meta.ts");
  assert.match(lookup, /and\(eq\(schema\.tickets\.systemCode, systemCode\), eq\(schema\.tickets\.idempotencyKey, idempotencyKey\)\)/, "keys are scoped to the calling system");
});

test("migration 032 is additive and safe to re-run", () => {
  const migration = source("db/migrations/032_ticket_meta_and_loop_tables.sql");
  const statements = migration
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  assert.doesNotMatch(statements, /\b(DROP|DELETE|TRUNCATE|UPDATE\s+\w+\s+SET|RENAME)\b/i);
  assert.doesNotMatch(statements, /ADD COLUMN[^;]*(NOT NULL|DEFAULT)/i, "no column that would rewrite existing rows");
  for (const column of ["meta jsonb", "source_kind text", "idempotency_key text"]) assert.match(statements, new RegExp(`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS ${column};`));
  assert.match(statements, /CREATE UNIQUE INDEX IF NOT EXISTS tickets_idempotency_key_idx ON tickets \(system_code, idempotency_key\);/);
  assert.match(statements, /^SET LOCAL lock_timeout = '5s';$/m);
  assert.ok(statements.indexOf("SET LOCAL lock_timeout") < statements.indexOf("ALTER TABLE"), "before the first lock");
  assert.match(statements, /octet_length\(meta::text\) <= 16384\)\) NOT VALID/);
  for (const table of ["loop_items", "mcp_loop_runs"]) {
    assert.match(statements, new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(`));
    assert.match(statements, new RegExp(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`));
  }
  for (const createLine of statements.match(/CREATE (UNIQUE )?(TABLE|INDEX)[^\n]*/g)) assert.match(createLine, /IF NOT EXISTS/, createLine);
});

test("guests (public booking) have their own smaller bucket per system, apart from staff traffic", () => {
  const at = Date.parse("2026-12-16T03:04:30Z");
  assert.equal(SYS_RATE_LIMITS.guestPerMinute, 30);
  const guestWrite = sysSlots("HK", "POST", "guest", at);
  const guestRead = sysSlots("HK", "GET", "guest", at);
  assert.equal(guestWrite.length, 1);
  assert.match(guestWrite[0].key, /^sys:HK:guest:min:\d+$/);
  assert.equal(guestWrite[0].limit, 30);
  assert.equal(guestRead[0].key, guestWrite[0].key, "guest reads and writes share one bucket");
  const staffKeys = [sysSlots("HK", "POST", "u42", at)[0].key, sysSlots("HK", "GET", "u42", at)[0].key, sysSlots("HK", "POST", "system", at)[0].key];
  assert.ok(!staffKeys.includes(guestWrite[0].key), "a guest flood never touches staff quotas");
  assert.notEqual(sysSlots("HC", "POST", "guest", at)[0].key, guestWrite[0].key, "per system");
});

test("meta is measured as jsonb prints it, and refuses what Postgres would refuse", () => {
  assert.equal(measureJsonbBytes({ a: 1, b: [1, 2] }), '{"a": 1, "b": [1, 2]}'.length);
  assert.equal(measureJsonbBytes({ name: "\u4e2d" }), Buffer.byteLength('{"name": "\u4e2d"}'));
  const separators = Object.fromEntries(Array.from({ length: 700 }, (_unused, index) => [`k${index}`, index]));
  assert.ok(JSON.stringify(separators).length <= META_MAX_BYTES, "fits as compact JSON");
  assert.throws(() => readMeta(JSON.stringify(separators)), /larger than/, "but not once Postgres adds its spaces");
  for (const unsafeNumber of ["1e21", "9007199254740993", "1e999", "-1e400", "0.0000001"]) assert.throws(() => readMeta(`{"n": ${unsafeNumber}}`), /safe range/, unsafeNumber);
  assert.deepEqual(readMeta('{"n": 9007199254740991, "m": -12.5, "z": 0.25}'), { n: 9007199254740991, m: -12.5, z: 0.25 });
  assert.throws(() => readMeta('{"q": "a\\u0000b"}'), /u0000/, "in a value");
  assert.throws(() => readMeta('{"a\\u0000": 1}'), /u0000/, "in a key");
  assert.throws(() => readMeta('{"deep": [{"q": ["x\\u0000"]}]}'), /u0000/, "nested");
  assert.throws(() => readMeta('{"q": "\\ud800"}'), /broken Unicode/, "lone surrogate");
  assert.deepEqual(readMeta('{"q": "\\ud83d\\ude00"}'), { q: "\u{1F600}" }, "a real pair is fine");
});

test("database refusals of meta become a 400 message, other errors do not", () => {
  const wrapped = (cause) => Object.assign(new Error("Failed query"), { cause });
  assert.match(metaRefusal(wrapped(Object.assign(new Error("check"), { code: "23514", constraint_name: "tickets_meta_size_check" }))), /at most 8192 bytes/);
  assert.match(metaRefusal(wrapped(Object.assign(new Error("unsupported Unicode escape sequence"), { code: "22P05" }))), /cannot store/);
  assert.match(metaRefusal(Object.assign(new Error("invalid input syntax for type json"), { code: "22P02" })), /cannot store/);
  assert.equal(metaRefusal(wrapped(Object.assign(new Error("check"), { code: "23514", constraint_name: "other_check" }))), null);
  assert.equal(metaRefusal(Object.assign(new Error("invalid input syntax for type integer"), { code: "22P02" })), null);
  assert.equal(metaRefusal(new Error("connection lost")), null);
});

test("a repeated key from a different reporter gets 409 and no ticket data", () => {
  const firstTicket = { code: "ZZ-0009", status: "open", createdAt: "2026-12-16T03:00:00.000Z", reporterExternalId: "u42", title: "secret title" };
  assert.deepEqual(repeatReply(firstTicket, "u42"), { status: 200, body: { code: "ZZ-0009", status: "open", created_at: "2026-12-16T03:00:00.000Z", repeated: true } });
  const conflict = repeatReply(firstTicket, "u77");
  assert.equal(conflict.status, 409);
  assert.deepEqual(Object.keys(conflict.body), ["error"]);
  assert.doesNotMatch(JSON.stringify(conflict.body), /ZZ-0009|open|secret|2026/);
});
