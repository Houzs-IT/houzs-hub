// "Forgot your password?" by email. The whole app on a throwaway Postgres, ZZTEST people only; no mail leaves this machine.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { hashPassword } from "../src/services/crypto.ts";
import { computeCurrentCode } from "../src/services/totp.ts";

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const bobId = PEOPLE.it[0];
const EMAIL = "zztest-bob@example.test";
const OLD = "zztest-Password-1";
const NEW = "zztest-Password-2";
const realNow = Date.now;
let nowMs = realNow();
let hub;
let oldHash;
let mails = [];
let isMailDown = false;
let addressCount = 0;

before(async () => {
  hub = await startLiveHub();
  oldHash = await hashPassword(OLD);
  globalThis.fetch = async (target, init) => {
    mails.push(JSON.parse(init.body));
    return isMailDown ? new Response("down", { status: 500 }) : Response.json({ id: "zztest" });
  };
});
after(async () => {
  Date.now = realNow;
  await hub?.stop();
});
beforeEach(async () => {
  nowMs = realNow();
  Date.now = () => nowMs;
  mails = [];
  isMailDown = false;
  hub.env.RESEND_API_KEY = "zztest-mail-key";
  await hub.sql`DELETE FROM mcp_counters`;
  await hub.sql`DELETE FROM user_two_step`;
  await hub.sql`UPDATE users SET email = ${EMAIL}, password_hash = ${oldHash}, must_change_password = 0, failed_logins = 0, locked_until = NULL, active = 1,
    reset_link_hash = NULL, reset_link_expires_at = NULL WHERE id = ${bobId}`;
});

const post = (path, body, headers = {}) =>
  hub.request(path, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": `198.51.100.${(addressCount += 1) % 250}`, ...headers }, body: JSON.stringify(body) });
const forgot = (login, headers) => post("/api/v1/auth/forgot", { login }, headers);
const reset = (token, password = NEW) => post("/api/v1/auth/reset", { token, password });
const signIn = (password) => post("/api/v1/auth/login", { login: "zztest-it", password });
const readToken = (mail) => /\/reset-password#(\S+)/.exec(mail.text)[1];
async function askLink() {
  assert.equal((await forgot(EMAIL)).status, 200);
  return readToken(mails.at(-1));
}

test("the answer is the same sentence for a known, an unknown, an email-less and a switched-off account", async () => {
  const answers = [await forgot(EMAIL), await forgot("zztest-nobody@example.test"), await forgot("zztest-benLim")];
  await hub.sql`UPDATE users SET active = 0 WHERE id = ${bobId}`;
  answers.push(await forgot("zztest-it"));
  for (const answer of answers) assert.deepEqual([answer.status, answer.body], [200, answers[0].body]);
  assert.match(answers[0].body.message, /Ask an IT admin/);
  assert.equal(mails.length, 1, "only the active account with an email is mailed");
  assert.equal(mails[0].to[0], EMAIL);
});

test("an account that was never given a password is sent no link", async () => {
  await hub.sql`UPDATE users SET password_hash = NULL WHERE id = ${bobId}`;
  assert.equal((await forgot(EMAIL)).status, 200);
  assert.equal(mails.length, 0);
});

test("the link is mailed, kept only as a hash, and recorded", async () => {
  const token = await askLink();
  assert.match(mails[0].text, /https:\/\/support\.example\/reset-password#\d+\.[0-9a-f]{64}/);
  const [account] = await hub.sql`SELECT reset_link_hash AS hash FROM users WHERE id = ${bobId}`;
  assert.match(account.hash, /^[0-9a-f]{64}$/);
  assert.ok(!token.includes(account.hash));
  const [line] = await hub.sql`SELECT note FROM audit_log WHERE entity_id = ${String(bobId)} AND action = 'password_reset_link' ORDER BY id DESC LIMIT 1`;
  assert.equal(line.note, "Reset link emailed");
});

test("3 mails an hour for one account, whichever name is typed", async () => {
  for (const login of [EMAIL, EMAIL, "zztest-it", "zztest-it"]) assert.equal((await forgot(login)).status, 200);
  assert.equal(mails.length, 3);
  assert.equal((await forgot(EMAIL)).status, 200);
  assert.equal((await forgot(EMAIL)).status, 429, "the fourth request by the same name is told to wait");
  nowMs += 3_600_000;
  await forgot(EMAIL);
  assert.equal(mails.length, 4);
});

test("5 requests an hour from one network, even sent at once", async () => {
  const headers = { "cf-connecting-ip": "203.0.113.9" };
  const answers = await Promise.all(Array.from({ length: 9 }, (_unused, i) => forgot(`zztest-nobody-${i}`, headers)));
  assert.equal(answers.filter(({ status }) => status === 200).length, 5);
  assert.equal(answers.filter(({ status }) => status === 429).length, 4);
});

test("the link sets the password once, ends other sessions, and is recorded", async () => {
  const { cookie } = await signIn(OLD);
  await hub.sql`UPDATE users SET failed_logins = 3 WHERE id = ${bobId}`;
  const token = await askLink();
  const done = await reset(token);
  assert.deepEqual([done.status, done.cookie], [200, null], "no session starts from the link");
  assert.equal((await hub.request("/api/v1/dev/me", { headers: { cookie } })).status, 401);
  assert.equal((await signIn(OLD)).status, 401);
  assert.ok((await signIn(NEW)).cookie);
  const again = await reset(token, "zztest-Password-3");
  assert.deepEqual([again.status, again.body.code], [400, "link_dead"]);
  const [line] = await hub.sql`SELECT note FROM audit_log WHERE entity_id = ${String(bobId)} AND action = 'password_reset' ORDER BY id DESC LIMIT 1`;
  assert.equal(line.note, "From an emailed link");
});

test("the link lasts 1 hour", async () => {
  const token = await askLink();
  nowMs += 3_600_000 + 1000;
  assert.equal((await reset(token)).body.code, "link_dead");
  assert.ok((await signIn(OLD)).cookie);
});

test("a newer link, a password change, an admin reset, a new email or a switch-off ends an older link", async () => {
  const older = await askLink();
  const newer = await askLink();
  assert.equal((await reset(older)).body.code, "link_dead");
  assert.equal((await reset(newer)).status, 200);

  const beforeOwnChange = await askLink();
  const { cookie } = await signIn(NEW);
  const changed = await post("/api/v1/dev/me/password", { current: NEW, next: "zztest-Password-3" }, { cookie, "sec-fetch-site": "same-origin" });
  assert.equal(changed.status, 200);
  assert.equal((await reset(beforeOwnChange)).body.code, "link_dead");

  const endings = [
    () => hub.byHand("admin", "POST", `/api/v1/dev/admin/users/${bobId}/reset-password`),
    () => hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { email: "zztest-bob-2@example.test" }),
    async () => {
      await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { active: false });
      assert.equal((await reset(readToken(mails.findLast((mail) => mail.text.includes("#"))))).body.code, "link_dead", "switched off");
      await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { active: true });
    },
  ];
  for (const end of endings) {
    await hub.sql`DELETE FROM mcp_counters`;
    await hub.sql`UPDATE users SET email = ${EMAIL}, active = 1 WHERE id = ${bobId}`;
    const token = await askLink();
    await end();
    assert.equal((await reset(token)).body.code, "link_dead");
  }
});

test("the new password follows the usual rule, and a refusal keeps the link", async () => {
  const token = await askLink();
  assert.match((await reset(token, "short")).body.error, /at least 10/);
  assert.match((await reset(token, OLD)).body.error, /different/);
  assert.equal((await reset(token)).status, 200);
});

test("one link, sent twice at once, sets one password", async () => {
  const token = await askLink();
  const answers = await Promise.all([reset(token, "zztest-Password-A"), reset(token, "zztest-Password-B")]);
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 400]);
});

test("2-step sign-in stays on: after the reset a code is still asked", async () => {
  const { cookie } = await signIn(OLD);
  const asMe = { cookie, "sec-fetch-site": "same-origin" };
  const { body: setup } = await post("/api/v1/dev/me/two-step/setup", { password: OLD }, asMe);
  assert.equal((await post("/api/v1/dev/me/two-step/enable", { code: await computeCurrentCode(setup.secret) }, asMe)).status, 200);
  assert.equal((await reset(await askLink())).cookie, null);
  const after = await signIn(NEW);
  assert.deepEqual([after.body.twoStepRequired, after.cookie], [true, null]);
});

test("mail not set up: everyone is told to ask an admin", async () => {
  delete hub.env.RESEND_API_KEY;
  const known = await forgot(EMAIL);
  const unknown = await forgot("zztest-nobody");
  assert.deepEqual([known.status, known.body], [503, unknown.body]);
  assert.match(known.body.error, /Ask an IT admin/);
});

test("mail failing: the answer does not change and already says to ask an admin; the history says it failed", async () => {
  isMailDown = true;
  const known = await forgot(EMAIL);
  assert.deepEqual(known.body, (await forgot("zztest-nobody")).body);
  const [line] = await hub.sql`SELECT note FROM audit_log WHERE entity_id = ${String(bobId)} AND action = 'password_reset_link' ORDER BY id DESC LIMIT 1`;
  assert.equal(line.note, "Reset link could not be emailed");
});

test("until the columns exist: sign-in works as before and the page says to ask an admin", async () => {
  await hub.sql`ALTER TABLE users RENAME COLUMN reset_link_hash TO zz_reset_link_hash`;
  try {
    assert.ok((await signIn(OLD)).cookie);
    assert.equal((await forgot(EMAIL)).status, 503);
    assert.equal((await reset(`${bobId}.abc`)).body.code, "link_dead");
  } finally {
    await hub.sql`ALTER TABLE users RENAME COLUMN zz_reset_link_hash TO reset_link_hash`;
  }
});
