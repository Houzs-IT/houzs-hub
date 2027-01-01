// Whether a system's database really answers: the questions, the counting, the alarm and the words. A throwaway Postgres; nothing leaves this machine.
import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { findStuck, rateDatabase } from "../src/services/health/database-state.ts";
import { buildDigest } from "../src/services/health/digest-words.ts";
import { summariseHealth } from "../src/services/mcp/quick.ts";

const hub = await startLiveHub();
after(() => hub.stop());

const { askTenTimes, checkDatabases } = await import("../src/services/health/database-check.ts");
const { runHealthChecks } = await import("../src/services/health/index.ts");
const { findProblems, sendHealthAlerts } = await import("../src/services/health/alerts.ts");
const { rollUpDay, readDays } = await import("../src/services/health/rollup.ts");
const { getDb } = await import("../src/db/client.ts");

const NOW = Date.parse("2026-03-02T04:00:00Z");
const minutesAgo = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const run = (minutes, dbFailed, changes) => ({ targetId: 1, checkedAt: minutesAgo(minutes), ok: 1, error: null, dbAsked: 10, dbFailed, dbMs: 52, dbError: dbFailed ? "No answer in 5 seconds" : null, ...changes });
const target = (changes) => ({ id: 1, name: "ZZTEST Shop", systemCode: "ZZ", active: 1, dbCheckUrl: "https://zztest.example/db", ...changes });
const problemsOf = (targets, checks) => findProblems(targets, checks, [], new Map(), NOW);

test("stuck is two lost questions over the last two runs, and it clears when the bad run has left them", () => {
  assert.equal(findStuck(1, [run(0, 1), run(5, 0)], NOW), null);
  assert.deepEqual(findStuck(1, [run(0, 1), run(5, 1)], NOW), { failed: 2, asked: 20, isTimeout: true });
  assert.deepEqual(findStuck(1, [run(0, 4), run(5, 0)], NOW), { failed: 4, asked: 10, isTimeout: true });
  assert.equal(findStuck(1, [run(0, 0), run(5, 4)], NOW)?.failed, 4);
  assert.equal(findStuck(1, [run(0, 0), run(5, 0), run(10, 4)], NOW), null);
  // A run that never got to asking does not push a bad one out, and old runs say nothing about now.
  assert.equal(findStuck(1, [run(0, null, { dbAsked: null }), run(5, 0), run(10, 4)], NOW)?.failed, 4);
  assert.equal(findStuck(1, [run(40, 10), run(45, 10)], NOW), null);
});

test("the words on the card", () => {
  assert.deepEqual(rateDatabase(1, [run(0, 0)], NOW), { targetId: 1, state: "ok", text: "Database answers in 52 ms" });
  assert.equal(rateDatabase(1, [run(0, 1)], NOW).text, "Database answers in 52 ms (1 of 10 questions got no answer)");
  assert.deepEqual(rateDatabase(1, [run(0, 4)], NOW), { targetId: 1, state: "stuck", text: "Database connection is stuck: 4 of 10 questions got no answer" });
  for (const checks of [[], [run(0, 0, { dbAsked: 0, dbMs: null })], [run(0, null, { dbAsked: null })]]) assert.equal(rateDatabase(1, checks, NOW).text, "Database not checked yet");
});

test("the alarm names what is wrong, is not raised beside Down, and is raised once for a shared database", () => {
  assert.deepEqual(problemsOf([target()], [run(0, 4), run(5, 0)]), [{ key: "target:1:db", system: "ZZTEST Shop", what: "The website answers, but the database connection is stuck: 4 of 10 questions got no answer in 5 seconds" }]);
  assert.match(problemsOf([target()], [run(0, 4, { ok: 0 }), run(5, 0)])[0].what, /^The database connection is stuck: 4 of 10/);
  assert.deepEqual(problemsOf([target()], [run(0, 4, { ok: 0 }), run(5, 4, { ok: 0 })]).map((problem) => problem.key), ["target:1"]);
  assert.deepEqual(problemsOf([target(), target({ id: 2, name: "ZZTEST Till" })], [run(0, 4), run(0, 4, { targetId: 2 })]).map((problem) => problem.key), ["target:1:db"]);
  assert.deepEqual(problemsOf([target({ active: 0 }), target({ id: 2 })], [run(0, 4), run(0, 4, { targetId: 2 })]).map((problem) => problem.key), ["target:2:db"]);
});

test("what a question counts as", async () => {
  const good = { kind: "good", ms: 7 };
  const absent = { kind: "absent", why: "Answered 404" };
  const askWith = async (answers) => {
    let asked = 0;
    return { outcome: await askTenTimes(async () => answers[asked++] ?? good, 50), asked };
  };
  assert.deepEqual(await askWith([]), { outcome: { dbAsked: 10, dbFailed: 0, dbMs: 7, dbError: null }, asked: 10 });
  assert.deepEqual(await askWith(Array(5).fill(absent)), { outcome: { dbAsked: 0, dbFailed: 0, dbMs: null, dbError: "Not set up yet: Answered 404" }, asked: 5 });
  // A release half way out: some answers still say 404. Neither good nor lost, so no false alarm, and a real loss beside them still counts.
  assert.deepEqual((await askWith([absent, absent])).outcome, { dbAsked: 8, dbFailed: 0, dbMs: 7, dbError: null });
  const lost = { kind: "failed", why: "Answered 503" };
  assert.deepEqual((await askWith([absent, absent, lost, lost])).outcome, { dbAsked: 8, dbFailed: 2, dbMs: 7, dbError: "Answered 503" });
  assert.deepEqual(await askTenTimes(() => new Promise(() => {}), 20), { dbAsked: 10, dbFailed: 10, dbMs: null, dbError: "No answer in 5 seconds" });
  assert.equal((await askTenTimes(async () => { throw new TypeError("zztest"); }, 20)).dbError, "Could not connect");
  await assert.rejects(askTenTimes(async () => { throw new Error("Too many subrequests."); }, 20), /subrequests/);
});

const harnessFetch = globalThis.fetch;
const savedLog = console.error;
let answers = {};
let calls = [];
beforeEach(async () => {
  calls = [];
  await hub.sql`DELETE FROM health_targets`;
  await hub.sql`DELETE FROM health_alerts`;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return answers[String(url)]();
  };
});
afterEach(() => {
  globalThis.fetch = harnessFetch;
  console.error = savedLog;
});
const addTarget = async (name, checkUrl, dbCheckUrl, sort) => (await hub.sql`INSERT INTO health_targets (name, system_code, check_url, db_check_url, sort, active, created_at, updated_at) VALUES (${name}, 'ZZ', ${checkUrl}, ${dbCheckUrl}, ${sort}, 1, '2026-03-01', '2026-03-01') RETURNING id`)[0].id;
const addCheck = async (targetId, atMs) => (await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms) VALUES (${targetId}, ${new Date(atMs).toISOString()}, 1, 5) RETURNING id, target_id AS "targetId"`)[0];
const readCheck = async ({ id }) => {
  const [row] = await hub.sql`SELECT db_asked, db_failed, db_ms, db_error FROM health_checks WHERE id = ${id}`;
  return [row.db_asked, row.db_failed, row.db_ms, row.db_error];
};
const hang = () => new Promise(() => {});

test("a stuck system does not mark the next one, a shared address is asked once, and the hub asks itself directly", async () => {
  answers = {
    "https://a.example/db": hang,
    "https://b.example/db": () => Response.json({ ok: true, db_ms: 12 }),
    "https://c.example/db": () => new Response("<html></html>", { headers: { "content-type": "text/html" } }),
    "https://d.example/db": () => Response.json({ ok: false, db_ms: 5000 }, { status: 503 }),
    "https://e.example/db": () => Response.json({ ok: true, elapsedMs: 9, via: "zztest" }),
  };
  const rows = [];
  for (const [i, letter] of ["a", "b", "b", "c", "d", "e"].entries()) rows.push(await addCheck(await addTarget(`ZZTEST ${letter}${i}`, `https://${letter}${i}.example`, `https://${letter}.example/db`, i), Date.now()));
  const hubRow = await addCheck(await addTarget("ZZTEST Hub", "https://support.houzscentury.com/api/health", null, 9), Date.now());
  const noAddress = await addCheck(await addTarget("ZZTEST none", "https://none.example", null, 10), Date.now());
  await checkDatabases(hub.env, getDb(hub.env), [...rows, hubRow, noAddress], { giveUpMs: 3_000 });

  assert.deepEqual(await Promise.all(rows.map(readCheck)), [
    [10, 10, null, "No answer in 5 seconds"],
    [10, 0, 12, null],
    [10, 0, 12, null],
    [0, 0, null, "Not set up yet: Answered with a page"],
    [10, 10, null, "Answered 503"],
    [10, 0, 9, null],
  ]);
  assert.equal(calls.filter((url) => url === "https://b.example/db").length, 10);
  assert.equal(calls.filter((url) => url === "https://c.example/db").length, 5);
  assert.ok(!calls.some((url) => url.includes("support.houzscentury.com")));
  const [asked, failed, ms] = await readCheck(hubRow);
  assert.deepEqual([asked, failed, typeof ms], [10, 0, "number"]);
  assert.deepEqual(await readCheck(noAddress), [null, null, null, null]);
});

test("the questions leave from the asker in Asia, and from here when it cannot be reached", async () => {
  answers = { "https://zztest-page.example": () => Response.json({ ok: true }), "https://zztest.example/db": () => Response.json({ ok: true, db_ms: 12 }) };
  const row = await addCheck(await addTarget("ZZTEST Shop", "https://zztest-page.example", "https://zztest.example/db", 1), Date.now());
  const places = [];
  const envWith = (asker) => ({ ...hub.env, MAINTENANCE: { idFromName: (name) => name, get: (name, { locationHint }) => (places.push(`${name} ${locationHint}`), asker) } });
  const inAsia = envWith({
    checkPage: async () => ({ ok: 1, status: 200, ms: 31, version: null, error: null }),
    askDatabase: async (address) => ({ dbAsked: 10, dbFailed: 0, dbMs: address === "https://zztest.example/db" ? 3 : 0, dbError: null }),
  });
  await checkDatabases(inAsia, getDb(hub.env), [row]);
  assert.deepEqual(await readCheck(row), [10, 0, 3, null]);
  await runHealthChecks(inAsia, getDb(hub.env));
  assert.equal((await hub.sql`SELECT ms FROM health_checks ORDER BY id DESC LIMIT 1`)[0].ms, 31);
  assert.deepEqual([calls, new Set(places)], [[], new Set(["health-asker:https://zztest.example/db apac", "health-asker:https://zztest-page.example apac"])]);

  const logged = [];
  console.error = (...words) => logged.push(words[0]);
  const refuse = async () => { throw new Error("zztest unreachable"); };
  const outOfReach = envWith({ checkPage: refuse, askDatabase: refuse });
  await checkDatabases(outOfReach, getDb(hub.env), [row]);
  assert.deepEqual(await readCheck(row), [10, 0, 12, null]);
  await runHealthChecks(outOfReach, getDb(hub.env));
  assert.ok(calls.includes("https://zztest-page.example"));
  assert.deepEqual(new Set(logged), new Set(["[health-asia]"]));

  // An asker that never answers must not stop the run.
  const silent = envWith({ checkPage: hang, askDatabase: hang });
  await checkDatabases(silent, getDb(hub.env), [row], { giveUpMs: 200 });
  assert.deepEqual(await readCheck(row), [10, 0, 12, null]);
});

test("the hub's own database that does not answer is counted, and the run still ends", async () => {
  const row = await addCheck(await addTarget("ZZTEST Hub", "https://support.houzscentury.com/api/health", null, 1), Date.now());
  const brokenEnv = { ...hub.env, HYPERDRIVE: { connectionString: "postgres://zztest:zztest@127.0.0.1:1/zztest" } };
  await checkDatabases(brokenEnv, getDb(hub.env), [row], { giveUpMs: 300 });
  const [asked, failed] = await readCheck(row);
  assert.deepEqual([asked, failed], [10, 10]);
});

test("with every database stuck the part ends inside its time and says who was not asked", async () => {
  const logged = [];
  console.error = (...words) => logged.push(words.join(" "));
  answers = { "https://a.example/db": hang, "https://b.example/db": hang, "https://c.example/db": hang };
  const rows = [];
  for (const letter of ["a", "b", "c"]) rows.push(await addCheck(await addTarget(`ZZTEST ${letter}`, `https://${letter}.example`, `https://${letter}.example/db`, 1), Date.now()));
  const started = Date.now();
  await checkDatabases(hub.env, getDb(hub.env), rows, { giveUpMs: 500, budgetMs: 3_000 }).catch(() => {});
  assert.ok(Date.now() - started < 4_000);
  assert.equal((await readCheck(rows[0]))[1], 10);
  assert.deepEqual(await readCheck(rows[2]), [null, null, null, null]);
  assert.match(logged.join("\n"), /databases were not asked/);
});

test("the notices: one start, nothing while the system is also down, one Fixed when both are over", async () => {
  const before = (await hub.byHand("admin", "GET", "/api/v1/dev/notices")).body.notices.length;
  const id = await addTarget("ZZTEST Shop", "https://a.example", "https://a.example/db", 1);
  await addTarget("ZZTEST Till", "https://b.example", "https://a.example/db", 2);
  const record = async (minute, ok, failed) => {
    const atMs = NOW + minute * 60_000;
    await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms, db_asked, db_failed, db_ms, db_error) SELECT id, ${new Date(atMs - 1000).toISOString()}, ${ok}, 5, 10, ${failed}, 5, ${failed ? "No answer in 5 seconds" : null} FROM health_targets`;
    await hub.sql`UPDATE health_checks SET ok = 1 WHERE target_id <> ${id}`;
    await sendHealthAlerts(hub.env, getDb(hub.env), atMs);
    return (await hub.sql`SELECT key FROM health_alerts WHERE key LIKE 'target:%' ORDER BY key`).map((alert) => alert.key);
  };
  assert.deepEqual(await record(0, 1, 1), []);
  assert.deepEqual(await record(5, 1, 4), [`target:${id}:db`]);
  assert.deepEqual(await record(10, 0, 10), [`target:${id}:db`]);
  assert.deepEqual(await record(15, 0, 10), [`target:${id}`, `target:${id}:db`]);
  assert.deepEqual(await record(20, 1, 0), [`target:${id}:db`]);
  assert.deepEqual(await record(25, 1, 0), []);
  const { notices } = (await hub.byHand("admin", "GET", "/api/v1/dev/notices")).body;
  const texts = notices.map((notice) => notice.text).filter((text) => text.includes("ZZTEST Shop"));
  assert.ok(notices.length > before);
  assert.deepEqual(texts.map((text) => text.replace(/^(\w+): ZZTEST Shop: (Down|The website).*$/, "$1 $2")).sort(), ["Fixed Down", "Fixed The website", "Problem Down", "Problem The website"]);
  assert.ok(texts.some((text) => text.startsWith("Fixed: ZZTEST Shop: The website answers, but the database connection is stuck: 5 of 20 questions got no answer in 5 seconds (20 min)")), texts.join("\n"));
});

test("the page and the AI Connector both say it, and neither says all is up", async () => {
  const id = await addTarget("ZZTEST Shop", "https://a.example", "https://a.example/db", 1);
  await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms, db_asked, db_failed, db_ms) VALUES (${id}, ${new Date().toISOString()}, 1, 5, 10, 4, 60)`;
  const { body } = await hub.byHand("admin", "GET", "/api/v1/dev/health");
  assert.deepEqual(body.databases, [{ targetId: id, state: "stuck", text: "Database connection is stuck: 4 of 10 questions got no answer" }]);
  const summary = summariseHealth(body);
  assert.equal(summary.headline, "Database connection stuck: ZZTEST Shop. 0 down, 0 slow, 0 up (of 1 checked systems)");
  assert.equal(summary.stuckDatabases[0].name, "ZZTEST Shop");
  await hub.sql`UPDATE health_checks SET db_failed = 0`;
  assert.equal(summariseHealth((await hub.byHand("admin", "GET", "/api/v1/dev/health")).body).headline, "All 1 checked systems are up");
});

test("the database check address is optional, https only, and can be emptied", async () => {
  const id = await addTarget("ZZTEST Shop", "https://a.example", null, 1);
  const patch = (dbCheckUrl) => hub.byHand("admin", "PATCH", `/api/v1/dev/health/targets/${id}`, { dbCheckUrl });
  assert.equal((await patch("http://a.example/db")).status, 400);
  assert.equal((await patch(" https://a.example/db ")).body.target.dbCheckUrl, "https://a.example/db");
  assert.equal((await patch("")).body.target.dbCheckUrl, null);
});

test("a day with a stuck database is never called fine", async () => {
  const id = await addTarget("ZZTEST Shop", "https://a.example", "https://a.example/db", 1);
  for (const [i, failed] of [4, 1, 10, 0].entries()) await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, ms, db_asked, db_failed) VALUES (${id}, ${`2026-03-01T01:0${i}:00.000Z`}, 1, 100, 10, ${failed})`;
  await rollUpDay(getDb(hub.env), "2026-03-01");
  const rows = await readDays(getDb(hub.env), "2026-03-01", "2026-03-01");
  assert.equal(rows[0].dbStuckMinutes, 10);
  const digest = buildDigest({ day: "2026-03-01", rows, openProblems: [], unchecked: [] });
  assert.match(digest.notice, /Trouble yesterday: ZZTEST System: no downtime, database connection stuck about 10 min/);
});
