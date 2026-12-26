// The optional second step at hub sign-in. Throwaway Postgres, ZZTEST people only.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { hashPassword } from "../src/services/crypto.ts";
import { computeCurrentCode, matchStep } from "../src/services/totp.ts";

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const PASSWORD = "zztest-Password-1";
const bobId = PEOPLE.it[0];
const adminId = PEOPLE.admin[0];
const realNow = Date.now;
let nowMs = realNow();
let hub;
let passwordHash;
let addressCount = 0;

before(async () => {
  hub = await startLiveHub();
  passwordHash = await hashPassword(PASSWORD);
});
after(async () => {
  Date.now = realNow;
  await hub?.stop();
});
beforeEach(async () => {
  // The clock the codes are read from, moved by the tests.
  nowMs = realNow();
  Date.now = () => nowMs;
  await hub.sql`DELETE FROM mcp_counters`;
  await hub.sql`DELETE FROM user_two_step`;
  await hub.sql`UPDATE users SET password_hash = ${passwordHash}, must_change_password = 0, failed_logins = 0, locked_until = NULL, active = 1 WHERE id IN (${bobId}, ${adminId})`;
});

const post = (path, body, cookie) =>
  hub.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "cf-connecting-ip": `203.0.113.${(addressCount += 1) % 250}`, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const signIn = (who = "it") => post("/api/v1/auth/login", { login: `zztest-${who}`, password: PASSWORD });
const enterCode = (challenge, code) => post("/api/v1/auth/login/code", { challenge, code });
const mine = (step, body, cookie) => post(`/api/v1/dev/me/two-step/${step}`, body, cookie);
const nextCode = () => { nowMs += 30_000; };
const ticket = async () => (await signIn()).body.challenge;

async function turnOn() {
  const { cookie } = await signIn();
  const { body: setup } = await mine("setup", { password: PASSWORD }, cookie);
  const { body } = await mine("enable", { code: await computeCurrentCode(setup.secret) }, cookie);
  nextCode();
  return { cookie, secret: setup.secret, recoveryCodes: body.recoveryCodes };
}

test("off: the password alone signs in", async () => {
  const reply = await signIn();
  assert.equal(reply.status, 200);
  assert.ok(reply.cookie);
});

test("until the table exists sign-in works as before, and it cannot be set up", async () => {
  await hub.sql`ALTER TABLE user_two_step RENAME TO zz_user_two_step`;
  try {
    const reply = await signIn();
    assert.ok(reply.cookie);
    assert.equal((await mine("setup", { password: PASSWORD }, reply.cookie)).status, 503);
  } finally {
    await hub.sql`ALTER TABLE zz_user_two_step RENAME TO user_two_step`;
  }
});

test("turning it on needs the password, then a code from the new key, and keeps only hashes", async () => {
  const { cookie } = await signIn();
  assert.equal((await mine("setup", { password: "zzwrong-password" }, cookie)).status, 400);
  const { body: setup } = await mine("setup", { password: PASSWORD }, cookie);
  assert.ok((await signIn()).cookie, "not in force until a code is entered");
  assert.equal((await mine("enable", { code: "000000" }, cookie)).status, 400);
  const { body } = await mine("enable", { code: await computeCurrentCode(setup.secret) }, cookie);
  assert.equal(body.recoveryCodes.length, 10);
  const [stored] = await hub.sql`SELECT recovery_codes FROM user_two_step WHERE user_id = ${bobId}`;
  for (const code of body.recoveryCodes) assert.ok(!stored.recovery_codes.includes(code));
});

test("on: no session until the code is right", async () => {
  const { secret } = await turnOn();
  const first = await signIn();
  assert.equal(first.body.twoStepRequired, true);
  assert.ok(!first.cookie);
  assert.equal((await enterCode(first.body.challenge, "000000")).status, 401);
  const done = await enterCode(first.body.challenge, await computeCurrentCode(secret));
  assert.equal(done.status, 200);
  assert.ok(done.cookie);
});

test("a code works once", async () => {
  const { secret } = await turnOn();
  const code = await computeCurrentCode(secret);
  assert.equal((await enterCode(await ticket(), code)).status, 200);
  assert.equal((await enterCode(await ticket(), code)).status, 401);
});

test("a recovery code works once", async () => {
  const { recoveryCodes } = await turnOn();
  assert.equal((await enterCode(await ticket(), recoveryCodes[0].toLowerCase())).status, 200);
  assert.equal((await enterCode(await ticket(), recoveryCodes[0])).status, 401);
});

test("5 tries in a quarter hour, even sent at once, then a right code waits too", async () => {
  const { secret } = await turnOn();
  const challenge = await ticket();
  const replies = await Promise.all(Array.from({ length: 12 }, () => enterCode(challenge, "000000")));
  assert.equal(replies.filter(({ status }) => status === 401).length, 5);
  assert.equal(replies.filter(({ status }) => status === 429).length, 7);
  assert.equal((await enterCode(await ticket(), await computeCurrentCode(secret))).status, 429);
  nowMs += 15 * 60_000;
  assert.equal((await enterCode(await ticket(), await computeCurrentCode(secret))).status, 200);
});

test("the waiting sign-in ends with time and with a password change", async () => {
  const { secret } = await turnOn();
  const late = await ticket();
  nowMs += 6 * 60_000;
  assert.equal((await enterCode(late, await computeCurrentCode(secret))).status, 401);
  const old = await ticket();
  await hub.sql`UPDATE users SET password_hash = ${await hashPassword("zztest-another-password")} WHERE id = ${bobId}`;
  assert.equal((await enterCode(old, await computeCurrentCode(secret))).status, 401);
});

test("turning it off needs the password and a code", async () => {
  const { cookie, secret } = await turnOn();
  assert.equal((await mine("disable", { code: await computeCurrentCode(secret) }, cookie)).status, 400);
  assert.equal((await mine("disable", { password: "zzwrong-password", code: await computeCurrentCode(secret) }, cookie)).status, 400);
  assert.equal((await mine("disable", { password: PASSWORD, code: "000000" }, cookie)).status, 400);
  assert.equal((await mine("disable", { password: PASSWORD, code: await computeCurrentCode(secret) }, cookie)).status, 200);
  assert.ok((await signIn()).cookie);
});

test("an admin switches it off for someone else, and it is recorded", async () => {
  await turnOn();
  const { cookie } = await signIn("admin");
  const [{ last }] = await hub.sql`SELECT coalesce(max(id), 0)::int AS last FROM audit_log`;
  assert.equal((await post(`/api/v1/dev/admin/users/${adminId}/two-step-off`, {}, cookie)).status, 400);
  assert.equal((await post(`/api/v1/dev/admin/users/${bobId}/two-step-off`, {}, cookie)).status, 200);
  const [line] = await hub.sql`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = ${String(bobId)} AND action = 'two_step_off' AND note = 'Turned off by an admin' AND id > ${last}`;
  assert.equal(line.n, 1);
  assert.ok((await signIn()).cookie);
});

test("someone without Manage users cannot", async () => {
  const { cookie } = await turnOn();
  assert.equal((await post(`/api/v1/dev/admin/users/${adminId}/two-step-off`, {}, cookie)).status, 403);
});

test("codes follow RFC 6238", async () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(await computeCurrentCode(secret, 59_000), "287082");
  assert.equal(await matchStep(secret, "287082", 59_000), 1);
});
