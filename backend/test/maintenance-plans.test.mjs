// Dates set ahead, the choice at the end, longer and shorter, and every way a window can end.
import { timingSafeEqual } from "node:crypto";
import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "hono/jwt";
import { loadAppRoutes } from "./support/load-app.mjs";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { startFakeMaintenance } from "./support/fake-maintenance.mjs";
import { hashPassword } from "../src/services/crypto.ts";

crypto.subtle.timingSafeEqual ??= timingSafeEqual;
await loadAppRoutes();
const { hashEmergencyCode } = await import("../src/services/maintenance/codes.ts");
const { MAINTENANCE_SYSTEMS } = await import("../src/services/maintenance/systems.ts");

const PASSWORD = "zztest only, a long one";
const PAGE = "/api/v1/dev/maintenance";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// 2 pm in Malaysia: no clocking in or out near it.
const NOON = Date.parse("2027-01-04T06:00:00.000Z");

let hub;
let fake;
let mails;
// What the systems would say: they follow the hub's state, as the real ones do.
let silent;
let brokenDatabases;
before(async () => {
  hub = await startLiveHub();
  // These tests jump days ahead, further than a test sign-in lasts.
  hub.cookies.admin = `hub_session=${await sign({ sub: 901, exp: Math.floor((NOON + 40 * DAY) / 1000) }, hub.env.SESSION_SECRET, "HS256")}`;
  await hub.sql`UPDATE users SET password_hash = ${await hashPassword(PASSWORD)}, email = id || '@example.invalid'`;
});
after(async () => {
  mock.timers.reset();
  await hub?.stop();
});

const readState = async () => (await hub.request("/api/system-upgrade/state")).body.systems;
async function answerFor(address) {
  const isAsked = (urls) => urls.some((url) => address.startsWith(url));
  const databaseOwner = MAINTENANCE_SYSTEMS.find((system) => isAsked(system.databaseUrls));
  if (databaseOwner) return Response.json({ ok: !brokenDatabases.has(databaseOwner.code) }, { status: brokenDatabases.has(databaseOwner.code) ? 503 : 200 });
  const system = MAINTENANCE_SYSTEMS.find((candidate) => isAsked(candidate.statusUrls));
  if (!system || silent.has(system.code)) throw new Error("no answer");
  const known = (await fake.store.readState())[system.code];
  const closesAt = Date.parse(known.serverClosesAt ?? "");
  const state = !known.on || Date.now() < Date.parse(known.startsAt) - 15 * MINUTE ? "open" : Date.now() < closesAt ? "soon" : "closed";
  return Response.json({ state, covered: true, ready: true, missing: [], changedAt: known.changedAt, held: 0, failed: 0, ...fake.more[system.code] });
}

beforeEach(async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: NOON });
  await hub.sql`DELETE FROM meeting_notifications`;
  await hub.sql`DELETE FROM mcp_counters`;
  Object.assign(hub.env, { MAINTENANCE_OWNERS: "901", RESEND_API_KEY: "zz", HEALTH_ALERT_TO: "alarms@example.invalid", HEALTH_ALERT_FROM: "hub@example.invalid" });
  fake = await startFakeMaintenance(hub.env);
  fake.more = {};
  mails = [];
  silent = new Set(["HK", "CONTS", "HR", "CARRES", "HK-TEST", "CONTS-TEST", "HR-TEST", "CARRES-TEST"]);
  brokenDatabases = new Set();
  globalThis.fetch = async (target, init) => {
    const address = String(target?.url ?? target);
    if (!address.startsWith("https://api.resend.com/")) return answerFor(address);
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zz" });
  };
  await fake.store.askAllSystems();
  await fake.storage.put("emergency", { hash: await hashEmergencyCode("ZZTEST"), madeAt: new Date(NOON).toISOString(), madeBy: "zz" });
});

// Only the switch's own timer runs here, so what happens on time does not lean on the five-minute round.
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
const press = (action, body = {}) => hub.byHand("admin", "POST", `${PAGE}/${action}`, { password: PASSWORD, ...body });
const at = (ms) => new Date(NOON + ms).toISOString();
const plan = (startMs, endMs, body = {}) =>
  press("plan", { planId: crypto.randomUUID(), systems: ["HC"], startsAt: at(startMs), expectedEndAt: at(endMs), noticeDays: 3, opensItself: false, note: "Upgrade", ...body });
const closeNow = (body = {}) => press("close", { pressId: crypto.randomUUID(), systems: ["HC"], when: "now", expectedMinutes: 30, note: "", ...body });
const readPage = async () => (await hub.byHand("admin", "GET", PAGE)).body;
const cardOf = async (code) => (await readPage()).systems.find((system) => system.code === code);
const shown = async (code) => ({ system: code, windowId: (await readState())[code].windowId });
const planRef = ({ id, version }) => ({ planId: id, version });
const readActions = async () => (await hub.byHand("admin", "GET", `${PAGE}/history`)).body.entries.map((entry) => entry.action);
const ok = (answer) => assert.equal(answer.status, 200, JSON.stringify(answer.body));
const isSubjectMailed = (pattern) => mails.some((mail) => pattern.test(mail.text));

test("a plan warns 15 minutes ahead, closes on time, and waits for a person", async () => {
  ok(await plan(20 * MINUTE, 80 * MINUTE));
  assert.equal((await cardOf("HC")).isOn, false, "a plan is not a closing");
  assert.equal((await readPage()).plans.length, 1);
  let state = (await readState()).HC;
  assert.deepEqual([state.on, state.startsAt, state.note.en], [true, at(20 * MINUTE), ""], "announced at once, and the note stays out");
  await passTime(6 * MINUTE);
  const card = await cardOf("HC");
  assert.deepEqual([card.isOn, card.startsAt, card.hasTesterCode], [true, at(20 * MINUTE), false]);
  state = await readState();
  assert.deepEqual([state.HC.on, state.CONNECT.on, state["2990"].on, state.HC.note.en], [true, true, true, "Upgrade"]);
  assert.match((await press("tester-code", await shown("HC"))).body.testerCode, /^[0-9a-f]{32}$/);
  assert.deepEqual([(await cardOf("CONNECT")).blockedByName, (await cardOf("HC")).blockedByName], ["Houzs ERP", null], "what closed along is opened from the ERP's line");
  await passTime(18 * MINUTE);
  assert.ok((await cardOf("HC")).workSince);
  assert.equal((await cardOf("HC")).isSafe, true, "2990 has no address and counts with the ERP");
  await passTime(70 * MINUTE);
  assert.equal((await readState()).HC.on, true);
  assert.ok(isSubjectMailed(/still under maintenance/));
  ok(await press("reopen", await shown("HC")));
  await passTime(2 * MINUTE);
  assert.ok(Object.values(await readState()).every((system) => !system.on));
  await passTime(DAY);
  assert.ok(Object.values(await readState()).every((system) => !system.on), "a used plan never comes back");
});

test("the plan stays out of the public answer until its notice day", async () => {
  ok(await plan(5 * DAY, 5 * DAY + HOUR));
  assert.equal((await readState()).HC.on, false);
  assert.ok(!JSON.stringify(await readState()).includes(at(5 * DAY)));
  await passTime(2 * DAY + MINUTE);
  const state = (await readState()).HC;
  assert.deepEqual([state.on, state.startsAt, state.announceFrom], [true, at(5 * DAY), at(2 * DAY)]);
  assert.equal((await readPage()).systems.find(({ code }) => code === "HC").isOn, false);
});

test("a changed plan keeps only its new time, and staff who were told follow it", async () => {
  ok(await plan(DAY, DAY + HOUR));
  const [first] = (await readPage()).plans;
  const before = (await readState()).HC;
  ok(await plan(6 * DAY, 6 * DAY + HOUR, { planId: first.id, version: first.version }));
  const state = (await readState()).HC;
  assert.deepEqual([state.startsAt, state.windowId], [at(6 * DAY), before.windowId], "at once, though the new notice day is later");
  assert.ok(state.changedAt > before.changedAt);
  assert.equal((await plan(2 * DAY, 2 * DAY + HOUR, { planId: first.id, version: first.version })).status, 409, "an old page cannot change it");
  await passTime(DAY + HOUR);
  assert.equal((await cardOf("HC")).isOn, false, "the old time closes nothing");
});

test("a cancelled plan closes nothing and is said to be off until its old start", async () => {
  ok(await plan(DAY, DAY + HOUR));
  const [made] = (await readPage()).plans;
  const before = (await readState()).HC;
  await passTime(MINUTE);
  assert.equal((await press("cancel-plan", { ...planRef(made), password: "zz wrong" })).status, 400);
  ok(await press("cancel-plan", planRef(made)));
  const state = (await readState()).HC;
  assert.deepEqual([state.on, state.cancelled], [false, { startsAt: at(DAY), expectedEndAt: at(DAY + HOUR) }]);
  assert.ok(state.changedAt > before.changedAt);
  await passTime(DAY + MINUTE);
  assert.deepEqual([(await readState()).HC.on, (await readState()).HC.cancelled, (await cardOf("HC")).isOn], [false, null, false]);
  assert.ok((await readState()).HC.changedAt >= state.changedAt, "the time of the last change never goes back");
  assert.deepEqual((await readActions()).slice(0, 2), ["plan_cancelled", "planned"]);
});

test("times that cannot be are refused, and so are plans of the same systems that overlap", async () => {
  const refusalOf = async (...request) => (await plan(...request)).body.error;
  assert.match(await refusalOf(-HOUR, HOUR), /at least 5 minutes from now/);
  assert.match(await refusalOf(2 * HOUR, HOUR), /after the start/);
  assert.match(await refusalOf(31 * DAY, 31 * DAY + HOUR), /30 days/);
  assert.match(await refusalOf(DAY, 3 * DAY), /24 hours/);
  assert.match(await refusalOf(DAY, DAY + HOUR, { systems: ["HK"] }), /not covered yet/);
  ok(await plan(DAY, DAY + HOUR));
  assert.match(await refusalOf(DAY + 30 * MINUTE, DAY + 90 * MINUTE, { systems: ["CONNECT"] }), /another plan: Houzs ERP, Tue 5 Jan, 2:00 pm to 3:00 pm\. Move or cancel/);
  ok(await plan(DAY + HOUR, DAY + 2 * HOUR, { systems: ["CONNECT"] }));
  assert.equal((await readPage()).plans.length, 2);
});

test("the same press sent twice makes one plan and one closing", async () => {
  const planId = crypto.randomUUID();
  ok(await plan(DAY, DAY + HOUR, { planId }));
  ok(await plan(DAY, DAY + HOUR, { planId }));
  assert.equal((await readPage()).plans.length, 1);
  const pressId = crypto.randomUUID();
  ok(await closeNow({ pressId }));
  const windowId = (await readState()).HC.windowId;
  assert.equal((await closeNow({ pressId })).status, 409);
  assert.equal((await readState()).HC.windowId, windowId);
});

test("bad times need an extra tick, checked by the server", async () => {
  // 10 pm to 1 am, over the stock close.
  const refused = await plan(8 * HOUR, 11 * HOUR);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /stock close at 12:05 am/);
  assert.equal((await readPage()).plans.length, 0);
  ok(await plan(8 * HOUR, 11 * HOUR, { isBadTimeAccepted: true }));
  ok(await plan(3 * HOUR, 4 * HOUR, { systems: ["HC-TEST"] }));
});

test("starting a plan early uses it up and keeps its length", async () => {
  ok(await plan(DAY, DAY + 2 * HOUR, { opensItself: true }));
  const [made] = (await readPage()).plans;
  ok(await press("close", { pressId: crypto.randomUUID(), when: "now", ...planRef(made) }));
  const state = (await readState()).HC;
  assert.deepEqual([state.startsAt, state.expectedEndAt, state.note.en], [at(0), at(2 * HOUR), "Upgrade"]);
  assert.equal((await cardOf("HC")).opensItself, true);
  assert.equal((await readPage()).plans.length, 0);
  assert.equal((await press("close", { pressId: crypto.randomUUID(), when: "now", ...planRef(made) })).status, 409);
});

test("stopping a plan in its last 15 minutes uses it up and says that it is off", async () => {
  ok(await plan(20 * MINUTE, 80 * MINUTE));
  await passTime(10 * MINUTE);
  ok(await press("reopen", await shown("HC")));
  const state = await readState();
  assert.deepEqual([state.HC.on, state.CONNECT.on, state.HC.cancelled.startsAt], [false, false, at(20 * MINUTE)]);
  await passTime(HOUR);
  assert.equal((await readState()).HC.on, false);
  assert.ok((await readActions()).includes("cancelled"));
});

test("an old page cannot open a newer maintenance", async () => {
  ok(await closeNow());
  const old = await shown("HC");
  await passTime(5 * MINUTE);
  ok(await press("reopen", old));
  await passTime(2 * MINUTE);
  ok(await closeNow());
  const refused = await press("reopen", old);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error, /changed since your page was loaded/);
  assert.equal((await readState()).HC.on, true);
});

test("open by itself: a warning 10 minutes before, then the ERP and after it Connect, once all is healthy", async () => {
  ok(await closeNow({ opensItself: true }));
  await passTime(21 * MINUTE);
  assert.ok(isSubjectMailed(/opens by itself at 2:30 pm, even if the work is not finished.*Keep it closed/));
  await passTime(8 * MINUTE);
  assert.equal((await readState()).HC.on, true, "not a minute early");
  await passTime(4 * MINUTE);
  const state = await readState();
  assert.deepEqual([state.HC.on, state.CONNECT.on], [false, false]);
  assert.ok(Date.parse(state.CONNECT.endedAt) > Date.parse(state.HC.endedAt), "Connect after the ERP");
  const actions = await readActions();
  assert.ok(actions.indexOf("opened_after") < actions.indexOf("opened_itself"));
});

test("open by itself: with a silent database it stays closed and the owners hear it within two minutes", async () => {
  ok(await closeNow({ opensItself: true }));
  await passTime(25 * MINUTE);
  brokenDatabases.add("HC");
  await passTime(7 * MINUTE);
  const card = await cardOf("HC");
  assert.deepEqual([card.isOn, card.opensItself, card.couldNotOpen.why], [true, false, "the database gives no answer"]);
  assert.ok(Date.parse(card.couldNotOpen.at) <= NOON + 32 * MINUTE);
  const told = mails.filter((mail) => /did not open by itself/.test(mail.text));
  assert.equal(told.length, 2, "the owner and the alarm address, once each");
  assert.equal((await hub.sql`SELECT 1 FROM meeting_notifications WHERE text LIKE '%did not open by itself%'`).length, 1);
  brokenDatabases.clear();
  await passTime(HOUR);
  assert.equal((await readState()).HC.on, true, "from now on a person decides");
});

test("open by itself: when only Connect is not healthy, the message names both", async () => {
  ok(await closeNow({ opensItself: true }));
  brokenDatabases.add("CONNECT");
  await passTime(34 * MINUTE);
  const state = await readState();
  assert.deepEqual([state.HC.on, state.CONNECT.on], [false, true]);
  assert.ok(isSubjectMailed(/Houzs ERP is open\. Houzs Connect did not open by itself/));
  ok(await press("reopen", await shown("CONNECT")));
  assert.equal((await readState()).CONNECT.on, false);
});

test("keep it closed takes the choice back, and the end reminder comes instead", async () => {
  ok(await closeNow({ opensItself: true }));
  await passTime(25 * MINUTE);
  ok(await press("ending", { ...(await shown("HC")), opensItself: false }));
  await passTime(10 * MINUTE);
  assert.equal((await readState()).HC.on, true);
  assert.ok(isSubjectMailed(/the expected end is now/));
  assert.ok((await readActions()).includes("will_wait"));
});

test("longer and shorter: same window, still confirmed closed, for every system of it", async () => {
  ok(await closeNow());
  await passTime(5 * MINUTE);
  const before = await readState();
  assert.equal((await cardOf("HC")).isSafe, true);
  ok(await press("change-end", { ...(await shown("HC")), minutes: 30 }));
  let state = await readState();
  assert.deepEqual([state.HC.expectedEndAt, state.CONNECT.expectedEndAt, state["2990"].expectedEndAt], [at(HOUR), at(HOUR), at(HOUR)]);
  assert.deepEqual([state.HC.windowId, state.HC.serverClosesAt], [before.HC.windowId, before.HC.serverClosesAt]);
  assert.ok(state.HC.changedAt > before.HC.changedAt);
  assert.equal((await cardOf("HC")).isSafe, true);
  await passTime(75 * MINUTE);
  ok(await press("change-end", { ...(await shown("HC")), minutes: 30 }));
  state = await readState();
  assert.equal(state.HC.expectedEndAt, at(110 * MINUTE), "already late: counted from now");
  ok(await press("change-end", { ...(await shown("HC")), expectedEndAt: at(90 * MINUTE) }));
  assert.equal((await readState()).HC.expectedEndAt, at(90 * MINUTE));
  assert.equal((await press("change-end", { ...(await shown("HC")), expectedEndAt: at(0) })).status, 409);
});

test("more time into clock-out hours needs the tick, and into the next plan is refused with its name", async () => {
  ok(await closeNow({ expectedMinutes: 150 }));
  const more = await press("change-end", { ...(await shown("HC")), minutes: 60 });
  assert.match(more.body.error, /clock out/);
  ok(await press("change-end", { ...(await shown("HC")), minutes: 60, isBadTimeAccepted: true }));
  ok(await plan(8 * HOUR, 9 * HOUR));
  assert.match((await press("change-end", { ...(await shown("HC")), expectedEndAt: at(8 * HOUR + 30 * MINUTE), isBadTimeAccepted: true })).body.error, /another plan: Houzs ERP, 10:00 pm to 11:00 pm/);
});

test("closing now for longer than the time to the next plan is refused", async () => {
  ok(await plan(2 * HOUR, 150 * MINUTE));
  assert.match((await closeNow({ expectedMinutes: 170 })).body.error, /runs into another plan/);
  ok(await closeNow({ expectedMinutes: 60 }));
});

test("a plan whose start comes while the system is still closed is skipped and the owners are told", async () => {
  ok(await plan(HOUR, 90 * MINUTE));
  ok(await closeNow({ expectedMinutes: 30 }));
  const windowId = (await readState()).HC.windowId;
  await passTime(61 * MINUTE);
  assert.equal((await readPage()).plans.length, 0);
  assert.equal((await readState()).HC.windowId, windowId);
  assert.ok(isSubjectMailed(/did not start\. Houzs ERP was still closed/));
  assert.ok((await readActions()).includes("plan_skipped"));
});

test("an emergency opening holds back the plans of the next 24 hours, leaves later ones, and tells the owners", async () => {
  ok(await plan(5 * HOUR + 30 * MINUTE, 6 * HOUR, { isBadTimeAccepted: true }));
  ok(await plan(2 * DAY, 2 * DAY + HOUR));
  ok(await closeNow());
  const use = () => hub.request("/api/system-upgrade/emergency", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "ZZTEST", systems: "all" }) });
  const used = await use();
  assert.equal(used.status, 200);
  assert.equal(used.body.heldBack, 1);
  await passTime(7 * HOUR);
  assert.equal((await cardOf("HC")).isOn, false);
  assert.ok(isSubjectMailed(/emergency code was used.*Held back/));
  assert.deepEqual((await readPage()).plans.map((kept) => kept.startsAt), [at(2 * DAY)], "the held back one is gone after its time");
  assert.equal((await readState()).HC.startsAt, at(2 * DAY));
});

test("the emergency code holds back a plan also when nothing is closed yet, and saving the plan again brings it back", async () => {
  ok(await plan(HOUR, 2 * HOUR));
  const [first] = (await readPage()).plans;
  const use = () => hub.request("/api/system-upgrade/emergency", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "ZZTEST", systems: "all" }) });
  assert.equal((await use()).body.heldBack, 1);
  assert.equal((await readState()).HC.cancelled.startsAt, at(HOUR));
  assert.equal((await use()).status, 409, "nothing left to do");
  const [held] = (await readPage()).plans;
  assert.ok(held.heldBackAt);
  const old = await press("close", { pressId: crypto.randomUUID(), when: "now", planId: held.id, version: first.version });
  assert.equal(old.status, 409, "a page from before the emergency cannot start it");
  ok(await plan(HOUR, 2 * HOUR, { planId: held.id, version: held.version }));
  await passTime(62 * MINUTE);
  assert.equal((await cardOf("HC")).isOn, true);
});

test("a system that is not ready is not closed, and a plan does not start for it", async () => {
  ok(await plan(2 * HOUR, 150 * MINUTE));
  fake.more.CONNECT = { ready: false, missing: ["The key for kept messages is not set."] };
  await fake.store.askAllSystems();
  const refused = await closeNow();
  assert.match(refused.body.error, /Houzs Connect is not ready to be closed\. The key for kept messages is not set\./);
  assert.deepEqual((await cardOf("HC")).notReady, { name: "Houzs Connect", missing: ["The key for kept messages is not set."] });
  await passTime(106 * MINUTE);
  await fake.store.sendDueNotices();
  assert.ok(isSubjectMailed(/will not start unless this is put right: Houzs Connect is not ready/));
  assert.equal((await readState()).HC.on, false, "withdrawn 15 minutes before, so no system closes by itself");
  await passTime(20 * MINUTE);
  assert.equal((await readState()).HC.on, false);
  assert.ok(isSubjectMailed(/did not start\. Houzs Connect is not ready/));
});

test("closing and planning a live system need an emergency code first, a test copy does not", async () => {
  await fake.storage.put("emergency", undefined);
  assert.match((await closeNow()).body.error, /emergency code first/);
  assert.match((await plan(DAY, DAY + HOUR)).body.error, /emergency code first/);
  ok(await closeNow({ systems: ["HC-TEST"] }));
});

test("a start the hub missed still gives staff five minutes, and one that is over is skipped", async () => {
  ok(await plan(HOUR, 3 * HOUR));
  ok(await plan(4 * HOUR, 5 * HOUR, { systems: ["HC-TEST"] }));
  mock.timers.setTime(NOON + 70 * MINUTE);
  await fake.store.alarm();
  assert.equal((await readState()).HC.startsAt, at(75 * MINUTE));
  mock.timers.setTime(NOON + 6 * HOUR);
  await fake.store.alarm();
  assert.equal((await readState())["HC-TEST"].on, false);
  assert.ok(isSubjectMailed(/hub was not reachable/));
});

test("a hub that was away over a start it had begun warns staff again instead of closing them at once", async () => {
  ok(await plan(20 * MINUTE, 80 * MINUTE));
  await passTime(10 * MINUTE);
  const before = (await readState()).HC;
  assert.deepEqual([before.on, before.startsAt], [true, at(20 * MINUTE)]);
  // Away from 10 minutes before the start: the systems stay open. The first question after it may come from a system.
  mock.timers.setTime(NOON + 40 * MINUTE);
  const state = await readState();
  for (const code of ["HC", "CONNECT", "2990"]) assert.deepEqual([state[code].on, state[code].startsAt, state[code].expectedEndAt], [true, at(45 * MINUTE), at(80 * MINUTE)], code);
  assert.equal(state.HC.windowId, before.windowId);
  assert.ok(state.HC.changedAt > before.changedAt);
  await passTime(10 * MINUTE);
  assert.equal((await readState()).HC.startsAt, at(45 * MINUTE), "once, not again and again");
  assert.equal((await cardOf("HC")).isSafe, true);
  assert.equal((await readActions()).filter((action) => action === "warned_again").length, 1);
  assert.ok(isSubjectMailed(/Staff are warned again, and it closes at 2:45 pm/));
});

test("a hub that was away until the maintenance was over opens the system and tells the owners", async () => {
  ok(await plan(20 * MINUTE, 80 * MINUTE));
  await passTime(10 * MINUTE);
  mock.timers.setTime(NOON + 78 * MINUTE);
  await fake.store.alarm();
  const state = await readState();
  assert.ok(["HC", "CONNECT", "2990"].every((code) => !state[code].on));
  assert.ok((await readActions()).includes("plan_skipped"));
  await passTime(5 * MINUTE);
  assert.ok(isSubjectMailed(/did not start\. The hub was not reachable/));
});

test("a hub that went away just before the start, or while closed, changes nothing: the systems closed on time", async () => {
  ok(await plan(20 * MINUTE, 80 * MINUTE));
  await passTime(17 * MINUTE);
  mock.timers.setTime(NOON + 40 * MINUTE);
  assert.equal((await readState()).HC.startsAt, at(20 * MINUTE));
  await passTime(5 * MINUTE);
  mock.timers.setTime(NOON + 70 * MINUTE);
  assert.equal((await readState()).HC.startsAt, at(20 * MINUTE));
  assert.ok(!(await readActions()).includes("warned_again"));
});

test("the owners are reminded a day and an hour before, by the new time after a change", async () => {
  ok(await plan(2 * DAY, 2 * DAY + HOUR));
  const round = () => fake.store.sendDueNotices();
  const count = () => mails.filter((mail) => /planned from/.test(mail.text)).length;
  await passTime(DAY - MINUTE);
  await round();
  assert.equal(count(), 0);
  await passTime(2 * MINUTE);
  await round();
  await round();
  assert.equal(count(), 2, "two addresses, once");
  await passTime(23 * HOUR);
  await round();
  assert.equal(count(), 4);
});

test("forced open on a server shows on the card and is told, instead of a system that has not confirmed", async () => {
  ok(await closeNow());
  fake.more.HC = { state: "open", forcedOpen: true, forcedOpenUntil: at(5 * HOUR) };
  await passTime(10 * MINUTE);
  const card = await cardOf("HC");
  assert.deepEqual([card.isForcedOpen, card.forcedOpenUntil, card.isSafe], [true, at(5 * HOUR), false]);
  assert.ok(isSubjectMailed(/forced open by its own server setting/));
  assert.ok(!isSubjectMailed(/Houzs ERP.*has not confirmed that it is closed/));
});

test("waiting messages are counted while closed, never as zero when they cannot be, and the history says when all are in", async () => {
  ok(await closeNow());
  await passTime(10 * MINUTE);
  fake.more.CONNECT = { held: 6 };
  await passTime(2 * MINUTE);
  assert.equal((await cardOf("CONNECT")).held, 6);
  fake.more.CONNECT = { held: null, failed: null };
  await passTime(2 * MINUTE);
  const card = await cardOf("CONNECT");
  assert.deepEqual([card.held, card.hasCounts], [6, false]);
  fake.more.CONNECT = { held: 6 };
  ok(await press("reopen", await shown("HC")));
  await passTime(2 * MINUTE);
  fake.more.CONNECT = { held: 0 };
  await passTime(MINUTE);
  const { entries } = (await hub.byHand("admin", "GET", `${PAGE}/history`)).body;
  assert.equal(entries.find((entry) => entry.action === "messages_in")?.why, "All 6 waiting messages are in");
});

test("before opening by hand the page can ask whether the database answers", async () => {
  const ask = async () => (await hub.byHand("admin", "GET", `${PAGE}/database?system=HC`)).body.isAnswering;
  assert.equal(await ask(), true);
  brokenDatabases.add("HC");
  assert.equal(await ask(), false);
  ok(await closeNow());
  ok(await press("reopen", await shown("HC")));
});

test("the test copies go through the whole order too: Connect waits for the ERP", async () => {
  ok(await closeNow({ systems: ["HC-TEST"] }));
  await passTime(5 * MINUTE);
  assert.equal((await cardOf("HC-TEST")).isSafe, true);
  ok(await press("reopen", await shown("HC-TEST")));
  assert.equal((await readState())["CONNECT-TEST"].on, true);
  const waiting = await cardOf("CONNECT-TEST");
  assert.deepEqual([waiting.waitsForName, waiting.isSafe], ["Houzs ERP test copy", false], "the ERP is back on that database, so nobody may start work on it");
  await passTime(MINUTE);
  assert.equal((await readState())["CONNECT-TEST"].on, false);
});

test("when the ERP opened by itself and then says nothing, Connect stays closed, the owners hear of both, and keep it closed is kept", async () => {
  ok(await closeNow({ opensItself: true }));
  await passTime(30 * MINUTE + 25_000);
  assert.deepEqual([(await readState()).HC.on, (await cardOf("CONNECT")).waitsForName], [false, "Houzs ERP"]);
  silent.add("HC");
  await passTime(10 * MINUTE);
  await fake.store.sendDueNotices();
  assert.ok(isSubjectMailed(/Houzs ERP: was opened again but has not confirmed it/));
  assert.ok(isSubjectMailed(/Houzs Connect: still under maintenance/));
  ok(await press("ending", { ...(await shown("CONNECT")), opensItself: false }));
  silent.delete("HC");
  await fake.store.askAllSystems();
  await passTime(5 * MINUTE);
  assert.equal((await readState()).CONNECT.on, true);
  ok(await press("reopen", await shown("CONNECT")));
  assert.equal((await readState()).CONNECT.on, false);
});

test("that work may have begun is still said when the upgrade takes Safe to start away", async () => {
  ok(await closeNow());
  await passTime(5 * MINUTE);
  const { workSince } = await cardOf("HC");
  assert.ok(workSince);
  fake.more.HC = { covered: false };
  await passTime(2 * MINUTE);
  const card = await cardOf("HC");
  assert.deepEqual([card.isSafe, card.workSince], [false, workSince]);
});
