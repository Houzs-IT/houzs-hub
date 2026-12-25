// A handed-out password works for 7 days and then stops, wherever it came from. Throwaway Postgres, ZZTEST people only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const DAY_MS = 86_400_000;
const bobId = PEOPLE.it[0];
let hub;
before(async () => {
  hub = await startLiveHub();
});
after(() => hub?.stop());

const signIn = (login, password) => hub.request("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login, password }) });
const choose = (cookie, next) => hub.request("/api/v1/dev/me/password", { method: "POST", headers: { cookie, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ next }) });
const readExpiry = async (username) => (await hub.sql`SELECT temporary_password_expires_at AS expiry FROM users WHERE username = ${username}`)[0].expiry;
const makeOld = (username) => hub.sql`UPDATE users SET temporary_password_expires_at = ${new Date(Date.now() - 1000).toISOString()} WHERE username = ${username}`;

const HANDOVERS = {
  "a new account": async () => {
    const created = await hub.byHand("admin", "POST", "/api/v1/dev/admin/users", { username: "zztest-new" });
    return ["zztest-new", created.body.password];
  },
  "a reset": async () => ["zztest-it", (await hub.byHand("admin", "POST", `/api/v1/dev/admin/users/${bobId}/reset-password`)).body.password],
  "the command line": async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["scripts/set-password.mjs", "zztest-it"], { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, DATABASE_URL: hub.url } });
    return ["zztest-it", /\n\n(\S+)\n/.exec(stdout)[1]];
  },
};

for (const [from, handOver] of Object.entries(HANDOVERS)) {
  test(`a password from ${from} works for 7 days, then neither signs in nor lets an open page choose one`, async () => {
    const [username, password] = await handOver();
    const daysLeft = (Date.parse(await readExpiry(username)) - Date.now()) / DAY_MS;
    assert.ok(daysLeft > 6.9 && daysLeft <= 7, `${daysLeft} days`);
    const early = await signIn(username, password);
    assert.equal(early.status, 200);
    await makeOld(username);
    const late = await signIn(username, password);
    assert.deepEqual([late.status, late.cookie], [403, null]);
    assert.match(late.body.error, /expired/);
    assert.equal((await choose(early.cookie, "zztest-own-password")).status, 403);
    assert.equal((await signIn(username, "zzwrong-password")).status, 401, "a wrong password does not learn it expired");
  });
}

test("once the person has their own password it never expires", async () => {
  const [username, password] = await HANDOVERS["a reset"]();
  assert.equal((await choose((await signIn(username, password)).cookie, "zztest-own-password")).status, 200);
  assert.equal(await readExpiry(username), null);
  assert.equal((await signIn(username, "zztest-own-password")).status, 200);
});

test("the migration gives people still waiting 7 days, touches nobody else, and can run twice", async () => {
  await hub.sql`UPDATE users SET temporary_password_expires_at = NULL, must_change_password = (CASE WHEN id = ${bobId} THEN 1 ELSE 0 END)`;
  const folder = new URL("../src/db/migrations/", import.meta.url);
  const migration = fs.readFileSync(new URL(fs.readdirSync(folder).find((name) => name.endsWith("_temporary_password_expiry.sql")), folder), "utf8");
  await hub.sql.unsafe(migration);
  const first = await readExpiry("zztest-it");
  assert.equal(new Date(first).toISOString(), first);
  assert.ok(Math.abs(Date.parse(first) - Date.now() - 7 * DAY_MS) < 60_000);
  await hub.sql.unsafe(migration);
  assert.equal(await readExpiry("zztest-it"), first);
  const [others] = await hub.sql`SELECT count(*)::int AS filled FROM users WHERE temporary_password_expires_at IS NOT NULL`;
  assert.equal(others.filled, 1);
});

test("the deploy runs the migration again, so a password handed out while it was going on also ends", () => {
  const script = fs.readFileSync(new URL("../scripts/post-deploy.mjs", import.meta.url), "utf8");
  const reruns = /RERUN_AFTER_DEPLOY = \[(.*?)\]/.exec(script)[1].match(/[\w.]+\.sql/g);
  const files = fs.readdirSync(new URL("../src/db/migrations/", import.meta.url));
  assert.ok(reruns.some((name) => name.endsWith("_temporary_password_expiry.sql")));
  for (const name of reruns) assert.ok(files.includes(name), `${name} is not a migration file`);
});
