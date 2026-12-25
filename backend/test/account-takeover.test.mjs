// Taking an account back really takes it back: a reset (on the page or from the command line), a password change and a
// switch-off all end the browsers and AI apps signed in as that person, each leaves a line in their history, and no
// API answer ever carries a stored credential. Throwaway Postgres, ZZTEST people only.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeMeeting, makeTicket } from "./support/mcp-drill-specs.mjs";
import { PEOPLE, startLiveHub } from "./support/mcp-live-hub.mjs";
import { hashPassword } from "../src/services/crypto.ts";

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const BACKEND = fileURLToPath(new URL("..", import.meta.url));
const PASSWORD = "zztest-Password-1";
const CLIENT = "zztest-app";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const bobId = PEOPLE.it[0];

let hub;
let passwordHash;
before(async () => {
  hub = await startLiveHub();
  passwordHash = await hashPassword(PASSWORD);
  await hub.sql`INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris) VALUES (${CLIENT}, 'ZZTEST app', ${JSON.stringify([REDIRECT])})`;
});
after(() => hub?.stop());

const post = (target, body, headers = {}) => hub.request(target, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const signIn = (login, password = PASSWORD) => post("/api/v1/auth/login", { login, password });
const asCookie = (cookie, method, target, body) =>
  hub.request(target, { method, headers: { cookie, "sec-fetch-site": "same-origin", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
const meStatus = async (cookie) => (await asCookie(cookie, "GET", "/api/v1/dev/me")).status;
const pingStatus = async (token) => (await post("/api/mcp", { jsonrpc: "2.0", id: 1, method: "ping" }, { authorization: `Bearer ${token}` })).status;
const refresh = (refreshToken) => post("/api/mcp/oauth/token", { grant_type: "refresh_token", refresh_token: refreshToken, client_id: CLIENT });
const historyOf = (userId, action) => hub.sql`SELECT after, before, note, actor_name, via, ip FROM audit_log WHERE entity = 'user' AND entity_id = ${String(userId)} AND action = ${action} ORDER BY id DESC`;

// Bob, signed in on one browser with one AI app connected and one more half connected.
async function setUpBob() {
  await hub.sql`UPDATE users SET password_hash = ${passwordHash}, must_change_password = 0, active = 1, failed_logins = 0, locked_until = NULL, email = 'zzbob@zztest.example' WHERE id = ${bobId}`;
  await hub.sql`DELETE FROM mcp_tokens WHERE user_id = ${bobId}`;
  await hub.sql`DELETE FROM mcp_oauth_codes`;
  await hub.sql`INSERT INTO mcp_access (user_id) VALUES (${bobId}) ON CONFLICT DO NOTHING`;
  const later = new Date(Date.now() + 3_600_000).toISOString();
  await hub.sql`INSERT INTO mcp_tokens (id, user_id, client_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
    VALUES ('zztok-bob', ${bobId}, ${CLIENT}, ${sha256("hbmcp_zzbob")}, ${later}, ${sha256("hbmcr_zzbob")}, ${later})`;
  await hub.sql`INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
    VALUES (${sha256("zzcode")}, ${CLIENT}, ${bobId}, ${REDIRECT}, ${createHash("sha256").update("zzverifier").digest("base64url")}, ${later})`;
  const signedIn = await signIn("zztest-it");
  assert.equal(signedIn.status, 200);
  assert.equal(await meStatus(signedIn.cookie), 200);
  assert.equal(await pingStatus("hbmcp_zzbob"), 200);
  return signedIn.cookie;
}

async function assertAiEnded(when) {
  assert.equal(await pingStatus("hbmcp_zzbob"), 401, `${when}: the AI app is cut off`);
  assert.equal((await refresh("hbmcr_zzbob")).status, 400, `${when}: it cannot renew itself`);
  const exchanged = await post("/api/mcp/oauth/token", { grant_type: "authorization_code", code: "zzcode", code_verifier: "zzverifier", client_id: CLIENT, redirect_uri: REDIRECT });
  assert.equal(exchanged.status, 400, `${when}: a half-finished connection cannot be completed`);
}

const makeOwnPasswordAgain = () => hub.sql`UPDATE users SET password_hash = ${passwordHash}, must_change_password = 0 WHERE id = ${bobId}`;

test("a reset ends the person's browsers and AI apps for good, and says so in their history", async () => {
  const cookie = await setUpBob();
  assert.equal((await hub.byHand("admin", "POST", `/api/v1/dev/admin/users/${bobId}/reset-password`)).status, 200);
  await makeOwnPasswordAgain();
  assert.equal(await meStatus(cookie), 401);
  await assertAiEnded("after the person chose a new password");
  const [row] = await historyOf(bobId, "password_reset");
  assert.deepEqual([row.after.sessions, row.after.aiAppsDisconnected], ["signed out", 1]);
});

test("changing your own password ends your other browsers and your AI apps", async () => {
  const cookie = await setUpBob();
  const other = (await signIn("zztest-it")).cookie;
  const changed = await asCookie(cookie, "POST", "/api/v1/dev/me/password", { current: PASSWORD, next: `${PASSWORD}-new` });
  assert.equal(changed.status, 200);
  assert.equal(await meStatus(other), 401);
  assert.equal(await meStatus(changed.cookie), 200);
  await assertAiEnded("after a password change");
  const [row] = await historyOf(bobId, "password_change");
  assert.equal(row.after.aiAppsDisconnected, 1);
});

test("a password change still on its way from an old browser loses to a reset", async () => {
  const cookie = await setUpBob();
  const outcomes = await hub.sql.begin(async (tx) => {
    await tx`SELECT 1 FROM users WHERE id = ${bobId} FOR UPDATE`;
    const late = asCookie(cookie, "POST", "/api/v1/dev/me/password", { current: PASSWORD, next: "zztest-late-password" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await tx`UPDATE users SET session_version = session_version + 1, must_change_password = 1 WHERE id = ${bobId}`;
    return { late };
  });
  assert.equal((await outcomes.late).status, 401);
  assert.equal((await signIn("zztest-it", "zztest-late-password")).status, 401);
});

test("switching an account off and on again brings back no old browser and no AI app", async () => {
  const cookie = await setUpBob();
  assert.equal((await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { active: false })).status, 200);
  assert.equal(await meStatus(cookie), 401);
  assert.equal((await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { active: true })).status, 200);
  assert.equal(await meStatus(cookie), 401, "the old browser stays out");
  await assertAiEnded("after switching back on");
  assert.equal((await signIn("zztest-it")).status, 200, "signing in again works");
  const [row] = await historyOf(bobId, "switch_off");
  assert.deepEqual([row.after.active, row.after.sessions, row.after.aiAppsDisconnected], [0, "signed out", 1]);
});

test("saving a user as active who is already active signs nobody out", async () => {
  const cookie = await setUpBob();
  assert.equal((await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { active: true, name: "ZZTEST Bob" })).status, 200);
  assert.equal(await meStatus(cookie), 200);
  assert.equal(await pingStatus("hbmcp_zzbob"), 200);
});

test("a Manage users admin cannot switch someone with more permissions back on", async () => {
  const [userAdmin] = await hub.sql`INSERT INTO users (name, username, password_hash, active, perm_allow) VALUES ('ZZTEST User admin', 'zztest-useradmin', ${passwordHash}, 1, 'users') RETURNING id`;
  const { cookie } = await signIn("zztest-useradmin");
  const danId = PEOPLE.other[0];
  await hub.sql`UPDATE users SET active = 0 WHERE id = ${danId}`;
  const refused = await asCookie(cookie, "PATCH", `/api/v1/dev/admin/users/${danId}`, { active: true });
  const [dan] = await hub.sql`SELECT active FROM users WHERE id = ${danId}`;
  await hub.sql`UPDATE users SET active = 1 WHERE id = ${danId}`;
  assert.deepEqual([refused.status, dan.active], [403, 0]);
  const [weaker] = await hub.sql`INSERT INTO users (name, username, active) VALUES ('ZZTEST Weak', 'zztest-weak', 0) RETURNING id`;
  assert.equal((await asCookie(cookie, "PATCH", `/api/v1/dev/admin/users/${weaker.id}`, { active: true })).status, 200, "someone with no more than they have is fine");
  await hub.sql`DELETE FROM users WHERE id IN (${userAdmin.id}, ${weaker.id})`;
});

const runCommandLineReset = (...args) => promisify(execFile)(process.execPath, ["scripts/set-password.mjs", ...args], { cwd: BACKEND, env: { ...process.env, DATABASE_URL: hub.url } });
const printedPassword = (stdout) => /\n\n(\S+)\n/.exec(stdout)[1];

test("the command-line reset ends browsers and AI apps too, and is in the history", async () => {
  const cookie = await setUpBob();
  const { stdout } = await runCommandLineReset("zzbob@zztest.example");
  assert.equal(await meStatus(cookie), 401);
  const taken = await asCookie(cookie, "POST", "/api/v1/dev/me/password", { next: "zztest-someone-else" });
  assert.equal(taken.status, 401, "an old browser cannot choose the password");
  assert.equal((await signIn("zztest-it", printedPassword(stdout))).status, 200, "the printed password works");
  await makeOwnPasswordAgain();
  await assertAiEnded("after a command-line reset");
  const [row] = await historyOf(bobId, "password_reset");
  assert.deepEqual([row.actor_name, row.after.handover, row.after.sessions, row.after.aiAppsDisconnected], ["Command line", "shown once on the command line", "signed out", 1]);
  assert.ok(!JSON.stringify(row).includes(printedPassword(stdout)));
});

test("the command-line reset finds a person by username when they have no email, and says when the account is off", async () => {
  await setUpBob();
  await hub.sql`UPDATE users SET email = NULL, active = 0 WHERE id = ${bobId}`;
  const { stdout } = await runCommandLineReset("zztest-it");
  assert.match(stdout, /switched off/);
  await hub.sql`UPDATE users SET active = 1 WHERE id = ${bobId}`;
  assert.equal((await signIn("zztest-it", printedPassword(stdout))).status, 200);
  await assert.rejects(runCommandLineReset("zztest-nobody"), /No account with username zztest-nobody/);
});

test("the command line still creates a new account, with its own line in the history", async () => {
  const { stdout } = await runCommandLineReset("zznew@zztest.example", "zztest-new", "--admin");
  assert.equal((await signIn("zztest-new", printedPassword(stdout))).status, 200);
  const [created] = await hub.sql`SELECT id FROM users WHERE username = 'zztest-new'`;
  const [row] = await historyOf(created.id, "create");
  assert.deepEqual([row.actor_name, row.after.roles], ["Command line", ["admin"]]);
});

test("who gets AI access, and each AI app connected or disconnected, is in that person's history", async () => {
  const cookie = await setUpBob();
  const admin = "/api/v1/ai-connector/admin";
  await hub.sql`INSERT INTO mcp_auth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at) VALUES ('mcpa_zztest', ${CLIENT}, ${REDIRECT}, 's', 'x', ${new Date(Date.now() + 300_000).toISOString()})`;
  assert.equal((await asCookie(cookie, "POST", "/api/v1/ai-connector/consent/mcpa_zztest", { decision: "allow" })).status, 200);
  assert.equal((await asCookie(cookie, "POST", "/api/v1/ai-connector/me/revoke", { tokenId: "zztok-bob" })).status, 200);
  assert.equal((await hub.byHand("admin", "DELETE", `${admin}/access/${bobId}`)).status, 200);
  assert.equal((await hub.byHand("admin", "POST", `${admin}/access`, { userId: bobId })).status, 200);
  const rows = await hub.sql`SELECT action, actor_name FROM audit_log WHERE entity = 'user' AND entity_id = ${String(bobId)} AND action LIKE 'ai_%' ORDER BY id`;
  assert.deepEqual(rows.map((row) => [row.action, row.actor_name]), [
    ["ai_app_allowed", "ZZTEST Bob"],
    ["ai_app_disconnected", "ZZTEST Bob"],
    ["ai_access_off", "ZZTEST Alice"],
    ["ai_access_on", "ZZTEST Alice"],
  ]);
});

test("no read in the hub ever answers with a stored credential, even for an admin with every permission", async () => {
  await setUpBob();
  const markers = ["zzleak-password", "zzleak-apikey", "zzleak-sealed", "zzleak-challenge"];
  await hub.sql`UPDATE users SET password_hash = ${markers[0]} WHERE id = ${bobId}`;
  await hub.sql`INSERT INTO systems (code, name, api_key_hash) VALUES ('ZL', 'ZZTEST Leak', ${markers[1]})`;
  await hub.sql`INSERT INTO group_report_connections (system, user_id, mcp_url, client_id, token_endpoint, access_enc, access_expires_at, refresh_enc, connected_at)
    VALUES ('houzs', ${PEOPLE.admin[0]}, 'https://zztest.example/mcp', 'zz', 'https://zztest.example/token', ${markers[2]}, now(), ${markers[2]}, now())`;
  await hub.sql`INSERT INTO mcp_auth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at) VALUES ('mcpa_zzleak', ${CLIENT}, ${REDIRECT}, 's', ${markers[3]}, ${new Date(Date.now() + 300_000).toISOString()})`;
  const stored = [...markers, sha256("hbmcp_zzbob"), sha256("hbmcr_zzbob"), sha256("zzcode"), ...Object.values(hub.tokens), ...Object.values(hub.tokens).map(sha256)];
  const { mcpAppRoutes } = await import("../src/routes/mcp/connector/tools.ts");
  const paths = new Set(mcpAppRoutes().filter((route) => route.method === "GET" && !route.path.includes("*")).map((route) => route.path));
  assert.ok(paths.size > 50, `only ${paths.size} reads found`);
  const ticket = await makeTicket(hub.sql);
  const meeting = await makeMeeting(hub.sql);
  const idFor = (path) => (path.includes("/tickets/") ? ticket.code : path.includes("/meetings/") ? String(meeting.id) : "1");
  let opened = 0;
  const leaks = [];
  for (const path of paths) {
    const target = path === "/api/v1/ai-connector/consent/:id" ? path.replace(":id", "mcpa_zzleak") : path.replace(/:(\w+)(\{[^}]*\})?\??/g, () => idFor(path));
    const query = path.endsWith("/audit") ? `?entity=user&id=${bobId}` : "?from=2026-12-01&to=2026-12-31";
    const { status, body } = path.startsWith("/api/v1/sys/") ? await hub.asReporter("GET", target + query) : await hub.byHand("admin", "GET", target + query);
    if (status === 200) opened += 1;
    const text = typeof body === "string" ? body : JSON.stringify(body);
    if (stored.some((secret) => text.includes(secret))) leaks.push(path);
  }
  assert.deepEqual(leaks, []);
  assert.ok(opened > 30, `only ${opened} reads answered`);
});

// Holds every insert into one table for a moment, so a password change can overtake it.
async function whileInsertsWait(table, run) {
  await hub.sql.unsafe(`CREATE OR REPLACE FUNCTION zztest_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1); RETURN NEW; END $$;
    CREATE TRIGGER zztest_wait BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zztest_wait()`);
  try {
    return await run();
  } finally {
    await hub.sql.unsafe(`DROP TRIGGER zztest_wait ON ${table}`);
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const exchange = (code) => post("/api/mcp/oauth/token", { grant_type: "authorization_code", code, code_verifier: "zzverifier", client_id: CLIENT, redirect_uri: REDIRECT });

test("an AI app being connected while the password changes does not stay connected", async () => {
  const cookie = await setUpBob();
  const { exchanged, changed } = await whileInsertsWait("mcp_tokens", async () => {
    const exchanging = exchange("zzcode");
    await pause(300);
    return { changed: await asCookie(cookie, "POST", "/api/v1/dev/me/password", { current: PASSWORD, next: `${PASSWORD}-new` }), exchanged: await exchanging };
  });
  assert.equal(changed.status, 200);
  if (exchanged.status === 200) assert.equal(await pingStatus(exchanged.body.access_token), 401);
});

test("an AI app being allowed from an old browser while the password changes cannot finish connecting", async () => {
  const cookie = await setUpBob();
  const other = (await signIn("zztest-it")).cookie;
  const challenge = createHash("sha256").update("zzverifier").digest("base64url");
  await hub.sql`INSERT INTO mcp_auth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at) VALUES ('mcpa_zzrace', ${CLIENT}, ${REDIRECT}, 's', ${challenge}, ${new Date(Date.now() + 300_000).toISOString()})`;
  const allowed = await whileInsertsWait("mcp_oauth_codes", async () => {
    const allowing = asCookie(other, "POST", "/api/v1/ai-connector/consent/mcpa_zzrace", { decision: "allow" });
    await pause(300);
    assert.equal((await asCookie(cookie, "POST", "/api/v1/dev/me/password", { current: PASSWORD, next: `${PASSWORD}-new` })).status, 200);
    return allowing;
  });
  if (allowed.status === 200) assert.equal((await exchange(new URL(allowed.body.redirect).searchParams.get("code"))).status, 400);
});

test("switching off and resetting the same account at once both go through", async () => {
  await setUpBob();
  await hub.sql.unsafe(`CREATE OR REPLACE FUNCTION zztest_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.7); RETURN NEW; END $$;
    CREATE TRIGGER zztest_wait_users AFTER UPDATE ON users FOR EACH ROW EXECUTE FUNCTION zztest_wait();
    CREATE TRIGGER zztest_wait_tokens AFTER UPDATE ON mcp_tokens FOR EACH ROW EXECUTE FUNCTION zztest_wait()`);
  try {
    const [off, reset] = await Promise.all([
      hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${bobId}`, { active: false }),
      hub.byHand("other", "POST", `/api/v1/dev/admin/users/${bobId}/reset-password`),
    ]);
    assert.deepEqual([off.status, reset.status], [200, 200]);
  } finally {
    await hub.sql.unsafe("DROP TRIGGER zztest_wait_users ON users; DROP TRIGGER zztest_wait_tokens ON mcp_tokens");
  }
  const [bob] = await hub.sql`SELECT active FROM users WHERE id = ${bobId}`;
  assert.equal(bob.active, 0);
});

test("a half-finished AI connection cannot be completed on a handed-out password", async () => {
  await setUpBob();
  await hub.sql`UPDATE users SET must_change_password = 1 WHERE id = ${bobId}`;
  assert.equal((await exchange("zzcode")).status, 400);
});

test("AI access already on is not recorded again, and an admin disconnecting an app is", async () => {
  await setUpBob();
  const countOf = async (action) => (await historyOf(bobId, action)).length;
  const grantsBefore = await countOf("ai_access_on");
  assert.equal((await hub.byHand("admin", "POST", "/api/v1/ai-connector/admin/access", { userId: bobId })).status, 200);
  assert.equal(await countOf("ai_access_on"), grantsBefore);
  const disconnectsBefore = await countOf("ai_app_disconnected");
  assert.equal((await hub.byHand("admin", "POST", "/api/v1/ai-connector/admin/revoke", { tokenId: "zztok-bob" })).status, 200);
  assert.equal(await countOf("ai_app_disconnected"), disconnectsBefore + 1);
});

test("a command-line reset that also renames and promotes someone says so in the history", async () => {
  const [created] = await hub.sql`INSERT INTO users (name, username, email, active) VALUES ('ZZTEST Eve', 'zztest-eve', 'zzeve@zztest.example', 1) RETURNING id`;
  await hub.sql`INSERT INTO user_roles (user_id, role_key) VALUES (${created.id}, 'developer')`;
  await runCommandLineReset("zzeve@zztest.example", "zztest-evelyn", "--admin");
  const [row] = await historyOf(created.id, "password_reset");
  assert.deepEqual(row.before, { username: "zztest-eve", roles: ["developer"] });
  assert.deepEqual([row.after.username, row.after.roles], ["zztest-evelyn", ["admin", "developer"]]);
});
