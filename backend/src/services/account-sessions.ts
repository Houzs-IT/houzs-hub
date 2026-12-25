import { sql } from "drizzle-orm";
import { schema, type DB } from "../db/client";

export const NEXT_SESSION_VERSION = sql`${schema.users.sessionVersion} + 1`;

// Same number in scripts/set-password.mjs.
export const TEMPORARY_PASSWORD_DAYS = 7;
export const TEMPORARY_PASSWORD_EXPIRED = "This temporary password has expired. Ask an IT admin to reset it again.";
export const temporaryPasswordExpiry = () => new Date(Date.now() + TEMPORARY_PASSWORD_DAYS * 86_400_000).toISOString();
export const isTemporaryPasswordExpired = (user: { mustChangePassword: number; temporaryPasswordExpiresAt: string | null }): boolean =>
  Boolean(user.mustChangePassword && user.temporaryPasswordExpiresAt && user.temporaryPasswordExpiresAt <= new Date().toISOString());

// Disconnects every AI app signed in as this person, half-finished connections included. Same steps in scripts/set-password.mjs.
export async function endAiConnections(db: Pick<DB, "execute">, userId: number): Promise<number> {
  await db.execute(sql`DELETE FROM mcp_oauth_codes WHERE user_id = ${userId}`);
  const ended = await db.execute(sql`UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = ${userId} AND revoked_at IS NULL RETURNING id`);
  return ended.length;
}
