import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppRoutes } from "./support/load-app.mjs";

await loadAppRoutes();
const rules = await import("../src/services/maintenance/switch-rules.ts");
const { listDueNotices } = await import("../src/services/maintenance/due-notices.ts");
const { MAINTENANCE_SYSTEMS, listCoveredCodes } = await import("../src/services/maintenance/systems.ts");
const { buildOverview } = await import("../src/services/maintenance/overview.ts");
const { makeEmergencyCode, makeTesterCode, hashEmergencyCode } = await import("../src/services/maintenance/codes.ts");
const { listOwnerIds } = await import("../src/services/maintenance/owners.ts");

const MINUTE = 60_000;
const NOW = Date.parse("2027-01-04T02:00:00.000Z");
const joined = Object.fromEntries(MAINTENANCE_SYSTEMS.map(({ code }) => [code, { ...rules.EMPTY_CHECK, isJoined: true, isReady: true }]));
const press = (changes = {}) => ({ codes: ["HC"], isNow: false, expectedMinutes: 30, note: "Upgrade", opensItself: false, testerHash: "aa", windowId: "w1", by: "ZZTEST", ...changes });
const closed = (changes, nowMs = NOW, switches = {}) => rules.planClose(switches, joined, {}, press(changes), nowMs).switches;
const answer = (state, changedAt = null, more = {}) => ({ url: "https://zz.example", state, changedAt, held: 0, failed: 0, isReady: true, missing: [], isForcedOpen: false, forcedOpenUntil: null, isWrong: false, ...more });
// Three rounds of answers, ten seconds apart.
const askThrice = (check, entry, answers, fromMs) => [0, 1, 2].reduce((current, round) => rules.noteAnswers(current, entry, answers, fromMs + round * 10_000), check);

test("closing starts in five minutes or now, and the server always follows 90 seconds later", () => {
  const soon = closed().HC;
  assert.equal(soon.startsAt, new Date(NOW + 5 * MINUTE).toISOString());
  assert.equal(Date.parse(soon.serverClosesAt) - Date.parse(soon.startsAt), 90_000);
  assert.equal(Date.parse(soon.expectedEndAt) - Date.parse(soon.startsAt), 30 * MINUTE);
  const atOnce = closed({ isNow: true }).HC;
  assert.equal(atOnce.startsAt, new Date(NOW).toISOString());
  assert.equal(Date.parse(atOnce.serverClosesAt) - NOW, 90_000);
});

test("the ERP takes the 2990 POS and Connect with it, in one window; the others close alone", () => {
  const switches = closed();
  assert.deepEqual(Object.keys(switches).sort(), ["2990", "CONNECT", "HC"]);
  assert.equal(new Set(Object.values(switches).map((entry) => entry.windowId)).size, 1);
  assert.deepEqual(Object.keys(closed({ codes: ["CONNECT"] })), ["CONNECT"]);
  assert.deepEqual(Object.keys(closed({ codes: ["HC-TEST"] })).sort(), ["2990-TEST", "CONNECT-TEST", "HC-TEST"]);
  assert.deepEqual(listCoveredCodes("HK"), ["HK"]);
});

test("a system that is not covered, follows another, or is closed already cannot be switched", () => {
  assert.match(rules.planClose({}, {}, {}, press(), NOW).refusal, /not covered yet/);
  assert.match(rules.planClose({}, joined, {}, press({ codes: ["2990"] }), NOW).refusal, /together with Houzs ERP/);
  assert.match(rules.planClose(closed(), joined, {}, press(), NOW).refusal, /already/);
  assert.ok(rules.planClose({}, joined, {}, press({ codes: [] }), NOW).refusal);
  assert.ok(rules.planClose({}, joined, {}, press({ codes: ["NOPE"] }), NOW).refusal);
});

test("the time of a change never goes back, also when the clock does", () => {
  const first = closed({ codes: ["HK"] });
  const second = rules.planClose(first, joined, {}, press({ codes: ["HR"] }), NOW - 60 * MINUTE).switches;
  assert.equal(second.HR.changedAt, first.HK.changedAt + 1);
  const opened = rules.planReopen(second, joined, {}, ["HK"], "ZZTEST", NOW - 90 * MINUTE).switches;
  assert.equal(opened.HK.changedAt, second.HR.changedAt + 1);
});

test("everyone can read the state, and it holds nothing but what the systems need", () => {
  const state = rules.listPublicState(closed(), {}, NOW);
  assert.deepEqual(Object.keys(state).sort(), MAINTENANCE_SYSTEMS.map(({ code }) => code).sort());
  assert.deepEqual(Object.keys(state.HC), ["changedAt", "on", "windowId", "startsAt", "serverClosesAt", "expectedEndAt", "endedAt", "note", "testerHash", "announceFrom", "cancelled"]);
  assert.equal(state.HK.on, false);
  assert.equal(state.HK.changedAt, 0);
});

test("opening the ERP keeps Connect closed until the ERP says it is open", () => {
  const closedAt = closed({ isNow: true });
  const openMs = NOW + 20 * MINUTE;
  const opened = rules.planReopen(closedAt, joined, {}, ["HC"], "ZZTEST", openMs).switches;
  assert.equal(opened.HC.on, false);
  assert.equal(opened["2990"].on, false);
  assert.equal(opened.CONNECT.on, true);
  assert.equal(opened.CONNECT.waitsFor, "HC");
  assert.deepEqual(rules.openWaiting(opened, joined, {}, openMs).openedCodes, []);
  const heard = askThrice(joined.HC, opened.HC, [answer("open", opened.HC.changedAt)], openMs);
  const done = rules.openWaiting(opened, { ...joined, HC: heard }, {}, openMs + 30_000);
  assert.deepEqual(done.openedCodes, ["CONNECT"]);
  assert.equal(done.switches.CONNECT.on, false);
  assert.ok(done.switches.CONNECT.changedAt > opened.HC.changedAt);
});

test("Connect cannot be opened while the ERP is closed, but can be when the ERP is open and silent", () => {
  const closedAt = closed({ isNow: true });
  assert.match(rules.planReopen(closedAt, joined, {}, ["CONNECT"], "ZZTEST", NOW).refusal, /Open Houzs ERP first/);
  const opened = rules.planReopen(closedAt, joined, {}, ["HC"], "ZZTEST", NOW + 20 * MINUTE).switches;
  assert.equal(rules.planReopen(opened, joined, {}, ["CONNECT"], "ZZTEST", NOW + 21 * MINUTE).switches.CONNECT.on, false);
});

test("stopping before the start opens everything at once, and so does a pair that is not covered", () => {
  const cancelled = rules.planReopen(closed(), joined, {}, ["HC"], "ZZTEST", NOW + MINUTE).switches;
  assert.equal(cancelled.CONNECT.on, false);
  const alone = rules.planReopen(closed({ isNow: true }), { HC: joined.HC }, {}, ["HC"], "ZZTEST", NOW + 20 * MINUTE).switches;
  assert.equal(alone.CONNECT.on, false);
});

test("stopping an ERP press leaves Connect closed when it was closed on its own before", () => {
  const connectAlone = closed({ codes: ["CONNECT"], isNow: true, windowId: "w0" });
  const both = closed({}, NOW + 10 * MINUTE, connectAlone);
  assert.equal(both.CONNECT.startsAt, connectAlone.CONNECT.startsAt);
  const stop = (codes) => rules.planReopen(both, joined, {}, codes, "ZZTEST", NOW + 12 * MINUTE).switches;
  assert.deepEqual([stop(["HC"]).HC.on, stop(["HC"]).CONNECT.on], [false, true]);
  assert.equal(stop(["HC", "CONNECT"]).CONNECT.on, false, "asked for by name");
});

test("a pair that never had the switch is not chased for an answer", () => {
  const switches = closed({ isNow: true });
  const serverMs = Date.parse(switches.HC.serverClosesAt);
  const shut = askThrice(joined.HC, switches.HC, [answer("closed")], serverMs);
  assert.deepEqual(listDueNotices({ switches: switches, checks: { HC: shut }, plans: [] }, {}, serverMs + 6 * MINUTE), []);
});

test("closed is believed after three right answers from every address, and not before the server closes", () => {
  const entry = closed({ isNow: true }).HC;
  const after = Date.parse(entry.serverClosesAt);
  const good = [answer("closed", entry.changedAt), answer("closed", entry.changedAt)];
  assert.equal(rules.isConfirmed(entry, askThrice(joined.HC, entry, good, NOW)), false);
  assert.equal(rules.isConfirmed(entry, askThrice(joined.HC, entry, [good[0], answer("open")], after)), false);
  assert.equal(rules.isConfirmed(entry, askThrice(joined.HC, entry, [answer("closed", entry.changedAt - 1)], after)), false);
  const confirmed = askThrice(joined.HC, entry, good, after);
  assert.equal(rules.isConfirmed(entry, confirmed), true);
  const quick = [0, 1, 2].reduce((check, round) => rules.noteAnswers(check, entry, good, after + round * 100), joined.HC);
  assert.equal(rules.isConfirmed(entry, quick), false, "answers of the same second count as one");
  assert.equal(rules.isConfirmed(entry, rules.noteAnswers(confirmed, entry, [answer(null)], after + MINUTE)), true, "silence takes nothing back");
  assert.equal(rules.isConfirmed(entry, rules.noteAnswers(confirmed, entry, [answer("open")], after + MINUTE)), false, "an open answer does");
  const replaced = rules.noteAnswers(confirmed, entry, [good[0], answer(null, null, { isWrong: true })], after + MINUTE);
  assert.equal(rules.isConfirmed(entry, replaced), false, "so does a server that lost the switch in the upgrade");
  assert.deepEqual(listDueNotices({ switches: { HC: entry }, checks: { HC: replaced }, plans: [] }, {}, after + 5 * MINUTE).map(({ key }) => key.split(":")[0]), ["unconfirmed"]);
});

test("a system is covered once every address answers, and no longer when one turns out to be something else", () => {
  const heard = rules.noteAnswers(rules.EMPTY_CHECK, rules.EMPTY_ENTRY, [answer("open"), answer(null)], NOW);
  assert.equal(heard.isJoined, false);
  const covered = rules.noteAnswers(heard, rules.EMPTY_ENTRY, [answer("open"), answer("open")], NOW);
  assert.equal(covered.isJoined, true);
  assert.equal(rules.noteAnswers(covered, rules.EMPTY_ENTRY, [answer(null), answer(null)], NOW).isJoined, true);
  assert.equal(rules.noteAnswers(covered, rules.EMPTY_ENTRY, [answer(null, null, { isWrong: true }), answer("open")], NOW).isJoined, false);
});

test("a rehearsal is recorded when a system was found closed and then found open again", () => {
  const entry = closed({ codes: ["HK"], isNow: true }).HK;
  const after = Date.parse(entry.serverClosesAt);
  const shut = askThrice(joined.HK, entry, [answer("closed")], after);
  assert.equal(shut.rehearsedAt, null);
  const opened = rules.planReopen({ HK: entry }, joined, {}, ["HK"], "ZZTEST", after + MINUTE).switches.HK;
  assert.ok(askThrice(shut, opened, [answer("open", opened.changedAt)], after + 2 * MINUTE).rehearsedAt);
  assert.equal(askThrice(joined.HK, opened, [answer("open", opened.changedAt)], after + 2 * MINUTE).rehearsedAt, null, "never seen closed, so nothing was rehearsed");
});

test("safe to start needs every system of the press, and two more minutes", () => {
  const switches = closed({ isNow: true });
  const serverMs = Date.parse(switches.HC.serverClosesAt);
  const shut = Object.fromEntries(["HC", "CONNECT", "2990"].map((code) => [code, askThrice(joined[code], switches[code], [answer("closed")], serverMs)]));
  const readErp = (checks, nowMs) => buildOverview(switches, checks, nowMs).find(({ code }) => code === "HC");
  assert.equal(readErp(shut, serverMs + MINUTE).isSafe, false);
  assert.equal(readErp(shut, serverMs + 2 * MINUTE).isSafe, true);
  const withoutConnect = readErp({ ...shut, CONNECT: joined.CONNECT }, serverMs + 9 * MINUTE);
  assert.equal(withoutConnect.isSafe, false);
  assert.deepEqual(withoutConnect.openStill, ["Houzs Connect"]);
  const connect = buildOverview(switches, { ...shut, HC: joined.HC }, serverMs + 9 * MINUTE).find(({ code }) => code === "CONNECT");
  assert.deepEqual([connect.isSafe, connect.openStill], [false, ["Houzs ERP"]], "same database, so not before the ERP");
});

test("alarms are quiet from the start until 15 minutes after the reopening", () => {
  const entry = closed({ codes: ["CARRES"] }).CARRES;
  assert.equal(rules.isQuiet(entry, NOW + 4 * MINUTE), false);
  assert.deepEqual(rules.listQuietCodes({ CARRES: entry }, NOW + 6 * MINUTE), ["CARRES", "CPOS"]);
  const opened = rules.planReopen({ CARRES: entry }, joined, {}, ["CARRES"], "ZZTEST", NOW + 30 * MINUTE).switches.CARRES;
  assert.equal(rules.isQuiet(opened, NOW + 44 * MINUTE), true);
  assert.equal(rules.isQuiet(opened, NOW + 46 * MINUTE), false);
  const cancelled = rules.planReopen({ CARRES: entry }, joined, {}, ["CARRES"], "ZZTEST", NOW + MINUTE).switches.CARRES;
  assert.equal(rules.isQuiet(cancelled, NOW + 6 * MINUTE), false, "it never started");
});

test("reminders: at the expected end, then every half hour, once for the whole press", () => {
  const switches = closed({ isNow: true });
  const shut = Object.fromEntries(["HC", "CONNECT", "2990"].map((code) => [code, askThrice(joined[code], switches[code], [answer("closed")], Date.parse(switches.HC.serverClosesAt))]));
  const endMs = NOW + 30 * MINUTE;
  assert.deepEqual(listDueNotices({ switches: switches, checks: shut, plans: [] }, {}, endMs - MINUTE), []);
  const [first, ...others] = listDueNotices({ switches: switches, checks: shut, plans: [] }, {}, endMs);
  assert.equal(others.length, 0);
  assert.equal(first.system, "Houzs ERP");
  assert.match(first.what, /Open it on the Maintenance page/);
  const told = { [first.key]: endMs };
  assert.equal(listDueNotices({ switches: switches, checks: shut, plans: [] }, told, endMs + 25 * MINUTE).length, 0);
  assert.equal(listDueNotices({ switches: switches, checks: shut, plans: [] }, told, endMs + 30 * MINUTE - 5_000).length, 1, "the timer is never on the exact second");
});

test("reminders: not confirmed closed, not confirmed open, stuck and failed things", () => {
  const entry = closed({ codes: ["HK"], isNow: true }).HK;
  const serverMs = Date.parse(entry.serverClosesAt);
  const say = (switches, checks, nowMs) => listDueNotices({ switches: switches, checks: checks, plans: [] }, {}, nowMs).map(({ key }) => key.split(":")[0]);
  assert.deepEqual(say({ HK: entry }, joined, serverMs + 4 * MINUTE), []);
  assert.deepEqual(say({ HK: entry }, joined, serverMs + 5 * MINUTE), ["unconfirmed"]);
  const opened = rules.planReopen({ HK: entry }, joined, {}, ["HK"], "ZZTEST", serverMs + 6 * MINUTE).switches.HK;
  const openMs = Date.parse(opened.endedAt);
  assert.deepEqual(say({ HK: opened }, joined, openMs + 5 * MINUTE), ["notopen"]);
  const waiting = askThrice(joined.HK, opened, [answer("open", null, { held: 3 })], openMs);
  assert.deepEqual(say({ HK: opened }, { HK: waiting }, openMs + 14 * MINUTE), []);
  assert.deepEqual(say({ HK: opened }, { HK: waiting }, openMs + 15 * MINUTE), ["held"]);
  const moving = rules.noteAnswers(waiting, opened, [answer("open", null, { held: 1 })], openMs + 10 * MINUTE);
  assert.deepEqual(say({ HK: opened }, { HK: moving }, openMs + 15 * MINUTE), [], "they are being put back");
  assert.deepEqual(say({ HK: opened }, { HK: askThrice(joined.HK, opened, [answer("open", null, { failed: 1 })], openMs) }, openMs + MINUTE), ["failed"]);
  const words = (more) => listDueNotices({ switches: { HK: opened }, checks: { HK: askThrice(joined.HK, opened, [answer("open", null, more)], openMs) }, plans: [] }, {}, openMs + 15 * MINUTE).map(({ what }) => what.split(" from")[0]);
  assert.deepEqual([words({ held: 1 }), words({ held: 2 }), words({ failed: 1 }), words({ failed: 2 })], [["1 message"], ["2 messages"], ["1 message"], ["2 messages"]]);
});

test("codes: long, kept only as a hash, and the emergency one forgives how it is typed", async () => {
  const tester = await makeTesterCode();
  assert.match(tester.code, /^[0-9a-f]{32}$/);
  assert.match(tester.hash, /^[0-9a-f]{64}$/);
  const emergency = await makeEmergencyCode();
  assert.match(emergency.code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  const sloppy = ` ${emergency.code.toLowerCase().replaceAll("-", " ").replaceAll("0", "o").replaceAll("1", "l")} `;
  assert.equal(await hashEmergencyCode(sloppy), emergency.hash);
  assert.notEqual(emergency.hash, (await makeEmergencyCode()).hash);
});

test("no setting means no owners", () => {
  assert.deepEqual(listOwnerIds({}), []);
  assert.deepEqual(listOwnerIds({ MAINTENANCE_OWNERS: " 7, x,, 9,-1" }), [7, 9]);
});

test("what a system answers about itself: its switch turned off is not covered, and a count it cannot read is unknown", async (t) => {
  const { askSystem } = await import("../src/services/maintenance/ask-systems.ts");
  const overrides = JSON.stringify({ HC: ["https://zz.example/status"] });
  let body = {};
  t.mock.method(globalThis, "fetch", async () => Response.json(body));
  const ask = async (next) => {
    body = next;
    return (await askSystem("HC", overrides))[0];
  };
  const off = await ask({ state: "open", covered: false, changedAt: null });
  assert.deepEqual([off.state, off.isWrong], [null, true]);
  const on = await ask({ state: "open", covered: true, changedAt: 5, held: 3, failed: 1 });
  assert.deepEqual([on.state, on.changedAt, on.held, on.failed, on.isWrong], ["open", 5, 3, 1, false]);
  const uncounted = await ask({ state: "open", covered: true, changedAt: 5, held: null, failed: null });
  assert.deepEqual([uncounted.held, uncounted.failed], [null, null]);
  const kept = rules.noteAnswers({ ...rules.EMPTY_CHECK, held: 3, failed: 1 }, rules.entryOf({}, "HC"), [uncounted], NOW);
  assert.deepEqual([kept.held, kept.failed, kept.heldFellAt], [3, 1, 0]);
});
