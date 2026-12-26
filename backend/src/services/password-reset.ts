import { sql } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import type { Env } from "../types";
import { NEXT_SESSION_VERSION, endAiConnections } from "./account-sessions";
import { sha256Hex } from "./crypto";
import { escapeHtml } from "./mcp/html";
import { sendMail } from "./mailer";

export const RESET_LINK_MS = 3_600_000;

// Not in schema.users on purpose: everything else keeps reading accounts before the columns exist.
export type ResetAccount = {
  id: number;
  name: string;
  email: string | null;
  passwordHash: string | null;
  sessionVersion: number;
  active: number;
  linkHash: string | null;
  linkExpiresAt: string | null;
};

export async function loadResetAccount(db: DB, match: { userId: number } | { login: string }): Promise<ResetAccount | null> {
  const where = "userId" in match ? sql`id = ${match.userId}` : match.login.includes("@") ? sql`email = ${match.login}` : sql`username = ${match.login}`;
  const [row] = await db.execute(sql`
    SELECT id, name, email, password_hash AS "passwordHash", session_version AS "sessionVersion", active,
           reset_link_hash AS "linkHash", reset_link_expires_at AS "linkExpiresAt"
      FROM users WHERE ${where} LIMIT 1`);
  return (row as ResetAccount | undefined) ?? null;
}

export async function isResetInstalled(db: DB): Promise<boolean> {
  try {
    await db.execute(sql`SELECT reset_link_hash, reset_link_expires_at FROM users WHERE false`);
    return true;
  } catch (error) {
    const failure = error as { code?: string; cause?: { code?: string } };
    if ((failure.cause?.code ?? failure.code) === "42703") return false;
    throw error;
  }
}

// A new password, a sign-out everywhere or another email changes the hash, so an earlier link stops matching.
const hashLink = (token: string, account: ResetAccount) => sha256Hex(`${token}|${account.sessionVersion}|${account.email}|${account.passwordHash}`);

// Replaces whatever link the account had.
export async function createResetToken(db: DB, account: ResetAccount): Promise<string> {
  const random = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const token = `${account.id}.${random}`;
  await db.execute(sql`UPDATE users SET reset_link_hash = ${await hashLink(token, account)}, reset_link_expires_at = ${new Date(Date.now() + RESET_LINK_MS).toISOString()} WHERE id = ${account.id}`);
  return token;
}

export async function findAccountByToken(db: DB, token: string): Promise<ResetAccount | null> {
  const userId = Number(token.split(".")[0]);
  if (!Number.isInteger(userId) || userId <= 0 || userId > 2_147_483_647) return null;
  const account = await loadResetAccount(db, { userId });
  if (!account?.active || !account.linkHash || Date.parse(account.linkExpiresAt ?? "") <= Date.now()) return null;
  return account.linkHash === (await hashLink(token, account)) ? account : null;
}

// Spends the link and ends every session and AI app. Null when the link was used or the account changed meanwhile.
export async function saveResetPassword(db: DB, account: ResetAccount, passwordHash: string): Promise<{ aiAppsDisconnected: number } | null> {
  return db.transaction(async (tx) => {
    const changed = await tx.execute(sql`
      UPDATE ${schema.users} SET password_hash = ${passwordHash}, must_change_password = 0, temporary_password_expires_at = NULL,
             failed_logins = 0, locked_until = NULL, session_version = ${NEXT_SESSION_VERSION}, reset_link_hash = NULL, reset_link_expires_at = NULL
       WHERE ${schema.users.id} = ${account.id} AND active = 1 AND session_version = ${account.sessionVersion} AND reset_link_hash = ${account.linkHash}
      RETURNING id`);
    return changed.length ? { aiAppsDisconnected: await endAiConnections(tx, account.id) } : null;
  });
}

export async function isResetLinkMailed(env: Env, email: string, link: string): Promise<boolean> {
  const text = `Someone asked to choose a new password for your Houzs IT Hub account.\n\nOpen this link to choose it: ${link}\n\nThe link works once, for 1 hour. If you did not ask for this, do nothing: your password stays as it is.`;
  const escapedLink = escapeHtml(link);
  const html = `<p>${escapeHtml(text).replace(/\n/g, "<br>").replace(escapedLink, `<a href="${escapedLink}">${escapedLink}</a>`)}</p>`;
  const mailResult = await sendMail(env, { to: email, subject: "Choose a new Houzs IT Hub password", text, html }).catch((error: unknown) => ({ sent: false as const, reason: error instanceof Error ? error.message : String(error) }));
  if (!mailResult.sent) console.warn("[password-reset] mail not sent:", mailResult.reason);
  return mailResult.sent;
}
