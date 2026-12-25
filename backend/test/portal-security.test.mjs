// The hub's signed-in and public routes against a throwaway Postgres with every migration: sessions end on sign-out,
// password change and reset; sign-in is limited per address; a "Manage users" admin cannot take over a stronger account;
// signed-in writes must come from the hub's own pages; every API answer carries the browser security headers;
// refusals and bulk reads are audited; the organiser and AI usage company cannot be spoofed. Synthetic zztest rows only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import postgres from "postgres";
import { sign } from "hono/jwt";
import "./support/load-app.mjs";
import { findFreePort } from "./support/free-port.mjs";
import { hashPassword } from "../src/services/crypto.ts";

const { default: worker } = await import("../src/index.ts");
const { GUEST_BOOKING_LIMITS, LOGIN_LIMITS, guestBookingSlots, takeGuestBookingSlot } = await import("../src/services/rate-limit.ts");
const { usageSystemFor } = await import("../src/routes/sys/ai-usage.ts");
const { getDb } = await import("../src/db/client.ts");

// Workers has crypto.subtle.timingSafeEqual; Node does not.
crypto.subtle.timingSafeEqual ??= (left, right) => timingSafeEqual(new Uint8Array(left.buffer ?? left), new Uint8Array(right.buffer ?? right));

const MIGRATIONS = new URL("../src/db/migrations/", import.meta.url);
const HUB = "https://hub.zztest.example";
const SECRET = "zztest-session-secret-0123456789abcdef";
const PASSWORD = "zztest-Password-1";
const SAME_ORIGIN = { "Sec-Fetch-Site": "same-origin" };

const databaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "zztest-pg-"));
const port = await findFreePort();
const database = new EmbeddedPostgres({ databaseDir, port, user: "postgres", password: "postgres", persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"], onLog: () => {} });
await database.initialise();
await database.start();
const connectionString = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
const sql = postgres(connectionString, { max: 1, onnotice: () => {} });
for (const name of fs.readdirSync(MIGRATIONS).filter((fileName) => fileName.endsWith(".sql")).sort()) {
  await sql.unsafe(fs.readFileSync(new URL(name, MIGRATIONS), "utf8"));
}

const env = { HYPERDRIVE: { connectionString }, SESSION_SECRET: SECRET };
const passwordHash = await hashPassword(PASSWORD);
await sql.unsafe(`
  INSERT INTO roles (key, name, permissions) VALUES
    ('zzboss', 'ZZTEST Boss', 'users,roles,it,billing_edit,billing_view'),
    ('zzusers', 'ZZTEST User admin', 'users'),
    ('zzit', 'ZZTEST IT', 'it')
  ON CONFLICT (key) DO UPDATE SET permissions = EXCLUDED.permissions`);
const ids = {};
for (const [username, role] of [["zzboss", "zzboss"], ["zzusers", "zzusers"], ["zzit", "zzit"], ["zzit2", "zzit"], ["zzreset", "zzit"]]) {
  const [created] = await sql`INSERT INTO users (username, name, password_hash, active) VALUES (${username}, ${`ZZTEST ${username}`}, ${passwordHash}, 1) RETURNING id`;
  ids[username] = created.id;
  await sql`INSERT INTO user_roles (user_id, role_key) VALUES (${created.id}, ${role})`;
}

test.after(async () => {
  await sql.end();
  await database.stop();
});

const call = (pathname, { method = "GET", cookie, headers = {}, body, ip = "198.51.100.1" } = {}) =>
  worker.fetch(
    new Request(`${HUB}${pathname}`, {
      method,
      headers: { "CF-Connecting-IP": ip, ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
    { waitUntil: () => {}, passThroughOnException: () => {} },
  );

const cookieOf = (response) => /hub_session=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0] ?? null;

async function signIn(login, ip) {
  const response = await call("/api/v1/auth/login", { method: "POST", body: { login, password: PASSWORD }, ip });
  assert.equal(response.status, 200, `${login} signs in`);
  return cookieOf(response);
}

const meStatus = async (cookie) => (await call("/api/v1/dev/me", { cookie })).status;

test("IT-03: signing out ends that session; the other browser stays in", async () => {
  const first = await signIn("zzit");
  const second = await signIn("zzit");
  assert.equal(await meStatus(first), 200);
  assert.equal((await call("/api/v1/auth/logout", { method: "POST", cookie: first, headers: SAME_ORIGIN })).status, 200);
  assert.equal(await meStatus(first), 401, "the signed-out cookie no longer works");
  assert.equal(await meStatus(second), 200);
});

test("IT-03: a password change signs out every other session and keeps this one", async () => {
  const kept = await signIn("zzit2");
  const other = await signIn("zzit2");
  const changed = await call("/api/v1/dev/me/password", { method: "POST", cookie: kept, headers: SAME_ORIGIN, body: { current: PASSWORD, next: `${PASSWORD}-new` } });
  assert.equal(changed.status, 200);
  const renewed = cookieOf(changed);
  assert.ok(renewed, "this browser gets a fresh session");
  assert.equal(await meStatus(other), 401);
  assert.equal(await meStatus(kept), 401);
  assert.equal(await meStatus(renewed), 200);
  await sql`UPDATE users SET password_hash = ${passwordHash} WHERE id = ${ids.zzit2}`;
});

test("IT-03: an admin reset signs the user out everywhere", async () => {
  const victim = await signIn("zzreset");
  const boss = await signIn("zzboss");
  const reset = await call(`/api/v1/dev/admin/users/${ids.zzreset}/reset-password`, { method: "POST", cookie: boss, headers: SAME_ORIGIN });
  assert.equal(reset.status, 200);
  assert.equal(await meStatus(victim), 401);
  await sql`UPDATE users SET password_hash = ${passwordHash}, must_change_password = 0 WHERE id = ${ids.zzreset}`;
});

test("IT-03: a cookie from before session versions keeps working, so the deploy signs nobody out", async () => {
  const legacy = await sign({ sub: ids.zzit, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET, "HS256");
  assert.equal(await meStatus(`hub_session=${legacy}`), 200);
});

test("IT-05: a Manage users admin cannot reset, switch off or delete someone with more permissions", async () => {
  const userAdmin = await signIn("zzusers");
  const write = (pathname, method, body) => call(pathname, { method, cookie: userAdmin, headers: SAME_ORIGIN, body });
  assert.equal((await write(`/api/v1/dev/admin/users/${ids.zzboss}/reset-password`, "POST")).status, 403);
  assert.equal((await write(`/api/v1/dev/admin/users/${ids.zzboss}`, "PATCH", { active: false })).status, 403);
  assert.equal((await write(`/api/v1/dev/admin/users/${ids.zzboss}`, "DELETE")).status, 403);
  const [boss] = await sql`SELECT active, must_change_password FROM users WHERE id = ${ids.zzboss}`;
  assert.deepEqual([boss.active, boss.must_change_password], [1, 0], "the stronger account is untouched");
  const [denied] = await sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'denied' AND actor_user_id = ${ids.zzusers}`;
  assert.ok(denied.n >= 3, "IT-13: each refusal is in the audit log");
});

test("IT-04: one address gets a limited number of wrong passwords across all accounts", async () => {
  const attacker = "203.0.113.77";
  for (let i = 0; i < LOGIN_LIMITS.failuresPerIp; i++) {
    const login = ["zzit", "zzit2", "zzboss", "zzusers"][i % 4];
    const response = await call("/api/v1/auth/login", { method: "POST", body: { login, password: `zztest-wrong-${i}` }, ip: attacker });
    assert.equal(response.status, 401, `attempt ${i + 1}`);
    await sql`UPDATE users SET failed_logins = 0, locked_until = NULL`;
  }
  const blocked = await call("/api/v1/auth/login", { method: "POST", body: { login: "zzit", password: PASSWORD }, ip: attacker });
  assert.equal(blocked.status, 429);
  assert.equal(cookieOf(blocked), null);
  assert.ok(await signIn("zzit", "198.51.100.9"), "another address still signs in");
});

test("IT-11: a signed-in write from another site (or with no origin at all) is refused", async () => {
  const cookie = await signIn("zzit");
  for (const headers of [{}, { "Sec-Fetch-Site": "same-site" }, { "Sec-Fetch-Site": "cross-site" }, { Origin: "https://erp.zztest.example" }]) {
    const response = await call("/api/v1/dev/me", { method: "PATCH", cookie, headers, body: { name: "ZZTEST renamed" } });
    assert.equal(response.status, 403, JSON.stringify(headers));
  }
  assert.equal((await call("/api/v1/dev/me", { method: "PATCH", cookie, headers: { Origin: HUB }, body: { name: "ZZTEST zzit" } })).status, 200);
  assert.equal((await call("/api/v1/dev/me", { method: "PATCH", cookie, headers: SAME_ORIGIN, body: { name: "ZZTEST zzit" } })).status, 200);
  assert.equal((await call("/api/v1/meetings/rooms", { method: "POST", cookie, headers: { "Sec-Fetch-Site": "same-site" }, body: {} })).status, 403);
});

test("IT-09: API answers carry HSTS, nosniff, frame and referrer rules and a CSP", async () => {
  for (const response of [await call("/api/health"), await call("/api/v1/dev/me"), await call("/api/v1/nope")]) {
    assert.match(response.headers.get("strict-transport-security") ?? "", /max-age=\d{7,}/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.ok(response.headers.get("referrer-policy"));
    assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'none'.*frame-ancestors 'self'/);
  }
});

test("IT-09: the web app's _headers sets a CSP whose script hash matches the inline theme script", () => {
  const headersFile = fs.readFileSync(new URL("../../frontend/public/_headers", import.meta.url), "utf8");
  const page = fs.readFileSync(new URL("../../frontend/index.html", import.meta.url), "utf8");
  const inlineScripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(inlineScripts.length, 1);
  const hash = createHash("sha256").update(inlineScripts[0]).digest("base64");
  assert.ok(headersFile.includes(`'sha256-${hash}'`), "update the hash in frontend/public/_headers when the inline script changes");
  for (const rule of ["frame-ancestors 'self'", "object-src 'none'", "Strict-Transport-Security", "X-Frame-Options: SAMEORIGIN", "X-Content-Type-Options: nosniff"]) {
    assert.ok(headersFile.includes(rule), rule);
  }
});

test("IT-13: the ticket report is audited as an export", async () => {
  const cookie = await signIn("zzit");
  assert.equal((await call("/api/v1/dev/tickets/report?range=this", { cookie })).status, 200);
  const [row] = await sql`SELECT action, entity_id FROM audit_log WHERE actor_user_id = ${ids.zzit} AND action = 'export' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual({ ...row }, { action: "export", entity_id: "/api/v1/dev/tickets/report" });
});

test("IT-08: someone who does not manage rooms is always the organiser of the meeting they book", async () => {
  const cookie = await signIn("zzit");
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCHours(3, 0, 0, 0);
  const created = await call("/api/v1/meetings/meetings", {
    method: "POST",
    cookie,
    headers: SAME_ORIGIN,
    body: { title: "ZZTEST spoof", start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), organizer: "HC:9", videoType: "link", videoUrl: "https://meet.zztest.example/a" },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const [meeting] = await sql`SELECT organizer, booked_by FROM meetings WHERE title = 'ZZTEST spoof'`;
  assert.equal(meeting.organizer, `IT:${ids.zzit}`);
  assert.equal(meeting.booked_by, `IT:${ids.zzit}`);
});

test("IT-06: guest bookings are limited per address and per link", async () => {
  const db = getDb(env);
  const now = Date.UTC(2026, 11, 16, 5);
  for (let i = 0; i < GUEST_BOOKING_LIMITS.perIpPerHour; i++) assert.equal(await takeGuestBookingSlot(db, "203.0.113.5", "zz-link-a", now), true, `booking ${i + 1}`);
  assert.equal(await takeGuestBookingSlot(db, "203.0.113.5", "zz-link-a", now), false, "the same address is stopped");
  assert.equal(await takeGuestBookingSlot(db, "203.0.113.6", "zz-link-a", now), true, "another address goes on");
  for (let i = 0; i < GUEST_BOOKING_LIMITS.perLinkPerDay; i++) await takeGuestBookingSlot(db, null, "zz-link-b", now);
  assert.equal(await takeGuestBookingSlot(db, `203.0.113.${100}`, "zz-link-b", now), false, "the link's daily total is reached");
  assert.equal(guestBookingSlots(null, "zz-link-c", now).length, 1, "an ERP relay without the guest's address is limited per link only");
  await db.$client.end();
  const route = fs.readFileSync(new URL("../src/routes/sys/meetings/public.ts", import.meta.url), "utf8");
  const book = route.slice(route.indexOf('router.post("/public/links/:code/book"'));
  assert.ok(book.indexOf("takeGuestBookingSlot(") > 0 && book.indexOf("takeGuestBookingSlot(") < book.indexOf("bookGuest("), "the limit is taken before booking");
  const portal = fs.readFileSync(new URL("../src/routes/portal/meetings.ts", import.meta.url), "utf8");
  assert.match(portal, /forward\(c, `\/public\$\{path\}`, \{ "X-Reporter-Id": "guest", \[GUEST_IP_HEADER\]: requestIp\(c\) \}\)/);
});

test("IT-12: a system reports AI usage only for itself and the companies it serves", () => {
  assert.equal(usageSystemFor("HC", "2990"), "2990");
  assert.equal(usageSystemFor("HC", "HC"), "HC");
  assert.equal(usageSystemFor("HK", "2990"), "HK", "Hookka cannot bill 2990s");
  assert.equal(usageSystemFor("HK", "CONTS"), "HK");
  assert.equal(usageSystemFor("CONTS", "HOUZS"), "CONTS");
});

const realFetch = globalThis.fetch;
const resetWithMail = (cookie, id, mailStatus) => callWithMail(`/api/v1/dev/admin/users/${id}/reset-password`, { method: "POST", cookie, headers: SAME_ORIGIN }, mailStatus);

async function callWithMail(pathname, init, mailStatus = 200) {
  const mails = [];
  globalThis.fetch = async (url, init) => {
    if (String(url) !== "https://api.resend.com/emails") return realFetch(url, init);
    mails.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: "zz" }), { status: mailStatus });
  };
  env.RESEND_API_KEY = "zztest-mail";
  try {
    const response = await call(pathname, init);
    return { mails, status: response.status, reply: await response.json() };
  } finally {
    globalThis.fetch = realFetch;
    delete env.RESEND_API_KEY;
  }
}

test("a reset password goes to the person's own mailbox and never back to whoever pressed Reset", async () => {
  await sql`UPDATE users SET email = 'zzreset@zztest.example' WHERE id = ${ids.zzreset}`;
  const boss = await signIn("zzboss");
  const { mails, status, reply } = await resetWithMail(boss, ids.zzreset, 200);
  assert.equal(status, 200);
  assert.deepEqual(reply, { emailedTo: "zzreset@zztest.example" });
  assert.deepEqual(mails.map((mail) => mail.to), [["zzreset@zztest.example"]]);
  const password = /Temporary password: (\S+)/.exec(mails[0].text)[1];
  const signedIn = await call("/api/v1/auth/login", { method: "POST", body: { login: "zzreset", password } });
  assert.equal(signedIn.status, 200, "the mailed password works");
  const [user] = await sql`SELECT must_change_password FROM users WHERE id = ${ids.zzreset}`;
  assert.equal(user.must_change_password, 1);
});

test("a mail that fails changes nothing and shows no password", async () => {
  const boss = await signIn("zzboss");
  const readUser = async () => (await sql`SELECT password_hash, session_version FROM users WHERE id = ${ids.zzreset}`)[0];
  const before = await readUser();
  for (const mailStatus of [429, 500]) {
    const refused = await resetWithMail(boss, ids.zzreset, mailStatus);
    assert.equal(refused.status, 502);
    assert.deepEqual(Object.keys(refused.reply), ["error"]);
    assert.ok(!refused.reply.error.includes(/Temporary password: (\S+)/.exec(refused.mails[0].text)[1]));
  }
  assert.deepEqual(await readUser(), before, "the old password still works");
});

test("when no mail can ever go out, the password is shown once so nobody is locked out", async () => {
  const boss = await signIn("zzboss");
  const noService = await call(`/api/v1/dev/admin/users/${ids.zzreset}/reset-password`, { method: "POST", cookie: boss, headers: SAME_ORIGIN });
  assert.match((await noService.json()).password, /\S{8,}/);
  await sql`UPDATE users SET email = NULL WHERE id = ${ids.zzreset}`;
  const noAddress = await resetWithMail(boss, ids.zzreset, 200);
  assert.equal(noAddress.mails.length, 0);
  assert.match(noAddress.reply.password, /\S{8,}/);
});

test("the old address is told when an admin changes or removes it, and the history says who saw the password", async () => {
  await sql`UPDATE users SET email = 'zzold@zztest.example' WHERE id = ${ids.zzreset}`;
  const boss = await signIn("zzboss");
  const saveUser = (body) => callWithMail(`/api/v1/dev/admin/users/${ids.zzreset}`, { method: "PATCH", cookie: boss, headers: SAME_ORIGIN, body });
  assert.deepEqual((await saveUser({ name: "ZZTEST zzreset" })).mails, [], "a name change tells nobody");
  const moved = await saveUser({ email: "zznew@zztest.example" });
  assert.deepEqual([moved.status, moved.mails.map((mail) => mail.to)], [200, [["zzold@zztest.example"]]]);
  const [change] = await sql`SELECT after FROM audit_log WHERE entity = 'user' AND entity_id = ${String(ids.zzreset)} AND action = 'update' ORDER BY id DESC LIMIT 1`;
  assert.equal(change.after.oldAddressNotice, "sent");
  await resetWithMail(boss, ids.zzreset, 200);
  assert.deepEqual((await saveUser({ email: null })).mails.map((mail) => mail.to), [["zznew@zztest.example"]]);
  await resetWithMail(boss, ids.zzreset, 200);
  const resets = await sql`SELECT after FROM audit_log WHERE entity = 'user' AND entity_id = ${String(ids.zzreset)} AND action = 'password_reset' ORDER BY id DESC LIMIT 2`;
  assert.deepEqual(resets.map((row) => row.after.handover), ["shown once to the admin", "emailed to zznew@zztest.example"]);
});

test("a Manage users admin cannot change the email of someone with more permissions", async () => {
  const userAdmin = await signIn("zzusers");
  const changeEmail = (id) => call(`/api/v1/dev/admin/users/${id}`, { method: "PATCH", cookie: userAdmin, headers: SAME_ORIGIN, body: { email: `zznew${id}@zztest.example` } });
  assert.equal((await changeEmail(ids.zzboss)).status, 403);
  const [boss] = await sql`SELECT email FROM users WHERE id = ${ids.zzboss}`;
  assert.notEqual(boss.email, `zznew${ids.zzboss}@zztest.example`);
});

test("a system picks a billing system for a new workspace only where it reports for it", async () => {
  const reportAs = async (code) => {
    const key = `zztest-key-${code}`;
    await sql`UPDATE systems SET api_key_hash = ${createHash("sha256").update(key).digest("hex")} WHERE code = ${code}`;
    const response = await call("/api/v1/sys/usage-costs", { method: "POST", headers: { "X-Api-Key": key, Authorization: `Bearer ${key}` }, body: { vendor: "Meta (WhatsApp Business)", currency: "MYR", months: [{ month: "2026-11", rows: [{ id: "zz1", code: "CONTS", cost: 1 }, { id: "zz2", code, cost: 1 }] }] } });
    assert.equal(response.status, 201, await response.clone().text());
    return Object.fromEntries((await sql`SELECT workspace_id, system_code FROM vendor_workspaces WHERE workspace_id LIKE ${`${code}:zz%`}`).map((row) => [row.workspace_id.split(":")[1], row.system_code]));
  };
  assert.deepEqual(await reportAs("HK"), { zz1: "", zz2: "HK" });
  assert.deepEqual(await reportAs("CONNECT"), { zz1: "CONTS", zz2: "CONNECT" });
});
