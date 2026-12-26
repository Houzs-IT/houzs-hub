// The account steps that decide something: what a reset mail says, who is told what, and what the Users page is given.
// The whole app on a throwaway Postgres, test records only; nothing leaves this machine.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { timingSafeEqual } from "node:crypto";
import { sign } from "hono/jwt";
import { startLiveHub } from "./support/mcp-live-hub.mjs";
import { sayError } from "../../frontend/src/lib/error-words.ts";

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const hub = await startLiveHub();
after(() => hub.stop());

const { hashPassword } = await import("../src/services/crypto.ts");
const { MCP_INNER_HEADER, mcpInnerSecret } = await import("../src/services/mcp/inner.ts");
const { mytNow } = await import("../src/services/mcp/proactive.ts");

async function makePerson(username, { perms = "", email = null } = {}) {
  const [created] = await hub.sql`INSERT INTO users (name, username, email, password_hash, active, created_at, perm_allow)
    VALUES (${`ZZTEST ${username}`}, ${username}, ${email}, ${await hashPassword("zztest-Password-1")}, 1, ${new Date().toISOString()}, ${perms}) RETURNING id`;
  return created.id;
}

async function captureMail(run) {
  const mails = [];
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async (target, init) => {
    mails.push(JSON.parse(init.body));
    return Response.json({ id: "zztest" });
  };
  hub.env.RESEND_API_KEY = "zztest-mail-key";
  try {
    await run();
  } finally {
    delete hub.env.RESEND_API_KEY;
    globalThis.fetch = harnessFetch;
  }
  return mails;
}

// A browser holding this person's session cookie, as sign-in would have left it.
async function signedIn(id) {
  const session = await sign({ sub: id, exp: Math.floor(Date.now() / 1000) + 3600 }, hub.env.SESSION_SECRET, "HS256");
  return () => hub.request("/api/v1/dev/me", { headers: { cookie: `hub_session=${session}` } });
}

test("the reset mail says where to sign in, as a link", async () => {
  const id = await makePerson("zzmail", { email: "zzmail@example.test" });
  const mails = await captureMail(async () => {
    assert.equal((await hub.byHand("admin", "POST", `/api/v1/dev/admin/users/${id}/reset-password`)).status, 200);
  });
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /Sign in at: https:\/\/support\.example\/login\n/);
  assert.match(mails[0].html, /<a href="https:\/\/support\.example\/login">/);
});

test("someone switched off while signed in is told so; an old session of an active account is not", async () => {
  const id = await makePerson("zzoff");
  const askWho = await signedIn(id);
  assert.equal((await askWho()).status, 200);
  await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${id}`, { active: false });
  assert.equal((await askWho()).body.code, "account_disabled");
  await hub.byHand("admin", "PATCH", `/api/v1/dev/admin/users/${id}`, { active: true });
  const after = await askWho();
  assert.deepEqual([after.status, after.body], [401, { error: "Not signed in" }]);
});

test("an admin without Get notifications may still reset and switch off a Developer, but not someone with more power", async () => {
  const adminId = await makePerson("zzadmin", { perms: "users,roles,it" });
  const developerId = await makePerson("zzdeveloper", { perms: "it,notifications" });
  const strongerId = await makePerson("zzstronger", { perms: "it,billing_edit" });
  const session = await sign({ sub: adminId, exp: Math.floor(Date.now() / 1000) + 3600 }, hub.env.SESSION_SECRET, "HS256");
  const ask = (method, path, body) =>
    hub.request(path, { method, headers: { cookie: `hub_session=${session}`, "content-type": "application/json", origin: "https://support.example" }, body: JSON.stringify(body ?? {}) });
  assert.equal((await ask("POST", `/api/v1/dev/admin/users/${developerId}/reset-password`)).status, 200);
  assert.equal((await ask("PATCH", `/api/v1/dev/admin/users/${developerId}`, { active: false })).status, 200);
  assert.equal((await ask("POST", `/api/v1/dev/admin/users/${strongerId}/reset-password`)).status, 403);
});

test("the Users page is told which systems an admin connected to the group report", async () => {
  const id = await makePerson("zzholder", { perms: "roles" });
  const later = new Date(Date.now() + 3_600_000).toISOString();
  await hub.sql`INSERT INTO group_report_connections (system, user_id, mcp_url, client_id, token_endpoint, access_enc, access_expires_at, refresh_enc, connected_at, last_used_at, last_error)
    VALUES ('houzs', ${id}, 'https://zztest.example/mcp', 'zz', 'https://zztest.example/token', 'x', ${later}, 'x', ${later}, NULL, NULL)`;
  const { users } = (await hub.byHand("admin", "GET", "/api/v1/dev/admin/users")).body;
  assert.deepEqual(users.find((user) => user.id === id).groupReportSystems, ["Houzs ERP"]);
  assert.deepEqual(users.find((user) => user.id === 901).groupReportSystems, []);
});

test("only the one person who can reset passwords is told they are the only one", async () => {
  const isToldOnlyOne = async (person) => (await hub.byHand(person, "GET", "/api/v1/dev/admin/users")).body.isOnlyPasswordResetter;
  assert.equal(await isToldOnlyOne("admin"), false);
  await hub.sql`UPDATE users SET active = 0 WHERE id <> 901`;
  assert.equal(await isToldOnlyOne("admin"), true);
});

test("an AI access request reaches those who may approve it, and the answer reaches the person", async () => {
  const id = await makePerson("zzasker");
  const askerSession = await sign({ sub: id, exp: Math.floor(Date.now() / 1000) + 3600 }, hub.env.SESSION_SECRET, "HS256");
  const asAsker = (path, init = {}) => hub.request(path, { ...init, headers: { cookie: `hub_session=${askerSession}`, origin: "https://support.example", "sec-fetch-site": "same-origin", "content-type": "application/json" } });
  await hub.sql`UPDATE users SET active = 1 WHERE id = 901`;
  const asked = await asAsker("/api/v1/ai-connector/me/request", { method: "POST", body: "{}" });
  assert.equal(asked.status, 200);
  const approverNotices = (await hub.byHand("admin", "GET", "/api/v1/dev/notices")).body.notices;
  assert.match(approverNotices[0].text, /ZZTEST zzasker asked for AI Connector access/);
  assert.equal((await asAsker("/api/v1/dev/notices")).body.unread, 0);
  assert.equal((await hub.byHand("admin", "POST", `/api/v1/ai-connector/admin/requests/${asked.body.id}/reject`, {})).status, 200);
  const told = (await asAsker("/api/v1/dev/notices")).body;
  assert.deepEqual([told.unread, told.notices[0].link], [1, "/ai-connector"]);
  assert.match(told.notices[0].text, /not approved/);
  assert.equal((await asAsker("/api/v1/meetings/unread")).body.unread, 0);
  await asAsker("/api/v1/dev/notices/read", { method: "POST", body: "{}" });
  assert.equal((await asAsker("/api/v1/dev/notices")).body.unread, 0);
});

test("the morning brief is announced in the hub notifications, with no email", async () => {
  const id = await makePerson("zzbrief", { perms: "it", email: "zzbrief@example.test" });
  await hub.sql`INSERT INTO mcp_access (user_id) VALUES (${id})`;
  const { hhmm } = mytNow();
  const due = `${hhmm.slice(0, 2)}:${hhmm.slice(3) < "30" ? "00" : "30"}`;
  await hub.sql`INSERT INTO mcp_brief_subscriptions (user_id, brief_enabled, brief_time, brief_days, alerts_enabled, unsub_token, created_at, updated_at) VALUES (${id}, 1, ${due}, 'daily', 0, 'zztest', now(), now())`;
  const mails = await captureMail(async () => {
    const tick = await hub.request("/api/v1/ai-brief/tick", { method: "POST", headers: { [MCP_INNER_HEADER]: mcpInnerSecret() } });
    assert.equal(tick.body.briefsReady, 1);
  });
  assert.equal(mails.length, 0);
  const [notice] = await hub.sql`SELECT text FROM meeting_notifications WHERE person_key = ${`hub:${id}`}`;
  assert.match(notice.text, /morning brief for .* is ready/);
});

test("nobody resets their own password on the Users page: My account asks for the current one", async () => {
  const [me] = await hub.sql`SELECT id, password_hash FROM users WHERE id = 901`;
  const reply = await hub.byHand("admin", "POST", `/api/v1/dev/admin/users/${me.id}/reset-password`);
  assert.equal(reply.status, 400);
  const [after] = await hub.sql`SELECT password_hash FROM users WHERE id = ${me.id}`;
  assert.equal(after.password_hash, me.password_hash);
});

test("a new account with an email is mailed how to sign in, and the admin does not see the password", async () => {
  let reply;
  const mails = await captureMail(async () => {
    reply = await hub.byHand("admin", "POST", "/api/v1/dev/admin/users", { username: "zznewmail", email: "zznewmail@example.test" });
  });
  assert.deepEqual([reply.status, reply.body.emailedTo, reply.body.password], [201, "zznewmail@example.test", undefined]);
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /account was made[\s\S]*Sign in at: https:\/\/support\.example\/login\nSign in as: zznewmail\nTemporary password: \S+/);
  const password = /Temporary password: (\S+)/.exec(mails[0].text)[1];
  assert.equal((await hub.request("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ login: "zznewmail", password }) })).status, 200);
});

test("a new account gets its password on screen only when no mail can go to it", async () => {
  const make = (username, email) => hub.byHand("admin", "POST", "/api/v1/dev/admin/users", { username, email });
  const noService = await make("zznoservice", "zznoservice@example.test");
  assert.ok(noService.body.password && !noService.body.emailedTo);
  const mails = await captureMail(async () => {
    const noAddress = await make("zznoaddress");
    assert.ok(noAddress.body.password && !noAddress.body.emailedTo);
  });
  assert.equal(mails.length, 0);
});

test("when the sign-in mail fails, the account is not made and nobody sees a password", async () => {
  const harnessFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("down", { status: 500 });
  hub.env.RESEND_API_KEY = "zztest-mail-key";
  try {
    const reply = await hub.byHand("admin", "POST", "/api/v1/dev/admin/users", { username: "zzmailfail", email: "zzmailfail@example.test" });
    assert.deepEqual([reply.status, reply.body.password], [502, undefined]);
    assert.match(reply.body.error, /account was not made/);
  } finally {
    delete hub.env.RESEND_API_KEY;
    globalThis.fetch = harnessFetch;
  }
  assert.equal((await hub.sql`SELECT 1 FROM users WHERE username = 'zzmailfail'`).length, 0);
});

test("a sentence that names an email address reaches the admin whole", () => {
  const sentence = "The sign-in details could not be emailed to zz_new@example.test, so the account was not made.";
  assert.equal(sayError(502, sentence, "/users"), sentence);
});
