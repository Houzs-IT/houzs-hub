// Password guesses are limited even when many arrive at the same moment, at sign-in and on My account, and the answers
// never tell a real username from an invented one. Throwaway Postgres, ZZTEST people only.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { hashPassword } from "../src/services/crypto.ts";

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const PASSWORD = "zztest-Password-1";
const bobId = PEOPLE.it[0];
let hub;
let passwordHash;
let addressCount = 0;
const newAddress = () => `203.0.113.${(addressCount += 1)}`;

before(async () => {
  hub = await startLiveHub();
  passwordHash = await hashPassword(PASSWORD);
});
after(() => hub?.stop());
beforeEach(async () => {
  await hub.sql`DELETE FROM mcp_counters`;
  await hub.sql`UPDATE users SET password_hash = ${passwordHash}, must_change_password = 0, failed_logins = 0, locked_until = NULL, active = 1 WHERE id = ${bobId}`;
});

const signIn = (login, password, ip = newAddress()) =>
  hub.request("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ login, password }) });
const changePassword = (cookie, body) =>
  hub.request("/api/v1/dev/me/password", { method: "POST", headers: { cookie, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify(body) });
const countStatuses = (replies) => replies.reduce((counts, { status }) => ({ ...counts, [status]: (counts[status] ?? 0) + 1 }), {});
const times = (count, run) => Promise.all(Array.from({ length: count }, (_unused, index) => run(index)));

test("40 guesses at once on one account: 5 are checked, then it is locked", async () => {
  assert.deepEqual(countStatuses(await times(40, (index) => signIn("zztest-it", `zzwrong-${index}`))), { 401: 40 });
  const notes = await hub.sql`SELECT note, count(*)::int AS n FROM audit_log WHERE entity = 'user' AND entity_id = ${String(bobId)} AND action = 'sign_in_failed' GROUP BY note ORDER BY n`;
  assert.deepEqual(notes.map((row) => [row.note, row.n]), [["Wrong password, locked for 15 minutes", 1], ["Wrong password", 4], ["Account locked", 35]]);
  assert.equal((await signIn("zztest-it", PASSWORD)).status, 401, "even the right password waits");
  const [bob] = await hub.sql`SELECT locked_until FROM users WHERE id = ${bobId}`;
  const minutes = (Date.parse(bob.locked_until) - Date.now()) / 60_000;
  assert.ok(minutes > 14 && minutes <= 15);
});

test("60 guesses at once from one address over many names: 20 are checked", async () => {
  const address = newAddress();
  assert.deepEqual(countStatuses(await times(60, (index) => signIn(`zznobody${index}`, "zzwrong-password", address))), { 401: 20, 429: 40 });
  const [refused] = await hub.sql`SELECT count(*)::int AS n FROM audit_log WHERE note = 'Too many failed sign-ins from this address' AND ip = ${address}`;
  assert.equal(refused.n, 1, "the refusals of one quarter hour are one line in the history");
});

test("a right password is never counted as a guess", async () => {
  const address = newAddress();
  for (let i = 0; i < 25; i++) assert.equal((await signIn("zztest-it", PASSWORD, address)).status, 200, `sign-in ${i + 1}`);
  for (let i = 0; i < 4; i++) await signIn("zztest-it", "zzwrong-password");
  assert.equal((await signIn("zztest-it", PASSWORD)).status, 200, "4 wrong ones do not lock");
  for (let i = 0; i < 4; i++) assert.equal((await signIn("zztest-it", "zzwrong-password")).status, 401, "and the count starts again");
});

test("a lock ends by itself, and a fresh count starts", async () => {
  await hub.sql`UPDATE users SET locked_until = ${new Date(Date.now() - 1000).toISOString()} WHERE id = ${bobId}`;
  for (let i = 0; i < 4; i++) assert.equal((await signIn("zztest-it", "zzwrong-password")).status, 401);
  assert.equal((await signIn("zztest-it", PASSWORD)).status, 200);
});

test("nothing tells a real account from an invented one, whether by username, email or an earlier mistake", async () => {
  await hub.sql`UPDATE users SET email = 'zzbob@zztest.example', failed_logins = 2 WHERE id = ${bobId}`;
  const answersFor = async (username, email) => {
    const address = newAddress();
    const answers = [];
    for (let i = 0; i < 22; i++) answers.push(await signIn(i % 2 ? email : username, "zzwrong-password", address));
    return answers.map(({ status, body, cookie }) => [status, body, cookie]);
  };
  const real = await answersFor("zztest-it", "zzbob@zztest.example");
  assert.deepEqual(await answersFor("zztest-nobody", "zznobody@zztest.example"), real);
  assert.deepEqual(real.map(([status]) => status), [...Array(20).fill(401), 429, 429], "only the network's own limit shows");
  assert.match(real[0][1].error, /After 5 wrong tries, wait 15 minutes/);
});

test("wrong current passwords on My account are limited, even at once, and recorded", async () => {
  const { cookie } = await signIn("zztest-it", PASSWORD);
  assert.deepEqual(countStatuses(await times(20, (index) => changePassword(cookie, { current: `zzwrong-${index}`, next: "zztest-next-password" }))), { 400: 5, 429: 15 });
  assert.equal((await changePassword(cookie, { current: PASSWORD, next: "zztest-next-password" })).status, 429);
  const rows = await hub.sql`SELECT note FROM audit_log WHERE entity = 'user' AND entity_id = ${String(bobId)} AND action = 'password_change_failed'`;
  assert.equal(rows.length, 21);
  assert.ok(!JSON.stringify(rows).includes("zzwrong"));
  assert.equal((await signIn("zztest-it", PASSWORD)).status, 200, "sign-in itself is not locked by it");
  await hub.sql`DELETE FROM mcp_counters`;
  assert.equal((await changePassword(cookie, { current: PASSWORD, next: "short" })).status, 400);
  assert.equal((await changePassword(cookie, { current: PASSWORD, next: "zztest-next-password" })).status, 200);
});

test("a handed-out password cannot be kept as your own", async () => {
  await hub.sql`UPDATE users SET must_change_password = 1 WHERE id = ${bobId}`;
  const { cookie } = await signIn("zztest-it", PASSWORD);
  const kept = await changePassword(cookie, { next: PASSWORD });
  assert.equal(kept.status, 400);
  assert.match(kept.body.error, /different/);
  assert.equal((await changePassword(cookie, { next: "zztest-own-password" })).status, 200);
});
