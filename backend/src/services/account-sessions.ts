import { sql } from "drizzle-orm";
import { schema, type DB } from "../db/client";
import { mcpDbFrom, type McpDb } from "./mcp/db";

export const NEXT_SESSION_VERSION = sql`${schema.users.sessionVersion} + 1`;

// Same number in scripts/set-password.mjs.
export const TEMPORARY_PASSWORD_DAYS = 7;
export const TEMPORARY_PASSWORD_EXPIRED = "This temporary password has expired. Ask an IT admin to reset it again.";
export const temporaryPasswordExpiry = () => new Date(Date.now() + TEMPORARY_PASSWORD_DAYS * 86_400_000).toISOString();
export const isTemporaryPasswordExpired = (user: { mustChangePassword: number; temporaryPasswordExpiresAt: string | null }): boolean =>
  Boolean(user.mustChangePassword && user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= new Date().toISOString());

// Disconnects every AI app signed in as this person, half-finished connections included. Call it after the update of
// the users row in the same transaction: that lock is what withAccountLocked waits for. Same steps in scripts/set-password.mjs.
export async function endAiConnections(db: Pick<DB, "execute">, userId: number): Promise<number> {
  await db.execute(sql`DELETE FROM mcp_oauth_codes WHERE user_id = ${userId}`);
  const ended = await db.execute(sql`UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL RETURNING id`);
  return ended.length;
}

// Runs a step of connecting an AI app while no reset, password change or switch can happen on the account; one that
// came first is already visible inside.
export async function withAccountLocked<T>(db: DB, userId: number, run: (store: McpDb, sessionVersion: number | null) => Promise<T>): Promise<T> {
  const locked = await db.$client.begin(async (tx) => {
    const [account] = await tx`SELECT session_version FROM users WHERE id = ${userId} FOR UPDATE`;
    return { outcome: await run(mcpDbFrom(tx), account ? Number(account.session_version) : null) };
  });
  return (locked as { outcome: T }).outcome;
}
