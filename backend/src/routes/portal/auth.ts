import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { getDb, schema } from "../../db/client";
import { ACCOUNT_DISABLED, endSession, startSession } from "../../middleware/dev-auth";
import { DUMMY_HASH, verifyPassword } from "../../services/crypto";
import type { Env } from "../../types";

const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

const auth = new Hono<{ Bindings: Env }>();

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
  if (user?.lockedUntil && user.lockedUntil > now.toISOString()) {
    return c.json({ error: `Too many failed attempts. Try again after ${LOCK_MINUTES} minutes.` }, 429);
  }

  const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
  // Only a correct password reveals the account is switched off, so usernames cannot be probed.
  if (user?.passwordHash && ok && !user.active) {
    return c.json({ error: ACCOUNT_DISABLED, code: "account_disabled" }, 403);
  }
  if (!user || !user.passwordHash || !user.active || !ok) {
    if (user) {
      const fails = user.failedLogins + 1;
      const locked = fails >= MAX_FAILS ? new Date(now.getTime() + LOCK_MINUTES * 60_000).toISOString() : null;
      await db
        .update(usersTable)
        .set({ failedLogins: locked ? 0 : fails, lockedUntil: locked })
        .where(eq(usersTable.id, user.id));
    }
    // Same message for unknown user and wrong password, so usernames cannot be probed.
    return c.json({ error: "Wrong username, email or password" }, 401);
  }

  await db.update(usersTable).set({ failedLogins: 0, lockedUntil: null, lastSeenAt: now.toISOString() }).where(eq(usersTable.id, user.id));
  await startSession(c, user.id);
  return c.json({ ok: true });
});

auth.post("/logout", (c) => {
  endSession(c);
  return c.json({ ok: true });
});

export default auth;
