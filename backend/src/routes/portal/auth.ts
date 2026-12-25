import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import { ACCOUNT_DISABLED, endSession, readSession, revokeSession, startSession } from "../../middleware/dev-auth";
import { auditAs, clientIp, staffActor, type AuditActor } from "../../services/audit";
import { TEMPORARY_PASSWORD_EXPIRED, isTemporaryPasswordExpired } from "../../services/account-sessions";
import { DUMMY_HASH, EMAIL_RE, USERNAME_RE, verifyPassword } from "../../services/crypto";
import { LOGIN_LIMITS, requestIp, returnAddressGuess, takeAccountGuess, takeAddressGuess, takeUnknownNameGuess } from "../../services/rate-limit";
import type { Env } from "../../types";

const LOCK_MINUTES = LOGIN_LIMITS.windowMs / 60_000;

const auth = new Hono<{ Bindings: Env }>();

// A login that is neither a username nor an email may be a password typed in the wrong box: never kept.
const typedLogin = (login: string) => (USERNAME_RE.test(login) || EMAIL_RE.test(login) ? login.slice(0, 120) : "unreadable login");

const signInActor = (user: { id: number; name: string } | undefined, login: string): AuditActor =>
  user
    ? staffActor(user.id, user.name, "portal")
    : { kind: "anonymous", userId: null, name: typedLogin(login), system: null, onBehalfOf: null, via: "portal" };

auth.post("/login", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { login?: unknown; password?: unknown };
  const login = typeof body.login === "string" ? body.login.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!login || !password) return c.json({ error: "Enter your username or email and password" }, 400);

  const usersTable = schema.users;
  const db = getDb(c.env);
  const [user] = await db
    .select()
    .from(usersTable)
    .where(login.includes("@") ? eq(usersTable.email, login) : eq(usersTable.username, login))
    .limit(1);

  const now = new Date();
  const signIn = (action: string, note: string | null = null) =>
    auditAs(db, signInActor(user, login), { entity: "user", entityId: user ? user.id : `login:${typedLogin(login)}`, action, note, ip: clientIp(c) });
  // Per network as well as per account, so one address cannot try a few passwords on every account.
  const ip = requestIp(c);
  if (!(await takeAddressGuess(db, ip, now.getTime()))) {
    await signIn("sign_in_failed", "Too many failed sign-ins from this address");
    return c.json({ error: `Too many failed sign-ins from this network. Try again in ${LOCK_MINUTES} minutes.` }, 429);
  }
  const guess = user ? await takeAccountGuess(db, user.id, now.getTime()) : await takeUnknownNameGuess(db, login, now.getTime());
  if (guess === "locked") {
    await returnAddressGuess(db, ip, now.getTime());
    await signIn("sign_in_failed", user ? "Account locked" : "Unknown username or email");
    return c.json({ error: `Too many failed attempts. Try again after ${LOCK_MINUTES} minutes.` }, 429);
  }

  const isRightPassword = (await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)) && Boolean(user?.passwordHash);
  if (!user || !isRightPassword) {
    await signIn("sign_in_failed", !user ? "Unknown username or email" : guess === "last" ? `Wrong password, locked for ${LOCK_MINUTES} minutes` : "Wrong password");
    // Same message for unknown user and wrong password, so usernames cannot be probed.
    return c.json({ error: "Wrong username, email or password" }, 401);
  }
  await returnAddressGuess(db, ip, now.getTime());
  // Only a correct password reveals the account is switched off, so usernames cannot be probed.
  if (!user.active) {
    await db.update(usersTable).set({ failedLogins: 0, lockedUntil: null }).where(eq(usersTable.id, user.id));
    await signIn("sign_in_failed", "Account switched off");
    return c.json({ error: ACCOUNT_DISABLED, code: "account_disabled" }, 403);
  }
  if (isTemporaryPasswordExpired(user)) {
    await db.update(usersTable).set({ failedLogins: 0, lockedUntil: null }).where(eq(usersTable.id, user.id));
    await signIn("sign_in_failed", "Temporary password expired");
    return c.json({ error: TEMPORARY_PASSWORD_EXPIRED }, 403);
  }

  await db.update(usersTable).set({ failedLogins: 0, lockedUntil: null, lastSeenAt: now.toISOString() }).where(eq(usersTable.id, user.id));
  await startSession(c, user.id, user.sessionVersion);
  await signIn("sign_in");
  return c.json({ ok: true });
});

auth.post("/logout", async (c) => {
  const session = await readSession(c);
  if (session !== null) {
    const db = getDb(c.env);
    await revokeSession(db, session);
    const [user] = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.id, session.userId)).limit(1);
    if (user) await auditAs(db, signInActor(user, ""), { entity: "user", entityId: user.id, action: "sign_out", ip: clientIp(c) });
  }
  endSession(c);
  return c.json({ ok: true });
});

export default auth;
