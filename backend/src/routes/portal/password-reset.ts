import { Hono } from "hono";
import { getDb, type DB } from "../../db/client";
import { auditAs, clientIp, staffActor } from "../../services/audit";
import { findNewPasswordProblem, hashPassword, sha256Hex } from "../../services/crypto";
import { hubOrigin } from "../../services/hub-origin";
import { mailConfigured } from "../../services/mailer";
import { forgetVerified } from "../../services/mcp/inner";
import { createResetToken, findAccountByToken, isResetInstalled, isResetLinkMailed, loadResetAccount, saveResetPassword } from "../../services/password-reset";
import { requestIp, takeResetMail, takeResetRequest } from "../../services/rate-limit";
import type { Env } from "../../types";

export const RESET_LINK_ANSWER =
  "If that account has an email, we have sent it a link that works for 1 hour. Nothing after 5 minutes, or no email on your account? Ask an IT admin to reset your password.";
export const RESET_MAIL_OFF = "The hub cannot send email right now. Ask an IT admin to reset your password.";
export const RESET_TOO_MANY = "Too many requests. Wait an hour, or ask an IT admin to reset your password.";
export const RESET_LINK_DEAD = "This link no longer works. Ask for a new one.";

const passwordReset = new Hono<{ Bindings: Env }>();

async function mailResetLink(env: Env, db: DB, login: string, pageUrl: string, ip: string | null): Promise<void> {
  const account = await loadResetAccount(db, { login });
  // An account never given a password cannot sign in; only an admin changes that.
  if (!account?.active || !account.email || !account.passwordHash || !(await takeResetMail(db, account.id, Date.now()))) return;
  const token = await createResetToken(db, account);
  // After the #, so the value is not part of any address a server or another site is told.
  const isSent = await isResetLinkMailed(env, account.email, `${pageUrl}#${token}`);
  await auditAs(db, { kind: "anonymous", userId: null, name: "Sign-in page", system: null, onBehalfOf: null, via: "portal" }, { entity: "user", entityId: account.id, action: "password_reset_link", note: isSent ? "Reset link emailed" : "Reset link could not be emailed", ip });
}

passwordReset.post("/forgot", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { login?: unknown };
  const login = typeof body.login === "string" ? body.login.trim().toLowerCase().slice(0, 200) : "";
  if (!login) return c.json({ error: "Enter your username or email" }, 400);
  if (!mailConfigured(c.env)) return c.json({ error: RESET_MAIL_OFF }, 503);
  const db = getDb(c.env);
  if (!(await isResetInstalled(db))) return c.json({ error: RESET_MAIL_OFF }, 503);
  if (!(await takeResetRequest(db, requestIp(c), await sha256Hex(login), Date.now()))) return c.json({ error: RESET_TOO_MANY }, 429);
  // Looked up and mailed after the answer, which is then the same, and as quick, whoever was named.
  c.executionCtx.waitUntil(
    mailResetLink(c.env, db, login, `${hubOrigin(c)}/reset-password`, clientIp(c)).catch((error) => console.error("[password-reset]", error)),
  );
  return c.json({ message: RESET_LINK_ANSWER });
});

// Sets the password only. No session starts here, so sign-in (and 2-step, where on) still comes next.
passwordReset.post("/reset", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { token?: unknown; password?: unknown };
  const token = typeof body.token === "string" ? body.token : "";
  const password = typeof body.password === "string" ? body.password : "";
  const db = getDb(c.env);
  const refuseLink = () => c.json({ error: RESET_LINK_DEAD, code: "link_dead" }, 400);
  if (!token || !(await isResetInstalled(db))) return refuseLink();
  const account = await findAccountByToken(db, token);
  if (!account) return refuseLink();
  const problem = await findNewPasswordProblem(password, account.passwordHash);
  if (problem) return c.json({ error: problem }, 400);
  const saved = await saveResetPassword(db, account, await hashPassword(password));
  if (!saved) return refuseLink();
  forgetVerified();
  await auditAs(db, staffActor(account.id, account.name, "portal"), { entity: "user", entityId: account.id, action: "password_reset", note: "From an emailed link", after: { sessions: "signed out", aiAppsDisconnected: saved.aiAppsDisconnected }, ip: clientIp(c) });
  return c.json({ ok: true });
});

export default passwordReset;
