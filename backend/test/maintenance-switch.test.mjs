// The switch through the whole app: who may press it, what it needs, what the systems read, and how it opens again.
import { timingSafeEqual } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { loadAppRoutes } from "./support/load-app.mjs";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { startFakeMaintenance } from "./support/fake-maintenance.mjs";
import { computeCurrentCode } from "../src/services/totp.ts";
import { hashPassword } from "../src/services/crypto.ts";
import { MAINTENANCE_SYSTEMS } from "../src/services/maintenance/systems.ts";

// Only the Workers runtime has it.
crypto.subtle.timingSafeEqual ??= timingSafeEqual;
await loadAppRoutes();
const { runMaintenanceRound } = await import("../src/services/maintenance/reminders.ts");
const { sendHealthAlerts } = await import("../src/services/health/alerts.ts");
const { getDb } = await import("../src/db/client.ts");

const PASSWORD = "zztest only, a long one";
const PAGE = "/api/v1/dev/maintenance";
const STATE = "/api/system-upgrade/state";
const MINUTE = 60_000;
const OWNER = 901;

let hub;
let fake;
let mails;
let isMailWorking;
before(async () => {
  hub = await startLiveHub();
  await hub.sql`UPDATE users SET password_hash = ${await hashPassword(PASSWORD)}, email = id || '@example.invalid'`;
});
after(async () => {
  mock.timers.reset();
  await hub?.stop();
});

let liveHyperdrive;
const addressesOf = (code) => MAINTENANCE_SYSTEMS.find((system) => system.code === code).statusUrls;
const answerAs = (code, answer) => addressesOf(code).forEach((address) => fake.answers.set(address, answer));

beforeEach(async () => {
  mock.timers.reset();
  liveHyperdrive ??= hub.env.HYPERDRIVE;
  hub.env.HYPERDRIVE = liveHyperdrive;
  await hub.sql`DELETE FROM mcp_counters`;
  await hub.sql`DELETE FROM meeting_notifications`;
  await hub.sql`DELETE FROM health_alerts`;
  Object.assign(hub.env, { MAINTENANCE_OWNERS: String(OWNER), RESEND_API_KEY: "zztest", HEALTH_ALERT_TO: "alarms@example.invalid", HEALTH_ALERT_FROM: "hub@example.invalid" });
  fake = await startFakeMaintenance(hub.env);
  mails = [];
  isMailWorking = true;
  globalThis.fetch = async (target, init) => {
    const address = String(target?.url ?? target);
    if (!address.startsWith("https://api.resend.com/")) return fake.answerFor(address);
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zz" }, { status: isMailWorking ? 200 : 500 });
  };
  for (const code of ["HC", "CONNECT", "HK"]) answerAs(code, { state: "open", ready: true });
  await fake.store.askAllSystems();
  await fake.storage.put("emergency", { hash: "not used", madeAt: "", madeBy: "zz" });
});

const press = (person, action, body = {}) => hub.byHand(person, "POST", `${PAGE}/${action}`, { password: PASSWORD, ...body });
const close = (body = {}, person = "admin") => press(person, "close", { systems: ["HC"], when: "now", expectedMinutes: 30, note: "Upgrade", pressId: crypto.randomUUID(), isBadTimeAccepted: true, ...body });
const reopen = async (code, body = {}, person = "admin") => press(person, "reopen", { system: code, windowId: (await readState())[code].windowId, ...body });
const readState = async () => (await hub.request(STATE)).body.systems;
const readPage = async (person = "admin") => (await hub.byHand(person, "GET", PAGE)).body;
const cardOf = async (code) => (await readPage()).systems.find((system) => system.code === code);
// The clock is ours, so that minutes pass at once; the alarm rings as often as the switch asked for it.
async function passTime(ms) {
  const untilMs = Date.now() + ms;
  for (;;) {
    const atMs = await fake.storage.getAlarm();
    if (atMs === null || atMs > untilMs) break;
    fake.storage.takeAlarm();
    mock.timers.setTime(Math.max(atMs, Date.now()));
    await fake.store.alarm();
  }
  mock.timers.setTime(untilMs);
}
const ownClock = () => mock.timers.enable({ apis: ["Date"], now: Date.now() });

test("the state is open to everyone, is never kept by a browser and starts with everything open", async () => {
  const { status, body } = await hub.request(STATE);
  assert.equal(status, 200);
  assert.equal(body.v, 1);
  assert.ok(Object.values(body.systems).every((system) => system.on === false));
  hub.env.HYPERDRIVE = undefined;
  assert.equal((await hub.request(STATE)).status, 200, "without the database");
});

test("a store that cannot be read is no answer, never a wrong one", async () => {
  hub.env.MAINTENANCE = { idFromName: () => "zz", get: () => ({ readState: async () => { throw new Error("away"); } }) };
  const { status, body } = await hub.request(STATE);
  assert.equal(status, 503);
  assert.equal(body.systems, undefined);
});

test("only an owner may switch, and only with their password", async () => {
  assert.equal((await close({}, "other")).status, 403, "every permission is not enough");
  assert.equal((await close({}, "it")).status, 403);
  assert.equal((await hub.byHand("it", "GET", PAGE)).status, 403);
  const wrong = await close({ password: "zztest wrong" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /password is not right/);
  assert.equal((await readState()).HC.on, false);
  hub.env.MAINTENANCE_OWNERS = "";
  assert.equal((await close()).status, 403, "no setting, no owners");
});

test("somebody who watches system health sees the page and cannot switch", async () => {
  const page = await readPage("other");
  assert.equal(page.isOwner, false);
  assert.equal(page.systems.find((system) => system.code === "HC").isJoined, true);
  assert.equal(page.systems.find((system) => system.code === "HR").isJoined, false);
  for (const action of ["reopen", "tester-code", "emergency-code", "plan", "cancel-plan", "change-end", "ending"]) assert.equal((await press("other", action)).status, 403, action);
});

test("closing is one write for all systems of the press, and the page shows the steps", async () => {
  ownClock();
  const writesBefore = fake.storage.writes.length;
  const pressed = await close();
  assert.equal(pressed.status, 200);
  assert.match(pressed.body.testerCode, /^[0-9a-f]{32}$/);
  const stateWrites = fake.storage.writes.slice(writesBefore).filter((keys) => keys.includes("switches"));
  assert.equal(stateWrites.length, 1);
  assert.ok(stateWrites[0].some((key) => key.startsWith("history:")), "with its line in the history");
  const state = await readState();
  assert.deepEqual([state.HC.on, state.CONNECT.on, state["2990"].on, state.HK.on], [true, true, true, false]);
  assert.equal(new Set([state.HC.changedAt, state.CONNECT.changedAt, state["2990"].changedAt]).size, 1);
  assert.ok(!JSON.stringify(state).includes(pressed.body.testerCode));

  for (const code of ["HC", "CONNECT"]) answerAs(code, { state: "closed", ready: true, changedAt: state[code].changedAt, held: 2 });
  await passTime(MINUTE);
  assert.equal((await cardOf("HC")).isConfirmed, false, "the server has not closed yet");
  await passTime(2 * MINUTE);
  const card = await cardOf("HC");
  assert.equal(card.isConfirmed, true);
  assert.equal(card.isSafe, false);
  assert.equal(card.held, 2);
  await passTime(MINUTE);
  assert.equal((await cardOf("HC")).isSafe, true);
  assert.equal((await close()).status, 409, "a second press does nothing");
});

test("the ERP opens first, Connect after the ERP says so, and the rehearsal is written down", async () => {
  ownClock();
  await close();
  const shut = await readState();
  for (const code of ["HC", "CONNECT"]) answerAs(code, { state: "closed", ready: true, changedAt: shut[code].changedAt });
  await passTime(4 * MINUTE);
  assert.equal((await reopen("CONNECT")).status, 409);
  assert.equal((await reopen("HC", { password: "no" })).status, 400);
  assert.equal((await reopen("HC")).status, 200);
  await passTime(MINUTE);
  let state = await readState();
  assert.deepEqual([state.HC.on, state["2990"].on, state.CONNECT.on], [false, false, true]);
  assert.equal(state.HC.testerHash, null);
  for (const code of ["HC"]) answerAs(code, { state: "open", ready: true, changedAt: state.HC.changedAt });
  await passTime(MINUTE);
  state = await readState();
  assert.equal(state.CONNECT.on, false);
  assert.ok((await cardOf("HC")).rehearsedAt);
  const { body } = await hub.byHand("admin", "GET", `${PAGE}/history`);
  assert.deepEqual(body.entries.map((entry) => entry.action), ["opened_after", "reopened", "closed"]);
  assert.equal(body.entries[1].byUserId, OWNER);
  const trail = await hub.sql`SELECT action, actor_user_id FROM audit_log WHERE entity = 'maintenance' AND entity_id = 'HC' ORDER BY id DESC LIMIT 2`;
  assert.deepEqual(trail.map((row) => [row.action, Number(row.actor_user_id)]), [["reopen", OWNER], ["close", OWNER]]);
});

test("there is no press for all systems, and one that is not covered is refused", async () => {
  assert.equal((await close({ systems: "all" })).status, 409);
  assert.match((await close({ systems: ["HR"] })).body.error, /not covered yet/);
});

test("with 2-step sign-in on, the code is asked for and the password is not enough", async () => {
  await hub.sql`INSERT INTO user_two_step (user_id, secret, enabled_at, last_step, recovery_codes) VALUES (${OWNER}, 'JBSWY3DPEHPK3PXP', now(), 0, '[]')`;
  assert.equal((await readPage()).asksForCode, true);
  const refused = await close();
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /authenticator/);
  assert.equal((await close({ password: "", code: await computeCurrentCode("JBSWY3DPEHPK3PXP") })).status, 200);
  await hub.sql`DELETE FROM user_two_step`;
});

test("the emergency code opens a system without the database, and can do nothing else", async () => {
  const made = await press("admin", "emergency-code");
  const { emergencyCode } = made.body;
  await close();
  hub.env.HYPERDRIVE = undefined;
  const send = (body) => hub.request("/api/system-upgrade/emergency", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify(body) });
  assert.equal((await send(null)).status, 400);
  const startedMs = Date.now();
  assert.equal((await send({ code: "WRONG", systems: "all" })).status, 400);
  const firstWaitMs = Date.now() - startedMs;
  assert.ok(firstWaitMs >= 900, `a wrong code waits, ${firstWaitMs} ms`);
  assert.equal((await readState()).HC.on, true);
  assert.equal((await send({ code: emergencyCode, systems: [], close: ["HK"] })).status, 400);
  assert.equal((await send({ code: emergencyCode.toLowerCase(), systems: ["HC"] })).status, 200);
  assert.equal((await readState()).HC.on, false);
  assert.equal((await send({ code: emergencyCode, systems: "all" })).status, 200, "Connect, which the silent ERP held back");
  assert.ok(Object.values(await readState()).every((system) => system.on === false));
  assert.ok(!JSON.stringify([...fake.storage.kept]).includes(emergencyCode));
});

test("a wrong emergency code waits longer each time, only for the address it came from", async () => {
  await press("admin", "emergency-code");
  const waits = [];
  for (let i = 0; i < 12; i++) waits.push((await fake.store.tryEmergencyCode("wrong", "203.0.113.1")).waitMs);
  assert.deepEqual(waits.slice(0, 3), [1_000, 2_000, 3_000]);
  assert.equal(waits.at(-1), 10_000);
  assert.equal((await fake.store.tryEmergencyCode("wrong", "203.0.113.2")).waitMs, 1_000);
});

test("a new tester code replaces the old one in the same window", async () => {
  await close({ systems: ["HK"] });
  const before = (await readState()).HK;
  const made = await press("admin", "tester-code", { system: "HK", windowId: before.windowId });
  const renewed = (await readState()).HK;
  assert.match(made.body.testerCode, /^[0-9a-f]{32}$/);
  assert.notEqual(renewed.testerHash, before.testerHash);
  assert.ok(renewed.changedAt > before.changedAt);
  assert.equal(renewed.startsAt, before.startsAt);
  assert.equal((await press("admin", "tester-code", { system: "HK", windowId: "nope" })).status, 409);
});

test("nobody else may take over or remove the account of an owner", async () => {
  const user = `/api/v1/dev/admin/users/${OWNER}`;
  const attempts = [
    ["PATCH", user, { email: "zz@example.invalid" }],
    ["PATCH", user, { active: 0 }],
    ["POST", `${user}/reset-password`, {}],
    ["POST", `${user}/two-step-off`, {}],
    ["DELETE", user, undefined],
  ];
  for (const [method, path, body] of attempts) {
    const answer = await hub.byHand("other", method, path, body);
    assert.equal(answer.status, 403, `${method} ${path}`);
    assert.match(answer.body.error, /only they can change/);
  }
  const [owner] = await hub.sql`SELECT email, active FROM users WHERE id = ${OWNER}`;
  assert.deepEqual({ ...owner }, { email: `${OWNER}@example.invalid`, active: 1 });
  assert.equal((await hub.byHand("other", "PATCH", "/api/v1/dev/admin/users/903", { name: "ZZTEST Bob" })).status, 200);
});

test("the AI connector can neither see nor press the switch", async () => {
  for (const action of ["close", "reopen", "tester-code", "emergency-code", "plan", "cancel-plan", "change-end", "ending"]) assert.equal((await hub.propose("admin", `maintenance_${action.replaceAll("-", "_")}`, undefined, {})).ok, false, action);
  const read = await hub.callTool("admin", "erp_get", { path: PAGE });
  assert.equal(read.ok, false, read.text);
  assert.equal((await readState()).HC.on, false);
});

test("owners are reminded by bell and email when the time is over, and one that waits for a person does not open", async () => {
  ownClock();
  await close();
  const shut = await readState();
  for (const code of ["HC", "CONNECT"]) answerAs(code, { state: "closed", ready: true, changedAt: shut[code].changedAt });
  await passTime(29 * MINUTE);
  await runMaintenanceRound(hub.env);
  assert.equal(mails.length, 0);
  await passTime(MINUTE);
  await runMaintenanceRound(hub.env);
  assert.deepEqual(mails.map((mail) => mail.to[0]).sort(), [`${OWNER}@example.invalid`, "alarms@example.invalid"]);
  const bells = await hub.sql`SELECT person_key, text FROM meeting_notifications`;
  assert.equal(bells.length, 1);
  assert.equal(bells[0].person_key, `hub:${OWNER}`);
  assert.match(bells[0].text, /^Maintenance: Houzs ERP: still under maintenance/);
  await passTime(5 * MINUTE);
  await runMaintenanceRound(hub.env);
  assert.equal(mails.length, 2, "not every five minutes");
  await passTime(25 * MINUTE);
  await runMaintenanceRound(hub.env);
  assert.equal(mails.length, 4);
  assert.equal((await readState()).HC.on, true);
});

test("without the hub's database a reminder is still mailed, and one that reached nobody is tried again", async () => {
  ownClock();
  await close({ systems: ["HK"] });
  answerAs("HK", { state: "closed" });
  hub.env.HYPERDRIVE = { connectionString: "postgres://zz:zz@127.0.0.1:1/zz" };
  isMailWorking = false;
  await passTime(30 * MINUTE);
  await assert.rejects(runMaintenanceRound(hub.env), /reached nobody/);
  isMailWorking = true;
  mails.length = 0;
  await runMaintenanceRound(hub.env);
  assert.deepEqual(mails.map((mail) => mail.to[0]), ["alarms@example.invalid"]);
});

test("health alarms of a closed system wait, and the ones already open are not called fixed", async () => {
  const at = (minutesAgo) => new Date(Date.now() - minutesAgo * MINUTE).toISOString();
  await hub.sql`INSERT INTO systems (code, name, api_key_hash) VALUES ('HK', 'ZZTEST Factory', 'zz-hk') ON CONFLICT DO NOTHING`;
  const [target] = await hub.sql`INSERT INTO health_targets (name, system_code, check_url, created_at, updated_at) VALUES ('ZZTEST Factory site', 'HK', 'https://zz.example', ${at(60)}, ${at(60)}) RETURNING id`;
  await hub.sql`UPDATE health_targets SET active = 0 WHERE id <> ${target.id}`;
  for (const minutesAgo of [6, 1]) await hub.sql`INSERT INTO health_checks (target_id, checked_at, ok, error) VALUES (${target.id}, ${at(minutesAgo)}, 0, 'zz')`;
  const key = `target:${target.id}`;
  const openKeys = async () => (await hub.sql`SELECT key FROM health_alerts`).map((alert) => alert.key);
  const run = () => sendHealthAlerts(hub.env, getDb(hub.env));

  await close({ systems: ["HK"] });
  await run();
  assert.deepEqual(await openKeys(), [], "closed on purpose is no alarm");
  await fake.store.reopenSystem({ code: "HK", windowId: (await readState()).HK.windowId }, { id: null, name: "zz" });
  const switches = await fake.storage.get("switches");
  switches.HK.startsAt = at(60);
  switches.HK.endedAt = at(16);
  await fake.storage.put("switches", switches);
  await run();
  assert.deepEqual(await openKeys(), [key], "15 minutes after the reopening it counts again");

  await close({ systems: ["HK"] });
  await hub.sql`DELETE FROM meeting_notifications`;
  await run();
  assert.deepEqual(await openKeys(), [key], "held, not fixed");
  assert.equal((await hub.sql`SELECT 1 FROM meeting_notifications`).length, 0);
  const health = (await hub.byHand("admin", "GET", "/api/v1/dev/health")).body;
  assert.deepEqual(health.underMaintenance, ["HK"]);
});
