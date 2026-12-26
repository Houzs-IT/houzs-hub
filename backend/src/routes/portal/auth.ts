import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import { ACCOUNT_DISABLED, endSession, readSession, revokeSession, startSession } from "../../middleware/dev-auth";
import { auditAs, clientIp, staffActor, type AuditActor } from "../../services/audit";
import { TEMPORARY_PASSWORD_EXPIRED, isTemporaryPasswordExpired } from "../../services/account-sessions";
import { DUMMY_HASH, EMAIL_RE, USERNAME_RE, sha256Hex, verifyPassword } from "../../services/crypto";
import { LOGIN_LIMITS, requestIp, returnAddressGuess, takeAccountGuess, isFirstAddressRefusal, takeAddressGuess, returnCodeGuess, takeCodeGuess } from "../../services/rate-limit";
import { CHALLENGE_MS, TOO_MANY_CODES, WRONG_CODE, loadTwoStep, spendAnyCode } from "../../services/two-step";
import type { Env } from "../../types";
import passwordReset from "./password-reset";

const LOCK_MINUTES = LOGIN_LIMITS.windowMs / 60_000;
const WRONG_SIGN_IN = `Wrong username, email or password. After ${LOGIN_LIMITS.failuresPerAccount} wrong tries, wait ${LOCK_MINUTES} minutes.`;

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
    if (await isFirstAddressRefusal(db, ip, now.getTime())) await signIn("sign_in_failed", "Too many failed sign-ins from this address");
    return c.json({ error: `Too many failed sign-ins from this network. Try again in ${LOCK_MINUTES} minutes.` }, 429);
  }
  const guess = user ? await takeAccountGuess(db, user.id, now.getTime()) : "allowed";
  const isRightPassword = (await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH)) && Boolean(user?.passwordHash);
  if (!user || guess === "locked" || !isRightPassword) {
    const note = !user ? "Unknown username or email" : guess === "locked" ? "Account locked" : guess === "last" ? `Wrong password, locked for ${LOCK_MINUTES} minutes` : "Wrong password";
    await signIn("sign_in_failed", note);
    // One answer for an unknown name, a wrong password and a locked account, so nobody can find out who has an account.
    return c.json({ error: WRONG_SIGN_IN }, 401);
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

  const { row: second } = await loadTwoStep(db, user.id);
  if (second?.enabledAt) {
    // No session yet: only a short-lived ticket to enter the code, dead if the password or sessions change.
    const challenge = `${user.id}.${crypto.randomUUID()}`;
    await db
      .update(schema.userTwoStep)
      .set({ challengeHash: await hashChallenge(challenge, user), challengeExpiresAt: new Date(Date.now() + CHALLENGE_MS).toISOString() })
      .where(eq(schema.userTwoStep.userId, user.id));
    await db.update(usersTable).set({ failedLogins: 0, lockedUntil: null }).where(eq(usersTable.id, user.id));
    return c.json({ twoStepRequired: true, challenge });
  }

  await db.update(usersTable).set({ failedLogins: 0, lockedUntil: null, lastSeenAt: now.toISOString() }).where(eq(usersTable.id, user.id));
  await startSession(c, user.id, user.sessionVersion);
  await signIn("sign_in");
  return c.json({ ok: true });
});

const SIGN_IN_AGAIN = "This sign-in has expired. Enter your username and password again.";
const hashChallenge = (challenge: string, user: { passwordHash: string | null; sessionVersion: number }) =>
  sha256Hex(`${challenge}|${user.sessionVersion}|${user.passwordHash}`);

auth.post("/login/code", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { challenge?: unknown; code?: unknown };
  const challenge = typeof body.challenge === "string" ? body.challenge : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const userId = Number(challenge.split(".")[0]);
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: SIGN_IN_AGAIN }, 401);
  if (!code) return c.json({ error: "Enter the code from your authenticator app" }, 400);

  const db = getDb(c.env);
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  const { row } = await loadTwoStep(db, userId);
  const now = new Date(Date.now());
  if (!user?.active || isTemporaryPasswordExpired(user) || !row?.enabledAt || !row.challengeHash || row.challengeHash !== (await hashChallenge(challenge, user)) || Date.parse(row.challengeExpiresAt ?? "") < now.getTime()) {
    return c.json({ error: SIGN_IN_AGAIN }, 401);
  }
  const signIn = (action: string, note: string | null = null) =>
    auditAs(db, signInActor(user, ""), { entity: "user", entityId: user.id, action, note, ip: clientIp(c) });
  if (!(await takeCodeGuess(db, user.id, now.getTime()))) return c.json({ error: TOO_MANY_CODES }, 429);
  if (!(await spendAnyCode(db, c.env.TOTP_ENCRYPTION_KEY, row, code))) {
    await signIn("sign_in_failed", "Wrong sign-in code");
    return c.json({ error: WRONG_CODE }, 401);
  }
  await returnCodeGuess(db, user.id, now.getTime());
  // One sign-in per password entry, however many answers arrive at once.
  const spent = await db
    .update(schema.userTwoStep)
    .set({ challengeHash: null })
    .where(and(eq(schema.userTwoStep.userId, user.id), eq(schema.userTwoStep.challengeHash, row.challengeHash)))
    .returning({ userId: schema.userTwoStep.userId });
  if (spent.length === 0) return c.json({ error: SIGN_IN_AGAIN }, 401);
  await db.update(schema.users).set({ lastSeenAt: now.toISOString() }).where(eq(schema.users.id, user.id));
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

auth.route("/", passwordReset);

export default auth;
